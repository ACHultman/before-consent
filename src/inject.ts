/**
 * The script that runs inside every frame of the audited page, before the
 * page's own scripts. It wraps a fixed set of storage and fingerprinting
 * related APIs and reports calls to the recorder through one binding.
 *
 * It is serialised with Function.prototype.toString and evaluated in the
 * page, so it cannot refer to anything outside itself.
 *
 * It reports names, counts and lengths. It never reports a stored value, a
 * canvas image or any page text.
 */

/** What the page-side script sends. Validated again on the Node side: the page can call the binding too. */
export type PageEvent =
  | { k: "storage"; kind: "localStorage" | "sessionStorage" | "indexedDB"; key: string; len: number; script: string }
  | { k: "cookie"; name: string; script: string }
  | { k: "fp"; api: string; member: string; n: number; script: string; flag?: string };

export function instrument(bindingName: string): void {
  const w = window as unknown as Record<string, unknown>;
  // Take the binding now and remove the global, so the page cannot find it to flood it or replace it.
  let held: unknown = w[bindingName];
  if (typeof held === "function") {
    try {
      Reflect.deleteProperty(w, bindingName);
    } catch {
      // Not configurable in this engine. It stays, under its random name.
    }
  }
  const send = (event: PageEvent): void => {
    try {
      held ??= w[bindingName];
      const binding = held;
      if (typeof binding === "function") void (binding as (e: PageEvent) => Promise<void>)(event);
    } catch {
      // The recorder has gone away. Nothing to do.
    }
  };

  const STACK_URL = /(https?:\/\/[^\s()]+?)(?::\d+){1,2}\)?\s*$/;
  /** URL of the innermost script on the stack that has one. Inline scripts report the document's URL. */
  const caller = (): string => {
    try {
      const lines = (new Error().stack ?? "").split("\n");
      for (const line of lines) {
        const match = STACK_URL.exec(line);
        if (match?.[1]) return match[1];
      }
    } catch {
      // No stack. Fall through.
    }
    return "";
  };

  // Fingerprinting-related calls are counted here and flushed in batches, so
  // a script that calls measureText ten thousand times costs one message.
  const counts = new Map<string, { api: string; member: string; script: string; flag: string; n: number }>();
  let scheduled = false;
  const flush = (): void => {
    scheduled = false;
    for (const entry of counts.values()) {
      const event: PageEvent = { k: "fp", api: entry.api, member: entry.member, n: entry.n, script: entry.script };
      if (entry.flag) event.flag = entry.flag;
      send(event);
    }
    counts.clear();
  };
  const count = (api: string, member: string, flag = ""): void => {
    const script = caller();
    const key = `${api}\n${member}\n${script}\n${flag}`;
    const entry = counts.get(key);
    if (entry) entry.n++;
    else counts.set(key, { api, member, script, flag, n: 1 });
    if (!scheduled) {
      scheduled = true;
      setTimeout(flush, 200);
    }
  };
  addEventListener("pagehide", flush);

  /** Replace a method with a proxy that runs `before` and then the original. A proxy keeps toString() native. */
  const wrap = (proto: object | undefined, name: string, before: (self: unknown, args: unknown[]) => void): void => {
    if (!proto) return;
    try {
      const descriptor = Object.getOwnPropertyDescriptor(proto, name);
      if (!descriptor || typeof descriptor.value !== "function") return;
      const original = descriptor.value as (...args: unknown[]) => unknown;
      descriptor.value = new Proxy(original, {
        apply(target, self, args: unknown[]) {
          try {
            before(self, args);
          } catch {
            // Instrumentation must never change what the page sees.
          }
          return Reflect.apply(target, self, args);
        },
      });
      Object.defineProperty(proto, name, descriptor);
    } catch {
      // Not configurable in this browser. Skip it.
    }
  };

  /** The same for a getter. */
  const wrapGetter = (proto: object | undefined, name: string, before: () => void): void => {
    if (!proto) return;
    try {
      const descriptor = Object.getOwnPropertyDescriptor(proto, name);
      if (!descriptor?.get) return;
      // The getter is only ever called through Reflect.apply with the caller's own `this`.
      // eslint-disable-next-line @typescript-eslint/unbound-method
      descriptor.get = new Proxy(descriptor.get, {
        apply(target, self, args: unknown[]): unknown {
          try {
            before();
          } catch {
            // As above.
          }
          return Reflect.apply(target, self, args);
        },
      });
      Object.defineProperty(proto, name, descriptor);
    } catch {
      // As above.
    }
  };

  const proto = (name: string): object | undefined => (w[name] as { prototype?: object } | undefined)?.prototype;
  const text = (value: unknown, max: number): string => (typeof value === "string" ? value : String(value)).slice(0, max);

  // ---- storage --------------------------------------------------------------

  let storageBudget = 400;
  wrap(proto("Storage"), "setItem", (self, args) => {
    if (storageBudget-- <= 0) return;
    let kind: "localStorage" | "sessionStorage" = "localStorage";
    try {
      if (self === window.sessionStorage) kind = "sessionStorage";
    } catch {
      // An opaque origin has no sessionStorage to compare with.
    }
    send({ k: "storage", kind, key: text(args[0], 200), len: text(args[1], 1_000_000).length, script: caller() });
  });
  wrap(proto("IDBFactory"), "open", (_self, args) => {
    if (storageBudget-- <= 0) return;
    send({ k: "storage", kind: "indexedDB", key: text(args[0], 200), len: 0, script: caller() });
  });

  try {
    const descriptor = Object.getOwnPropertyDescriptor(Document.prototype, "cookie");
    if (descriptor?.set) {
      let cookieBudget = 400;
      // eslint-disable-next-line @typescript-eslint/unbound-method -- called only through Reflect.apply
      descriptor.set = new Proxy(descriptor.set, {
        apply(target, self, args: unknown[]): unknown {
          try {
            if (cookieBudget-- > 0) {
              const name = text(args[0], 4096).split("=")[0]?.trim().slice(0, 200) ?? "";
              send({ k: "cookie", name, script: caller() });
            }
          } catch {
            // As above.
          }
          return Reflect.apply(target, self, args);
        },
      });
      Object.defineProperty(Document.prototype, "cookie", descriptor);
    }
  } catch {
    // As above.
  }

  // ---- canvas ---------------------------------------------------------------

  // Canvases that have had text drawn on them. Reading one back is the classic canvas fingerprint.
  const texted = new WeakSet<object>();
  const fonts = new Set<string>();
  const ctx2d = proto("CanvasRenderingContext2D");
  for (const name of ["fillText", "strokeText"]) {
    wrap(ctx2d, name, (self) => {
      const canvas = (self as { canvas?: object }).canvas;
      if (canvas) texted.add(canvas);
    });
  }
  const readFlag = (canvas: unknown): string => {
    const c = canvas as { width?: number; height?: number } | undefined;
    if (!c || typeof c !== "object") return "";
    const big = (c.width ?? 0) >= 16 && (c.height ?? 0) >= 16;
    return texted.has(c) && big ? "after-text" : "";
  };
  wrap(proto("HTMLCanvasElement"), "toDataURL", (self, args) => {
    const lossy = typeof args[0] === "string" && /jpe?g|webp/i.test(args[0]);
    count("canvas", "toDataURL", lossy ? "" : readFlag(self));
  });
  wrap(proto("HTMLCanvasElement"), "toBlob", (self) => {
    count("canvas", "toBlob", readFlag(self));
  });
  wrap(ctx2d, "getImageData", (self) => {
    count("canvas", "getImageData", readFlag((self as { canvas?: unknown }).canvas));
  });
  wrap(ctx2d, "measureText", (self) => {
    const font = text((self as { font?: unknown }).font ?? "", 100);
    const isNew = !fonts.has(font);
    if (isNew && fonts.size < 2000) fonts.add(font);
    count("fonts", "measureText", isNew ? "new-font" : "");
  });

  // ---- WebGL ----------------------------------------------------------------

  for (const name of ["WebGLRenderingContext", "WebGL2RenderingContext"]) {
    wrap(proto(name), "getParameter", (_self, args) => {
      // UNMASKED_VENDOR_WEBGL and UNMASKED_RENDERER_WEBGL
      if (args[0] === 37445 || args[0] === 37446) count("webgl", "getParameter(UNMASKED_*)");
    });
    wrap(proto(name), "getExtension", (_self, args) => {
      if (args[0] === "WEBGL_debug_renderer_info") count("webgl", "getExtension(WEBGL_debug_renderer_info)");
    });
    wrap(proto(name), "readPixels", () => {
      count("webgl", "readPixels");
    });
  }

  // ---- audio ----------------------------------------------------------------

  wrap(proto("OfflineAudioContext"), "startRendering", () => {
    count("audio", "OfflineAudioContext.startRendering");
  });
  for (const name of ["createOscillator", "createDynamicsCompressor", "createAnalyser"]) {
    wrap(proto("BaseAudioContext"), name, () => {
      count("audio", name);
    });
  }

  // ---- WebRTC ---------------------------------------------------------------

  for (const name of ["createDataChannel", "createOffer"]) {
    wrap(proto("RTCPeerConnection"), name, () => {
      count("webrtc", name);
    });
  }

  // ---- navigator and friends ------------------------------------------------

  for (const name of ["hardwareConcurrency", "deviceMemory", "plugins", "mimeTypes", "maxTouchPoints", "oscpu", "buildID"]) {
    wrapGetter(proto("Navigator"), name, () => {
      count("navigator", name);
    });
  }
  for (const name of ["colorDepth", "pixelDepth", "availWidth", "availHeight"]) {
    wrapGetter(proto("Screen"), name, () => {
      count("navigator", `screen.${name}`);
    });
  }
  wrap(proto("Navigator"), "getBattery", () => {
    count("battery", "getBattery");
  });
  wrap(proto("MediaDevices"), "enumerateDevices", () => {
    count("media-devices", "enumerateDevices");
  });
}
