import { randomBytes } from "node:crypto";

import type { BrowserContext, CDPSession, Frame, Page, Request, Response } from "playwright";

import { registrableDomain, type Classifier } from "./classify.js";
import { instrument, type PageEvent } from "./inject.js";
import { checkUrl, isPrivateAddress, type GuardOptions } from "./netguard.js";
import { clean, redactUrl } from "./redact.js";
import type { BrowserName, CookieRecord, FingerprintRecord, Phase, RequestRecord, StorageRecord } from "./types.js";
import { Deadline, MAX_FRAMES, within } from "./within.js";

/**
 * Attaches to one browser context (one clean profile) and writes down what
 * the pages in it do. The recorder observes; the only thing it changes is
 * that requests to private addresses are refused unless the run allows them.
 */

const MAX_REQUESTS = 5000;
const MAX_EVENTS = 3000;
/** Initiators waiting to be matched to a request. Past this the page is flooding, and the request list is cut off anyway. */
const MAX_INITIATORS = 2 * MAX_REQUESTS;

/**
 * WebKit sends WebSockets and WebRTC straight to the network, not through the proxy it was given.
 * That was measured, not read: on macOS a page's ws:// and wss:// connections, a socket opened in a
 * worker, and WebRTC's STUN and TURN traffic all reached a listener on a private address with the
 * guard proxy in place. Nothing in Playwright's WebKit turns that off, so in a WebKit run that is
 * meant to refuse private addresses these APIs are taken away from the page before its scripts run.
 * Workers go with them because a worker has its own WebSocket that no page script can remove.
 */
export const WEBKIT_REMOVED = ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel", "RTCIceTransport", "RTCDtlsTransport", "RTCSctpTransport", "Worker", "SharedWorker"];
export const WEBKIT_WS_REASON = "a WebSocket, which WebKit would connect without this tool's address check";

/** Runs in every frame, before the page's scripts. Serialised, so it refers to nothing outside itself. */
export function removeGlobals(names: string[]): void {
  for (const name of names) {
    try {
      Reflect.deleteProperty(window, name);
    } catch {
      // Not configurable. The definition below still hides it.
    }
    try {
      Object.defineProperty(window, name, { value: undefined, configurable: false, writable: false });
    } catch {
      // Already gone and frozen.
    }
  }
}
const FP_APIS = new Set(["canvas", "fonts", "webgl", "audio", "webrtc", "navigator", "battery", "media-devices"]);

interface Draft {
  record: RequestRecord;
  rawUrl: string;
  work: Promise<void>[];
}

interface FpEvent {
  phase: Phase;
  api: string;
  member: string;
  n: number;
  script: string;
  flag: string;
}

interface CdpInitiator {
  type?: string;
  url?: string;
  stack?: CdpStack;
}
interface CdpStack {
  callFrames?: { url?: string }[];
  parent?: CdpStack;
}

export interface PhaseCapture {
  requests: RequestRecord[];
  cookies: CookieRecord[];
  storage: StorageRecord[];
  fingerprinting: FingerprintRecord[];
  refused: { host: string; reason: string; count: number }[];
}

function cookieNames(header: string | undefined): string[] {
  if (!header) return [];
  return [...new Set(header.split(";").map((part) => clean(part.split("=")[0] ?? "", 100)).filter(Boolean))];
}

function stackUrls(stack: CdpStack | undefined): string[] {
  const urls: string[] = [];
  for (let frame = stack, depth = 0; frame && depth < 8; frame = frame.parent, depth++) {
    for (const call of frame.callFrames ?? []) {
      if (call.url && urls.at(-1) !== call.url) urls.push(call.url);
    }
  }
  return urls;
}

export class Recorder {
  /** "discard" is the stretch of the accept profile before its click: seen already in the other profile. */
  phase: Phase | "discard" = "before";
  /** Set when a response came from a private address that the name check had let through. */
  rebound: string | null = null;
  discarded = 0;

  private phaseStart = Date.now();
  private drafts: Draft[] = [];
  private storage: StorageRecord[] = [];
  private fp: FpEvent[] = [];
  /** Cookie name to the scripts that wrote it: redacted URL to host. */
  private cookieWrites = new Map<string, Map<string, string>>();
  private refused = new Map<string, { host: string; reason: string; count: number }>();
  private initiators = new Map<string, CdpInitiator[]>();
  private initiatorCount = 0;
  private byRequest = new WeakMap<Request, Draft>();
  private sessions: CDPSession[] = [];
  private seq = { r: 0, c: 0, s: 0, f: 0 };
  private truncated = false;
  private readonly binding = `__bc_${randomBytes(6).toString("hex")}`;

