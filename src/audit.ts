import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { chromium, firefox, webkit, type Browser, type BrowserContext, type LaunchOptions, type Page, type Response } from "playwright";

import { analyse } from "./analyse.js";
import { Classifier, loadCnameTargets, loadTrackerList, registrableDomain } from "./classify.js";
import { makeChoice } from "./consent.js";
import { GuardProxy } from "./guardproxy.js";
import { GuardError, assertAuditable, checkUrl, dnsLookup, type GuardOptions, type Lookup } from "./netguard.js";
import { Recorder, type PhaseCapture } from "./recorder.js";
import { redactUrl } from "./redact.js";
import type { Blocked, BrowserName, ConsentOutcome, Environment, Phase, PhaseResult, Report, RunResult } from "./types.js";
import { within } from "./within.js";

export const TOOL_NAME = "before-consent";
export const TOOL_VERSION = (
  JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }
).version;

export class AuditError extends Error {
  override name = "AuditError";
}

export interface AuditOptions {
  url: string;
  browser?: BrowserName;
  /** How many times to repeat the whole thing. Each run uses fresh profiles. */
  runs?: number;
  /** How long to watch after each page load and each click, in milliseconds. */
  settleMs?: number;
  /** Reload once after rejecting, to see what a page view under the rejection does. */
  reload?: boolean;
  /** Skip the accept phase and its page load. */
  skipAccept?: boolean;
  allowPrivate?: boolean;
  /** Keep query values, cookie values and the TC string in the report. */
  raw?: boolean;
  /** Appended to the browser's own User-Agent, to say who is visiting. */
  userAgentSuffix?: string;
  locale?: string;
  timezone?: string;
  viewport?: { width: number; height: number };
  headless?: boolean;
  /** Path to a tracker list in the shape of data/trackers.json, or "none". */
  trackerList?: string;
  /** DNS servers for CNAME and address lookups, as "ip" or "ip:port". Default: the system's. */
  dnsServers?: string[];
  /** Least time between two page loads on the same host, in milliseconds. */
  hostDelayMs?: number;
  navigationTimeoutMs?: number;
  /** The whole audit is stopped after this long. Default: worked out from the waits above. The tests shorten it. */
  maxDurationMs?: number;
  /** Extra Playwright launch options. The tests use this to point the browser at the fixture server. */
  launch?: LaunchOptions;
  /** Replaces DNS. The tests use this. */
  lookup?: Lookup;
  onProgress?: (message: string) => void;
}

const DEFAULTS = {
  browser: "chromium" as BrowserName,
  runs: 1,
  settleMs: 6000,
  hostDelayMs: 5000,
  navigationTimeoutMs: 45_000,
  viewport: { width: 1366, height: 900 },
};
/** A public site is never loaded more often than this, whatever the caller asks for. */
export const MIN_PUBLIC_DELAY_MS = 2000;
export const MAX_RUNS = 5;

const ENGINES = { chromium, firefox, webkit };
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** When each host was last loaded, across every audit in this process. */
const lastLoad = new Map<string, number>();
async function pace(host: string, delayMs: number): Promise<void> {
  const last = lastLoad.get(host);
  if (last !== undefined) {
    const wait = last + delayMs - Date.now();
    if (wait > 0) await pause(wait);
  }
  lastLoad.set(host, Date.now());
}

/** Statuses that mean the page was not served to us. */
const REFUSAL_STATUS = new Set([401, 403, 407, 429, 451, 503]);
const CHALLENGE_MARKERS: [string, string][] = [
  ["#challenge-form, #challenge-running, #cf-chl-widget, #challenge-stage", "a Cloudflare challenge"],
  ["#px-captcha, .px-captcha-container", "a PerimeterX challenge"],
  ["iframe[src*='captcha-delivery.com']", "a DataDome challenge"],
  ["#sec-if-cpt-container, #sec-cpt-if", "an Akamai challenge"],
  ["iframe[src*='geetest.com']", "a GeeTest challenge"],
];
const CHALLENGE_TITLE = /^\s*(just a moment|attention required|access denied|pardon our interruption|are you a robot|robot check|please verify you are a human|verifying you are human|403 forbidden|blocked)\b/i;

