import type { BrowserContext, Page } from "playwright";

import { excerpt } from "./redact.js";
import { TcStringError, decodeTcString, describeChoice, type TcString } from "./tcstring.js";
import type { CmpId, TcSummary } from "./types.js";
import { within } from "./within.js";

/**
 * Reading consent state back, and deciding whether it matches the choice
 * that was just made. This is the only place the word "verified" comes from.
 *
 * Everything read from the page here is treated as hostile: each value is
 * narrowed to a boolean, a number or a short string of a known alphabet
 * before it is used, and none of it is copied into a report as text.
 */

/** What the page-side probe returns. All fields optional: a page can define any of these globals as anything. */
interface RawState {
  tc?: { tcString?: unknown; eventStatus?: unknown; cmpId?: unknown; gdprApplies?: unknown } | null;
  tcfApi?: boolean;
  onetrustGroups?: unknown;
  cookiebot?: { hasResponse?: unknown; declined?: unknown; marketing?: unknown; statistics?: unknown; preferences?: unknown } | null;
  didomi?: { enabled?: unknown; disabled?: unknown; vendorsEnabled?: unknown } | null;
  usercentrics?: { total?: unknown; optional?: unknown; optionalOn?: unknown; interacted?: unknown } | null;
  consentMode?: { ad?: unknown; analytics?: unknown; updates?: unknown } | null;
  markers?: Record<string, unknown>;
}

export interface ConsentState {
  tcfApi: boolean;
  tc: { decoded: TcString; raw: string; eventStatus: string; gdprApplies: boolean } | null;
  tcError: string | null;
  onetrust: { on: string[]; off: string[]; closed: boolean } | null;
  cookiebot: { hasResponse: boolean; declined: boolean; marketing: boolean; statistics: boolean; preferences: boolean } | null;
  didomi: { enabled: number; disabled: number; vendorsEnabled: number } | null;
  /** `interacted`: the platform has a visitor's explicit decision on record. Its defaults look like a rejection, so this is what tells them apart. */
  usercentrics: { total: number; optional: number; optionalOn: number; interacted: boolean } | null;
  trustarc: { levels: number[] } | null;
  /** `updates`: how many consent updates have been pushed. A page can push "denied" at load, before anyone chose. */
  consentMode: { ad: string; analytics: string; updates: number } | null;
}

