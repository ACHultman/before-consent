import type { BudgetResult } from "./budget.js";
import { PHASES, type Phase, type Report } from "./types.js";

/** Plain-text renderings of a report, for a terminal, a CI log and a model. */

const TITLE: Record<Phase, string> = { before: "Before any interaction", reject: "After rejecting", accept: "After accepting" };

function phaseLines(report: Report, phase: Phase): string[] {
  const result = report.runs[0]?.phases[phase];
  const totals = report.totals[phase];
  if (!result) return [];
  const lines = [TITLE[phase]];
  if (result.blocked && !result.ran) return [...lines, `  blocked: ${result.blocked.reason}`];
  if (result.blocked) lines.push(`  incomplete: ${result.blocked.reason}`);
  if (result.consent) {
    lines.push(`  choice: ${result.consent.status}${result.consent.cmp ? ` (${result.consent.cmp}${result.consent.location ? `, ${result.consent.location}` : ""})` : ""}`);
    for (const line of result.consent.evidence.slice(0, 3)) lines.push(`    ${line}`);
  }
  if (!totals.ran) return [...lines, "  no observations"];
  lines.push(
    `  ${totals.requests} requests, ${totals.thirdPartyRequests} to ${totals.thirdPartyHosts.length} third-party hosts`,
    `  tracker hosts (${totals.trackerHosts.length}): ${totals.trackerHosts.join(", ") || "none"}`,
  );
  if (totals.cloakedHosts.length > 0) lines.push(`  cloaked first-party hosts: ${totals.cloakedHosts.join(", ")}`);
  lines.push(
    `  ${totals.cookies} cookies in the jar, ${totals.trackerCookies} set by or for trackers; ${totals.storageWrites} storage writes`,
    `  fingerprinting signals: ${totals.fingerprintingLikely} likely, ${totals.fingerprintingPossible} possible`,
  );
  return lines;
}

export function summarise(report: Report): string {
  const env = report.environment;
  const lines = [
    `before-consent ${env.toolVersion}  ${report.url}`,
    `${env.browser} ${env.browserVersion}${env.sandbox === "off" ? " (no sandbox)" : ""}, ${env.locale}, ${env.timezone}, ${report.stability.runs} ${report.stability.runs === 1 ? "run" : "runs"}`,
    "",
  ];
  for (const phase of PHASES) lines.push(...phaseLines(report, phase), "");
  const reject = report.comparison.find((c) => c.from === "before" && c.to === "reject");
  if (reject?.comparable) {
    lines.push(
      "Before and after rejecting",
      `  tracker hosts contacted in both: ${reject.trackerHostsInBoth.join(", ") || "none"}`,
      `  tracker hosts first contacted after rejecting: ${reject.trackerHostsOnlyInTo.join(", ") || "none"}`,
      "",
    );
  }
  if (report.stability.runs > 1) {
    lines.push(`Stability: ${report.stability.stableFindings} findings in every run, ${report.stability.unstableFindings} in only some.`, "");
  }
  lines.push("These are observations from one vantage point, not legal conclusions. The report lists its limits.");
  return lines.join("\n");
}

export function budgetText(result: BudgetResult): string {
  const lines = [`Budget: ${result.verdict}`];
  for (const v of result.violations) {
    lines.push(
      v.rule === "requireRejectVerified"
        ? `  run ${v.run}, ${v.phase}: ${v.items[0] ?? "the rejection was not verified"}`
        : `  run ${v.run}, ${v.phase}: ${v.rule} is ${v.limit}, saw ${v.actual} (${v.items.join(", ")})${v.evidence.length > 0 ? ` [${v.evidence.slice(0, 4).join(", ")}]` : ""}`,
    );
  }
  for (const note of result.notes) lines.push(`  note: ${note}`);
  return lines.join("\n");
}

/** A GitHub job summary: the same content as markdown. Page-derived strings go in code spans with backticks removed. */
export function githubSummary(report: Report, budget: BudgetResult | null): string {
  const code = (value: string): string => `\`${value.replace(/[`|\r\n]/g, " ")}\``;
  const lines = [`## before-consent: ${code(report.site)}`, ""];
  if (budget) lines.push(`**Budget: ${budget.verdict}**`, "");
  lines.push("| | Before | After rejecting | After accepting |", "| --- | --- | --- | --- |");
  const row = (label: string, pick: (phase: Phase) => string | number): string => `| ${label} | ${PHASES.map((phase) => (report.totals[phase].ran ? pick(phase) : "n/a")).join(" | ")} |`;
  lines.push(
    `| Choice | n/a | ${report.runs[0]?.phases.reject.consent?.status ?? "n/a"} | ${report.runs[0]?.phases.accept.consent?.status ?? "n/a"} |`,
    row("Requests", (p) => report.totals[p].requests),
    row("Third-party hosts", (p) => report.totals[p].thirdPartyHosts.length),
    row("Tracker hosts", (p) => report.totals[p].trackerHosts.length),
    row("Cookies", (p) => report.totals[p].cookies),
    "",
  );
  if (budget && budget.violations.length > 0) {
    lines.push("### Over budget", "");
    for (const v of budget.violations) {
      lines.push(`- run ${v.run}, ${v.phase}: \`${v.rule}\` is ${v.limit}, saw ${v.actual}: ${v.items.map(code).join(", ")}`);
    }
    lines.push("");
  }
  for (const note of budget?.notes ?? []) lines.push(`> ${note.replace(/[\r\n]/g, " ")}`, "");
  lines.push("Observations from one vantage point, not legal conclusions.");
  return lines.join("\n");
}
