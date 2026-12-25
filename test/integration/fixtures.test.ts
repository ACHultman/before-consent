import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SITES, type Site, type Tag } from "../fixtures/pages.ts";
import { startFixtures, type Fixtures } from "../fixtures/server.ts";
import { checkBudget } from "../../src/budget.js";
import { BROWSERS, auditFixture, scratch, shape, writeTrackerList } from "../helpers.js";
import type { BrowserName, ChoiceStatus, CmpId, Report } from "../../src/types.js";

/**
 * Every fixture site, audited for real in a browser, with the exact findings
 * each should produce. The expectations are worked out from the site's
 * configuration (which tags it fires when), not copied from a run.
 */

let fx: Fixtures;
let trackers: string;
let cleanup: () => void;
beforeAll(async () => {
  fx = await startFixtures();
  const { dir, remove } = scratch();
  cleanup = remove;
  trackers = writeTrackerList(dir);
});
afterAll(async () => {
  await fx.close();
  cleanup();
});

const TAG_HOSTS: Record<Tag, (site: string) => string[]> = {
  analytics: () => ["analytics-co.test"],
  ads: () => ["sync.tracker-ads.test", "tracker-ads.test"],
  social: () => ["pixel-social.test"],
  fingerprint: () => ["analytics-co.test"],
  cloak: (site) => [`metrics.${site}`],
};
const TAG_COOKIES: Record<Tag, string[]> = { analytics: ["_fa"], ads: ["_ads_uid"], social: ["_soc"], fingerprint: [], cloak: ["_cm"] };
const TAG_STORAGE: Record<Tag, string[]> = { analytics: ["localStorage:_fa_ls"], ads: [], social: ["sessionStorage:_soc_sess"], fingerprint: [], cloak: [] };
const CHOICE_COOKIES: Partial<Record<Site["cmp"], string[]>> = {
  onetrust: ["OptanonAlertBoxClosed", "OptanonConsent"],
  cookiebot: ["CookieConsent"],
  trustarc: ["cmapi_cookie_privacy", "notice_gdpr_prefs", "notice_preferences"],
};

const uniq = (values: string[]): string[] => [...new Set(values)].sort();
const hosts = (site: Site, tags: Tag[]): string[] => uniq(tags.flatMap((tag) => TAG_HOSTS[tag](site.host)));
const union = (a: Tag[], b: Tag[]): Tag[] => [...new Set([...a, ...b])];

interface Expected {
  reject: [ChoiceStatus, CmpId | null, string | null];
  accept: [ChoiceStatus, CmpId | null, string | null];
}
const MAIN = "main document";
const EXPECTED: Record<string, Expected> = {
  "onetrust.test": { reject: ["verified", "onetrust", MAIN], accept: ["verified", "onetrust", MAIN] },
  "cookiebot.test": { reject: ["verified", "cookiebot", MAIN], accept: ["verified", "cookiebot", MAIN] },
  "didomi.test": { reject: ["verified", "didomi", MAIN], accept: ["verified", "didomi", MAIN] },
  "quantcast.test": { reject: ["verified", "quantcast", MAIN], accept: ["verified", "quantcast", MAIN] },
  "usercentrics.test": { reject: ["verified", "usercentrics", `${MAIN}, inside a shadow root`], accept: ["verified", "usercentrics", `${MAIN}, inside a shadow root`] },
  "trustarc.test": { reject: ["verified", "trustarc", MAIN], accept: ["verified", "trustarc", MAIN] },
  "tcf.test": { reject: ["verified", "tcf-generic", MAIN], accept: ["verified", "tcf-generic", MAIN] },
  "twostep.test": { reject: ["verified", "heuristic", MAIN], accept: ["verified", "heuristic", MAIN] },
  "shadow.test": { reject: ["unverified", "heuristic", `${MAIN}, inside a shadow root`], accept: ["unverified", "heuristic", `${MAIN}, inside a shadow root`] },
  "iframe.test": { reject: ["verified", "tcf-generic", "iframe"], accept: ["verified", "tcf-generic", "iframe"] },
  "ignores.test": { reject: ["contradicted", "tcf-generic", MAIN], accept: ["verified", "tcf-generic", MAIN] },
  "cloak.test": { reject: ["verified", "heuristic", MAIN], accept: ["verified", "heuristic", MAIN] },
  "closed.test": { reject: ["no-banner", null, null], accept: ["no-banner", null, null] },
  "none.test": { reject: ["no-banner", null, null], accept: ["no-banner", null, null] },
};

