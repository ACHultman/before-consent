import { analyse } from "../../src/analyse.js";
import type { Classification, CookieRecord, Environment, Phase, PhaseResult, Report, RequestRecord, RunResult } from "../../src/types.js";

/** Hand-built records, for testing everything downstream of the browser without one. */

export const ENVIRONMENT: Environment = {
  tool: "before-consent",
  toolVersion: "0.0.0-test",
  browser: "chromium",
  browserVersion: "999.0",
  headless: true,
  userAgent: "TestAgent/1.0",
  locale: "en-CA",
  timezone: "America/Vancouver",
  viewport: { width: 1366, height: 900 },
  platform: "test",
  node: "v24.0.0",
  settleMs: 1000,
  redacted: true,
  sandbox: "on",
  trackerLists: [{ id: "duckduckgo-tracker-blocklists", commit: "0123456789abcdef0123456789abcdef01234567", licence: "CC-BY-NC-SA-4.0" }],
  vantage: "test",
};

let counter = 0;
export function request(phase: Phase, host: string, kind: "first" | "third" | "tracker" | "cloaked", extra: Partial<RequestRecord> = {}): RequestRecord {
  const classification: Classification =
    kind === "first"
      ? { registrableDomain: "site.example", party: "first", tracker: false }
      : kind === "cloaked"
        ? { registrableDomain: "site.example", party: "first-cloaked", tracker: true, owner: "Cloak Co", cnameChain: ["x.cloak.example"], matched: { list: "adguard-cname", domain: "cloak.example" } }
        : { registrableDomain: host.split(".").slice(-2).join("."), party: "third", tracker: kind === "tracker", ...(kind === "tracker" ? { owner: "Tracker Inc", categories: ["Advertising"], matched: { list: "duckduckgo" as const, domain: host } } : {}) };
  return {
    id: `r${++counter}`,
    phase,
    t: 10,
    method: "GET",
    url: `https://${host}/x`,
    host,
    resourceType: "script",
    status: 200,
    queryKeys: [],
    postBytes: 0,
    sentCookies: [],
    setCookies: [],
    initiator: { type: "parser", stack: [], frames: ["https://site.example/"] },
    classification,
    ...extra,
  };
}

export function cookie(phase: Phase, name: string, extra: Partial<CookieRecord> = {}): CookieRecord {
  return {
    id: `c${++counter}`,
    phase,
    name,
    domain: "site.example",
    path: "/",
    valueLength: 12,
    lifetimeSeconds: null,
    httpOnly: false,
    secure: true,
    sameSite: "Lax",
    party: "first",
    tracker: false,
    setByRequests: [],
    setByScripts: [],
    setByTracker: false,
    ...extra,
  };
}

export function phase(name: Phase, parts: Partial<PhaseResult> = {}): PhaseResult {
  return { phase: name, ran: true, consent: null, blocked: null, finalUrl: "https://site.example/", mainStatus: 200, requests: [], cookies: [], storage: [], fingerprinting: [], refused: [], notes: [], ...parts };
}

export const verified = (cmp: "onetrust" | "heuristic" = "onetrust") => ({ status: "verified" as const, cmp, detected: [cmp], steps: ["clicked"], location: "main document", evidence: ["read back"], tc: null });

export function run(index: number, phases: Partial<Record<Phase, PhaseResult>>): RunResult {
  return {
    index,
    startedAt: "2026-01-15T00:00:00.000Z",
    phases: {
      before: phases.before ?? phase("before"),
      reject: phases.reject ?? phase("reject", { consent: verified() }),
      accept: phases.accept ?? phase("accept", { consent: verified() }),
    },
  };
}

export function report(runs: RunResult[]): Report {
  return analyse({ id: "00000000-0000-4000-8000-000000000000", url: "https://site.example/", site: "site.example", generatedAt: "2026-01-15T00:00:00.000Z", environment: ENVIRONMENT, runs, limits: ["a limit"] });
}