/** Runs in the page. Returns only primitives and small arrays. */
async function probe(): Promise<RawState> {
  const w = window as unknown as Record<string, unknown>;
  const out: RawState = {};
  const safe = <T>(work: () => T): T | undefined => {
    try {
      return work();
    } catch {
      return undefined;
    }
  };

  const tcfapi = w.__tcfapi;
  out.tcfApi = typeof tcfapi === "function";
  if (typeof tcfapi === "function") {
    out.tc = await new Promise<NonNullable<RawState["tc"]> | null>((resolve) => {
      const timer = setTimeout(() => {
        resolve(null);
      }, 1500);
      try {
        (tcfapi as (command: string, version: number, callback: (data: unknown, ok: boolean) => void) => void)(
          "getTCData",
          2,
          (data, ok) => {
            clearTimeout(timer);
            if (!ok || typeof data !== "object" || data === null) {
              resolve(null);
              return;
            }
            const d = data as Record<string, unknown>;
            resolve({ tcString: d.tcString, eventStatus: d.eventStatus, cmpId: d.cmpId, gdprApplies: d.gdprApplies });
          },
        );
      } catch {
        clearTimeout(timer);
        resolve(null);
      }
    });
  }

  out.onetrustGroups = safe(() => w.OnetrustActiveGroups);

  const cookiebot = w.Cookiebot as Record<string, unknown> | undefined;
  if (cookiebot && typeof cookiebot === "object") {
    const consent = (safe(() => cookiebot.consent) ?? {}) as Record<string, unknown>;
    out.cookiebot = {
      hasResponse: safe(() => cookiebot.hasResponse),
      declined: safe(() => cookiebot.declined),
      marketing: consent.marketing,
      statistics: consent.statistics,
      preferences: consent.preferences,
    };
  }

  const didomi = w.Didomi as Record<string, unknown> | undefined;
  if (didomi && typeof didomi === "object") {
    out.didomi = safe(() => {
      const getStatus = didomi.getUserStatus;
      if (typeof getStatus !== "function") return null;
      const status = (getStatus as () => unknown).call(didomi) as {
        purposes?: { consent?: { enabled?: unknown[]; disabled?: unknown[] } };
        vendors?: { consent?: { enabled?: unknown[] } };
      } | null;
      return {
        enabled: status?.purposes?.consent?.enabled?.length,
        disabled: status?.purposes?.consent?.disabled?.length,
        vendorsEnabled: status?.vendors?.consent?.enabled?.length,
      };
    }) ?? null;
  }

  const uc = w.UC_UI as Record<string, unknown> | undefined;
  if (uc && typeof uc === "object") {
    out.usercentrics = safe(() => {
      const list = uc.getServicesBaseInfo;
      if (typeof list !== "function") return null;
      const services = (list as () => unknown).call(uc) as { categorySlug?: unknown; consent?: { status?: unknown; history?: unknown } }[];
      if (!Array.isArray(services)) return null;
      const optional = services.filter((service) => service.categorySlug !== "essential");
      // Services are off by default, which reads the same as a rejection. An explicit entry in a
      // service's consent history, or the platform's own interaction flag, says a visitor decided.
      const explicit = services.some(
        (service) => Array.isArray(service.consent?.history) && (service.consent.history as { type?: unknown }[]).some((entry) => entry.type === "explicit"),
      );
      const flag = safe(() => window.localStorage.getItem("uc_user_interaction")) === "true";
      return {
        total: services.length,
        optional: optional.length,
        optionalOn: optional.filter((service) => service.consent?.status === true).length,
        interacted: explicit || flag,
      };
    }) ?? null;
  }

  // Google consent mode: the last "consent update" command pushed to the data layer.
  const layer = w.dataLayer;
  if (Array.isArray(layer)) {
    for (const entry of layer.slice(-500) as unknown[]) {
      const e = entry as Record<number, unknown> | null;
      if (e && typeof e === "object" && e[0] === "consent" && e[1] === "update" && typeof e[2] === "object" && e[2] !== null) {
        const update = e[2] as Record<string, unknown>;
        out.consentMode = {
          ad: update.ad_storage ?? out.consentMode?.ad,
          analytics: update.analytics_storage ?? out.consentMode?.analytics,
          updates: (typeof out.consentMode?.updates === "number" ? out.consentMode.updates : 0) + 1,
        };
      }
    }
  }
  return out;
}

const bool = (value: unknown): boolean => value === true;
const count = (value: unknown): number => (typeof value === "number" && Number.isInteger(value) && value >= 0 && value < 100_000 ? value : 0);
const word = (value: unknown): string => (typeof value === "string" && /^[a-z_]{1,24}$/.test(value) ? value : "");
const GROUP = /^[A-Za-z0-9_-]{1,24}$/;
/**
 * Group ids as OneTrust writes them: a short prefix and a number ("C0002", "BG12", "4"), or one of its
 * fixed names. Only these are printed. The cookie is the page's to write, and an id is otherwise a free
 * word: a hundred of them, comma-separated, read as a sentence in a line this tool calls its own.
 */
const PRINTABLE_GROUP = /^(?:[A-Za-z]{0,6}[0-9]{1,6}|SSPD_BG|SPD_BG|IAB2?V?2?_[0-9]{1,4})$/;
const TC_EVENTS = new Set(["tcloaded", "cmpuishown", "useractioncomplete"]);
const CONSENT_MODE_VALUES = new Set(["granted", "denied"]);

/** The ids that can be shown, and a count of the rest. */
function printableGroups(ids: string[]): string {
  const shown = ids.filter((id) => PRINTABLE_GROUP.test(id)).slice(0, 20);
  const rest = ids.length - shown.length;
  if (shown.length === 0) return rest === 0 ? "none" : `${rest} with ids not shown`;
  return rest === 0 ? shown.join(", ") : `${shown.join(", ")} and ${rest} with ids not shown`;
}