  constructor(
    private readonly context: BrowserContext,
    private readonly prefix: string,
    private readonly classifier: Classifier,
    private readonly guard: GuardOptions,
    private readonly raw: boolean,
    browser: BrowserName,
    /** The guard proxy's endpoint, when there is one. A response from there went through the address check. */
    private readonly proxy: { ip: string; port: number } | null = null,
  ) {
    this.useCdp = browser === "chromium";
    this.sealed = browser === "webkit" && !guard.allowPrivate;
  }

  /** Initiator stacks come from the DevTools protocol, which only Chromium speaks. */
  private readonly useCdp: boolean;
  /** WebKit, in a run that refuses private addresses: the APIs that go around the proxy are removed. */
  readonly sealed: boolean;

  get wasTruncated(): boolean {
    return this.truncated;
  }

  async attach(): Promise<void> {
    const { context } = this;
    await context.exposeBinding(this.binding, (source, event: unknown) => {
      this.onPageEvent(source.frame, event);
    });
    await context.addInitScript(instrument, this.binding);
    if (this.sealed) await context.addInitScript(removeGlobals, WEBKIT_REMOVED);

    await context.route("**/*", async (route) => {
      const request = route.request();
      // WebKit shows a handler the page's own blob: and data: URLs. They are the page's memory, not the
      // network, and refusing them broke every worker made from a blob in WebKit.
      if (/^(blob|data):/i.test(request.url())) {
        await route.continue().catch(() => undefined);
        return;
      }
      const verdict = await checkUrl(request.url(), this.guard);
      if (verdict.allowed) {
        await route.continue().catch(() => undefined);
        return;
      }
      this.refuse(request.url(), verdict.reason);
      await route.abort("blockedbyclient").catch(() => undefined);
    });
    await context.routeWebSocket(/.*/, async (socket) => {
      if (this.sealed) {
        // Not connected at all: letting the page's own socket through is the thing that cannot be checked here.
        this.refuse(socket.url(), WEBKIT_WS_REASON);
        await socket.close({ code: 1008, reason: "refused" }).catch(() => undefined);
        return;
      }
      const verdict = await checkUrl(socket.url(), this.guard);
      if (verdict.allowed) {
        socket.connectToServer();
        return;
      }
      this.refuse(socket.url(), verdict.reason);
      await socket.close({ code: 1008, reason: "refused" }).catch(() => undefined);
    });

    context.on("request", (request) => {
      this.onRequest(request);
    });
    context.on("response", (response) => {
      this.onResponse(response);
    });
    context.on("requestfailed", (request) => {
      const draft = this.byRequest.get(request);
      // The error text is the browser's, e.g. net::ERR_ABORTED.
      if (draft) draft.record.failure = clean(request.failure()?.errorText ?? "failed", 80);
    });
    context.on("page", (page) => {
      void this.watch(page);
    });
  }

  private readonly watched = new Map<Page, Promise<void>>();

  /** Start watching a page. Await this before navigating it, or the first requests have no initiator. */
  watch(page: Page): Promise<void> {
    let pending = this.watched.get(page);
    if (!pending) {
      pending = this.onPage(page);
      this.watched.set(page, pending);
    }
    return pending;
  }

  /** Note a request that was not allowed out. Also called by the guard proxy. */
  refuse(url: string, reason: string): void {
    const host = redactUrl(url).host || "(unparseable)";
    const key = `${host}\n${reason}`;
    const entry = this.refused.get(key) ?? { host, reason, count: 0 };
    entry.count++;
    this.refused.set(key, entry);
  }

  private async onPage(page: Page): Promise<void> {
    page.on("websocket", (socket) => {
      this.addRequest(socket.url(), "GET", "websocket", page.mainFrame(), null);
    });
    if (!this.useCdp) return;
    try {
      const session = await this.context.newCDPSession(page);
      this.sessions.push(session);
      session.on("Network.requestWillBeSent", (event: { request: { url: string }; initiator?: CdpInitiator }) => {
        // Held only until the phase is captured. A page that floods requests fills the request cap and stops adding here too.
        if (this.initiatorCount >= MAX_INITIATORS) return;
        this.initiatorCount++;
        const list = this.initiators.get(event.request.url) ?? [];
        list.push(event.initiator ?? {});
        this.initiators.set(event.request.url, list);
      });
      await session.send("Network.enable");
    } catch {
      // No initiator stacks for this page. The frame chain is still recorded.
    }
  }