const UNRESPONSIVE = "The page stopped answering the browser, so it could not be looked at for a bot check, and its storage could not be listed. What is reported is what it did until then.";

async function detectBlock(page: Page, response: Response | null, notes: string[]): Promise<Blocked | null> {
  const status = response?.status() ?? null;
  if (status !== null && REFUSAL_STATUS.has(status)) {
    return { reason: `The server answered the page request with HTTP ${status}. That is what a bot check, a rate limit or a regional block looks like from outside.`, status };
  }
  if (status !== null && status >= 400) {
    return { reason: `The server answered the page request with HTTP ${status}, so there was no page to audit.`, status };
  }
  // Every check below asks the page something. A page with a busy main thread answers none of them,
  // and waiting out each one in turn is how a page keeps this tool for minutes.
  if (!(await within(page.evaluate(() => true), 3000, false))) {
    notes.push(UNRESPONSIVE);
    return null;
  }
  for (const [selector, name] of CHALLENGE_MARKERS) {
    const count = await within(page.locator(selector).count(), 3000, 0);
    if (count > 0) return { reason: `The page that loaded shows ${name}, not the site.`, status };
  }
  const title = await within(page.title(), 3000, "");
  if (CHALLENGE_TITLE.test(title)) {
    // A captcha widget on an otherwise ordinary page is not a block. A page with almost nothing but one is.
    const length = await within(page.evaluate(() => document.body.innerText.length), 3000, 10_000);
    if (length < 1500) return { reason: "The page that loaded has the title and size of a bot-check or access-denied page, not the site.", status };
  }
  const captchaOnly = await within(
    page.evaluate(() => {
      const widget = document.querySelector(".g-recaptcha, .h-captcha, .cf-turnstile, iframe[src*='hcaptcha.com'], iframe[src*='recaptcha']");
      return widget !== null && document.body.innerText.length < 600;
    }),
    3000,
    false,
  );
  if (captchaOnly) return { reason: "The page that loaded is a CAPTCHA and little else.", status };
  return null;
}

/** Turn a navigation failure into a fixed phrase. Playwright's message contains the URL, which is not repeated. */
function navigationFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const code = /(net::ERR_[A-Z0-9_]+|NS_ERROR_[A-Z0-9_]+)/.exec(message)?.[1];
  if (code) return `The page did not load (${code}).`;
  if (/timeout/i.test(message)) return "The page did not finish loading before the timeout.";
  return "The page did not load.";
}

function emptyPhase(phase: Phase, note?: string): PhaseResult {
  return {
    phase,
    ran: false,
    consent: null,
    blocked: null,
    finalUrl: null,
    mainStatus: null,
    requests: [],
    cookies: [],
    storage: [],
    fingerprinting: [],
    refused: [],
    notes: note ? [note] : [],
  };
}

function fill(result: PhaseResult, capture: PhaseCapture): void {
  result.ran = true;
  result.requests = capture.requests;
  result.cookies = capture.cookies;
  result.storage = capture.storage;
  result.fingerprinting = capture.fingerprinting;
  result.refused = capture.refused;
  if (capture.refused.length > 0) {
    const total = capture.refused.reduce((sum, entry) => sum + entry.count, 0);
    result.notes.push(`${total} requests from the page were refused by this tool and are not in the request list: ${[...new Set(capture.refused.map((entry) => entry.reason))].join("; ")}.`);
  }
}

interface Settings extends Required<Omit<AuditOptions, "userAgentSuffix" | "locale" | "timezone" | "trackerList" | "dnsServers" | "launch" | "lookup" | "onProgress">> {
  userAgent: string;
  locale: string;
  timezone: string;
}

