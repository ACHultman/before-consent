import { Resolver } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

/**
 * Which addresses this tool will let a page talk to, and how it finds out
 * where a name points. Everything that decides "is this a private address"
 * is in this file.
 */

export class GuardError extends Error {
  override name = "GuardError";
}

/** Ranges that are not the public internet. IPv4 and IPv6, including the mapped forms. */
const PRIVATE = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8],
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24], // documentation
  ["192.88.99.0", 24], // 6to4 relay anycast, deprecated
  ["192.168.0.0", 16],
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, broadcast
] as const) {
  PRIVATE.addSubnet(net, prefix, "ipv4");
}
for (const [net, prefix] of [
  ["::", 127], // unspecified and loopback
  ["64:ff9b:1::", 48], // local-use NAT64
  ["100::", 64], // discard
  ["2001::", 23], // IETF protocol assignments, Teredo, ORCHID
  ["3fff::", 20], // documentation
  ["5f00::", 16], // SRv6 SIDs
  ["2001:db8::", 32], // documentation
  ["fc00::", 7], // unique local
  ["fe80::", 10], // link-local
  ["fec0::", 10], // site-local, deprecated
  ["ff00::", 8], // multicast
] as const) {
  PRIVATE.addSubnet(net, prefix, "ipv6");
}

/** Prefixes that carry an IPv4 address in their last 32 bits. The embedded address is what gets checked. */
const EMBEDDED_V4 = new BlockList();
EMBEDDED_V4.addSubnet("::ffff:0:0", 96, "ipv6"); // IPv4-mapped
EMBEDDED_V4.addSubnet("::", 96, "ipv6"); // IPv4-compatible, deprecated
EMBEDDED_V4.addSubnet("::ffff:0:0:0", 96, "ipv6"); // IPv4-translated
EMBEDDED_V4.addSubnet("64:ff9b::", 96, "ipv6"); // NAT64
EMBEDDED_V4.addSubnet("2002::", 16, "ipv6"); // 6to4, address is bits 16 to 48

function expandV6(address: string): number[] | null {
  let text = address;
  const zone = text.indexOf("%");
  if (zone >= 0) text = text.slice(0, zone);
  // A dotted tail is two groups.
  const dotted = /^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (dotted) {
    const [, headPart = "", a = "0", b = "0", c = "0", d = "0"] = dotted;
    const hi = ((Number(a) << 8) | Number(b)).toString(16);
    const lo = ((Number(c) << 8) | Number(d)).toString(16);
    text = `${headPart}${hi}:${lo}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const parse = (part: string): number[] => (part === "" ? [] : part.split(":").map((group) => parseInt(group, 16)));
  const left = parse(halves[0] ?? "");
  const right = halves.length === 2 ? parse(halves[1] ?? "") : [];
  const fill = halves.length === 2 ? 8 - left.length - right.length : 0;
  if (fill < 0) return null;
  const groups = [...left, ...Array.from({ length: fill }, () => 0), ...right];
  if (groups.length !== 8 || groups.some((group) => Number.isNaN(group) || group < 0 || group > 0xffff)) return null;
  return groups;
}

/** True when the address is loopback, private, link-local, or otherwise not a public unicast address. */
export function isPrivateAddress(address: string): boolean {
  const bare = address.startsWith("[") && address.endsWith("]") ? address.slice(1, -1) : address;
  const family = isIP(bare.split("%")[0] ?? "");
  if (family === 4) return PRIVATE.check(bare, "ipv4");
  if (family !== 6) return true; // not an address at all: refuse
  const noZone = bare.split("%")[0] ?? "";
  if (PRIVATE.check(noZone, "ipv6")) return true;
  if (EMBEDDED_V4.check(noZone, "ipv6")) {
    const groups = expandV6(noZone);
    if (!groups) return true;
    const sixToFour = groups[0] === 0x2002;
    const hi = (sixToFour ? groups[1] : groups[6]) ?? 0;
    const lo = (sixToFour ? groups[2] : groups[7]) ?? 0;
    const v4 = `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
    return PRIVATE.check(v4, "ipv4");
  }
  return false;
}

/** Names that mean "this machine" or "this network" whatever DNS says. */
export function isLocalName(host: string): boolean {
  const name = host.toLowerCase().replace(/\.$/, "");
  return (
    name === "localhost" ||
    name.endsWith(".localhost") ||
    name.endsWith(".local") ||
    name.endsWith(".internal") ||
    name.endsWith(".home.arpa") ||
    name.endsWith(".lan") ||
    !name.includes(".")
  );
}

