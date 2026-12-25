import * as z from "zod/v4";

import type { Phase, PhaseResult, Report } from "./types.js";

/**
 * A budget is a site owner's statement of what a page may do before consent
 * and after a rejection. The check compares a report with it and lists every
 * way the report is over.
 */

const limits = z.strictObject({
  maxThirdPartyRequests: z.number().int().min(0).optional().describe("Most requests to hosts outside the site's registrable domain."),
  maxThirdPartyHosts: z.number().int().min(0).optional(),
  maxTrackerRequests: z.number().int().min(0).optional().describe("Most requests the tracker list blocks."),
  maxTrackerHosts: z.number().int().min(0).optional(),
  maxCloakedHosts: z.number().int().min(0).optional().describe("Most first-party hosts that are DNS aliases for a listed tracker."),
  maxCookies: z.number().int().min(0).optional().describe("Most cookies in the jar, not counting allowCookies."),
  maxTrackerCookies: z.number().int().min(0).optional(),
  maxStorageWrites: z.number().int().min(0).optional(),
  maxFingerprintingLikely: z.number().int().min(0).optional(),
  allowHosts: z.array(z.string().min(1).max(253)).max(200).optional().describe('Hosts left out of the host and request counts. Exact, or "*.example.net".'),
  allowCookies: z.array(z.string().min(1).max(200)).max(200).optional().describe("Cookie names left out of the cookie counts."),
});

export const budgetSchema = z.strictObject({
  $schema: z.string().optional(),
  before: limits.optional().describe("Limits on what happens before any interaction."),
  afterReject: limits.optional().describe("Limits on what happens after the reject control is clicked."),
  requireRejectVerified: z
    .boolean()
    .optional()
    .describe("Fail unless the rejection was read back and confirmed. Without this, a banner the tool cannot operate passes the afterReject limits by not being measured."),
});
export type Budget = z.infer<typeof budgetSchema>;
type Limits = z.infer<typeof limits>;

export interface Violation {
  phase: Phase;
  run: number;
  rule: string;
  limit: number;
  actual: number;
  /** What put it over: hosts or cookie names. */
  items: string[];
  /** Record ids, for looking the items up in the report. */
  evidence: string[];
}

export interface BudgetResult {
  /** "pass", "fail", or "inconclusive" when a phase the budget needs was not measured. */
  verdict: "pass" | "fail" | "inconclusive";
  violations: Violation[];
  notes: string[];
}

export function parseBudget(text: string): Budget {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error("The budget file is not valid JSON.");
  }
  const parsed = budgetSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`The budget file is not valid: ${issue ? `${issue.path.join(".") || "(root)"}: ${issue.message}` : "unknown problem"}`);
  }
  return parsed.data;
}

function allowed(host: string, patterns: string[]): boolean {
  return patterns.some((pattern) => (pattern.startsWith("*.") ? host === pattern.slice(2) || host.endsWith(pattern.slice(1)) : host === pattern));
}

function checkPhase(phase: PhaseResult, run: number, rules: Limits): Violation[] {
  const hosts = rules.allowHosts ?? [];
  const names = rules.allowCookies ?? [];
  const requests = phase.requests.filter((r) => !allowed(r.host, hosts));
  const third = requests.filter((r) => r.classification.party !== "first");
  const trackers = requests.filter((r) => r.classification.tracker);
  const cloaked = requests.filter((r) => r.classification.party === "first-cloaked");
  const cookies = phase.cookies.filter((c) => !names.includes(c.name));
  const trackerCookies = cookies.filter((c) => c.tracker || c.setByTracker);
  const likely = phase.fingerprinting.filter((f) => f.signal === "likely");
  const uniq = (values: string[]): string[] => [...new Set(values)].sort();
  const out: Violation[] = [];
  const check = (rule: keyof Limits, actual: number, items: string[], evidence: string[]): void => {
    const limit = rules[rule];
    if (typeof limit === "number" && actual > limit) {
      out.push({ phase: phase.phase, run, rule, limit, actual, items: items.slice(0, 20), evidence: evidence.slice(0, 10) });
    }
  };
  check("maxThirdPartyRequests", third.length, uniq(third.map((r) => r.host)), third.map((r) => r.id));
  check("maxThirdPartyHosts", uniq(third.map((r) => r.host)).length, uniq(third.map((r) => r.host)), third.map((r) => r.id));
  check("maxTrackerRequests", trackers.length, uniq(trackers.map((r) => r.host)), trackers.map((r) => r.id));
  check("maxTrackerHosts", uniq(trackers.map((r) => r.host)).length, uniq(trackers.map((r) => r.host)), trackers.map((r) => r.id));
  check("maxCloakedHosts", uniq(cloaked.map((r) => r.host)).length, uniq(cloaked.map((r) => r.host)), cloaked.map((r) => r.id));
  check("maxCookies", cookies.length, cookies.map((c) => c.name), cookies.map((c) => c.id));
  check("maxTrackerCookies", trackerCookies.length, trackerCookies.map((c) => c.name), trackerCookies.map((c) => c.id));
  check("maxStorageWrites", phase.storage.length, phase.storage.map((s) => s.key), phase.storage.map((s) => s.id));
  check("maxFingerprintingLikely", likely.length, likely.map((f) => f.script), likely.map((f) => f.id));
  return out;
}

/** Every run is checked. One run over the budget fails it: a regression that shows up one visit in three is still a regression. */
export function checkBudget(report: Report, budget: Budget): BudgetResult {
  const violations: Violation[] = [];
  const notes: string[] = [];
  let inconclusive = false;
  for (const run of report.runs) {
    const { before, reject } = run.phases;
    if (!before.ran) {
      inconclusive = true;
      notes.push(`Run ${run.index}: the page was not measured. ${before.blocked?.reason ?? ""}`.trim());
      continue;
    }
    if (budget.before) violations.push(...checkPhase(before, run.index, budget.before));
    const status = reject.consent?.status ?? "skipped";
    if (budget.requireRejectVerified && status !== "verified") {
      if (status === "contradicted") {
        violations.push({ phase: "reject", run: run.index, rule: "requireRejectVerified", limit: 0, actual: 1, items: ["the consent state read back does not match a rejection"], evidence: [] });
      } else {
        inconclusive = true;
        notes.push(`Run ${run.index}: the budget requires a verified rejection and the result was "${status}".`);
      }
    }
    if (budget.afterReject) {
      if (reject.ran) {
        violations.push(...checkPhase(reject, run.index, budget.afterReject));
        if (reject.blocked) {
          // Limits met by a phase that was cut short are not limits met.
          inconclusive = true;
          notes.push(`Run ${run.index}: the reload after rejecting was blocked, so the afterReject limits were checked against an incomplete phase.`);
        }
      }
      else notes.push(`Run ${run.index}: the afterReject limits were not checked, because nothing was rejected (${status}).`);
    }
  }
  return { verdict: violations.length > 0 ? "fail" : inconclusive ? "inconclusive" : "pass", violations, notes };
}
