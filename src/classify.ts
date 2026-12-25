import { readFileSync } from "node:fs";
import { isIP } from "node:net";

import { getDomain } from "tldts";

import type { Lookup } from "./netguard.js";
import type { Classification, Party } from "./types.js";

/** One entry of a tracker list, in the shape data/trackers.json uses. */
export interface TrackerEntry {
  owner: string;
  categories: string[];
  prevalence: number;
  fingerprinting: number;
  action: string;
  /** Path rules as [regular expression, "block" | "ignore"], first match wins. */
  rules?: [string, string][];
}

export interface TrackerList {
  source: string;
  commit: string;
  licence: string;
  trackers: Record<string, TrackerEntry>;
  /** Domains an entity owns that are not listed as trackers. */
  owners: Record<string, string>;
}

export interface CnameTargets {
  source: string;
  commit: string;
  licence: string;
  targets: Record<string, string>;
}

/** A DNS name as letters, digits, hyphens and underscores in dot-separated labels. What a report will print. */
const HOSTNAME = /^(?=.{1,253}$)[a-z0-9_]([a-z0-9_-]{0,62})(\.[a-z0-9_]([a-z0-9_-]{0,62}))*$/;

const EMPTY_TRACKERS: TrackerList = { source: "", commit: "", licence: "", trackers: {}, owners: {} };

function readJson(path: string | URL): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Load a tracker list. With no path, the vendored DuckDuckGo snapshot. "none" gives an empty list. */
export function loadTrackerList(path?: string): TrackerList {
  if (path === "none") return EMPTY_TRACKERS;
  const raw = readJson(path ?? new URL("../data/trackers.json", import.meta.url));
  if (!isRecord(raw) || !isRecord(raw.trackers)) {
    throw new Error('The tracker list has to be a JSON object with a "trackers" object, like data/trackers.json.');
  }
  // Null-prototype maps: a hostname such as "constructor" must not find Object.prototype.
  const trackers = Object.assign(Object.create(null) as Record<string, TrackerEntry>, raw.trackers);
  const owners = Object.assign(Object.create(null) as Record<string, string>, isRecord(raw.owners) ? raw.owners : {});
  return {
    source: typeof raw.source === "string" ? raw.source : (path ?? ""),
    commit: typeof raw.commit === "string" ? raw.commit : "",
    licence: typeof raw.licence === "string" ? raw.licence : "unknown",
    trackers,
    owners,
  };
}

export function loadCnameTargets(): CnameTargets {
  const raw = readJson(new URL("../data/cname-targets.json", import.meta.url)) as CnameTargets;
  return { ...raw, targets: Object.assign(Object.create(null) as Record<string, string>, raw.targets) };
}

/**
 * The registrable domain ("example.co.uk" for "a.b.example.co.uk"), using the
 * Public Suffix List including its private section, so that two customers of
 * the same hosting suffix ("a.github.io", "b.github.io") are different sites.
 * IP addresses and single-label hosts are their own site.
 */
export function registrableDomain(host: string): string {
  const name = host.toLowerCase().replace(/\.$/, "");
  const bare = name.startsWith("[") ? name.slice(1, -1) : name;
  if (isIP(bare) !== 0) return bare;
  return getDomain(name, { allowPrivateDomains: true }) ?? name;
}

/** Walk up the labels of a host looking for a list entry: a.b.tracker.com, b.tracker.com, tracker.com. */
function findUp<T>(host: string, table: Record<string, T>): { domain: string; entry: T } | null {
  const labels = host.toLowerCase().replace(/\.$/, "").split(".");
  // Stop before the last label: nothing is listed at a bare TLD.
  for (let i = 0; i < labels.length - 1; i++) {
    const candidate = labels.slice(i).join(".");
    const entry = table[candidate];
    if (entry !== undefined) return { domain: candidate, entry };
  }
  return null;
}

export class Classifier {
  private readonly siteDomain: string;
  private readonly cache = new Map<string, Promise<Classification>>();

  constructor(
    private readonly siteHost: string,
    private readonly list: TrackerList,
    private readonly cnameTargets: CnameTargets,
    private readonly lookup: Lookup | null,
  ) {
    this.siteDomain = registrableDomain(siteHost);
  }

  get site(): string {
    return this.siteDomain;
  }