/** OptanonConsent's groups parameter: "C0001:1,C0002:0". */
export function parseOptanonGroups(cookieValue: string): { on: string[]; off: string[] } | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(cookieValue);
  } catch {
    return null;
  }
  const groups = new URLSearchParams(decoded).get("groups");
  if (!groups) return null;
  const on: string[] = [];
  const off: string[] = [];
  for (const part of groups.split(",").slice(0, 100)) {
    const [id = "", flag = ""] = part.split(":");
    if (!GROUP.test(id)) continue;
    if (flag === "1") on.push(id);
    else if (flag === "0") off.push(id);
  }
  return on.length + off.length > 0 ? { on, off } : null;
}

/** TrustArc's notice_gdpr_prefs cookie: "0:" is required only, "0,1,2:" is everything. */
export function parseTrustArcPrefs(cookieValue: string): number[] | null {
  const match = /^([0-9](?:,[0-9])*)(?::|%3A)?/i.exec(cookieValue);
  if (!match?.[1]) return null;
  return match[1].split(",").map(Number);
}

/** Read every consent signal this tool understands from the page and the cookie jar. */
export async function readConsentState(page: Page, context: BrowserContext): Promise<ConsentState> {
  let raw: RawState = {};
  try {
    raw = await within<RawState>(page.mainFrame().evaluate(probe), 6000, {});
  } catch {
    // Navigating, or the page broke the probe. Cookies can still be read.
  }
  // Only the cookies the page itself would be sent. A consent cookie of the same name on some other
  // site's domain, set by a frame or a request to it, is that site's record and not this one's.
  const cookies = await within(context.cookies(page.url()).catch(() => []), 5000, []);
  const cookie = (name: string): string | null => cookies.find((c) => c.name === name)?.value ?? null;

  const state: ConsentState = {
    tcfApi: bool(raw.tcfApi),
    tc: null,
    tcError: null,
    onetrust: null,
    cookiebot: null,
    didomi: null,
    usercentrics: null,
    trustarc: null,
    consentMode: null,
  };

  const tcString = raw.tc?.tcString;
  if (typeof tcString === "string" && tcString.length > 0) {
    try {
      // Only an explicit false counts as "does not apply": many platforms leave the field out.
      state.tc = { decoded: decodeTcString(tcString), raw: tcString, eventStatus: TC_EVENTS.has(word(raw.tc?.eventStatus)) ? word(raw.tc?.eventStatus) : "unknown", gdprApplies: raw.tc?.gdprApplies !== false };
    } catch (error) {
      state.tcError = error instanceof TcStringError ? error.message : "The TC string could not be decoded.";
    }
  }

  const optanon = cookie("OptanonConsent");
  const groups = optanon ? parseOptanonGroups(optanon) : null;
  if (groups) state.onetrust = { ...groups, closed: cookie("OptanonAlertBoxClosed") !== null };

  if (raw.cookiebot) {
    state.cookiebot = {
      hasResponse: bool(raw.cookiebot.hasResponse),
      declined: bool(raw.cookiebot.declined),
      marketing: bool(raw.cookiebot.marketing),
      statistics: bool(raw.cookiebot.statistics),
      preferences: bool(raw.cookiebot.preferences),
    };
  }
  if (raw.didomi) {
    state.didomi = {
      enabled: count(raw.didomi.enabled),
      disabled: count(raw.didomi.disabled),
      vendorsEnabled: count(raw.didomi.vendorsEnabled),
    };
  }
  if (raw.usercentrics) {
    state.usercentrics = {
      total: count(raw.usercentrics.total),
      optional: count(raw.usercentrics.optional),
      optionalOn: count(raw.usercentrics.optionalOn),
      interacted: bool(raw.usercentrics.interacted),
    };
  }
  const prefs = cookie("notice_gdpr_prefs");
  const levels = prefs ? parseTrustArcPrefs(prefs) : null;
  if (levels) state.trustarc = { levels };
  if (raw.consentMode) {
    // Only the two values consent mode defines. Anything else the page pushed is not repeated.
    const known = (value: unknown): string => (CONSENT_MODE_VALUES.has(word(value)) ? word(value) : "");
    const ad = known(raw.consentMode.ad);
    const analytics = known(raw.consentMode.analytics);
    if (ad || analytics) state.consentMode = { ad, analytics, updates: count(raw.consentMode.updates) };
  }
  return state;
}

