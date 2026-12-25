import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { Classifier, loadCnameTargets, loadTrackerList, registrableDomain } from "../../src/classify.js";
import type { Lookup } from "../../src/netguard.js";

const list = loadTrackerList();
const targets = loadCnameTargets();
const dns = (cnames: Record<string, string[]>): Lookup => ({
  addresses: () => Promise.resolve([]),
  cnames: (host) => Promise.resolve(cnames[host] ?? []),
});

describe("the registrable domain", () => {
  it.each([
    ["www.example.com", "example.com"],
    ["a.b.example.co.uk", "example.co.uk"],
    ["example.co.uk", "example.co.uk"],
    ["shop.example.com.au", "example.com.au"],
    ["alice.github.io", "alice.github.io"],
    ["bob.github.io", "bob.github.io"],
    ["x.y.blogspot.com", "y.blogspot.com"],
    ["WWW.Example.COM.", "example.com"],
    ["192.168.1.1", "192.168.1.1"],
    ["[::1]", "::1"],
    ["localhost", "localhost"],
    ["news.site.test", "site.test"],
  ])("of %s is %s", (host, expected) => {
    expect(registrableDomain(host)).toBe(expected);
  });
});

describe("the vendored lists", () => {
  // If upstream changes shape, these fail before anything subtler does.
  it("still has the entries everyone knows", () => {
    expect(list.trackers["google-analytics.com"]).toMatchObject({ action: "block", owner: expect.stringContaining("Google") as string });
    expect(list.trackers["doubleclick.net"]).toMatchObject({ action: "block" });
    expect(list.trackers["facebook.net"]?.rules?.length).toBeGreaterThan(0);
    expect(Object.keys(list.trackers).length).toBeGreaterThan(500);
    expect(list.licence).toBe("CC-BY-NC-SA-4.0");
    expect(list.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(targets.targets["eulerian.net"]).toBe("Eulerian");
    expect(targets.licence).toBe("MIT");
  });

  it("can be replaced, or left out", () => {
    expect(Object.keys(loadTrackerList("none").trackers)).toEqual([]);
    expect(() => loadTrackerList(fileURLToPath(new URL("../../package.json", import.meta.url)))).toThrow(/"trackers" object/);
  });
});

describe("classifying a request", () => {
  const classifier = new Classifier("www.example.co.uk", list, targets, dns({ "metrics.example.co.uk": ["example.eulerian.net"], "cdn.example.co.uk": ["d111.cloudfront.net"], "a.example.co.uk": ["b.example.co.uk"] }));

  it("calls the site's own subdomains first party", async () => {
    expect(await classifier.classify("static.example.co.uk")).toMatchObject({ party: "first", tracker: false, registrableDomain: "example.co.uk" });
  });

  it("does not confuse a sibling under the same public suffix with the site", async () => {
    expect(await classifier.classify("other.co.uk")).toMatchObject({ party: "third" });
    const pages = new Classifier("alice.github.io", list, targets, null);
    expect(await pages.classify("bob.github.io")).toMatchObject({ party: "third" });
    expect(await pages.classify("alice.github.io")).toMatchObject({ party: "first" });
  });

  it("marks a listed third party as a tracker, with the entry that matched", async () => {
    expect(await classifier.classify("www.google-analytics.com", "https://www.google-analytics.com/g/collect?v=2")).toMatchObject({
      party: "third",
      tracker: true,
      matched: { list: "duckduckgo", domain: "google-analytics.com" },
    });
  });

  it("follows the list's path rules where the default is to ignore", async () => {
    const pixel = await classifier.classify("connect.facebook.net", "https://connect.facebook.net/en_US/fbevents.js");
    const other = await classifier.classify("connect.facebook.net", "https://connect.facebook.net/something/else.png");
    expect(pixel.tracker).toBe(true);
    expect(other.tracker).toBe(false);
    expect(other.owner).toContain("Facebook");
  });

  it("reports a listed-but-ignored host with its owner and not as a tracker", async () => {
    expect(await classifier.classify("www.gstatic.com", "https://www.gstatic.com/x.js")).toMatchObject({ party: "third", tracker: false, owner: expect.stringContaining("Google") as string });
  });

  it("does not call an unlisted third party anything", async () => {
    const c = await classifier.classify("cdn.unheard-of-example.org");
    expect(c).toMatchObject({ party: "third", tracker: false });
    expect(c.owner).toBeUndefined();
  });

  it("flags a first-party name that is an alias for a listed tracker, with the chain", async () => {
    expect(await classifier.classify("metrics.example.co.uk")).toMatchObject({
      party: "first-cloaked",
      tracker: true,
      owner: "Eulerian",
      cnameChain: ["example.eulerian.net"],
      matched: { list: "adguard-cname", domain: "eulerian.net" },
    });
  });

  it("records an alias to a CDN without calling it cloaking", async () => {
    expect(await classifier.classify("cdn.example.co.uk")).toMatchObject({ party: "first", tracker: false, cnameChain: ["d111.cloudfront.net"] });
    expect(await classifier.classify("a.example.co.uk")).toMatchObject({ party: "first", tracker: false });
  });

  it("is first party to itself even when the site is on the list", async () => {
    const own = new Classifier("www.google-analytics.com", list, targets, null);
    expect(await own.classify("www.google-analytics.com")).toMatchObject({ party: "first", tracker: false });
  });

  it("is not fooled by hostnames that are property names", async () => {
    for (const host of ["constructor", "__proto__", "toString.hasOwnProperty", "valueOf.com"]) {
      expect(await classifier.classify(host)).toMatchObject({ tracker: false });
    }
    expect(classifier.describe("constructor").tracker).toBeNull();
  });

  it("survives a DNS failure", async () => {
    const broken = new Classifier("example.com", list, targets, { addresses: () => Promise.resolve([]), cnames: () => Promise.reject(new Error("timeout")) });
    expect(await broken.classify("x.example.com")).toMatchObject({ party: "first", tracker: false });
  });

  it("describes a domain for explain_tracker", () => {
    expect(classifier.describe("stats.g.doubleclick.net")).toMatchObject({ registrableDomain: "doubleclick.net", matched: "doubleclick.net" });
    expect(classifier.describe("x.eulerian.net")).toMatchObject({ cnameTarget: "Eulerian" });
    expect(classifier.describe("nothing.example")).toMatchObject({ tracker: null, matched: null, owner: null });
  });
});