  /** What the lists say about a domain, without reference to any page. Used by explain_tracker. */
  describe(host: string): { registrableDomain: string; tracker: TrackerEntry | null; matched: string | null; owner: string | null; cnameTarget: string | null } {
    const hit = findUp(host, this.list.trackers);
    const owner = hit?.entry.owner ?? findUp(host, this.list.owners)?.entry ?? null;
    const target = findUp(host, this.cnameTargets.targets);
    return {
      registrableDomain: registrableDomain(host),
      tracker: hit?.entry ?? null,
      matched: hit?.domain ?? target?.domain ?? null,
      owner: owner ?? target?.entry ?? null,
      cnameTarget: target?.entry ?? null,
    };
  }

  private readonly compiled = new Map<string, RegExp | null>();

  /** Does the list block this URL? The default action, unless a path rule says otherwise. */
  private blocks(entry: TrackerEntry, url: string | undefined): boolean {
    if (url !== undefined) {
      for (const [source, action] of entry.rules ?? []) {
        let rule = this.compiled.get(source);
        if (rule === undefined) {
          try {
            rule = new RegExp(source, "i");
          } catch {
            rule = null;
          }
          this.compiled.set(source, rule);
        }
        if (rule?.test(url)) return action === "block";
      }
    }
    return entry.action === "block";
  }

  /** Synchronous part: party by name, tracker by list. No DNS. */
  private byName(host: string, url?: string): Classification {
    const domain = registrableDomain(host);
    const party: Party = domain === this.siteDomain ? "first" : "third";
    const result: Classification = { registrableDomain: domain, party, tracker: false };
    const hit = findUp(host, this.list.trackers);
    if (hit) {
      // A site's own domain can be on the list (a tracker company's home page).
      // Its requests to itself are first-party; the list entry is still reported.
      // "ignore" entries are mostly CDNs and embeds that DuckDuckGo knows about
      // and does not block. They get an owner and categories, not the word tracker.
      result.tracker = party === "third" && this.blocks(hit.entry, url);
      result.owner = hit.entry.owner;
      result.categories = hit.entry.categories;
      result.matched = { list: "duckduckgo", domain: hit.domain };
    } else {
      const owner = findUp(host, this.list.owners);
      if (owner) result.owner = owner.entry;
    }
    return result;
  }

  /**
   * Classify a host. For a first-party host this also asks DNS for its CNAME
   * chain: a subdomain of the site that is an alias for a tracker's host is
   * reported as "first-cloaked", with the chain as the evidence.
   */
  async classify(host: string, url?: string): Promise<Classification> {
    const key = host.toLowerCase();
    let pending = this.cache.get(key);
    if (!pending) {
      pending = this.resolve(key);
      this.cache.set(key, pending);
    }
    const base = await pending;
    // Only a third-party host with path rules needs a second look per URL.
    if (base.party !== "third" || url === undefined || base.matched?.list !== "duckduckgo") return base;
    const entry = this.list.trackers[base.matched.domain];
    if (!entry?.rules) return base;
    return { ...base, tracker: this.blocks(entry, url) };
  }

  private async resolve(host: string): Promise<Classification> {
    const result = this.byName(host);
    if (result.party !== "first" || !this.lookup || isIP(host) !== 0) return result;
    // The audited page's own host is the site, whoever hosts it. A shop on a hosted platform is not a cloaked tracker.
    if (host === this.siteHost.toLowerCase() || host === this.siteDomain) return result;
    let chain: string[];
    try {
      chain = await this.lookup.cnames(host);
    } catch {
      return result;
    }
    // A CNAME target is whatever the zone's owner typed, and DNS allows any bytes in a label. Only names
    // that look like hostnames are kept, and the chain is cut at the first one that does not.
    const bad = chain.findIndex((name) => !HOSTNAME.test(name));
    if (bad >= 0) chain = chain.slice(0, bad);
    chain = chain.slice(0, 8);
    if (chain.length === 0) return result;
    result.cnameChain = chain;
    for (const target of chain) {
      if (registrableDomain(target) === this.siteDomain) continue;
      const cloak = findUp(target, this.cnameTargets.targets);
      const found = findUp(target, this.list.trackers);
      const listed = found?.entry.action === "block" ? found : null;
      if (cloak || listed) {
        result.party = "first-cloaked";
        result.tracker = true;
        result.owner = listed?.entry.owner ?? cloak?.entry ?? "";
        if (listed) {
          result.categories = listed.entry.categories;
          result.matched = { list: "duckduckgo", domain: listed.domain };
        } else if (cloak) {
          result.matched = { list: "adguard-cname", domain: cloak.domain };
        }
        break;
      }
    }
    return result;
  }
}