/**
 * Everything readable about the consent state, as one comparable string. A
 * choice can only be called verified if this differs before and after the
 * click: a state that was already there is not evidence that the click did anything.
 */
export function signature(state: ConsentState): string {
  return JSON.stringify({
    tc: state.tc ? [state.tc.raw, state.tc.eventStatus] : null,
    onetrust: state.onetrust,
    cookiebot: state.cookiebot,
    didomi: state.didomi,
    usercentrics: state.usercentrics,
    trustarc: state.trustarc,
    consentMode: state.consentMode,
  });
}

export type Judgement = "match" | "mismatch" | "unknown";

export interface Verification {
  judgement: Judgement;
  /** Fixed-vocabulary sentences saying what was read. */
  evidence: string[];
  tc: TcSummary | null;
}

export function summariseTc(tc: TcString, raw: string, keepRaw = false): TcSummary {
  return {
    excerpt: keepRaw ? raw : excerpt(raw),
    version: tc.version,
    cmpId: tc.cmpId,
    created: tc.created.toISOString(),
    lastUpdated: tc.lastUpdated.toISOString(),
    purposesConsent: tc.purposesConsent,
    purposesLegitimateInterest: tc.purposesLegitimateInterest,
    specialFeatureOptIns: tc.specialFeatureOptIns,
    vendorConsentCount: tc.vendorConsents.length,
    vendorLegitimateInterestCount: tc.vendorLegitimateInterests.length,
  };
}

/** Group ids OneTrust uses for strictly necessary cookies in its default templates. */
const ONETRUST_NECESSARY = new Set(["C0001", "1", "BG1", "SSPD_BG"]);

/**
 * Compare what was read with what was chosen. Each signal votes; one
 * mismatch outvotes any number of matches, because a page that says "denied"
 * in one place and "granted" in another has not recorded a rejection.
 */
