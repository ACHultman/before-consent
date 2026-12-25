import { describe, expect, it } from "vitest";

import { assess } from "../../src/recorder.js";
import { cookie, phase, report, request, run, verified } from "./synthetic.ts";

describe("totals", () => {
  it("counts parties, trackers and cookies per phase", () => {
    const r = report([
      run(1, {
        before: phase("before", {
          requests: [request("before", "site.example", "first"), request("before", "cdn.example.net", "third"), request("before", "ads.example.org", "tracker"), request("before", "ads.example.org", "tracker"), request("before", "metrics.site.example", "cloaked")],
          cookies: [cookie("before", "sid"), cookie("before", "_ga", { setByTracker: true }), cookie("before", "uid", { domain: "ads.example.org", party: "third", tracker: true })],
        }),
      }),
    ]);
    expect(r.totals.before).toMatchObject({
      requests: 5,
      thirdPartyRequests: 4,
      trackerRequests: 3,
      thirdPartyHosts: ["ads.example.org", "cdn.example.net", "metrics.site.example"],
      trackerHosts: ["ads.example.org", "metrics.site.example"],
      cloakedHosts: ["metrics.site.example"],
      cookies: 3,
      thirdPartyCookies: 1,
      trackerCookies: 2,
    });
  });
});

describe("findings", () => {
  const r = report([
    run(1, {
      before: phase("before", {
        requests: [request("before", "ads.example.org", "tracker", { sentCookies: ["uid"] }), request("before", "cdn.example.net", "third"), request("before", "metrics.site.example", "cloaked")],
        cookies: [cookie("before", "sid"), cookie("before", "_ga", { setByTracker: true, setByScripts: ["https://ads.example.org/a.js"] })],
        storage: [{ id: "s1", phase: "before", kind: "localStorage", origin: "https://site.example", key: "k", valueLength: 4, script: "https://ads.example.org/a.js", party: "third", tracker: true, t: 5 }],
        fingerprinting: [{ id: "f1", phase: "before", api: "canvas", calls: { toDataURL: 1 }, script: "https://ads.example.org/fp.js", party: "third", tracker: true, signal: "likely", reason: "Drew text." }],
      }),
    }),
  ]);
  const before = r.findings.filter((f) => f.phase === "before");

  it("puts the most significant kinds first and gives each an id", () => {
    expect(before.map((f) => f.kind)).toEqual(["cloaked-host", "tracker-host", "fingerprinting", "cookie", "cookie", "storage", "third-party-host"]);
    expect(r.findings.map((f) => f.id)).toEqual(r.findings.map((_, i) => `F${i + 1}`));
  });

  it("keeps what was observed apart from what it may mean", () => {
    const tracker = before.find((f) => f.kind === "tracker-host");
    expect(tracker?.observed).toMatch(/^1 request to ads\.example\.org before any interaction with the page\. Owner per the list: Tracker Inc\./);
    expect(tracker?.observed).toMatch(/1 request carried cookies/);
    expect(tracker?.interpretation).toMatch(/which a request log cannot settle/);
    const plain = before.find((f) => f.kind === "third-party-host");
    expect(plain?.interpretation).toBeUndefined();
  });

  it("links every host finding to request ids", () => {
    for (const f of before.filter((x) => x.kind.endsWith("host"))) expect(f.evidence[0]).toMatch(/^r\d+$/);
  });

  it("shows the CNAME chain for a cloaked host", () => {
    expect(before.find((f) => f.kind === "cloaked-host")?.observed).toContain("metrics.site.example → x.cloak.example");
  });

  it("never states a legal conclusion", () => {
    const text = JSON.stringify(r.findings).toLowerCase();
    for (const word of ["violat", "illegal", "unlawful", "non-complian", "breach", "gdpr", "infring"]) expect(text).not.toContain(word);
  });

  it("words each consent status differently", () => {
    const statuses = ["verified", "contradicted", "unverified", "failed", "not-found", "no-banner"] as const;
    const texts = statuses.map((status) => {
      const rr = report([run(1, { reject: phase("reject", { ran: status !== "not-found" && status !== "no-banner", consent: { ...verified(), status, evidence: [] } }) })]);
      return rr.findings.find((f) => f.phase === "reject" && f.kind === "consent")?.observed ?? "";
    });
    expect(new Set(texts).size).toBe(statuses.length);
    expect(texts[1]).toContain("does NOT match");
    expect(texts[2]).toContain("No consent state could be read back");
  });
});