/** The address rules, plus the proxy that enforces them on every connection when private addresses are off limits. */
interface Guard extends GuardOptions {
  proxy: GuardProxy | null;
}

const REBOUND = "A response reached the browser from a private address without going through this tool's address check. The network was cut, the run was stopped, and what this phase saw was thrown away.";

/** If a response came from a private address, the phase keeps nothing. Returns true when that happened. */
function tainted(session: Session, result: PhaseResult): boolean {
  if (!session.recorder.rebound) return false;
  result.blocked = { reason: REBOUND, status: null };
  result.ran = false;
  result.requests = [];
  result.cookies = [];
  result.storage = [];
  result.fingerprinting = [];
  return true;
}

interface Session {
  context: BrowserContext;
  page: Page;
  recorder: Recorder;
}

async function open(browser: Browser, settings: Settings, classifier: Classifier, guard: Guard, prefix: string): Promise<Session> {
  const context = await browser.newContext({
    userAgent: settings.userAgent,
    locale: settings.locale,
    timezoneId: settings.timezone,
    viewport: settings.viewport,
    // A service worker would make requests the recorder cannot see or refuse.
    serviceWorkers: "block",
    // The tool never grants anything. A prompt is left unanswered, as a careful visitor would.
    permissions: [],
    acceptDownloads: false,
  });
  context.setDefaultTimeout(10_000);
  const recorder = new Recorder(context, prefix, classifier, guard, settings.raw, settings.browser, guard.proxy?.address ?? null);
  if (guard.proxy) {
    guard.proxy.sink = (refusedUrl, reason) => {
      recorder.refuse(refusedUrl, reason);
    };
  }
  await recorder.attach();
  const page = await context.newPage();
  await recorder.watch(page);
  // A dialog would stall the page. Dismissing is the answer that agrees to nothing.
  page.on("dialog", (dialog) => {
    void dialog.dismiss().catch(() => undefined);
  });
  return { context, page, recorder };
}

/** Load the page and watch it for the settle time. Returns what stopped it, if anything did. */
async function load(session: Session, url: URL, settings: Settings, result: PhaseResult): Promise<boolean> {
  await pace(registrableDomain(url.hostname) || url.hostname, settings.hostDelayMs);
  let response: Response | null;
  try {
    response = await session.page.goto(url.href, { waitUntil: "commit", timeout: settings.navigationTimeoutMs });
  } catch (error) {
    result.blocked = { reason: navigationFailure(error), status: null };
    return false;
  }
  // The server answered. A page whose parsing then stalls on one stuck script is slow, not blocked:
  // a visitor would be looking at it. Wait for the document, and carry on with a note if it never finishes.
  const parsed = await session.page
    .waitForLoadState("domcontentloaded", { timeout: settings.navigationTimeoutMs })
    .then(() => true)
    .catch(() => false);
  if (!parsed) {
    result.notes.push(
      `The document had not finished parsing after ${Math.round(settings.navigationTimeoutMs / 1000)} seconds. What is reported is what had happened by then, and a notice further down the page may have been missed.`,
    );
  }
  // "load" can take forever on a page with a stuck ad slot. Wait for it, but not past the settle time.
  if (parsed) await session.page.waitForLoadState("load", { timeout: Math.max(settings.settleMs, 5000) }).catch(() => undefined);
  await pause(settings.settleMs);
  result.mainStatus = response?.status() ?? null;
  result.finalUrl = redactUrl(session.page.url(), settings.raw).url;
  result.blocked = await detectBlock(session.page, response, result.notes);
  if (session.recorder.rebound) result.blocked = { reason: REBOUND, status: null };
  return result.blocked === null;
}