function check(site: Site, report: Report): void {
  const expected = EXPECTED[site.host];
  if (!expected) throw new Error(`no expectation for ${site.host}`);
  const hasBanner = expected.reject[0] !== "no-banner";
  const base = ["cdn-static.test", ...(site.cmp === "none" ? [] : ["consent-platform.test"])];
  const frame = site.cmp === "iframe" ? ["consent-frame.test"] : [];
  const cookiesFor = (tags: Tag[], chosen: boolean): string[] =>
    uniq([
      "sid",
      ...tags.flatMap((tag) => TAG_COOKIES[tag]),
      // The OneTrust imitation, like the real one, writes its cookie before any choice.
      ...(site.cmp === "onetrust" ? ["OptanonConsent"] : []),
      ...(chosen ? ["fx_choice", ...(CHOICE_COOKIES[site.cmp] ?? []), ...(site.tcf ? ["euconsent-v2"] : [])] : []),
    ]);
  const trackerHosts = (tags: Tag[]): string[] => hosts(site, tags);
  const cloaked = (tags: Tag[]): string[] => (tags.includes("cloak") ? [`metrics.${site.host}`] : []);

  // ---- before ----
  expect(shape(report, "before")).toEqual({
    ran: true,
    status: null,
    cmp: null,
    location: null,
    trackerHosts: trackerHosts(site.pre),
    thirdPartyHosts: uniq([...base, ...frame, ...trackerHosts(site.pre)]),
    cloakedHosts: cloaked(site.pre),
    cookies: cookiesFor(site.pre, false),
    storage: uniq(site.pre.flatMap((tag) => TAG_STORAGE[tag])),
  });

  // ---- reject: the click, then one reload under the recorded choice ----
  const afterReject = union(site.pre, site.reject);
  const [rejectStatus, rejectCmp, rejectLocation] = expected.reject;
  if (hasBanner) {
    expect(shape(report, "reject")).toEqual({
      ran: true,
      status: rejectStatus,
      cmp: rejectCmp,
      location: rejectLocation,
      trackerHosts: trackerHosts(afterReject),
      thirdPartyHosts: uniq([...base, ...trackerHosts(afterReject)]),
      cloakedHosts: cloaked(afterReject),
      cookies: cookiesFor(afterReject, true),
      storage: uniq(afterReject.flatMap((tag) => TAG_STORAGE[tag])),
    });
  } else {
    expect(shape(report, "reject")).toMatchObject({ ran: false, status: "no-banner", trackerHosts: [], cookies: [] });
  }

  // ---- accept: a second profile, only what happened after the click ----
  const newOnAccept = site.accept.filter((tag) => !site.pre.includes(tag));
  const [acceptStatus, acceptCmp, acceptLocation] = expected.accept;
  if (hasBanner) {
    expect(shape(report, "accept")).toEqual({
      ran: true,
      status: acceptStatus,
      cmp: acceptCmp,
      location: acceptLocation,
      trackerHosts: trackerHosts(newOnAccept),
      thirdPartyHosts: trackerHosts(newOnAccept),
      cloakedHosts: [],
      cookies: cookiesFor(union(site.pre, site.accept), true),
      storage: uniq(newOnAccept.flatMap((tag) => TAG_STORAGE[tag])),
    });
  } else {
    expect(shape(report, "accept")).toMatchObject({ ran: false, status: "no-banner" });
  }
}

const demoSites = SITES.filter((site) => !site.internal);