  private addRequest(url: string, method: string, resourceType: string, frame: Frame | null, request: Request | null): Draft | null {
    if (this.phase === "discard") {
      this.discarded++;
      return null;
    }
    if (url.startsWith("data:") || url.startsWith("blob:") || url.startsWith("about:")) return null;
    if (this.drafts.length >= MAX_REQUESTS) {
      this.truncated = true;
      return null;
    }
    const redacted = redactUrl(url, this.raw);
    const frames: string[] = [];
    try {
      for (let f: Frame | null = frame, depth = 0; f && depth < 6; f = f.parentFrame(), depth++) {
        frames.push(redactUrl(f.url(), this.raw).url);
      }
    } catch {
      // The frame is gone.
    }
    const record: RequestRecord = {
      id: `${this.prefix}-r${++this.seq.r}`,
      phase: this.phase,
      t: Date.now() - this.phaseStart,
      method: clean(method, 12),
      url: redacted.url,
      host: redacted.host,
      resourceType: clean(resourceType, 24),
      status: null,
      queryKeys: redacted.queryKeys,
      postBytes: 0,
      sentCookies: [],
      setCookies: [],
      initiator: { type: "unknown", stack: [], frames },
      classification: { registrableDomain: "", party: "third", tracker: false },
    };
    const draft: Draft = { record, rawUrl: url, work: [] };
    draft.work.push(
      this.classifier.classify(redacted.host, url).then((classification) => {
        record.classification = classification;
      }),
    );
    if (request) {
      try {
        record.postBytes = request.postDataBuffer()?.length ?? 0;
      } catch {
        record.postBytes = 0;
      }
      draft.work.push(
        request
          .allHeaders()
          .then((headers) => {
            // Sorted: the order in the header is the order the cookies were made in, which two scripts racing can swap between runs.
            record.sentCookies = cookieNames(headers.cookie).sort();
          })
          .catch(() => undefined),
      );
      this.byRequest.set(request, draft);
    }
    this.drafts.push(draft);
    return draft;
  }

  private onRequest(request: Request): void {
    let frame: Frame | null;
    try {
      frame = request.frame();
    } catch {
      // A request from a worker has no frame.
      frame = null;
    }
    this.addRequest(request.url(), request.method(), request.resourceType(), frame, request);
  }

  private onResponse(response: Response): void {
    const draft = this.byRequest.get(response.request());
    if (!this.guard.allowPrivate) {
      // The name was checked before the request left. Check where it actually went.
      void response
        .serverAddr()
        .then((addr) => {
          if (!addr || !isPrivateAddress(addr.ipAddress)) return;
          if (addr.ipAddress === this.proxy?.ip && addr.port === this.proxy.port) return;
          if (this.rebound === null) {
            this.rebound = redactUrl(response.url()).host;
            // Cut the network at once, so nothing the page read can be sent anywhere.
            void this.context.setOffline(true).catch(() => undefined);
          }
        })
        .catch(() => undefined);
    }
    if (!draft) return;
    draft.record.status = response.status();
    draft.work.push(
      response
        .headersArray()
        .then((headers) => {
          const names = headers
            .filter((header) => header.name.toLowerCase() === "set-cookie")
            .flatMap((header) => header.value.split("\n"))
            .map((value) => clean(value.split("=")[0] ?? "", 100))
            .filter(Boolean);
          draft.record.setCookies = [...new Set(names)];
        })
        .catch(() => undefined),
    );
  }