async function runOnce(browser: Browser, url: URL, settings: Settings, classifier: Classifier, guard: Guard, index: number, progress: (message: string) => void): Promise<RunResult> {
  const run: RunResult = {
    index,
    startedAt: new Date().toISOString(),
    phases: { before: emptyPhase("before"), reject: emptyPhase("reject"), accept: emptyPhase("accept") },
  };
  const { before, reject, accept } = run.phases;
  const skipped = (why: string): ConsentOutcome => ({ status: "skipped", cmp: null, detected: [], steps: [], location: null, evidence: [why], tc: null });
  const choiceOptions = { bannerTimeoutMs: Math.min(5000, Math.max(1500, settings.settleMs)), keepRaw: settings.raw };

  // ---- profile A: before, then reject --------------------------------------
  progress(`run ${index}: loading the page in a clean profile`);
  const a = await open(browser, settings, classifier, guard, `${index}a`);
  try {
    a.recorder.start("before");
    const loaded = await load(a, url, settings, before);
    if (!loaded) {
      // Blocked or broken. Report that and stop: no retry, no second profile.
      const capture = await a.recorder.capture("before");
      before.refused = capture.refused;
      if (!a.recorder.rebound) {
        before.requests = capture.requests;
        before.notes.push("The requests listed are what happened before the page was found to be blocked. They are not an audit of the site.");
      }
      reject.consent = skipped("The page did not load, so nothing was clicked.");
      accept.consent = skipped("The page did not load, so nothing was clicked.");
      return run;
    }
    fill(before, await a.recorder.capture("before"));
    if (tainted(a, before)) {
      reject.consent = skipped("The run was stopped, so nothing was clicked.");
      accept.consent = skipped("The run was stopped, so nothing was clicked.");
      return run;
    }
    if (a.recorder.wasTruncated) before.notes.push("The page made more requests than this tool records in one profile. The list is cut off.");

    progress(`run ${index}: looking for a consent notice and a way to reject`);
    a.recorder.start("reject");
    reject.consent = await makeChoice(a.page, a.context, "reject", choiceOptions);
    const clicked = ["verified", "contradicted", "unverified", "failed"].includes(reject.consent.status);
    if (clicked) {
      await pause(settings.settleMs);
      if (settings.reload && reject.consent.status !== "failed") {
        progress(`run ${index}: reloading once to see a page view after the rejection`);
        const reloadResult = emptyPhase("reject");
        const ok = await load(a, url, settings, reloadResult);
        reject.finalUrl = reloadResult.finalUrl;
        reject.mainStatus = reloadResult.mainStatus;
        if (!ok) {
          // Blocked means stop, here as on the first load. What the click did is kept; the phase is marked incomplete.
          reject.blocked = reloadResult.blocked;
          reject.notes.push("The reload after rejecting was blocked or did not complete, so this phase is incomplete: it covers the click and the wait after it only. The run stopped there.");
        } else reject.notes.push("This phase covers the click, the wait after it, and one reload of the page.");
      } else {
        reject.notes.push("This phase covers the click and the wait after it. The page was not reloaded.");
      }
      const blockedReload = reject.blocked;
      fill(reject, await a.recorder.capture("reject"));
      if (tainted(a, reject) || blockedReload) {
        accept.consent = skipped("The run was stopped in the reject phase, so the page was not loaded again.");
        return run;
      }
    } else {
      // Nothing was clicked, so there is no "after reject" to report.
      await a.recorder.capture("reject");
      reject.notes.push("Nothing was clicked, so this phase has no observations. Only the before phase describes this page.");
    }
  } finally {
    await a.recorder.detach();
    await within(a.context.close().catch(() => undefined), 5000, undefined);
  }

  // ---- profile B: accept ----------------------------------------------------
  const status = reject.consent.status;
  if (settings.skipAccept) {
    accept.consent = skipped("The run was told to skip the accept phase.");
    return run;
  }
  if (status === "no-banner") {
    accept.consent = { ...skipped("No consent notice was found in the first profile, so the page was not loaded again to accept one."), status: "no-banner" };
    return run;
  }
  progress(`run ${index}: loading the page in a second clean profile to accept`);
  const b = await open(browser, settings, classifier, guard, `${index}b`);
  try {
    b.recorder.start("discard");
    const loaded = await load(b, url, settings, accept);
    if (!loaded) {
      accept.consent = skipped("The page did not load in the second profile, so nothing was clicked.");
      return run;
    }
    // What this profile stored before the click belongs to the stretch that is not listed.
    await b.recorder.baseline();
    b.recorder.start("accept");
    accept.consent = await makeChoice(b.page, b.context, "accept", choiceOptions);
    if (["verified", "contradicted", "unverified", "failed"].includes(accept.consent.status)) {
      await pause(settings.settleMs);
      fill(accept, await b.recorder.capture("accept"));
      if (tainted(b, accept)) return run;
      accept.notes.push(
        `This phase covers the click and the wait after it, in a second clean profile. The ${b.recorder.discarded} requests that profile made before the click are not listed; the before phase is the first profile's.`,
      );
    } else {
      accept.notes.push("Nothing was clicked, so this phase has no observations.");
    }
  } finally {
    await b.recorder.detach();
    await within(b.context.close().catch(() => undefined), 5000, undefined);
  }
  return run;
}

