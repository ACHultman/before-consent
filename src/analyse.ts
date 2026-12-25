import {
  PHASES,
  REPORT_SCHEMA,
  type Environment,
  type Finding,
  type Phase,
  type PhaseComparison,
  type PhaseResult,
  type PhaseTotals,
  type Report,
  type RequestRecord,
  type RunResult,
} from "./types.js";

/**
 * Turns recorded runs into a report: totals, findings, comparisons between
 * phases, and which findings held across runs. No I/O. Everything here is a
 * function of the records.
 *
 * A finding has two parts on purpose. `observed` is what the browser did,
 * with counts and names. `interpretation` is what that might mean, and is
 * worded as a possibility.
 */

const uniq = <T>(values: T[]): T[] => [...new Set(values)];
/** A page-chosen name inside a sentence of this tool's: quoted, with any quotation mark or backslash in it escaped. */
const quoted = (name: string): string => JSON.stringify(name);
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

export function totalsOf(phase: PhaseResult): PhaseTotals {
  const third = phase.requests.filter((r) => r.classification.party !== "first");
  const trackers = phase.requests.filter((r) => r.classification.tracker);
  return {
    ran: phase.ran,
    requests: phase.requests.length,
    thirdPartyRequests: third.length,
    trackerRequests: trackers.length,
    thirdPartyHosts: uniq(third.map((r) => r.host)).sort(),
    trackerHosts: uniq(trackers.map((r) => r.host)).sort(),
    cloakedHosts: uniq(phase.requests.filter((r) => r.classification.party === "first-cloaked").map((r) => r.host)).sort(),
    cookies: phase.cookies.length,
    thirdPartyCookies: phase.cookies.filter((c) => c.party !== "first").length,
    trackerCookies: phase.cookies.filter((c) => c.tracker || c.setByTracker).length,
    storageWrites: phase.storage.length,
    fingerprintingLikely: phase.fingerprinting.filter((f) => f.signal === "likely").length,
    fingerprintingPossible: phase.fingerprinting.filter((f) => f.signal === "possible").length,
  };
}

const WHEN: Record<Phase, string> = {
  before: "before any interaction with the page",
  reject: "after the reject control was clicked",
  accept: "after the accept control was clicked",
};

function lifetime(seconds: number | null): string {
  if (seconds === null) return "for the browser session";
  if (seconds < 3600) return `for ${Math.max(1, Math.round(seconds / 60))} minutes`;
  if (seconds < 172_800) return `for ${Math.round(seconds / 3600)} hours`;
  if (seconds < 86_400 * 60) return `for ${Math.round(seconds / 86_400)} days`;
  return `for ${Math.round(seconds / (86_400 * 30))} months`;
}

type Draft = Omit<Finding, "id" | "seenInRuns" | "stable">;

