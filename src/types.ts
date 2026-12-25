/**
 * The shape of a report. Everything the CLI prints, the HTML page shows and
 * the MCP server returns is derived from this. `schema` moves when a field
 * changes meaning.
 */
export const REPORT_SCHEMA = "before-consent/report/1";

/** The three things a visitor can have done to the banner. */
export type Phase = "before" | "reject" | "accept";
export const PHASES: readonly Phase[] = ["before", "reject", "accept"];

export type BrowserName = "chromium" | "firefox" | "webkit";

/** How a request's host relates to the page that was audited. */
export type Party = "first" | "third" | "first-cloaked";

export interface Classification {
  /** Registrable domain of the request host, per the Public Suffix List. Empty for IP addresses. */
  registrableDomain: string;
  party: Party;
  /** True when the list blocks this request by default, or the host is an alias for a listed tracker. */
  tracker: boolean;
  owner?: string;
  categories?: string[];
  /** The list entry that matched, so the claim can be checked. */
  matched?: { list: "duckduckgo" | "adguard-cname"; domain: string };
  /** The CNAME chain DNS returned for the host, if any. */
  cnameChain?: string[];
}

export interface Initiator {
  /** "parser", "script", "preload", "other", or "unknown" where the browser does not say. */
  type: string;
  /** URLs of the scripts on the stack when the request was made, innermost first. Redacted like any URL. */
  stack: string[];
  /** URL of the frame the request came from, and of its ancestors up to the page. */
  frames: string[];
}

export interface RequestRecord {
  /** Stable within one report: p<profile>-r<n>. Findings cite these. */
  id: string;
  phase: Phase;
  /** Milliseconds since the phase's page load started. */
  t: number;
  method: string;
  /** Query values and long path segments redacted unless the run asked for raw URLs. */
  url: string;
  host: string;
  resourceType: string;
  status: number | null;
  failure?: string;
  /** Names of query parameters. Values are never recorded unless redaction is off. */
  queryKeys: string[];
  /** Bytes of request body, if any. The body itself is never recorded. */
  postBytes: number;
  /** Names of cookies sent with the request. */
  sentCookies: string[];
  /** Names of cookies the response set. */
  setCookies: string[];
  initiator: Initiator;
  classification: Classification;
}

export interface CookieRecord {
  id: string;
  phase: Phase;
  name: string;
  domain: string;
  path: string;
  /** Length of the value. The value itself is not recorded unless redaction is off. */
  valueLength: number;
  value?: string;
  /** Seconds until expiry when first seen, or null for a session cookie. */
  lifetimeSeconds: number | null;
  httpOnly: boolean;
  secure: boolean;
  sameSite: string;
  party: Party;
  tracker: boolean;
  owner?: string;
  /** Request ids whose responses set this cookie by header, where that was seen. */
  setByRequests: string[];
  /** Script URLs that wrote it through document.cookie, where that was seen. */
  setByScripts: string[];
  /** True when one of those scripts was served from a host the list marks as a tracker. */
  setByTracker: boolean;
}

export interface StorageRecord {
  id: string;
  phase: Phase;
  kind: "localStorage" | "sessionStorage" | "indexedDB";
  /** Origin of the frame that wrote. */
  origin: string;
  key: string;
  valueLength: number;
  /** URL of the script on the stack, when the browser gave one. */
  script: string;
  party: Party;
  tracker: boolean;
  t: number;
}

export interface FingerprintRecord {
  id: string;
  phase: Phase;
  /** Which family of API: canvas, webgl, audio, fonts, webrtc, navigator, battery, media-devices. */
  api: string;
  /** The specific members that were called, with counts. */
  calls: Record<string, number>;
  script: string;
  party: Party;
  tracker: boolean;
  /**
   * "likely": the calls match a pattern that has little use other than
   * fingerprinting. "possible": the API was touched and has ordinary uses too.
   */
  signal: "likely" | "possible";
  reason: string;
}

export type CmpId =
  | "onetrust"
  | "cookiebot"
  | "didomi"
  | "quantcast"
  | "usercentrics"
  | "trustarc"
  | "tcf-generic"
  | "heuristic";

/**
 * What happened when the tool tried to make a consent choice.
 *  - verified: a control was clicked AND a machine-readable consent state was read back that matches the choice.
 *  - contradicted: a control was clicked and the state read back does not match the choice.
 *  - unverified: a control was clicked and the banner went away, but no consent state could be read.
 *  - not-found: a banner was seen but no control for this choice was found.
 *  - failed: a control was found and clicking it did not dismiss the banner or threw.
 *  - no-banner: nothing that looks like a consent banner was found.
 *  - skipped: the phase did not run (page blocked, or the run was told not to).
 */
export type ChoiceStatus = "verified" | "contradicted" | "unverified" | "not-found" | "failed" | "no-banner" | "skipped";