const WEBKIT_LIMIT =
  "This run used WebKit, which sends WebSockets and WebRTC around this tool's address check. So the page was given no WebSocket that connects, no WebRTC and no workers. A page that uses them behaved differently here than in a visitor's browser, and a script that fingerprints with WebRTC was not seen doing it.";
const NO_SANDBOX_LIMIT =
  "Chromium's sandbox could not be started on this machine, so the browser ran without it. A page that can exploit the browser is then one step from the account that ran this tool.";

export const LIMITS: string[] = [
  "One vantage point. The run connected from this machine's network, with no proxy. A site can serve a different banner, or none, to a visitor from another country.",
  "One visit, by an automated browser. Sites vary from visit to visit (ad auctions, A/B tests) and some treat automated browsers differently. Use several runs and read the stability column.",
  "Only what the browser did. Tracking done server to server, after the first-party request, is invisible from here.",
  "\"Verified\" means a consent state was read back from the page or its cookies and it matched the choice. It does not mean every vendor honoured it.",
  "\"Unverified\" means a control was clicked and the notice closed, and nothing machine-readable said what was recorded.",
  "Tracker classification is a list lookup. A host missing from the list is not thereby harmless, and a host on it may be doing something ordinary on this page.",
  "Fingerprinting detection is a heuristic over API calls. It cannot see what a script did with the values, and scripts can detect that the APIs are wrapped.",
  "The page was not scrolled, clicked (other than the consent control) or logged in to. Things that load on interaction were not seen.",
  "Service workers were blocked so that every request could be recorded. A site that depends on one may behave differently.",
  "Nothing here is a legal conclusion.",
];