  /** The page can call the binding with anything. Take only what has the right shape, and bound all of it. */
  private onPageEvent(frame: Frame, event: unknown): void {
    if (typeof event !== "object" || event === null) return;
    // Who wrote a cookie is worth knowing whenever it happened. Everything else in a discarded stretch is dropped.
    if (this.phase === "discard" && (event as { k?: unknown }).k !== "cookie") return;
    const phase = this.phase === "discard" ? "accept" : this.phase;
    const e = event as Partial<Record<keyof PageEvent | "kind" | "key" | "len" | "name" | "api" | "member" | "n" | "flag", unknown>>;
    const str = (value: unknown, max: number): string => (typeof value === "string" ? clean(value, max) : "");
    const script = typeof e.script === "string" && /^https?:\/\//.test(e.script) ? e.script.slice(0, 2000) : "";
    let origin = "";
    try {
      origin = new URL(frame.url()).origin;
    } catch {
      origin = "";
    }
    if (e.k === "storage" && (e.kind === "localStorage" || e.kind === "sessionStorage" || e.kind === "indexedDB")) {
      if (this.storage.length >= MAX_EVENTS) return;
      const key = str(e.key, 200);
      const scriptUrl = script ? redactUrl(script, this.raw).url : "";
      if (this.storage.some((s) => s.phase === phase && s.kind === e.kind && s.origin === origin && s.key === key && s.script === scriptUrl)) return;
      this.storage.push({
        id: `${this.prefix}-s${++this.seq.s}`,
        phase: phase,
        kind: e.kind,
        origin,
        key,
        valueLength: typeof e.len === "number" && e.len >= 0 ? Math.min(Math.floor(e.len), 10_000_000) : 0,
        script: scriptUrl,
        party: "first",
        tracker: false,
        t: Date.now() - this.phaseStart,
      });
    } else if (e.k === "cookie") {
      // Only a frame on the site itself can write the site's cookies. A same-named cookie written in someone else's iframe is not this one.
      if (registrableDomain(hostOf(origin)) !== this.classifier.site) return;
      const name = str(e.name, 200);
      if (!name || this.cookieWrites.size >= MAX_EVENTS) return;
      const writers = this.cookieWrites.get(name) ?? new Map<string, string>();
      if (script && writers.size < 10) writers.set(redactUrl(script, this.raw).url, hostOf(script));
      this.cookieWrites.set(name, writers);
    } else if (e.k === "fp") {
      if (this.fp.length >= MAX_EVENTS) return;
      // Only names this tool's own script could have sent. A page calling the binding gets nothing else in.
      const api = str(e.api, 24);
      const member = str(e.member, 60);
      if (!FP_APIS.has(api) || !/^[A-Za-z][A-Za-z0-9_.()*]*$/.test(member)) return;
      this.fp.push({
        phase: phase,
        api,
        member,
        n: typeof e.n === "number" && e.n > 0 ? Math.min(Math.floor(e.n), 1_000_000) : 1,
        script,
        flag: e.flag === "after-text" || e.flag === "new-font" ? e.flag : "",
      });
    }
  }

  /** Begin a phase. Events from now on belong to it, with times counted from now. */
  start(phase: Phase | "discard"): void {
    this.phase = phase;
    this.phaseStart = Date.now();
    // Initiators are matched to requests by URL, so ones left over from an earlier stretch would attach to the wrong request.
    this.initiators.clear();
    this.initiatorCount = 0;
  }

  /** What is in localStorage and sessionStorage right now, in every frame that will say. */
  private async storageSnapshot(): Promise<{ kind: "localStorage" | "sessionStorage"; origin: string; key: string; len: number }[]> {
    const found: { kind: "localStorage" | "sessionStorage"; origin: string; key: string; len: number }[] = [];
    // Every frame is asked in turn, and a page decides how many frames it has and whether they answer.
    const deadline = new Deadline(10_000);
    // Two frames in a row that do not answer is a page that is not answering. The rest would say the same, slowly.
    let silent = 0;
    for (const page of this.context.pages().slice(0, 10)) {
      for (const frame of page.frames().slice(0, MAX_FRAMES)) {
        if (deadline.over || silent >= 2) return found;
        let origin: string;
        try {
          origin = new URL(frame.url()).origin;
        } catch {
          continue;
        }
        if (!origin.startsWith("http")) continue;
        const reply = { answered: true };
        const items = await Promise.race([
          frame.evaluate(() => {
            const out: [string, string, number][] = [];
            for (const kind of ["localStorage", "sessionStorage"] as const) {
              try {
                const store = window[kind];
                for (let i = 0; i < store.length && out.length < 400; i++) {
                  const key = store.key(i);
                  if (key !== null) out.push([kind, key.slice(0, 400), (store.getItem(key) ?? "").length]);
                }
              } catch {
                // Storage is denied in this frame.
              }
            }
            return out;
          }),
          new Promise<[string, string, number][]>((resolve) => setTimeout(() => {
            reply.answered = false;
            resolve([]);
          }, deadline.cap(1500))),
        ]).catch(() => [] as [string, string, number][]);
        silent = reply.answered ? 0 : silent + 1;
        for (const [kind, key, len] of items) {
          if (kind === "localStorage" || kind === "sessionStorage") found.push({ kind, origin, key: clean(key, 200), len: Number.isFinite(len) ? len : 0 });
        }
      }
    }
    return found;
  }