export function judge(choice: "reject" | "accept", state: ConsentState, cmp: CmpId | null, keepRaw = false): Verification {
  const votes: Judgement[] = [];
  const evidence: string[] = [];
  let tc: TcSummary | null = null;
  const vote = (matches: boolean, sentence: string): void => {
    votes.push(matches ? "match" : "mismatch");
    evidence.push(sentence);
  };

  if (state.tc) {
    const { decoded, raw, eventStatus, gdprApplies } = state.tc;
    tc = summariseTc(decoded, raw, keepRaw);
    const d = describeChoice(decoded);
    const head = `TC string read from __tcfapi and decoded (CMP id ${decoded.cmpId}, event status ${eventStatus})`;
    const settled = eventStatus === "useractioncomplete" || eventStatus === "tcloaded";
    if (!gdprApplies) {
      evidence.push(`${head}: the CMP reports gdprApplies false, so the string is not taken as a record of a choice.`);
    } else if (!settled) {
      evidence.push(`${head}: the CMP has not marked a user action as complete, so the string is not taken as the result of the click.`);
    } else if (choice === "reject") {
      vote(
        !d.anyConsent,
        d.anyConsent
          ? `${head}: consent is set for ${decoded.purposesConsent.length} purposes, ${decoded.vendorConsents.length} vendors and ${decoded.specialFeatureOptIns.length} special features.`
          : `${head}: no purpose, vendor or special feature has consent.`,
      );
      if (d.legitimateInterestRemains) {
        evidence.push(
          `The same string has legitimate interest set for ${decoded.purposesLegitimateInterest.length} purposes and ${decoded.vendorLegitimateInterests.length} vendors.`,
        );
      }
    } else {
      const some = decoded.purposesConsent.length > 0 && decoded.vendorConsents.length > 0;
      vote(some, `${head}: consent is set for ${decoded.purposesConsent.length} purposes and ${decoded.vendorConsents.length} vendors.`);
    }
  } else if (state.tcError) {
    evidence.push(`__tcfapi returned a TC string that could not be decoded: ${state.tcError}`);
  } else if (state.tcfApi) {
    evidence.push("__tcfapi is present but returned no TC string.");
  }

  if (state.onetrust && (cmp === "onetrust" || state.onetrust.closed)) {
    const { on, off, closed } = state.onetrust;
    const optionalOn = on.filter((id) => !ONETRUST_NECESSARY.has(id));
    const head = `OptanonConsent cookie: ${on.length} groups on (${printableGroups(on)}), ${off.length} off`;
    if (!closed) evidence.push(`${head}. OptanonAlertBoxClosed is not set, so OneTrust has not recorded a choice.`);
    else if (choice === "reject") vote(optionalOn.length === 0 && off.length > 0, `${head}.`);
    else vote(off.length === 0 && on.length > 0, `${head}.`);
  }

  if (state.cookiebot && (cmp === "cookiebot" || state.cookiebot.hasResponse)) {
    const c = state.cookiebot;
    const head = `Cookiebot.consent: marketing ${c.marketing}, statistics ${c.statistics}, preferences ${c.preferences}`;
    if (!c.hasResponse) evidence.push(`${head}. Cookiebot.hasResponse is false, so no choice is recorded.`);
    else if (choice === "reject") vote(!c.marketing && !c.statistics && !c.preferences, `${head}.`);
    else vote(c.marketing && c.statistics && c.preferences, `${head}.`);
  }

  if (state.didomi && cmp === "didomi" && state.didomi.enabled + state.didomi.disabled > 0) {
    const d = state.didomi;
    const head = `Didomi.getUserStatus(): ${d.enabled} purposes enabled, ${d.disabled} disabled, ${d.vendorsEnabled} vendors enabled`;
    if (choice === "reject") vote(d.enabled === 0 && d.vendorsEnabled === 0, `${head}.`);
    else vote(d.enabled > 0 && d.disabled === 0, `${head}.`);
  }

  if (state.usercentrics && cmp === "usercentrics" && state.usercentrics.total > 0) {
    const u = state.usercentrics;
    const head = `UC_UI.getServicesBaseInfo(): ${u.optionalOn} of ${u.optional} non-essential services have consent`;
    if (u.optional === 0) evidence.push(`${head}. There is nothing optional to check.`);
    else if (choice === "reject" && u.optionalOn === 0 && !u.interacted) {
      evidence.push(`${head}, and the platform has no explicit decision on record. Services are off by default, so this is not taken as the result of the click.`);
    } else if (choice === "reject") vote(u.optionalOn === 0, `${head}.`);
    else vote(u.optionalOn === u.optional, `${head}.`);
  }

  if (state.trustarc) {
    const levels = state.trustarc.levels;
    const head = `notice_gdpr_prefs cookie: levels ${levels.join(",")}`;
    if (choice === "reject") vote(levels.every((level) => level === 0), `${head}.`);
    else vote(levels.some((level) => level > 0), `${head}.`);
  }

  if (state.consentMode) {
    const { ad, analytics } = state.consentMode;
    const head = `Google consent mode update in dataLayer: ad_storage ${ad || "unset"}, analytics_storage ${analytics || "unset"}`;
    const values = [ad, analytics].filter(Boolean);
    if (choice === "reject") vote(values.every((value) => value === "denied"), `${head}.`);
    else vote(values.some((value) => value === "granted"), `${head}.`);
  }

  const judgement: Judgement = votes.includes("mismatch") ? "mismatch" : votes.includes("match") ? "match" : "unknown";
  return { judgement, evidence, tc };
}