describe.runIf(BROWSERS.includes("chromium"))("every fixture site in Chromium", () => {
  it.each(demoSites.map((site) => [site.host, site] as const))("%s", async (_host, site) => {
    const loadsBefore = fx.pageLoads(site.host);
    const report = await auditFixture(fx, trackers, site.host);
    check(site, report);
    // Good citizen: one load for before, one reload after rejecting, one for accepting. Fewer when there is no banner.
    expect(fx.pageLoads(site.host) - loadsBefore).toBe(EXPECTED[site.host]?.reject[0] === "no-banner" ? 1 : 3);
  });
});

// The other engines run a cross-section: a shadow root, a multi-step flow, an iframe, a contradiction, DNS, and no banner.
const CROSS_SECTION = ["usercentrics.test", "quantcast.test", "iframe.test", "ignores.test", "cloak.test", "none.test", "shadow.test"];
const others: BrowserName[] = BROWSERS.filter((name) => name !== "chromium");
describe.runIf(others.length > 0).each(others)("a cross-section of fixture sites in %s", (browser) => {
  it.each(CROSS_SECTION)("%s", async (host) => {
    const site = SITES.find((s) => s.host === host);
    if (!site) throw new Error(host);
    check(site, await auditFixture(fx, trackers, host, { browser }));
  });
});

