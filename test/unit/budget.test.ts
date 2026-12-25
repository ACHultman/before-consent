import { describe, expect, it } from "vitest";

import { checkBudget, parseBudget } from "../../src/budget.js";
import { budgetText, githubSummary, summarise } from "../../src/text.js";
import { cookie, phase, report, request, run, verified } from "./synthetic.ts";

const dirty = report([
  run(1, {
    before: phase("before", {
      requests: [request("before", "site.example", "first"), request("before", "cdn.example.net", "third"), request("before", "ads.example.org", "tracker"), request("before", "metrics.site.example", "cloaked")],
      cookies: [cookie("before", "sid"), cookie("before", "_ga", { setByTracker: true })],
    }),
    reject: phase("reject", { consent: verified(), requests: [request("reject", "ads.example.org", "tracker")] }),
  }),
]);
const clean = report([run(1, { before: phase("before", { requests: [request("before", "site.example", "first")], cookies: [cookie("before", "sid")] }) })]);

describe("reading a budget file", () => {
  it("accepts the documented shape", () => {
    expect(parseBudget('{"before":{"maxThirdPartyRequests":0,"allowHosts":["*.example.net"]},"requireRejectVerified":true}')).toEqual({
      before: { maxThirdPartyRequests: 0, allowHosts: ["*.example.net"] },
      requireRejectVerified: true,
    });
  });

  it.each([
    ["not json", /not valid JSON/],
    ['{"before":{"maxTrackerRequest":0}}', /before: Unrecognized key/],
    ['{"before":{"maxCookies":-1}}', /before\.maxCookies/],
    ['{"after":{}}', /Unrecognized key/],
    ["[]", /not valid/],
  ])("refuses %s", (text, message) => {
    expect(() => parseBudget(text)).toThrow(message);
  });
});

describe("checking a report against a budget", () => {
  it("passes a clean page against a zero budget", () => {
    expect(checkBudget(clean, { before: { maxThirdPartyRequests: 0, maxTrackerRequests: 0, maxCookies: 1 }, afterReject: { maxTrackerRequests: 0 }, requireRejectVerified: true })).toEqual({
      verdict: "pass",
      violations: [],
      notes: [],
    });
  });

  it("lists every limit a dirty page is over, with what put it over", () => {
    const result = checkBudget(dirty, { before: { maxThirdPartyRequests: 0, maxTrackerHosts: 0, maxCloakedHosts: 0, maxCookies: 1, maxTrackerCookies: 0 }, afterReject: { maxTrackerRequests: 0 } });
    expect(result.verdict).toBe("fail");
    expect(result.violations.map((v) => `${v.phase}:${v.rule}:${v.actual}`)).toEqual([
      "before:maxThirdPartyRequests:3",
      "before:maxTrackerHosts:2",
      "before:maxCloakedHosts:1",
      "before:maxCookies:2",
      "before:maxTrackerCookies:1",
      "reject:maxTrackerRequests:1",
    ]);
    expect(result.violations[0]).toMatchObject({ items: ["ads.example.org", "cdn.example.net", "metrics.site.example"], limit: 0 });
    expect(result.violations[0]?.evidence[0]).toMatch(/^r\d+$/);
  });

  it("leaves allowed hosts and cookies out of the count", () => {
    const result = checkBudget(dirty, { before: { maxThirdPartyRequests: 0, maxCookies: 0, allowHosts: ["*.example.net", "ads.example.org", "metrics.site.example"], allowCookies: ["sid", "_ga"] } });
    expect(result.verdict).toBe("pass");
    expect(checkBudget(dirty, { before: { maxThirdPartyHosts: 0, allowHosts: ["example.net"] } }).violations[0]?.items).toContain("cdn.example.net");
  });

  it("is inconclusive, not passing, when it needs a verified rejection and has none", () => {
    for (const status of ["unverified", "not-found", "no-banner", "failed"] as const) {
      const r = report([run(1, { reject: phase("reject", { ran: status === "unverified", consent: { ...verified(), status } }) })]);
      const result = checkBudget(r, { afterReject: { maxTrackerRequests: 0 }, requireRejectVerified: true });
      expect(result.verdict).toBe("inconclusive");
      expect(result.notes.join(" ")).toContain(status);
    }
  });

  it("fails when the rejection was contradicted", () => {
    const r = report([run(1, { reject: phase("reject", { consent: { ...verified(), status: "contradicted" } }) })]);
    expect(checkBudget(r, { requireRejectVerified: true })).toMatchObject({ verdict: "fail", violations: [{ rule: "requireRejectVerified" }] });
  });

  it("says so when the afterReject limits could not be checked", () => {
    const r = report([run(1, { reject: phase("reject", { ran: false, consent: { ...verified(), status: "no-banner" } }) })]);
    const result = checkBudget(r, { afterReject: { maxTrackerRequests: 0 } });
    expect(result.verdict).toBe("pass");
    expect(result.notes[0]).toMatch(/afterReject limits were not checked/);
  });

  it("is inconclusive when the page was blocked", () => {
    const r = report([run(1, { before: phase("before", { ran: false, blocked: { reason: "HTTP 403.", status: 403 } }) })]);
    expect(checkBudget(r, { before: { maxTrackerRequests: 0 } }).verdict).toBe("inconclusive");
  });

  it("fails if any run is over, even when another is not", () => {
    const r = report([run(1, {}), run(2, { before: phase("before", { requests: [request("before", "ads.example.org", "tracker")] }) })]);
    const result = checkBudget(r, { before: { maxTrackerRequests: 0 } });
    expect(result).toMatchObject({ verdict: "fail", violations: [{ run: 2 }] });
  });
});

describe("text output", () => {
  it("summarises a report in plain lines", () => {
    const text = summarise(dirty);
    expect(text).toContain("Before any interaction");
    expect(text).toContain("tracker hosts (2): ads.example.org, metrics.site.example");
    expect(text).toContain("cloaked first-party hosts: metrics.site.example");
    expect(text).toContain("choice: verified (onetrust, main document)");
    expect(text).toContain("tracker hosts contacted in both: ads.example.org");
    expect(text).toMatch(/not legal conclusions/);
  });

  it("prints budget violations one per line", () => {
    const text = budgetText(checkBudget(dirty, { before: { maxTrackerHosts: 0 } }));
    expect(text).toMatch(/^Budget: fail\n {2}run 1, before: maxTrackerHosts is 0, saw 2 \(ads\.example\.org, metrics\.site\.example\) \[r\d+, r\d+\]$/);
  });

  it("writes a job summary that cannot be broken by a hostile hostname", () => {
    const nasty = report([run(1, { before: phase("before", { requests: [request("before", "evil`|\n# pwned.example", "tracker")] }) })]);
    const md = githubSummary(nasty, checkBudget(nasty, { before: { maxTrackerHosts: 0 } }));
    expect(md).toContain("**Budget: fail**");
    expect(md).not.toMatch(/\n# pwned/);
    expect(md).toContain("`evil   # pwned.example`");
  });
});