export interface TcSummary {
  /** The first and last eight characters. The full string is not recorded unless redaction is off. */
  excerpt: string;
  version: number;
  cmpId: number;
  created: string;
  lastUpdated: string;
  purposesConsent: number[];
  purposesLegitimateInterest: number[];
  specialFeatureOptIns: number[];
  vendorConsentCount: number;
  vendorLegitimateInterestCount: number;
}

export interface ConsentOutcome {
  status: ChoiceStatus;
  /** Which adapter operated the banner. */
  cmp: CmpId | null;
  /** Every platform whose markers were present on the page. */
  detected: CmpId[];
  /** The steps taken, as fixed phrases. Never text copied from the page. */
  steps: string[];
  /** Where the control was: main document, an iframe, a shadow root. */
  location: string | null;
  /** What was read back, in fixed vocabulary. */
  evidence: string[];
  tc: TcSummary | null;
}

export interface Blocked {
  /** Fixed phrase naming the signal that was seen. */
  reason: string;
  status: number | null;
}

export interface PhaseResult {
  phase: Phase;
  ran: boolean;
  /** For reject and accept: what the tool did and whether it could confirm it. */
  consent: ConsentOutcome | null;
  blocked: Blocked | null;
  /** Final URL after redirects, redacted. */
  finalUrl: string | null;
  mainStatus: number | null;
  requests: RequestRecord[];
  cookies: CookieRecord[];
  storage: StorageRecord[];
  fingerprinting: FingerprintRecord[];
  /** Requests the tool refused to let the page make (private addresses). Counted, with hosts. */
  refused: { host: string; reason: string; count: number }[];
  notes: string[];
}

export interface RunResult {
  index: number;
  startedAt: string;
  phases: Record<Phase, PhaseResult>;
}

export interface Environment {
  tool: string;
  toolVersion: string;
  browser: BrowserName;
  browserVersion: string;
  headless: boolean;
  userAgent: string;
  locale: string;
  timezone: string;
  viewport: { width: number; height: number };
  platform: string;
  node: string;
  settleMs: number;
  redacted: boolean;
  /**
   * Whether the browser's process sandbox was on. "on" and "off" are Chromium, which this tool starts
   * with its sandbox and without only when the machine cannot run one. Firefox and WebKit run as
   * Playwright ships them, which this tool does not change or check.
   */
  sandbox: "on" | "off" | "engine default";
  trackerLists: { id: string; commit: string; licence: string }[];
  /** Fixed sentence. Results depend on where the run connected from. */
  vantage: string;
}

/** One line of the summary: something that was seen, and in how many runs. */
export interface Finding {
  id: string;
  phase: Phase;
  kind:
    | "third-party-host"
    | "tracker-host"
    | "cloaked-host"
    | "cookie"
    | "storage"
    | "fingerprinting"
    | "consent"
    | "blocked";
  /** Stable key used to match the same finding across runs. */
  key: string;
  /** What was observed. A fact: counts, hosts, names. */
  observed: string;
  /** What that may mean. Worded as interpretation, absent when there is nothing to add. */
  interpretation?: string;
  /** Ids of the records behind it, from the first run that showed it. */
  evidence: string[];
  /** Runs (by index) in which it appeared. */
  seenInRuns: number[];
  /** True when it appeared in every run that reached this phase. */
  stable: boolean;
}

export interface PhaseTotals {
  ran: boolean;
  requests: number;
  thirdPartyRequests: number;
  trackerRequests: number;
  thirdPartyHosts: string[];
  trackerHosts: string[];
  cloakedHosts: string[];
  cookies: number;
  thirdPartyCookies: number;
  trackerCookies: number;
  storageWrites: number;
  fingerprintingLikely: number;
  fingerprintingPossible: number;
}

export interface Report {
  schema: typeof REPORT_SCHEMA;
  id: string;
  /** The URL as given, redacted. */
  url: string;
  site: string;
  generatedAt: string;
  environment: Environment;
  runs: RunResult[];
  /** Totals per phase, from the first run. Per-run totals are in `stability`. */
  totals: Record<Phase, PhaseTotals>;
  findings: Finding[];
  /** Hosts that show up after reject but were absent before, and the reverse. First run. */
  comparison: PhaseComparison[];
  stability: {
    runs: number;
    perRun: { index: number; totals: Record<Phase, PhaseTotals> }[];
    stableFindings: number;
    unstableFindings: number;
  };
  limits: string[];
}

export interface PhaseComparison {
  from: Phase;
  to: Phase;
  comparable: boolean;
  why?: string;
  hostsOnlyInFrom: string[];
  hostsOnlyInTo: string[];
  hostsInBoth: string[];
  trackerHostsOnlyInTo: string[];
  trackerHostsInBoth: string[];
  cookiesOnlyInTo: string[];
  cookiesInBoth: string[];
  cookiesOnlyInFrom: string[];
}