function hostFindings(phase: PhaseResult): Draft[] {
  const byHost = new Map<string, RequestRecord[]>();
  for (const request of phase.requests) {
    if (request.classification.party === "first") continue;
    const list = byHost.get(request.host) ?? [];
    list.push(request);
    byHost.set(request.host, list);
  }
  const drafts: Draft[] = [];
  for (const [host, requests] of byHost) {
    const first = requests[0];
    if (!first) continue;
    const c = first.classification;
    const tracker = requests.some((r) => r.classification.tracker);
    const withCookies = requests.filter((r) => r.sentCookies.length > 0).length;
    const setters = requests.filter((r) => r.setCookies.length > 0).length;
    const detail = [
      c.owner ? `Owner per the list: ${c.owner}.` : "",
      c.categories?.length ? `Categories per the list: ${c.categories.join(", ")}.` : "",
      withCookies > 0 ? `${plural(withCookies, "request")} carried cookies.` : "",
      setters > 0 ? `${plural(setters, "response")} set cookies.` : "",
    ]
      .filter(Boolean)
      .join(" ");
    const evidence = requests.slice(0, 5).map((r) => r.id);
    if (c.party === "first-cloaked") {
      drafts.push({
        phase: phase.phase,
        kind: "cloaked-host",
        key: `${phase.phase}|cloaked-host|${host}`,
        observed: `${plural(requests.length, "request")} to ${host} ${WHEN[phase.phase]}. The name is a subdomain of the site, and DNS says it is an alias: ${[host, ...(c.cnameChain ?? [])].join(" → ")}. ${detail}`.trim(),
        interpretation:
          "A first-party name that points at a third party's servers is often called CNAME cloaking. Browsers and blockers that go by the name treat these requests, and their cookies, as the site's own.",
        evidence,
      });
    } else if (tracker) {
      drafts.push({
        phase: phase.phase,
        kind: "tracker-host",
        key: `${phase.phase}|tracker-host|${host}`,
        observed: `${plural(requests.length, "request")} to ${host} ${WHEN[phase.phase]}. ${detail} Matched list entry: ${c.matched?.domain ?? c.registrableDomain}.`,
        interpretation:
          phase.phase === "accept"
            ? "Expected after accepting. Listed here so the phases can be compared."
            : phase.phase === "before"
              ? "The list marks this host as a tracker. A request to it before any choice was made is the pattern this tool exists to show. Whether it needed consent depends on what it does, which a request log cannot settle."
              : "The list marks this host as a tracker, and it was contacted after the rejection. Whether that request needed consent depends on what it does, which a request log cannot settle.",
        evidence,
      });
    } else {
      drafts.push({
        phase: phase.phase,
        kind: "third-party-host",
        key: `${phase.phase}|third-party-host|${host}`,
        observed: `${plural(requests.length, "request")} to ${host} ${WHEN[phase.phase]}. Not marked as a tracker by the list. ${detail}`.trim(),
        evidence,
      });
    }
  }
  return drafts;
}

function otherFindings(phase: PhaseResult): Draft[] {
  const drafts: Draft[] = [];
  for (const cookie of phase.cookies) {
    const who = cookie.party === "first" ? "the site's own domain" : cookie.party === "first-cloaked" ? "a cloaked first-party name" : "a third-party domain";
    const source =
      cookie.setByRequests.length > 0
        ? "Set by a response header."
        : cookie.setByScripts.length > 0
          ? `Written by script: ${cookie.setByScripts.slice(0, 2).join(", ")}.`
          : "How it was set was not seen.";
    const draft: Draft = {
      phase: phase.phase,
      kind: "cookie",
      key: `${phase.phase}|cookie|${cookie.domain}|${cookie.name}`,
      observed: `Cookie ${quoted(cookie.name)} on ${cookie.domain} (${who}) was in the jar ${WHEN[phase.phase]}, kept ${lifetime(cookie.lifetimeSeconds)}, value ${cookie.valueLength} characters. ${source}${cookie.owner ? ` Domain owner per the list: ${cookie.owner}.` : ""}`,
      evidence: [cookie.id, ...cookie.setByRequests],
    };
    if (cookie.tracker && phase.phase !== "accept") draft.interpretation = "The cookie's domain is marked as a tracker by the list.";
    else if (cookie.setByTracker && phase.phase !== "accept") {
      draft.interpretation =
        "A first-party cookie written by a script from a host the list marks as a tracker. This is how trackers keep an identifier now that browsers restrict third-party cookies.";
    }
    else if (cookie.party === "first" && cookie.lifetimeSeconds !== null && cookie.lifetimeSeconds > 86_400 * 30 && cookie.valueLength >= 16 && phase.phase !== "accept") {
      draft.interpretation = "A long-lived first-party cookie with a value long enough to be an identifier. It may equally be a preference or the consent record itself.";
    }
    drafts.push(draft);
  }
  for (const write of phase.storage) {
    drafts.push({
      phase: phase.phase,
      kind: "storage",
      key: `${phase.phase}|storage|${write.kind}|${write.origin}|${write.key}`,
      observed: `${write.kind} key ${quoted(write.key)} was written on ${write.origin} ${WHEN[phase.phase]}${write.kind === "indexedDB" ? " (a database was opened)" : `, ${write.valueLength} characters`}.${write.script ? ` Script on the stack: ${write.script}.` : ""}`,
      ...(write.tracker ? { interpretation: "The script that wrote it is served from a host the list marks as a tracker." } : {}),
      evidence: [write.id],
    });
  }
  for (const fp of phase.fingerprinting) {
    const calls = Object.entries(fp.calls)
      .map(([member, n]) => `${member} ×${n}`)
      .join(", ");
    drafts.push({
      phase: phase.phase,
      kind: "fingerprinting",
      key: `${phase.phase}|fingerprinting|${fp.api}|${fp.script}`,
      observed: `Script ${fp.script} called ${fp.api} APIs ${WHEN[phase.phase]}: ${calls}.`,
      interpretation: `${fp.signal === "likely" ? "Likely fingerprinting" : "Possibly fingerprinting"}. ${fp.reason} This is a heuristic.`,
      evidence: [fp.id],
    });
  }
  return drafts;
}