/** Run the audit. Throws GuardError for a URL it will not load and AuditError for a run it could not start. */
export async function audit(options: AuditOptions): Promise<Report> {
  const allowPrivate = options.allowPrivate ?? false;
  const lookup = options.lookup ?? dnsLookup(options.dnsServers);
  const guard: Guard = { allowPrivate, lookup, proxy: null };
  const url = await assertAuditable(options.url, guard);
  if (options.timezone !== undefined) {
    try {
      new Intl.DateTimeFormat("en", { timeZone: options.timezone });
    } catch {
      throw new GuardError("That is not a timezone this machine knows. Use an IANA name such as Europe/Paris.");
    }
  }

  const runs = Math.min(MAX_RUNS, Math.max(1, Math.floor(options.runs ?? DEFAULTS.runs)));
  const settleMs = Math.min(60_000, Math.max(200, Math.floor(options.settleMs ?? DEFAULTS.settleMs)));
  // The floor on the delay is lifted only for sites on the caller's own network.
  const requestedDelay = Math.max(0, Math.floor(options.hostDelayMs ?? DEFAULTS.hostDelayMs));
  // "Own network" is decided by where the page is, not by the flag: --allow-private does not make a public site fair game.
  const targetIsPublic = allowPrivate ? (await checkUrl(url.href, { allowPrivate: false, lookup })).allowed : true;
  const hostDelayMs = targetIsPublic ? Math.max(MIN_PUBLIC_DELAY_MS, requestedDelay) : requestedDelay;
  const browserName = options.browser ?? DEFAULTS.browser;
  const progress = options.onProgress ?? (() => undefined);

  const trackers = loadTrackerList(options.trackerList);
  const cnameTargets = loadCnameTargets();
  const classifier = new Classifier(url.hostname, trackers, cnameTargets, lookup);

  // Unless private addresses are allowed, the browser reaches the network only through a proxy in this
  // process that checks and pins the address of every connection: redirects, workers and sockets included.
  let launch: LaunchOptions = { ...options.launch };
  if (!allowPrivate) {
    guard.proxy = new GuardProxy({ guard, upstream: options.launch?.proxy?.server });
    await guard.proxy.start();
    launch = {
      ...launch,
      // "<-loopback>" makes Chromium send even loopback requests to the proxy, where they are refused.
      // It is given to Chromium only. WebKit, handed a bypass list with anything in it, follows a redirect
      // to a loopback address without the proxy: a script on 127.0.0.1 was fetched and run that way in 0.1.0.
      // With no list, WebKit sends loopback to the proxy like everything else. Firefox uses the preference below.
      proxy: { server: guard.proxy.url, ...(browserName === "chromium" ? { bypass: "<-loopback>" } : {}) },
      // WebRTC can send UDP that no HTTP proxy sees. Keep it to what goes through the proxy, which is nothing.
      ...(browserName === "chromium" ? { args: [...(launch.args ?? []), "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"] } : {}),
      ...(browserName === "firefox"
        ? {
            firefoxUserPrefs: {
              ...launch.firefoxUserPrefs,
              "network.proxy.allow_hijacking_localhost": true,
              "media.peerconnection.ice.proxy_only": true,
              "media.peerconnection.ice.default_address_only": true,
            },
          }
        : {}),
    };
  }
  // Playwright starts Chromium with --no-sandbox unless told otherwise. This tool exists to load pages
  // nobody vouches for, so it asks for the sandbox, and says so in the report when the machine cannot give one.
  let sandbox: Environment["sandbox"] = browserName === "chromium" ? "on" : "engine default";
  const start = (withSandbox: boolean): Promise<Browser> =>
    ENGINES[browserName].launch({ headless: options.headless ?? true, ...launch, ...(browserName === "chromium" ? { chromiumSandbox: withSandbox } : {}) });
  const missing = (error: unknown): boolean => /Executable doesn't exist|playwright install/i.test(error instanceof Error ? error.message : String(error));
  let browser: Browser;
  try {
    try {
      browser = await start(options.launch?.chromiumSandbox ?? true);
      if (options.launch?.chromiumSandbox === false) sandbox = "off";
    } catch (error) {
      if (browserName !== "chromium" || missing(error) || options.launch?.chromiumSandbox !== undefined) throw error;
      // A container, a root user, or a kernel that restricts user namespaces. Run without, and say so.
      browser = await start(false);
      sandbox = "off";
      progress("Chromium's sandbox could not be started on this machine. The browser is running without it, and the report says so.");
    }
  } catch (error) {
    await guard.proxy?.close();
    if (missing(error)) {
      throw new AuditError(`The ${browserName} browser is not installed. Run: npx playwright install ${browserName}`);
    }
    throw new AuditError(`The ${browserName} browser could not be started.`);
  }

  // A page can stall a browser in more ways than there are timeouts for. Each wait below has its own limit;
  // this is the limit on all of them together, so that one audit cannot hold the process, or the MCP server's queue, for good.
  const navigationTimeoutMs = options.navigationTimeoutMs ?? DEFAULTS.navigationTimeoutMs;
  const ceiling = Math.max(1000, Math.floor(options.maxDurationMs ?? runs * 3 * (hostDelayMs + 2 * navigationTimeoutMs + 3 * settleMs + 150_000)));
  const clock = { expired: false };
  const watchdog = setTimeout(() => {
    clock.expired = true;
    // Closing the browser makes everything still waiting on it fail at once.
    void browser.close().catch(() => undefined);
  }, ceiling);
  const stopped = (): AuditError =>
    new AuditError(`The audit was stopped after ${ceiling < 120_000 ? `${Math.round(ceiling / 1000)} seconds` : `${Math.round(ceiling / 60_000)} minutes`}, its limit for these settings. The page, or this machine, kept the browser from finishing.`);

  try {
    // Ask the browser what it calls itself, so a suffix can be added without inventing the rest.
    const probe = await browser.newContext();
    const probePage = await probe.newPage();
    const [defaultAgent, defaultTimezone, defaultLocale] = await probePage.evaluate((): [string, string, string] => [
      navigator.userAgent,
      Intl.DateTimeFormat().resolvedOptions().timeZone,
      navigator.language,
    ]);
    await probe.close();
    const suffix = options.userAgentSuffix?.replace(/[^\x20-\x7e]/g, "").slice(0, 200).trim();
    const settings: Settings = {
      url: url.href,
      browser: browserName,
      runs,
      settleMs,
      reload: options.reload ?? true,
      skipAccept: options.skipAccept ?? false,
      allowPrivate,
      raw: options.raw ?? false,
      headless: options.headless ?? true,
      hostDelayMs,
      navigationTimeoutMs,
      maxDurationMs: ceiling,
      viewport: options.viewport ?? DEFAULTS.viewport,
      userAgent: suffix ? `${defaultAgent} ${suffix}` : defaultAgent,
      locale: options.locale ?? defaultLocale,
      timezone: options.timezone ?? defaultTimezone,
    };

    const results: RunResult[] = [];
    for (let index = 1; index <= runs; index++) {
      const run = await runOnce(browser, url, settings, classifier, guard, index, progress);
      if (clock.expired) throw stopped();
      results.push(run);
      // Blocked means stop, in whichever phase it happened. Asking again is what the block was for.
      if (run.phases.before.blocked || run.phases.reject.blocked || run.phases.accept.blocked) break;
    }

    const environment: Environment = {
      tool: TOOL_NAME,
      toolVersion: TOOL_VERSION,
      browser: browserName,
      browserVersion: browser.version(),
      headless: settings.headless,
      userAgent: settings.userAgent,
      locale: settings.locale,
      timezone: settings.timezone,
      viewport: settings.viewport,
      platform: `${process.platform} ${process.arch}`,
      node: process.version,
      settleMs,
      redacted: !settings.raw,
      sandbox,
      trackerLists: [
        { id: "duckduckgo-tracker-blocklists", commit: trackers.commit, licence: trackers.licence },
        { id: "adguard-cname-trackers", commit: cnameTargets.commit, licence: cnameTargets.licence },
      ],
      vantage: options.launch?.proxy
        ? "Run through a proxy handed to the browser by this project's test hook. The requests did not come from this machine's own network."
        : "Run from the user's own machine and network. This tool adds no outside proxy or VPN; its own address check connects directly. The network location is not recorded. Results depend on it.",
    };
    return analyse({
      id: randomUUID(),
      url: redactUrl(url.href, settings.raw).url,
      site: classifier.site,
      generatedAt: new Date().toISOString(),
      environment,
      runs: results,
      limits: [...LIMITS, ...(browserName === "webkit" && !allowPrivate ? [WEBKIT_LIMIT] : []), ...(sandbox === "off" ? [NO_SANDBOX_LIMIT] : [])],
    });
  } catch (error) {
    if (clock.expired) throw stopped();
    throw error;
  } finally {
    clearTimeout(watchdog);
    await within(browser.close().catch(() => undefined), 15_000, undefined);
    await guard.proxy?.close();
  }
}

export { GuardError };