describe("comparison", () => {
  it("lists what is in both phases and what is only in one", () => {
    const r = report([
      run(1, {
        before: phase("before", { requests: [request("before", "ads.example.org", "tracker"), request("before", "cdn.example.net", "third")], cookies: [cookie("before", "a"), cookie("before", "b")] }),
        reject: phase("reject", { consent: verified(), requests: [request("reject", "ads.example.org", "tracker"), request("reject", "late.example.org", "tracker")], cookies: [cookie("reject", "b"), cookie("reject", "c")] }),
      }),
    ]);
    expect(r.comparison[0]).toMatchObject({
      from: "before",
      to: "reject",
      comparable: true,
      trackerHostsInBoth: ["ads.example.org"],
      trackerHostsOnlyInTo: ["late.example.org"],
      hostsOnlyInFrom: ["cdn.example.net"],
      cookiesInBoth: ["b @ site.example"],
      cookiesOnlyInTo: ["c @ site.example"],
      cookiesOnlyInFrom: ["a @ site.example"],
    });
    expect(r.comparison[0]?.why).toBeUndefined();
  });

  it("warns when the choice was not verified, and refuses when a phase is empty", () => {
    const unverified = report([run(1, { reject: phase("reject", { consent: { ...verified(), status: "unverified" } }) })]);
    expect(unverified.comparison[0]?.why).toMatch(/not verified \(unverified\)/);
    const none = report([run(1, { reject: phase("reject", { ran: false, consent: { ...verified(), status: "no-banner" } }) })]);
    expect(none.comparison[0]).toMatchObject({ comparable: false, why: expect.stringContaining("reject phase has no observations") as string });
  });
});

describe("stability across runs", () => {
  const steady = (n: number) => phase("before", { requests: [request("before", "ads.example.org", "tracker"), ...(n === 2 ? [] : [request("before", "auction.example.org", "tracker")])] });
  const r = report([run(1, { before: steady(1) }), run(2, { before: steady(2) }), run(3, { before: steady(3) })]);

  it("marks a finding seen in every run as stable and one seen in some as not", () => {
    const find = (host: string) => r.findings.find((f) => f.key === `before|tracker-host|${host}`);
    expect(find("ads.example.org")).toMatchObject({ stable: true, seenInRuns: [1, 2, 3] });
    expect(find("auction.example.org")).toMatchObject({ stable: false, seenInRuns: [1, 3] });
    expect(r.stability).toMatchObject({ runs: 3 });
    expect(r.stability.unstableFindings).toBe(1);
    expect(r.stability.perRun.map((p) => p.totals.before.trackerHosts.length)).toEqual([2, 1, 2]);
  });

  it("does not count a run that never reached a phase against that phase's findings", () => {
    const rr = report([
      run(1, { reject: phase("reject", { consent: verified(), requests: [request("reject", "ads.example.org", "tracker")] }) }),
      run(2, { reject: phase("reject", { ran: false, consent: { ...verified(), status: "not-found" } }) }),
    ]);
    expect(rr.findings.find((f) => f.key === "reject|tracker-host|ads.example.org")?.stable).toBe(true);
    expect(rr.findings.find((f) => f.key === "reject|consent|verified")?.stable).toBe(false);
  });
});

describe("the fingerprinting heuristics", () => {
  it("calls reading back a canvas with text on it likely", () => {
    expect(assess("canvas", { toDataURL: 1 }, { "toDataURL:after-text": 1 })?.signal).toBe("likely");
    expect(assess("canvas", { toDataURL: 3 }, {})?.signal).toBe("possible");
  });
  it("needs many fonts before it says anything about fonts", () => {
    expect(assess("fonts", { measureText: 500 }, { "measureText:new-font": 3 })).toBeNull();
    expect(assess("fonts", { measureText: 500 }, { "measureText:new-font": 25 })?.signal).toBe("possible");
    expect(assess("fonts", { measureText: 500 }, { "measureText:new-font": 60 })?.signal).toBe("likely");
  });
  it("needs both halves of the audio and WebRTC patterns", () => {
    expect(assess("audio", { createOscillator: 1 }, {})).toBeNull();
    expect(assess("audio", { createOscillator: 1, "OfflineAudioContext.startRendering": 1 }, {})?.signal).toBe("likely");
    expect(assess("webrtc", { createOffer: 1 }, {})).toBeNull();
    expect(assess("webrtc", { createOffer: 1, createDataChannel: 1 }, {})?.signal).toBe("possible");
  });
  it("ignores a script that reads one or two device properties", () => {
    expect(assess("navigator", { hardwareConcurrency: 4, plugins: 1 }, {})).toBeNull();
    expect(assess("navigator", { hardwareConcurrency: 1, plugins: 1, deviceMemory: 1, maxTouchPoints: 1, "screen.colorDepth": 1 }, {})?.signal).toBe("possible");
    expect(assess("webgl", { "getParameter(UNMASKED_*)": 2 }, {})?.signal).toBe("possible");
    expect(assess("nonsense", { x: 1 }, {})).toBeNull();
  });
});