function consentFinding(phase: PhaseResult): Draft | null {
  const consent = phase.consent;
  if (!consent || phase.phase === "before") return null;
  const choice = phase.phase;
  const via = consent.cmp ? ` (${consent.cmp}${consent.location ? `, ${consent.location}` : ""})` : "";
  const observed: Record<typeof consent.status, string> = {
    verified: `The ${choice} control was clicked${via}, and the consent state read back afterwards matches.`,
    contradicted: `The ${choice} control was clicked${via}, and the consent state read back afterwards does NOT match that choice.`,
    unverified: `A control labelled as ${choice} was clicked${via} and the notice closed. No consent state could be read back.`,
    failed: `A control for ${choice} was clicked${via}, but the notice stayed open and no consent state was recorded.`,
    "not-found": `A consent notice appears to be present, but no control for ${choice} could be found.`,
    "no-banner": "No consent notice was found.",
    skipped: "This phase did not run.",
  };
  const interpretation: Partial<Record<typeof consent.status, string>> = {
    contradicted: "The page recorded something other than what was clicked. The evidence lines say which signal disagreed.",
    unverified: `Treat the ${choice} phase as "a button was pressed", not as "the choice was recorded".`,
    "not-found": "Only the before phase describes this page. That is a limit of this tool, not a finding about the site.",
    "no-banner":
      "The site may not show a notice to this visitor (region, or it does not use one), or it uses one this tool does not recognise. Only the before phase is reported.",
  };
  const text = interpretation[consent.status];
  return {
    phase: phase.phase,
    kind: "consent",
    key: `${phase.phase}|consent|${consent.status}`,
    observed: [observed[consent.status], ...consent.evidence].join(" "),
    ...(text ? { interpretation: text } : {}),
    evidence: [],
  };
}

function findingsOf(run: RunResult): Draft[] {
  const drafts: Draft[] = [];
  for (const name of PHASES) {
    const phase = run.phases[name];
    if (phase.blocked) {
      drafts.push({
        phase: name,
        kind: "blocked",
        key: `${name}|blocked`,
        observed: phase.blocked.reason,
        interpretation: "The tool stops here. It does not retry and does not try to get past the check.",
        evidence: [],
      });
    }
    const consent = consentFinding(phase);
    if (consent) drafts.push(consent);
    if (!phase.ran) continue;
    drafts.push(...hostFindings(phase), ...otherFindings(phase));
  }
  return drafts;
}

const ORDER: Record<Finding["kind"], number> = {
  blocked: 0,
  consent: 1,
  "cloaked-host": 2,
  "tracker-host": 3,
  fingerprinting: 4,
  cookie: 5,
  storage: 6,
  "third-party-host": 7,
};