  private knownStorage = new Set<string>();

  /** Take what is in storage now as already seen. Called before a phase that must not count what came before it. */
  async baseline(): Promise<void> {
    for (const item of await this.storageSnapshot()) this.knownStorage.add(`${item.kind}\n${item.origin}\n${item.key}`);
  }

  /** Finish the phase: wait for pending lookups, attach initiators, snapshot the cookie jar. */
  async capture(phase: Phase): Promise<PhaseCapture> {
    // Writes made by assignment (localStorage.x = 1) never call setItem. Find them by looking at what is there.
    for (const item of await this.storageSnapshot()) {
      const id = `${item.kind}\n${item.origin}\n${item.key}`;
      if (this.knownStorage.has(id)) continue;
      this.knownStorage.add(id);
      if (this.storage.some((s) => s.kind === item.kind && s.origin === item.origin && s.key === item.key)) continue;
      if (this.storage.length >= MAX_EVENTS) break;
      this.storage.push({
        id: `${this.prefix}-s${++this.seq.s}`,
        phase,
        kind: item.kind,
        origin: item.origin,
        key: item.key,
        valueLength: Math.min(Math.max(0, Math.floor(item.len)), 10_000_000),
        // Found in storage at the end of the phase, not seen being written, so there is no script to name.
        script: "",
        party: "first",
        tracker: false,
        t: Date.now() - this.phaseStart,
      });
    }

    const drafts = this.drafts.filter((draft) => draft.record.phase === phase);
    // Headers of a response that never finishes arriving are not worth the run.
    await within(Promise.allSettled(drafts.flatMap((draft) => draft.work)), 5000, []);
    for (const draft of drafts) {
      const initiator = this.initiators.get(draft.rawUrl)?.shift();
      if (initiator) {
        draft.record.initiator.type = clean(initiator.type ?? "unknown", 20);
        const urls = stackUrls(initiator.stack);
        if (initiator.url && urls.length === 0) urls.push(initiator.url);
        draft.record.initiator.stack = urls.slice(0, 6).map((url) => redactUrl(url, this.raw).url);
      }
    }
    const requests = drafts.map((draft) => draft.record);

    const storage = this.storage.filter((record) => record.phase === phase);
    for (const record of storage) {
      const host = hostOf(record.script) || hostOf(record.origin);
      const c = await this.classifier.classify(host);
      record.party = c.party;
      record.tracker = c.tracker;
    }

    const cookies: CookieRecord[] = [];
    const now = Date.now() / 1000;
    for (const cookie of await within(this.context.cookies(), 5000, [])) {
      const domain = cookie.domain.replace(/^\./, "").toLowerCase();
      const c = await this.classifier.classify(domain);
      const name = clean(cookie.name, 200);
      // A script can only write a cookie for the page it runs in, so its writes count for first-party cookies only.
      const writers = c.party === "third" ? new Map<string, string>() : (this.cookieWrites.get(name) ?? new Map<string, string>());
      let setByTracker = false;
      for (const host of writers.values()) {
        if (host && (await this.classifier.classify(host)).tracker) setByTracker = true;
      }
      const record: CookieRecord = {
        id: `${this.prefix}-c${++this.seq.c}`,
        phase,
        name,
        domain: clean(domain, 200),
        path: clean(cookie.path, 200),
        valueLength: cookie.value.length,
        lifetimeSeconds: cookie.expires > 0 ? Math.max(0, Math.round(cookie.expires - now)) : null,
        httpOnly: cookie.httpOnly,
        secure: cookie.secure,
        sameSite: cookie.sameSite,
        party: c.party,
        tracker: c.tracker,
        setByRequests: this.drafts
          .filter((draft) => draft.record.setCookies.includes(name) && domainMatches(draft.record.host, domain))
          .map((draft) => draft.record.id)
          .slice(0, 5),
        setByScripts: [...writers.keys()],
        setByTracker,
      };
      if (c.owner) record.owner = c.owner;
      if (this.raw) record.value = clean(cookie.value, 4000);
      cookies.push(record);
    }
    cookies.sort((a, b) => a.domain.localeCompare(b.domain) || a.name.localeCompare(b.name));

    const fingerprinting = await this.fingerprints(phase);
    const refused = [...this.refused.values()];
    this.refused.clear();
    return { requests, cookies, storage, fingerprinting, refused };
  }