describe.runIf(BROWSERS.includes("chromium"))("what the evidence says", () => {
  let ignores: Report;
  let none: Report;
  let cloak: Report;
  let didomi: Report;
  beforeAll(async () => {
    ignores = await auditFixture(fx, trackers, "ignores.test");
    none = await auditFixture(fx, trackers, "none.test");
    cloak = await auditFixture(fx, trackers, "cloak.test");
    didomi = await auditFixture(fx, trackers, "didomi.test");
  });

  it("links every finding to records that exist and say the same thing", () => {
    const run = ignores.runs[0];
    if (!run) throw new Error("no run");
    const byId = new Map(Object.values(run.phases).flatMap((p) => [...p.requests, ...p.cookies, ...p.storage, ...p.fingerprinting]).map((record) => [record.id, record]));
    const hostFindings = ignores.findings.filter((f) => f.kind === "tracker-host");
    expect(hostFindings.length).toBeGreaterThan(0);
    for (const finding of ignores.findings) {
      for (const id of finding.evidence) expect(byId.has(id), `${finding.id} cites ${id}`).toBe(true);
    }
    for (const finding of hostFindings) {
      const host = finding.key.split("|")[2];
      for (const id of finding.evidence) expect(byId.get(id)).toMatchObject({ host, phase: finding.phase });
    }
  });

  it("records the request with redacted values, its initiator and its timing", () => {
    const collect = ignores.runs[0]?.phases.before.requests.find((r) => r.url.startsWith("http://analytics-co.test/collect"));
    expect(collect).toMatchObject({
      method: "GET",
      url: "http://analytics-co.test/collect?v=[1]&cid=[9]&ev=[8]&dl=[20]",
      queryKeys: ["v", "cid", "ev", "dl"],
      resourceType: "image",
      status: 200,
      phase: "before",
      classification: { party: "third", tracker: true, owner: "Analytics Co (fictional)", matched: { list: "duckduckgo", domain: "analytics-co.test" } },
    });
    expect(collect?.initiator.frames).toEqual(["http://ignores.test/"]);
    // The chain, as Chromium reports it: the page's own script loaded the tag, and the tag made the POST.
    const requests = ignores.runs[0]?.phases.before.requests ?? [];
    expect(requests.find((r) => r.url === "http://ignores.test/tags.js")?.initiator).toMatchObject({ type: "parser", stack: ["http://ignores.test/"] });
    expect(requests.find((r) => r.url === "http://tracker-ads.test/tag.js")?.initiator).toMatchObject({ type: "script", stack: ["http://ignores.test/tags.js"] });
    expect(requests.find((r) => r.host === "sync.tracker-ads.test")?.initiator).toMatchObject({ type: "script", stack: ["http://tracker-ads.test/tag.js"] });
    expect(collect?.t).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(ignores)).not.toContain("482917365");
  });

  it("records the size of a POST body and not the body", () => {
    const sync = ignores.runs[0]?.phases.before.requests.find((r) => r.host === "sync.tracker-ads.test");
    expect(sync).toMatchObject({ method: "POST", postBytes: 43 });
    expect(JSON.stringify(ignores)).not.toContain("u-55aa55aa55aa55aa");
  });

  it("says who set each cookie", () => {
    const cookies = ignores.runs[0]?.phases.before.cookies ?? [];
    expect(cookies.find((c) => c.name === "_fa")).toMatchObject({ party: "first", setByTracker: true, setByScripts: ["http://analytics-co.test/a.js"], valueLength: 25 });
    expect(cookies.find((c) => c.name === "_fa")?.value).toBeUndefined();
    expect(cookies.find((c) => c.name === "_fa")?.lifetimeSeconds).toBeGreaterThan(30 * 86_400);
    const sid = cookies.find((c) => c.name === "sid");
    expect(sid).toMatchObject({ httpOnly: true, lifetimeSeconds: null, setByTracker: false, setByScripts: [] });
    expect(sid?.setByRequests).toHaveLength(1);
  });

  it("reports a contradicted rejection as contradicted, with the decoded string as the reason", () => {
    const consent = ignores.runs[0]?.phases.reject.consent;
    expect(consent?.status).toBe("contradicted");
    expect(consent?.evidence[0]).toBe("TC string read from __tcfapi and decoded (CMP id 4094, event status useractioncomplete): consent is set for 3 purposes, 2 vendors and 0 special features.");
    expect(consent?.tc).toMatchObject({ cmpId: 4094, purposesConsent: [1, 3, 4], vendorConsentCount: 2 });
    expect(ignores.comparison[0]).toMatchObject({ trackerHostsInBoth: ["analytics-co.test", "sync.tracker-ads.test", "tracker-ads.test"], trackerHostsOnlyInTo: ["pixel-social.test"] });
    expect(ignores.comparison[0]?.why).toMatch(/not verified \(contradicted\)/);
    expect(ignores.findings.find((f) => f.phase === "reject" && f.kind === "consent")?.observed).toContain("does NOT match");
  });

  it("applies the list's path rules: the SDK is not a tracker request, the pixel is (once on the click, once on the reload)", () => {
    const social = ignores.runs[0]?.phases.reject.requests.filter((r) => r.host === "pixel-social.test") ?? [];
    expect(social.map((r) => [new URL(r.url.split("?")[0] ?? "").pathname, r.classification.tracker])).toEqual([["/sdk.js", false], ["/tr", true], ["/sdk.js", false], ["/tr", true]]);
  });

  it("walks a multi-step flow and says each step", () => {
    expect(didomi.runs[0]?.phases.reject.consent?.steps).toEqual([
      "didomi: learn more, disagree to all, save",
      "clicked #didomi-notice-learn-more-button (main document)",
      "clicked #btn-toggle-disagree (main document)",
      "clicked #btn-toggle-save (main document)",
    ]);
    expect(didomi.runs[0]?.phases.reject.consent?.evidence).toEqual([
      "TC string read from __tcfapi and decoded (CMP id 4094, event status useractioncomplete): no purpose, vendor or special feature has consent.",
      "The same string has legitimate interest set for 4 purposes and 3 vendors.",
      "Didomi.getUserStatus(): 0 purposes enabled, 5 disabled, 0 vendors enabled.",
    ]);
  });

  it("flags the cloaked subdomain with the CNAME chain DNS returned", () => {
    const request = cloak.runs[0]?.phases.before.requests.find((r) => r.host === "metrics.cloak.test");
    expect(request?.classification).toEqual({
      registrableDomain: "cloak.test",
      party: "first-cloaked",
      tracker: true,
      owner: "Analytics Co (fictional)",
      categories: ["Analytics", "Audience Measurement"],
      matched: { list: "duckduckgo", domain: "analytics-co.test" },
      cnameChain: ["cloak-test.collect.analytics-co.test"],
    });
    const finding = cloak.findings.find((f) => f.kind === "cloaked-host" && f.phase === "before");
    expect(finding?.observed).toContain("metrics.cloak.test → cloak-test.collect.analytics-co.test");
    expect(cloak.runs[0]?.phases.before.cookies.find((c) => c.name === "_cm")).toMatchObject({ setByTracker: true });
  });

  it("detects the canvas fingerprint and the device-property sweep on the page with no banner", () => {
    const fp = none.runs[0]?.phases.before.fingerprinting ?? [];
    expect(fp.map((f) => [f.api, f.signal, f.script, f.tracker]).sort()).toEqual([
      ["canvas", "likely", "http://analytics-co.test/fp.js", true],
      ["navigator", "possible", "http://analytics-co.test/fp.js", true],
    ]);
    expect(fp.find((f) => f.api === "canvas")?.calls).toEqual({ toDataURL: 1 });
    expect(none.findings.find((f) => f.kind === "fingerprinting" && f.observed.includes("canvas"))?.interpretation).toMatch(/^Likely fingerprinting\..*This is a heuristic\.$/);
    expect(none.findings.find((f) => f.kind === "consent")?.observed).toContain("No consent notice was found.");
  });

  it("records the environment and the vantage caveat", () => {
    expect(none.environment).toMatchObject({ browser: "chromium", headless: true, redacted: true, viewport: { width: 1366, height: 900 }, settleMs: 700 });
    expect(none.environment.browserVersion).toMatch(/^\d+\./);
    expect(none.environment.timezone.length).toBeGreaterThan(2);
    expect(none.environment.locale).toMatch(/^[a-z]{2}/);
    expect(none.environment.userAgent).toContain("Mozilla/5.0");
    expect(none.limits.join(" ")).toMatch(/One vantage point/);
  });
});

