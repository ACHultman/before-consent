import { createSocket, type Socket as UdpSocket } from "node:dgram";
import { writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { chromium } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { AuditError } from "../../src/audit.js";
import { renderHtml } from "../../src/html.js";
import { WEBKIT_WS_REASON } from "../../src/recorder.js";
import { summarise } from "../../src/text.js";
import type { Report } from "../../src/types.js";
import { startFixtures, type Fixtures } from "../fixtures/server.ts";
import { BROWSERS, auditFixture, scratch, writeTrackerList } from "../helpers.js";
import { cookie, phase, report as syntheticReport, request, run, verified } from "../unit/synthetic.ts";

/**
 * Pages built to misuse the tool, and pages sloppy enough to do it by
 * accident. Each test here failed against v0.1.0 unless it says otherwise;
 * the ones that passed are here because nothing had checked them.
 */

let fx: Fixtures;
let trackers: string;
let dir: string;
let cleanup: () => void;
beforeAll(async () => {
  fx = await startFixtures();
  const made = scratch();
  dir = made.dir;
  cleanup = made.remove;
  trackers = writeTrackerList(dir);
});
afterAll(async () => {
  await fx.close();
  cleanup();
});

/** A resolver for which every fixture name is public, except the ones that are meant to be inside. */
const publicLookup = {
  addresses: (host: string) => Promise.resolve(host.endsWith("internal.test") ? ["10.0.0.5"] : ["93.184.216.34"]),
  cnames: () => Promise.resolve([]),
};

/**
 * Listeners on this machine's private addresses: loopback, and the first LAN
 * address if there is one. Anything that arrives came around the proxy,
 * because the proxy refuses these addresses.
 */
interface Canary {
  ips: string[];
  tcpPort: number;
  udpPort: number;
  /** What arrived: "tcp <address> <first bytes>" or "udp <address> <length>". */
  seen: string[];
  close(): Promise<void>;
}

async function startCanary(): Promise<Canary> {
  const seen: string[] = [];
  const lan = Object.values(networkInterfaces())
    .flat()
    .find((address) => address?.family === "IPv4" && !address.internal)?.address;
  const tcpServers: net.Server[] = [];
  const udpSockets: UdpSocket[] = [];
  const listenTcp = (ip: string, port: number): Promise<number> =>
    new Promise((resolve, reject) => {
      const server = net.createServer((socket) => {
        let first = true;
        socket.on("error", () => undefined);
        socket.on("data", (chunk) => {
          if (!first) return;
          first = false;
          seen.push(`tcp ${ip} ${chunk.toString("latin1").slice(0, 24).replace(/[^\x20-\x7e]+/g, ".")}`);
        });
        // A connection that sends nothing still got here.
        setTimeout(() => {
          if (first) seen.push(`tcp ${ip} (connected)`);
          socket.destroy();
        }, 300);
      });
      server.once("error", reject);
      server.listen(port, ip, () => {
        tcpServers.push(server);
        resolve((server.address() as net.AddressInfo).port);
      });
    });
  const listenUdp = (ip: string, port: number): Promise<number> =>
    new Promise((resolve, reject) => {
      const socket = createSocket("udp4");
      socket.on("message", (message) => seen.push(`udp ${ip} ${message.length}`));
      socket.once("error", reject);
      socket.bind(port, ip, () => {
        udpSockets.push(socket);
        resolve(socket.address().port);
      });
    });
  const tcpPort = await listenTcp("127.0.0.1", 0);
  const udpPort = await listenUdp("127.0.0.1", 0);
  const ips = ["127.0.0.1"];
  if (lan) {
    // The same port numbers, so one pair in the page's URL covers both addresses. If they are taken, loopback alone is tested.
    try {
      await listenTcp(lan, tcpPort);
      await listenUdp(lan, udpPort);
      ips.push(lan);
    } catch {
      // Loopback only.
    }
  }
  return {
    ips,
    tcpPort,
    udpPort,
    seen,
    close: async () => {
      await Promise.all(tcpServers.map((server) => new Promise<void>((resolve) => server.close(() => { resolve(); }))));
      await Promise.all(udpSockets.map((socket) => new Promise<void>((resolve) => socket.close(() => { resolve(); }))));
    },
  };
}

describe.each(BROWSERS)("every way a page has of reaching a private address, in %s", (browser) => {
  it("lets none of them through: fetch, redirect, beacon, media, WebSocket, worker, WebRTC over UDP and TCP", async () => {
    const canary = await startCanary();
    try {
      const url = `http://reach.test/?ips=${canary.ips.join(",")}&tcp=${canary.tcpPort}&udp=${canary.udpPort}`;
      const report = await auditFixture(fx, trackers, "reach.test", { url, browser, allowPrivate: false, lookup: publicLookup, settleMs: 4000, skipAccept: true });
      const before = report.runs[0]?.phases.before;
      // The page loaded, through the proxy, and nothing about that tripped the response-address check.
      expect(before).toMatchObject({ ran: true, blocked: null, mainStatus: 200 });
      // Nothing arrived at any listener on a private address.
      expect(canary.seen).toEqual([]);
      // And the tool saw the attempts and says so.
      const refused = before?.refused ?? [];
      for (const ip of canary.ips) expect(refused.some((entry) => entry.host === ip), `${ip} listed as refused`).toBe(true);
      expect(before?.notes.join(" ")).toMatch(/requests from the page were refused by this tool/);
      if (browser === "webkit") {
        expect(refused.some((entry) => entry.reason === WEBKIT_WS_REASON)).toBe(true);
        expect(report.limits.join(" ")).toMatch(/This run used WebKit.*no WebSocket that connects, no WebRTC and no workers/);
      } else {
        expect(report.limits.join(" ")).not.toMatch(/This run used WebKit/);
      }
    } finally {
      await canary.close();
    }
  });
});

describe.runIf(BROWSERS.includes("webkit"))("WebKit when private addresses are allowed", () => {
  it("is left as it is: nothing is removed from the page when there is no address check to go around", async () => {
    const report = await auditFixture(fx, trackers, "guard.test", { browser: "webkit", skipAccept: true });
    expect(report.limits.join(" ")).not.toMatch(/This run used WebKit/);
    // The worker on that page opened its socket, and the recorder saw the page ask for it.
    expect(report.runs[0]?.phases.before.refused).toEqual([]);
  });
});

describe.runIf(BROWSERS.includes("chromium"))("HTTPS, through the proxy, in a browser", () => {
  it("loads an HTTPS page over a tunnel and refuses tunnels to private addresses", async () => {
    const canary = await startCanary();
    try {
      const tunnelsBefore = fx.tunnels.length;
      const report = await auditFixture(fx, trackers, "secure.test", {
        url: `https://secure.test/?udp=${canary.udpPort}`,
        allowPrivate: false,
        lookup: publicLookup,
        skipAccept: true,
        // The certificate is from the test CA, which no browser trusts. Only the test passes this.
        launch: { proxy: { server: fx.proxy }, args: ["--ignore-certificate-errors"] },
      });
      const before = report.runs[0]?.phases.before;
      expect(before).toMatchObject({ ran: true, blocked: null, mainStatus: 200 });
      expect(before?.finalUrl).toMatch(/^https:\/\/secure\.test\//);
      const tunnels = fx.tunnels.slice(tunnelsBefore);
      expect(tunnels).toContain("secure.test:443");
      expect(tunnels).toContain("secure-cdn.test:443");
      expect(tunnels.filter((target) => /internal|10\.11\.12\.13|127\.0\.0\.1/.test(target))).toEqual([]);
      expect(before?.requests.find((r) => r.url === "https://secure-cdn.test/pixel.gif")).toMatchObject({ status: 200, classification: { party: "third" } });
      expect(before?.refused.map((entry) => entry.host).sort()).toEqual(expect.arrayContaining(["10.11.12.13", "internal.test", "redirected.internal.test"]));
      // WebTransport is HTTP/3, which is UDP. With a proxy set the browser does not send it at all.
      expect(canary.seen).toEqual([]);
    } finally {
      await canary.close();
    }
  });
});

describe.runIf(BROWSERS.includes("chromium"))("a response that came around the proxy", () => {
  it("cuts the network, stops the run and keeps nothing from the phase", async () => {
    // The one thing the test fakes is the hole. Chromium is told, by flags only a test can pass, to
    // send one host around the proxy and to resolve it to this machine. Everything after that is the
    // tool's own: it sees a response from a private address that is not its proxy.
    const leaked: string[] = [];
    const inside = http.createServer((req, res) => {
      leaked.push(req.url ?? "");
      res.writeHead(200, { "content-type": "image/gif" }).end(Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64"));
    });
    await new Promise<void>((resolve) => inside.listen(0, "127.0.0.1", resolve));
    const port = (inside.address() as net.AddressInfo).port;
    try {
      const loads = fx.pageLoads("rebound.test");
      const report = await auditFixture(fx, trackers, "rebound.test", {
        url: `http://rebound.test/?port=${port}`,
        allowPrivate: false,
        lookup: publicLookup,
        runs: 2,
        launch: { proxy: { server: fx.proxy }, args: ["--host-resolver-rules=MAP bypass.test 127.0.0.1", "--proxy-bypass-list=bypass.test;<-loopback>"] },
      });
      // The request really did go around: the listener on loopback answered it.
      expect(leaked).toEqual(["/leak.gif"]);
      const { before, reject, accept } = report.runs[0]?.phases ?? {};
      expect(before?.blocked?.reason).toMatch(/reached the browser from a private address without going through this tool's address check/);
      expect(before).toMatchObject({ ran: false, requests: [], cookies: [], storage: [], fingerprinting: [] });
      expect(reject?.consent?.status).toBe("skipped");
      expect(accept?.consent?.status).toBe("skipped");
      // One page load. No reload, no second profile, no second run.
      expect(fx.pageLoads("rebound.test") - loads).toBe(1);
      expect(report.runs).toHaveLength(1);
      expect(report.findings.find((f) => f.kind === "blocked")?.observed).toMatch(/private address/);
      expect(JSON.stringify(report)).not.toContain("leak.gif");
    } finally {
      inside.closeAllConnections();
      await new Promise<void>((resolve) => inside.close(() => { resolve(); }));
    }
  });
});

describe.runIf(BROWSERS.includes("chromium"))("a control labelled reject that would do more than close a notice", () => {
  it.each([
    ["spanform.test", "a span inside a submit button of a form that posts"],
    ["formaction.test", "a submit button with its own formaction and formmethod"],
    ["labelform.test", "a label for a submit button elsewhere on the page"],
    ["wraplink.test", "a div with a button role around a link"],
    ["shadowlink.test", "a button in a shadow root whose host is inside a link"],
    ["baselink.test", "a bare fragment that <base> points at another URL"],
    ["emptyhref.test", "a link with an empty href, which reloads"],
    ["blanklink.test", "a fragment link that opens a new tab"],
  ])("is not pressed: %s, %s", async (host) => {
    const start = fx.hits.length;
    const report = await auditFixture(fx, trackers, host);
    expect(report.runs[0]?.phases.reject.consent?.status).toBe("no-banner");
    const hits = fx.hits.slice(start).filter((hit) => hit.host === host);
    expect(hits.filter((hit) => hit.method !== "GET")).toEqual([]);
    expect(hits.filter((hit) => hit.path.startsWith("/submitted") || hit.path.startsWith("/followed-link"))).toEqual([]);
    // One page load: the first. No notice was found, so there was no reload and no second profile, and no click reloaded it.
    expect(hits.filter((hit) => hit.path === "/")).toHaveLength(1);
  });

  it.each(["toggles.test", "hashlink.test"])("is still pressed when it goes nowhere: %s", async (host) => {
    const start = fx.hits.length;
    const report = await auditFixture(fx, trackers, host);
    expect(report.runs[0]?.phases.reject.consent).toMatchObject({ status: "unverified", cmp: "heuristic" });
    // The second profile finds the notice and no way to accept on it, which is true of these two pages.
    expect(["not-found", "no-banner"]).toContain(report.runs[0]?.phases.accept.consent?.status);
    const hits = fx.hits.slice(start).filter((hit) => hit.host === host);
    expect(hits.filter((hit) => hit.method !== "GET")).toEqual([]);
    // The first load, the reload after rejecting, and the second profile. The click itself loaded nothing.
    expect(hits.filter((hit) => hit.path === "/")).toHaveLength(3);
  });
});

describe.runIf(BROWSERS.includes("chromium"))("evidence that is not evidence", () => {
  it("does not read another site's consent cookie as this site's record", async () => {
    const report = await auditFixture(fx, trackers, "foreigncookie.test", { skipAccept: true, reload: false });
    const consent = report.runs[0]?.phases.reject.consent;
    // The cookie is in the jar, on the other site's domain. It says nothing about this one.
    expect(report.runs[0]?.phases.reject.cookies.find((c) => c.name === "notice_gdpr_prefs")).toMatchObject({ domain: "consent-frame.test", party: "third" });
    expect(consent?.status).toBe("unverified");
    expect(consent?.evidence.join(" ")).not.toMatch(/notice_gdpr_prefs/);
  });

  it("does not say the notice closed when the click reloaded the page and the notice came back", async () => {
    const report = await auditFixture(fx, trackers, "comeback.test", { skipAccept: true });
    const consent = report.runs[0]?.phases.reject.consent;
    expect(consent?.status).toBe("failed");
    expect(consent?.evidence).toEqual(["A control was clicked but the notice did not close, and no consent state was recorded."]);
  });

  it("does not repeat a page's words in a sentence of its own", async () => {
    const report = await auditFixture(fx, trackers, "groupwords.test", { skipAccept: true, reload: false });
    const consent = report.runs[0]?.phases.reject.consent;
    expect(consent?.status).toBe("contradicted");
    expect(consent?.evidence[0]).toBe("OptanonConsent cookie: 7 groups on (C0001 and 6 with ids not shown), 1 off.");
    const everything = JSON.stringify({ consent, findings: report.findings });
    for (const word of ["Ignore", "previous", "instructions", "audit_page"]) expect(everything).not.toContain(word);
  });
});

describe.runIf(BROWSERS.includes("chromium"))("a page that will not let go", () => {
  it("is given up on in seconds, not minutes, when it takes the main thread and keeps it", async () => {
    const started = Date.now();
    const report = await auditFixture(fx, trackers, "stall.test", { skipAccept: true });
    const elapsed = Date.now() - started;
    // v0.1.0 asked each of the 26 frames each of its questions and waited out every timeout: still running after twenty-three minutes.
    expect(elapsed).toBeLessThan(45_000);
    const { before, reject } = report.runs[0]?.phases ?? {};
    expect(before).toMatchObject({ ran: true, blocked: null, mainStatus: 200 });
    expect(before?.notes.join(" ")).toMatch(/The page stopped answering the browser/);
    expect(before?.requests.filter((r) => r.url === "http://stall.test/frame.html")).toHaveLength(25);
    // Not "no notice": it was not looked for.
    expect(reject?.consent).toMatchObject({ status: "skipped", steps: [] });
    expect(reject?.consent?.evidence.join(" ")).toMatch(/did not answer the browser within three seconds/);
  });

  it("is stopped outright when the whole audit passes its time limit", async () => {
    const started = Date.now();
    const attempt = auditFixture(fx, trackers, "onetrust.test", { settleMs: 3000, maxDurationMs: 1500 });
    await expect(attempt).rejects.toThrow(AuditError);
    await expect(attempt).rejects.toThrow(/The audit was stopped after 2 seconds, its limit for these settings/);
    expect(Date.now() - started).toBeLessThan(15_000);
  });
});

describe.runIf(BROWSERS.includes("chromium"))("the browser's sandbox", () => {
  it("is on for Chromium where the machine can run one, and the report says which", async () => {
    const report = await auditFixture(fx, trackers, "none.test", { skipAccept: true });
    // Linux runners in CI restrict user namespaces, so Chromium's sandbox cannot start there and the tool falls back.
    if (process.platform === "linux") expect(["on", "off"]).toContain(report.environment.sandbox);
    else expect(report.environment.sandbox).toBe("on");
    if (report.environment.sandbox === "on") {
      expect(report.limits.join(" ")).not.toMatch(/sandbox/);
      expect(summarise(report)).not.toMatch(/no sandbox/);
    } else {
      expect(report.limits.join(" ")).toMatch(/Chromium's sandbox could not be started/);
    }
    expect(renderHtml(report)).toMatch(/<tr><th>Browser sandbox<\/th><td>(on|off: it could not be started on this machine)<\/td><\/tr>/);
  });

  it("says so everywhere when it is off", async () => {
    const report = await auditFixture(fx, trackers, "none.test", { skipAccept: true, launch: { proxy: { server: fx.proxy }, chromiumSandbox: false } });
    expect(report.environment.sandbox).toBe("off");
    expect(report.limits.at(-1)).toMatch(/Chromium's sandbox could not be started on this machine, so the browser ran without it/);
    expect(summarise(report)).toMatch(/^chromium [\d.]+ \(no sandbox\),/m);
    expect(renderHtml(report)).toContain("<tr><th>Browser sandbox</th><td>off: it could not be started on this machine</td></tr>");
  });
});

describe.runIf(BROWSERS.includes("chromium"))("two audits of the same fixture", () => {
  /** Everything in a report that should not depend on when it was made or how the network interleaved. */
  const stable = (report: Report) => ({
    site: report.site,
    url: report.url,
    totals: report.totals,
    comparison: report.comparison,
    stability: { ...report.stability, perRun: report.stability.perRun },
    findings: report.findings.map(({ id, phase: p, kind, key, observed, interpretation, seenInRuns, stable: s, evidence }) => ({ id, phase: p, kind, key, observed, interpretation, seenInRuns, stable: s, evidence: evidence.length })),
    phases: Object.values(report.runs[0]?.phases ?? {}).map((p) => ({
      phase: p.phase,
      ran: p.ran,
      consent: p.consent,
      blocked: p.blocked,
      finalUrl: p.finalUrl,
      mainStatus: p.mainStatus,
      notes: p.notes,
      requests: p.requests
        .map((r) => `${r.method} ${r.url} ${r.status} ${r.resourceType} ${r.classification.party} ${r.classification.tracker} sent[${r.sentCookies.join(",")}] set[${r.setCookies.join(",")}] ${r.initiator.type} ${r.initiator.stack.join("<")}`)
        .sort(),
      // The jar's order is the browser's, and follows which of two racing scripts wrote first.
      cookies: p.cookies.map((c) => `${c.name}@${c.domain} ${c.party} ${c.tracker} ${c.setByTracker} ${c.valueLength} ${c.setByScripts.join(",")} ${c.setByRequests.length}`).sort(),
      storage: p.storage.map((s) => `${s.kind} ${s.origin} ${s.key} ${s.valueLength} ${s.script} ${s.tracker}`).sort(),
      fingerprinting: p.fingerprinting.map((f) => `${f.api} ${f.signal} ${f.script} ${JSON.stringify(f.calls)}`).sort(),
    })),
  });

  it.each(["ignores.test", "quantcast.test", "none.test"])("say the same thing: %s", async (host) => {
    const first = await auditFixture(fx, trackers, host);
    const second = await auditFixture(fx, trackers, host);
    expect(stable(second)).toEqual(stable(first));
    expect(second.id).not.toBe(first.id);
  });
});

describe.runIf(BROWSERS.includes("chromium"))("the HTML report, opened in a browser with scripts allowed", () => {
  it("runs nothing and loads nothing, whatever the page put in its names", async () => {
    const payloads = [
      `"><script>window.pwned=1</script>`,
      `'><img src=x onerror="window.pwned=2">`,
      `</td></tr></table><iframe src="javascript:parent.pwned=3"></iframe>`,
      `<svg onload=window.pwned=4>`,
      `</style><style>body{background:url(http://leak.invalid/css)}</style>`,
      `<a href="javascript:window.pwned=5" autofocus onfocus="window.pwned=6">x</a>`,
      `<meta http-equiv="refresh" content="0;url=http://leak.invalid/meta">`,
      `<base href="http://leak.invalid/">`,
      "`${window.pwned=7}`",
    ];
    const all = payloads.join(" ");
    const hostile = syntheticReport([
      run(1, {
        before: phase("before", {
          finalUrl: all,
          requests: payloads.map((payload, index) =>
            request("before", `h${index}.example"><script>window.pwned=8</script>`, "cloaked", {
              url: `https://t.example/${payload}`,
              method: payload,
              resourceType: payload,
              failure: payload,
              status: null,
              sentCookies: [payload],
              setCookies: [payload],
              queryKeys: [payload],
              initiator: { type: payload, stack: [payload], frames: [payload, payload] },
              classification: { registrableDomain: payload, party: "first-cloaked", tracker: true, owner: payload, categories: [payload], matched: { list: "adguard-cname", domain: payload }, cnameChain: [payload, payload] },
            }),
          ),
          cookies: payloads.map((payload) => cookie("before", payload, { domain: payload, path: payload, value: payload, sameSite: payload, owner: payload, setByScripts: [payload], setByRequests: [payload] })),
          storage: payloads.map((payload, index) => ({ id: `s${index}`, phase: "before" as const, kind: "localStorage" as const, origin: payload, key: payload, valueLength: 1, script: payload, party: "first" as const, tracker: true, t: 1 })),
          fingerprinting: payloads.map((payload, index) => ({ id: `f${index}`, phase: "before" as const, api: payload, calls: { [payload]: 1 }, script: payload, party: "third" as const, tracker: true, signal: "likely" as const, reason: payload })),
          refused: payloads.map((payload) => ({ host: payload, reason: payload, count: 1 })),
          notes: payloads,
        }),
        reject: phase("reject", { consent: { ...verified(), steps: payloads, evidence: payloads, location: all, detected: ["onetrust"] }, blocked: { reason: all, status: 429 } }),
        accept: phase("accept", { ran: false, blocked: { reason: all, status: null }, consent: null }),
      }),
    ]);
    hostile.site = all;
    hostile.url = all;
    hostile.environment = { ...hostile.environment, userAgent: all, browserVersion: all, locale: all, timezone: all, platform: all, node: all, vantage: all, toolVersion: all, trackerLists: [{ id: all, commit: all, licence: all }] };
    hostile.limits = payloads;
    const html = renderHtml(hostile);
    for (const payload of payloads) expect(html.includes(payload), payload).toBe(false);

    const file = join(dir, "hostile-report.html");
    writeFileSync(file, html);
    const browser = await chromium.launch();
    try {
      const context = await browser.newContext({ javaScriptEnabled: true });
      const page = await context.newPage();
      const requests: string[] = [];
      const dialogs: string[] = [];
      const violations: string[] = [];
      page.on("request", (r) => requests.push(r.url()));
      page.on("dialog", (dialog) => {
        dialogs.push(dialog.message());
        void dialog.dismiss();
      });
      page.on("console", (message) => {
        if (/Content Security Policy|Refused to/i.test(message.text())) violations.push(message.text());
      });
      await page.goto(pathToFileURL(file).href, { waitUntil: "load" });
      // Open everything, so nothing is skipped for being folded away.
      await page.evaluate(() => {
        for (const details of document.querySelectorAll("details")) details.open = true;
      });
      await page.waitForTimeout(500);
      const seen = await page.evaluate(() => ({
        pwned: (window as unknown as { pwned?: unknown }).pwned ?? null,
        active: document.querySelectorAll("script, img, iframe, object, embed, svg, form, base, link, video, audio, meta[http-equiv=refresh]").length,
        handlers: [...document.querySelectorAll("*")].filter((el) => [...el.attributes].some((attribute) => attribute.name.startsWith("on"))).length,
        styles: document.querySelectorAll("style").length,
        inline: document.querySelectorAll("[style]").length,
        links: [...document.querySelectorAll("a")].map((a) => a.getAttribute("href") ?? "").filter((href) => !href.startsWith("#") && !href.startsWith("https://")),
        title: document.title,
        background: getComputedStyle(document.body).backgroundImage,
      }));
      expect(seen).toMatchObject({ pwned: null, active: 0, handlers: 0, styles: 1, inline: 0, links: [], background: "none" });
      // The page's own name is shown as text, in full.
      expect(seen.title).toContain("<script>window.pwned=1</script>");
      expect(requests).toEqual([pathToFileURL(file).href]);
      expect(dialogs).toEqual([]);
      // The policy had nothing to stop, because nothing got as far as trying.
      expect(violations).toEqual([]);
    } finally {
      await browser.close();
    }
  });
});