export function compare(run: RunResult, from: Phase, to: Phase): PhaseComparison {
  const a = run.phases[from];
  const b = run.phases[to];
  const empty: PhaseComparison = {
    from,
    to,
    comparable: false,
    hostsOnlyInFrom: [],
    hostsOnlyInTo: [],
    hostsInBoth: [],
    trackerHostsOnlyInTo: [],
    trackerHostsInBoth: [],
    cookiesOnlyInTo: [],
    cookiesInBoth: [],
    cookiesOnlyInFrom: [],
  };
  if (!a.ran || !b.ran) {
    return { ...empty, why: `The ${!a.ran ? from : to} phase has no observations, so there is nothing to compare.` };
  }
  const hosts = (phase: PhaseResult): Set<string> => new Set(phase.requests.filter((r) => r.classification.party !== "first").map((r) => r.host));
  const trackers = (phase: PhaseResult): Set<string> => new Set(phase.requests.filter((r) => r.classification.tracker).map((r) => r.host));
  const cookies = (phase: PhaseResult): Set<string> => new Set(phase.cookies.map((c) => `${c.name} @ ${c.domain}`));
  const only = (x: Set<string>, y: Set<string>): string[] => [...x].filter((v) => !y.has(v)).sort();
  const both = (x: Set<string>, y: Set<string>): string[] => [...x].filter((v) => y.has(v)).sort();
  const result: PhaseComparison = {
    ...empty,
    comparable: true,
    hostsOnlyInFrom: only(hosts(a), hosts(b)),
    hostsOnlyInTo: only(hosts(b), hosts(a)),
    hostsInBoth: both(hosts(a), hosts(b)),
    trackerHostsOnlyInTo: only(trackers(b), trackers(a)),
    trackerHostsInBoth: both(trackers(a), trackers(b)),
    cookiesOnlyInTo: only(cookies(b), cookies(a)),
    cookiesInBoth: both(cookies(a), cookies(b)),
    cookiesOnlyInFrom: only(cookies(a), cookies(b)),
  };
  // Either side of the comparison can be a choice. If any of them was not verified, say so.
  const unverified = [from === "before" ? null : a.consent?.status, to === "before" ? null : b.consent?.status].filter(
    (status): status is NonNullable<typeof status> => status != null && status !== "verified",
  );
  if (unverified.length > 0) {
    result.why = `The consent choice in this comparison was not verified (${unverified.join(", ")}). Read the differences as "after a click", not "after a recorded choice".`;
  }
  if (a.blocked ?? b.blocked) {
    result.why = `${result.why ? `${result.why} ` : ""}One of the phases was cut short by a block, so it is incomplete.`;
  }
  return result;
}

export interface AnalyseInput {
  id: string;
  url: string;
  site: string;
  generatedAt: string;
  environment: Environment;
  runs: RunResult[];
  limits: string[];
}

export function analyse(input: AnalyseInput): Report {
  const { runs } = input;
  const first = runs[0];
  if (!first) throw new Error("A report needs at least one run.");

  // Match findings across runs by key. The text and evidence come from the first run that showed each.
  const merged = new Map<string, Finding>();
  for (const run of runs) {
    for (const draft of findingsOf(run)) {
      const existing = merged.get(draft.key);
      if (existing) existing.seenInRuns.push(run.index);
      else merged.set(draft.key, { ...draft, id: "", seenInRuns: [run.index], stable: false });
    }
  }
  // A finding is stable when every run that could have shown it did.
  const reached = (phase: Phase, kind: Finding["kind"]): number[] =>
    runs.filter((run) => (kind === "consent" || kind === "blocked" ? true : run.phases[phase].ran)).map((run) => run.index);
  const findings = [...merged.values()].sort(
    (a, b) => PHASES.indexOf(a.phase) - PHASES.indexOf(b.phase) || ORDER[a.kind] - ORDER[b.kind] || a.key.localeCompare(b.key),
  );
  findings.forEach((finding, index) => {
    finding.id = `F${index + 1}`;
    finding.seenInRuns = uniq(finding.seenInRuns);
    finding.stable = reached(finding.phase, finding.kind).every((run) => finding.seenInRuns.includes(run));
  });

  const totals = (run: RunResult): Record<Phase, PhaseTotals> => ({
    before: totalsOf(run.phases.before),
    reject: totalsOf(run.phases.reject),
    accept: totalsOf(run.phases.accept),
  });

  return {
    schema: REPORT_SCHEMA,
    id: input.id,
    url: input.url,
    site: input.site,
    generatedAt: input.generatedAt,
    environment: input.environment,
    runs,
    totals: totals(first),
    findings,
    comparison: [compare(first, "before", "reject"), compare(first, "before", "accept"), compare(first, "reject", "accept")],
    stability: {
      runs: runs.length,
      perRun: runs.map((run) => ({ index: run.index, totals: totals(run) })),
      stableFindings: findings.filter((f) => f.stable).length,
      unstableFindings: findings.filter((f) => !f.stable).length,
    },
    limits: input.limits,
  };
}