describe.runIf(BROWSERS.includes("chromium"))("when the tool is stopped or stops itself", () => {
  it("reports a bot check as blocked and makes one request only", async () => {
    const before = fx.pageLoads("blocked.test");
    const report = await auditFixture(fx, trackers, "blocked.test", { runs: 3 });
    expect(fx.pageLoads("blocked.test") - before).toBe(1);
    expect(report.runs).toHaveLength(1);
    expect(report.runs[0]?.phases.before).toMatchObject({ ran: false, blocked: { status: 403 }, cookies: [] });
    expect(report.runs[0]?.phases.reject.consent?.status).toBe("skipped");
    expect(report.findings.map((f) => f.kind)).toContain("blocked");
    expect(report.findings.find((f) => f.kind === "blocked")?.interpretation).toMatch(/does not retry/);
  });

  it("reports a host that does not answer as not loaded", async () => {
    const report = await auditFixture(fx, trackers, "missing.test", { navigationTimeoutMs: 5000 });
    expect(report.runs[0]?.phases.before).toMatchObject({ ran: false, blocked: { status: 404 } });
  });

  it("carries on, with a note, when the server answered but the document never finishes parsing", async () => {
    const report = await auditFixture(fx, trackers, "stuck.test", { navigationTimeoutMs: 2500 });
    const phase = report.runs[0]?.phases.before;
    expect(phase).toMatchObject({ ran: true, blocked: null, mainStatus: 200 });
    expect(phase?.notes.join(" ")).toMatch(/had not finished parsing after 3 seconds/);
    // What loaded before the stuck script is reported. The tags after it never ran, and are not invented.
    expect(shape(report, "before")).toMatchObject({ thirdPartyHosts: ["cdn-static.test"], trackerHosts: [] });
  });

  it("stops when the reload after rejecting is blocked: no second profile, no second run", async () => {
    const start = fx.pageLoads("reloadblock.test");
    const report = await auditFixture(fx, trackers, "reloadblock.test", { runs: 3 });
    // The first load and the blocked reload. Nothing after that.
    expect(fx.pageLoads("reloadblock.test") - start).toBe(2);
    expect(report.runs).toHaveLength(1);
    const { reject, accept } = report.runs[0]?.phases ?? {};
    expect(reject).toMatchObject({ ran: true, blocked: { status: 429 }, consent: { status: "unverified" } });
    expect(reject?.notes.join(" ")).toMatch(/this phase is incomplete/);
    expect(accept).toMatchObject({ ran: false, consent: { status: "skipped" } });
    // A budget cannot pass on a phase that was cut short.
    expect(checkBudget(report, { afterReject: { maxTrackerRequests: 0 } }).verdict).toBe("inconclusive");
  });

  it("does not submit a form or follow a link to press reject", async () => {
    for (const [host, path] of [["form.test", "/submitted"], ["link.test", "/followed-link"]] as const) {
      const start = fx.hits.length;
      const report = await auditFixture(fx, trackers, host);
      expect(report.runs[0]?.phases.reject.consent?.status, host).toBe("no-banner");
      expect(fx.hits.slice(start).filter((hit) => hit.path === path || hit.method === "POST"), host).toEqual([]);
      expect(fx.pageLoads(host)).toBeGreaterThan(0);
    }
  });

  it("does not call a platform's default state a rejection when there was nothing to click", async () => {
    const report = await auditFixture(fx, trackers, "nodeny.test", { skipAccept: true });
    const consent = report.runs[0]?.phases.reject.consent;
    expect(consent?.status).not.toBe("verified");
    expect(["failed", "not-found"]).toContain(consent?.status);
    expect(consent?.evidence.join(" ")).toMatch(/no explicit decision on record/);
    expect(checkBudget(report, { requireRejectVerified: true }).verdict).toBe("inconclusive");
  });

  it("does not call a state that was there before the click the result of the click", async () => {
    const report = await auditFixture(fx, trackers, "deadreject.test", { skipAccept: true });
    const consent = report.runs[0]?.phases.reject.consent;
    expect(consent?.status).toBe("failed");
    expect(consent?.evidence).toEqual([
      "Google consent mode update in dataLayer: ad_storage denied, analytics_storage denied.",
      "The consent state read after the click is the same as before it, so it is not evidence that the click did anything.",
      "The flow did not finish or the notice did not close, so nothing is taken as the result of a choice.",
    ]);
  });

  it("finds storage written by assignment, which never calls setItem", async () => {
    const report = await auditFixture(fx, trackers, "assign.test");
    const storage = report.runs[0]?.phases.before.storage ?? [];
    expect(storage.map((s) => [s.kind, s.key, s.valueLength, s.script]).sort()).toEqual([
      ["localStorage", "byIndex", 3, ""],
      ["localStorage", "byProperty", 5, ""],
      ["sessionStorage", "bySetItem", 2, "http://assign.test/"],
    ]);
  });

  it("does not find the banner in a closed shadow root, and says only the before phase is reported", async () => {
    const report = await auditFixture(fx, trackers, "closed.test");
    expect(report.findings.find((f) => f.phase === "reject" && f.kind === "consent")?.interpretation).toMatch(/Only the before phase is reported/);
    expect(report.comparison[0]?.comparable).toBe(false);
  });

  it("refuses every connection to a private address: direct, after a redirect, and from a worker", async () => {
    // A resolver that says the fixture names are public except the internal ones, so the name check runs for real.
    // The browser reaches the fixtures through the tool's own guard proxy, as it reaches the internet in normal use.
    const lookup = {
      addresses: (host: string) => Promise.resolve(host.endsWith("internal.test") ? ["10.0.0.5"] : ["93.184.216.34"]),
      cnames: () => Promise.resolve([]),
    };
    const before = fx.hits.length;
    const report = await auditFixture(fx, trackers, "guard.test", { allowPrivate: false, lookup, hostDelayMs: 0 });
    const phase = report.runs[0]?.phases.before;
    expect(phase).toMatchObject({ ran: true, blocked: null, mainStatus: 200 });
    expect(phase?.refused.map((r) => `${r.host} ${r.reason}`).sort()).toEqual([
      "10.7.7.7 a private, loopback or link-local address",
      "10.9.8.7 a private, loopback or link-local address",
      "127.0.0.1 a private, loopback or link-local address",
      "169.254.169.254 a private, loopback or link-local address",
      "[::1] a private, loopback or link-local address",
      "[::ffff:a00:1] a private, loopback or link-local address",
      "internal.test the hostname resolves to a private, loopback or link-local address",
      "redirected.internal.test the hostname resolves to a private, loopback or link-local address",
    ]);
    expect(phase?.notes.join(" ")).toMatch(/requests from the page were refused by this tool and are not in the request list/);
    // Nothing reached the fixture server for those hosts: the refusal happened before any connection.
    const reached = new Set(fx.hits.slice(before).map((hit) => hit.host));
    for (const host of ["internal.test", "redirected.internal.test", "127.0.0.1", "169.254.169.254", "10.9.8.7", "10.7.7.7"]) expect(reached.has(host), host).toBe(false);
    // The redirecting URLs themselves were public and were fetched.
    expect(fx.hits.slice(before).filter((hit) => hit.path.startsWith("/redir")).length).toBe(2);
  });

  it("refuses to start on a private address without the flag", async () => {
    await expect(auditFixture(fx, trackers, "onetrust.test", { allowPrivate: false })).rejects.toThrow(/Refusing to load this URL/);
    await expect(auditFixture(fx, trackers, "x", { url: "file:///etc/passwd" })).rejects.toThrow(/Only http and https/);
  });
});