export interface Lookup {
  /** Every A and AAAA record for the name. */
  addresses(host: string): Promise<string[]>;
  /** The CNAME chain from the name, not including the name itself. Empty when there is none. */
  cnames(host: string): Promise<string[]>;
}

const NOT_FOUND = new Set(["ENODATA", "ENOTFOUND", "ENONAME", "ESERVFAIL", "EREFUSED", "ETIMEOUT", "ECONNREFUSED"]);
const code = (error: unknown): string => (error as { code?: string } | null)?.code ?? "";

/**
 * A resolver that asks DNS directly instead of the operating system's
 * resolver, so that it can see CNAME records. `servers` overrides which DNS
 * servers are asked; the default is whatever the machine is configured with.
 */
export function dnsLookup(servers?: string[]): Lookup {
  const resolver = new Resolver({ timeout: 3000, tries: 2 });
  if (servers && servers.length > 0) resolver.setServers(servers);
  const cache = new Map<string, Promise<string[]>>();
  const memo = (key: string, work: () => Promise<string[]>): Promise<string[]> => {
    let hit = cache.get(key);
    if (!hit) {
      hit = work();
      cache.set(key, hit);
    }
    return hit;
  };
  const quiet = async (work: Promise<string[]>): Promise<string[]> => {
    try {
      return await work;
    } catch (error) {
      if (NOT_FOUND.has(code(error))) return [];
      throw error;
    }
  };
  return {
    addresses: (host) =>
      memo(`a:${host}`, async () => {
        const [v4, v6] = await Promise.all([quiet(resolver.resolve4(host)), quiet(resolver.resolve6(host))]);
        return [...v4, ...v6];
      }),
    cnames: (host) =>
      memo(`c:${host}`, async () => {
        const chain: string[] = [];
        let name = host;
        // Eight hops is more than any real chain. It also ends a loop.
        for (let hop = 0; hop < 8; hop++) {
          const next = (await quiet(resolver.resolveCname(name)))[0]?.toLowerCase().replace(/\.$/, "");
          if (!next || next === name || chain.includes(next)) break;
          chain.push(next);
          name = next;
        }
        return chain;
      }),
  };
}

export interface GuardOptions {
  allowPrivate: boolean;
  lookup: Lookup;
}

export interface Verdict {
  allowed: boolean;
  /** Fixed phrase, safe to show: it never contains text from the page. */
  reason: string;
  addresses: string[];
}

/**
 * Decide whether the browser may make a request to this URL. Called for the
 * URL the user gave and again for every request the page makes, so a public
 * page cannot be used to reach something on the user's network.
 */
export async function checkUrl(raw: string, options: GuardOptions): Promise<Verdict> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { allowed: false, reason: "not a URL", addresses: [] };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:" && url.protocol !== "ws:" && url.protocol !== "wss:") {
    return { allowed: false, reason: "not an http or https URL", addresses: [] };
  }
  if (url.username !== "" || url.password !== "") {
    return { allowed: false, reason: "the URL carries credentials", addresses: [] };
  }
  const host = url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname;
  if (isIP(host) !== 0) {
    if (!options.allowPrivate && isPrivateAddress(host)) {
      return { allowed: false, reason: "a private, loopback or link-local address", addresses: [host] };
    }
    return { allowed: true, reason: "ok", addresses: [host] };
  }
  if (options.allowPrivate) return { allowed: true, reason: "ok", addresses: [] };
  if (isLocalName(host)) return { allowed: false, reason: "a local hostname", addresses: [] };
  let addresses: string[];
  try {
    addresses = await options.lookup.addresses(host);
  } catch {
    return { allowed: false, reason: "the hostname could not be resolved", addresses: [] };
  }
  if (addresses.length === 0) return { allowed: false, reason: "the hostname did not resolve", addresses: [] };
  // Every record has to be public. One private record among public ones is
  // how a rebinding attack starts.
  if (addresses.some(isPrivateAddress)) {
    return { allowed: false, reason: "the hostname resolves to a private, loopback or link-local address", addresses };
  }
  return { allowed: true, reason: "ok", addresses };
}

/** The first check, on the URL the user typed. Stricter: only http and https, and it throws. */
export async function assertAuditable(raw: string, options: GuardOptions): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new GuardError("That is not a URL. Give a full address, such as https://example.com/.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new GuardError("Only http and https URLs can be audited.");
  }
  const verdict = await checkUrl(url.href, options);
  if (!verdict.allowed) {
    throw new GuardError(
      `Refusing to load this URL: ${verdict.reason}.${options.allowPrivate ? "" : " The command line has --allow-private for sites on your own network; the MCP server never does."}`,
    );
  }
  return url;
}