  /** Group the raw call counts by API family and script, and decide how strong a signal each group is. */
  private async fingerprints(phase: Phase): Promise<FingerprintRecord[]> {
    const groups = new Map<string, { api: string; script: string; calls: Record<string, number>; flags: Record<string, number> }>();
    for (const event of this.fp.filter((e) => e.phase === phase)) {
      const key = `${event.api}\n${event.script}`;
      const group = groups.get(key) ?? { api: event.api, script: event.script, calls: {}, flags: {} };
      group.calls[event.member] = (group.calls[event.member] ?? 0) + event.n;
      if (event.flag) group.flags[`${event.member}:${event.flag}`] = (group.flags[`${event.member}:${event.flag}`] ?? 0) + event.n;
      groups.set(key, group);
    }
    const records: FingerprintRecord[] = [];
    for (const group of groups.values()) {
      const verdict = assess(group.api, group.calls, group.flags);
      if (!verdict) continue;
      const c = await this.classifier.classify(hostOf(group.script) || this.classifier.site);
      records.push({
        id: `${this.prefix}-f${++this.seq.f}`,
        phase,
        api: group.api,
        calls: group.calls,
        script: group.script ? redactUrl(group.script, this.raw).url : "(inline or unknown script)",
        party: c.party,
        tracker: c.tracker,
        signal: verdict.signal,
        reason: verdict.reason,
      });
    }
    return records;
  }

  async detach(): Promise<void> {
    // A page that has taken its main thread does not answer a detach either. Closing the context ends the sessions anyway.
    await within(Promise.allSettled(this.sessions.map((session) => session.detach())), 2000, []);
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function domainMatches(host: string, cookieDomain: string): boolean {
  return host === cookieDomain || host.endsWith(`.${cookieDomain}`);
}

/**
 * The fingerprinting heuristics. The thresholds follow the criteria in
 * Englehardt and Narayanan, "Online Tracking: A 1-million-site Measurement
 * and Analysis" (2016), loosened where this tool sees less than OpenWPM did.
 * Returns null when the calls are not worth reporting.
 */
export function assess(
  api: string,
  calls: Record<string, number>,
  flags: Record<string, number>,
): { signal: "likely" | "possible"; reason: string } | null {
  const n = (member: string): number => calls[member] ?? 0;
  switch (api) {
    case "canvas": {
      const afterText = (flags["toDataURL:after-text"] ?? 0) + (flags["getImageData:after-text"] ?? 0) + (flags["toBlob:after-text"] ?? 0);
      if (afterText > 0) {
        return { signal: "likely", reason: "Drew text on a canvas of at least 16 by 16 pixels and read the pixels back in a lossless format." };
      }
      return { signal: "possible", reason: "Read pixels back from a canvas. No text had been drawn on it, or it was small, or the format was lossy." };
    }
    case "fonts": {
      const distinct = flags["measureText:new-font"] ?? 0;
      if (distinct >= 50) return { signal: "likely", reason: `Measured text in ${distinct} different fonts, which is how installed fonts are enumerated.` };
      if (distinct >= 20) return { signal: "possible", reason: `Measured text in ${distinct} different fonts.` };
      return null;
    }
    case "webgl":
      if (n("getParameter(UNMASKED_*)") > 0) {
        return { signal: "possible", reason: "Read the unmasked graphics vendor or renderer string. Also done for capability checks." };
      }
      return n("readPixels") > 0 ? { signal: "possible", reason: "Read pixels back from a WebGL context." } : null;
    case "audio":
      if (n("OfflineAudioContext.startRendering") > 0 && n("createOscillator") + n("createDynamicsCompressor") > 0) {
        return { signal: "likely", reason: "Rendered an oscillator through an offline audio context, which produces a device-specific signal." };
      }
      return null;
    case "webrtc":
      if (n("createDataChannel") > 0 && n("createOffer") > 0) {
        return { signal: "possible", reason: "Opened a WebRTC data channel and created an offer, which can reveal local network addresses." };
      }
      return null;
    case "navigator": {
      const members = Object.keys(calls).length;
      return members >= 5 ? { signal: "possible", reason: `Read ${members} device properties (${Object.keys(calls).sort().join(", ")}).` } : null;
    }
    case "battery":
      return { signal: "possible", reason: "Asked for battery status." };
    case "media-devices":
      return { signal: "possible", reason: "Listed media devices." };
    default:
      return null;
  }
}