describe.runIf(BROWSERS.includes("chromium"))("repeated runs", () => {
  it("separates what every run showed from what only some did", async () => {
    const report = await auditFixture(fx, trackers, "flaky.test", { runs: 2 });
    expect(report.stability).toMatchObject({ runs: 2 });
    const ads = report.findings.find((f) => f.key === "before|tracker-host|tracker-ads.test");
    const cdn = report.findings.find((f) => f.key === "before|third-party-host|cdn-static.test");
    expect(ads).toMatchObject({ stable: false, seenInRuns: [1] });
    expect(cdn).toMatchObject({ stable: true, seenInRuns: [1, 2] });
    expect(report.stability.perRun.map((run) => run.totals.before.trackerHosts.length)).toEqual([2, 0]);
  });

  it("waits between page loads on the same host", async () => {
    const start = fx.hits.length;
    await auditFixture(fx, trackers, "tcf.test", { hostDelayMs: 1500, settleMs: 300 });
    const loads = fx.hits.slice(start).filter((hit) => hit.host === "tcf.test" && hit.path === "/").map((hit) => hit.at);
    expect(loads).toHaveLength(3);
    expect((loads[1] ?? 0) - (loads[0] ?? 0)).toBeGreaterThanOrEqual(1450);
    expect((loads[2] ?? 0) - (loads[1] ?? 0)).toBeGreaterThanOrEqual(1450);
  });

  it("identifies itself when asked to, and skips the accept load when told to", async () => {
    const start = fx.pageLoads("tcf.test");
    const report = await auditFixture(fx, trackers, "tcf.test", { userAgentSuffix: "before-consent-test (+https://example.org/contact)", skipAccept: true, reload: false });
    expect(report.environment.userAgent).toMatch(/Mozilla\/5\.0 .* before-consent-test \(\+https:\/\/example\.org\/contact\)$/);
    expect(fx.pageLoads("tcf.test") - start).toBe(1);
    expect(report.runs[0]?.phases.accept).toMatchObject({ ran: false, consent: { status: "skipped" } });
    expect(report.runs[0]?.phases.reject.notes.join(" ")).toMatch(/not reloaded/);
  });

  it("keeps values only when asked for raw", async () => {
    const report = await auditFixture(fx, trackers, "ignores.test", { raw: true, skipAccept: true });
    expect(report.environment.redacted).toBe(false);
    expect(report.runs[0]?.phases.before.cookies.find((c) => c.name === "_fa")?.value).toBe("FA.1.482917365.1768435200");
    expect(report.runs[0]?.phases.before.requests.some((r) => r.url.includes("cid=482917365"))).toBe(true);
  });
});
