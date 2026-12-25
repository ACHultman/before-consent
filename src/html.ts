import { createHash } from "node:crypto";

import { REGULATORS, REGULATORS_NOTE } from "./regulators.js";
import { PHASES, type ConsentOutcome, type Finding, type Phase, type PhaseResult, type Report, type RequestRecord } from "./types.js";

/**
 * The HTML report: one file, no scripts, no images, no fonts, nothing
 * fetched. The Content-Security-Policy allows the one inline stylesheet by
 * its hash and nothing else, so even if a hostile string got past the
 * escaping it could not load or run anything.
 */

const esc = (value: unknown): string =>
  String(value).replace(/[&<>"'`]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;", "`": "&#96;" })[c] ?? c);

const PHASE_TITLE: Record<Phase, string> = {
  before: "Before any interaction",
  reject: "After rejecting",
  accept: "After accepting",
};

const STATUS_WORD: Record<ConsentOutcome["status"], string> = {
  verified: "verified",
  contradicted: "contradicted",
  unverified: "clicked, not verified",
  failed: "click had no effect",
  "not-found": "no control found",
  "no-banner": "no notice found",
  skipped: "did not run",
};

const CSS = `
:root{--bg:#fbfaf8;--fg:#1c1b19;--muted:#6b665e;--line:#e2ded6;--card:#fff;--fact:#1c1b19;--interp:#5b4a1e;--interp-bg:#fbf3dc;--bad:#9b2c2c;--bad-bg:#fbe9e7;--ok:#22603a;--ok-bg:#e6f3ea;--warn:#7a5200;--warn-bg:#fdf0d0;--link:#1d4f91;--mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
@media (prefers-color-scheme:dark){:root{--bg:#161512;--fg:#ece8e1;--muted:#a09a8f;--line:#34312b;--card:#1f1d19;--fact:#ece8e1;--interp:#e7d7a4;--interp-bg:#2f2a17;--bad:#f1a7a0;--bad-bg:#3a1e1c;--ok:#9fd6b0;--ok-bg:#1b3023;--warn:#f0cf85;--warn-bg:#332a12;--link:#9cc3f5}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:1060px;margin:0 auto;padding:32px 20px 80px}
h1{font-size:28px;line-height:1.2;margin:0 0 4px}
h2{font-size:21px;margin:44px 0 10px;padding-top:14px;border-top:1px solid var(--line)}
h3{font-size:16px;margin:22px 0 8px}
p{margin:8px 0}
a{color:var(--link)}
code,.mono{font-family:var(--mono);font-size:13px;overflow-wrap:anywhere}
.sub{color:var(--muted);margin:0 0 20px}
.cols{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}
@media (max-width:760px){.cols{grid-template-columns:1fr}}
.card{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:14px 16px}
.card h3{margin:0 0 8px}
.big{font-size:30px;font-weight:650;line-height:1.1}
.stat{display:flex;justify-content:space-between;gap:10px;border-top:1px solid var(--line);padding:5px 0;font-size:14px}
.stat b{font-variant-numeric:tabular-nums}
.badge{display:inline-block;border-radius:999px;padding:1px 9px;font-size:12.5px;font-weight:600;white-space:nowrap}
.b-ok{background:var(--ok-bg);color:var(--ok)}.b-bad{background:var(--bad-bg);color:var(--bad)}.b-warn{background:var(--warn-bg);color:var(--warn)}.b-plain{background:var(--line);color:var(--fg)}
.finding{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px 16px;margin:10px 0}
.finding .head{display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:13px;color:var(--muted);margin-bottom:4px}
.label{font-size:11.5px;letter-spacing:.06em;text-transform:uppercase;font-weight:700;color:var(--muted);margin-right:6px}
.fact{color:var(--fact);overflow-wrap:anywhere}
.interp{background:var(--interp-bg);color:var(--interp);border-radius:6px;padding:7px 10px;margin-top:8px;font-size:14.5px}
.ev{font-size:13px;color:var(--muted);margin-top:6px}
table{border-collapse:collapse;width:100%;font-size:13px;margin:8px 0}
th,td{text-align:left;vertical-align:top;border-bottom:1px solid var(--line);padding:5px 8px}
th{font-size:12px;color:var(--muted);font-weight:600}
td.url{font-family:var(--mono);font-size:12px;overflow-wrap:anywhere;min-width:260px}
tr:target{outline:2px solid var(--link)}
details{margin:8px 0}
summary{cursor:pointer;font-weight:600}
.scroll{overflow-x:auto}
.note{color:var(--muted);font-size:14px}
ul{padding-left:20px;margin:8px 0}
li{margin:4px 0}
.legend{display:flex;gap:18px;flex-wrap:wrap;font-size:14px;margin:10px 0}
footer{margin-top:48px;color:var(--muted);font-size:13px;border-top:1px solid var(--line);padding-top:14px}
`;

function statusBadge(status: ConsentOutcome["status"]): string {
  const tone = status === "verified" ? "b-ok" : status === "contradicted" ? "b-bad" : status === "skipped" || status === "no-banner" ? "b-plain" : "b-warn";
  return `<span class="badge ${tone}">${esc(STATUS_WORD[status])}</span>`;
}

function stat(label: string, value: number | string): string {
  return `<div class="stat"><span>${esc(label)}</span><b>${esc(value)}</b></div>`;
}

function summaryCard(report: Report, phase: Phase): string {
  const totals = report.totals[phase];
  const result = report.runs[0]?.phases[phase];
  const consent = result?.consent;
  const head = `<h3>${esc(PHASE_TITLE[phase])}</h3>`;
  if (result?.blocked && !result.ran) {
    return `<div class="card">${head}<p><span class="badge b-bad">blocked</span></p><p class="note">${esc(result.blocked.reason)}</p></div>`;
  }
  if (!totals.ran) {
    return `<div class="card">${head}<p>${consent ? statusBadge(consent.status) : ""}</p><p class="note">No observations for this phase. ${esc(consent?.evidence[0] ?? "")}</p></div>`;
  }
  return `<div class="card">${head}
${consent ? `<p>Choice: ${statusBadge(consent.status)}${consent.cmp ? ` <span class="note">via ${esc(consent.cmp)}</span>` : ""}</p>` : `<p class="note">Nothing clicked, nothing scrolled.</p>`}
${result?.blocked ? `<p><span class="badge b-warn">incomplete</span> <span class="note">${esc(result.blocked.reason)}</span></p>` : ""}
<div class="big">${totals.trackerHosts.length}</div><div class="note">tracker ${totals.trackerHosts.length === 1 ? "host" : "hosts"} contacted</div>
${stat("Requests", totals.requests)}
${stat("Third-party requests", totals.thirdPartyRequests)}
${stat("Third-party hosts", totals.thirdPartyHosts.length)}
${stat("Cloaked first-party hosts", totals.cloakedHosts.length)}
${stat("Cookies in the jar", totals.cookies)}
${stat("…of them set by or for trackers", totals.trackerCookies)}
${stat("Storage writes", totals.storageWrites)}
${stat("Fingerprinting signals (likely / possible)", `${totals.fingerprintingLikely} / ${totals.fingerprintingPossible}`)}
</div>`;
}

function evidenceLinks(ids: string[]): string {
  if (ids.length === 0) return "";
  return `<div class="ev"><span class="label">Evidence</span>${ids.map((id) => `<a href="#e-${esc(id)}" class="mono">${esc(id)}</a>`).join(" ")}</div>`;
}

const KIND_WORD: Record<Finding["kind"], string> = {
  blocked: "Blocked",
  consent: "Consent choice",
  "cloaked-host": "Cloaked first-party host",
  "tracker-host": "Tracker host",
  "third-party-host": "Third-party host",
  cookie: "Cookie",
  storage: "Storage",
  fingerprinting: "Fingerprinting signal",
};

function findingBlock(finding: Finding, runs: number): string {
  const stability =
    runs > 1
      ? `<span class="badge ${finding.stable ? "b-ok" : "b-warn"}">${finding.stable ? "stable" : "varies"}: seen in ${finding.seenInRuns.length} of ${runs} runs</span>`
      : "";
  return `<div class="finding" id="f-${esc(finding.id)}">
<div class="head"><span class="mono">${esc(finding.id)}</span><span class="badge b-plain">${esc(KIND_WORD[finding.kind])}</span>${stability}</div>
<div class="fact"><span class="label">Observed</span>${esc(finding.observed)}</div>
${finding.interpretation ? `<div class="interp"><span class="label">Interpretation</span>${esc(finding.interpretation)}</div>` : ""}
${evidenceLinks(finding.evidence)}
</div>`;
}

function findingsSection(report: Report, phase: Phase): string {
  const all = report.findings.filter((finding) => finding.phase === phase);
  if (all.length === 0) return "";
  const main = all.filter((f) => f.kind !== "third-party-host" && !(f.kind === "cookie" && !f.interpretation) && !(f.kind === "storage" && !f.interpretation));
  const rest = all.filter((f) => !main.includes(f));
  const runs = report.stability.runs;
  return `<h3>${esc(PHASE_TITLE[phase])}</h3>
${main.length === 0 ? `<p class="note">Nothing in this phase matched a tracker list entry or a fingerprinting heuristic.</p>` : main.map((f) => findingBlock(f, runs)).join("\n")}
${rest.length > 0 ? `<details><summary>${rest.length} more: third-party hosts not on the list, and cookies and storage with no interpretation attached</summary>${rest.map((f) => findingBlock(f, runs)).join("\n")}</details>` : ""}`;
}

function partyBadge(request: RequestRecord): string {
  const c = request.classification;
  if (c.party === "first-cloaked") return `<span class="badge b-bad">cloaked</span>`;
  if (c.tracker) return `<span class="badge b-bad">tracker</span>`;
  if (c.party === "third") return `<span class="badge b-warn">third party</span>`;
  return `<span class="badge b-plain">first party</span>`;
}

function requestRows(phase: PhaseResult): string {
  return phase.requests
    .map((r) => {
      const initiator = [
        r.initiator.type !== "unknown" ? `type ${r.initiator.type}` : "",
        r.initiator.stack.length > 0 ? `stack: ${r.initiator.stack.join(" ← ")}` : "",
        r.initiator.frames.length > 1 ? `frames: ${r.initiator.frames.join(" ← ")}` : "",
      ]
        .filter(Boolean)
        .join("; ");
      const cookies = [r.sentCookies.length > 0 ? `sent: ${r.sentCookies.join(", ")}` : "", r.setCookies.length > 0 ? `set: ${r.setCookies.join(", ")}` : ""].filter(Boolean).join("; ");
      return `<tr id="e-${esc(r.id)}"><td class="mono">${esc(r.id)}</td><td>${esc((r.t / 1000).toFixed(2))}s</td><td>${esc(r.method)}</td><td class="url">${esc(r.url)}${r.postBytes > 0 ? ` <span class="note">(${r.postBytes} byte body)</span>` : ""}</td><td>${esc(r.resourceType)}</td><td>${esc(r.status ?? r.failure ?? "–")}</td><td>${partyBadge(r)}${r.classification.owner ? `<div class="note">${esc(r.classification.owner)}</div>` : ""}${r.classification.cnameChain ? `<div class="note mono">CNAME ${esc(r.classification.cnameChain.join(" → "))}</div>` : ""}</td><td class="url">${esc(initiator || "–")}</td><td>${esc(cookies || "–")}</td></tr>`;
    })
    .join("\n");
}

function evidenceSection(report: Report, phase: Phase): string {
  const result = report.runs[0]?.phases[phase];
  if (!result?.ran) return "";
  const consent = result.consent;
  return `<h3>${esc(PHASE_TITLE[phase])}</h3>
${result.notes.map((note) => `<p class="note">${esc(note)}</p>`).join("")}
${
  consent
    ? `<details open><summary>What the tool did to the notice</summary>
<p>Status: ${statusBadge(consent.status)} Platforms detected: ${esc(consent.detected.join(", ") || "none")}. Operated as: ${esc(consent.cmp ?? "nothing")}.</p>
<ul>${consent.steps.map((step) => `<li class="mono">${esc(step)}</li>`).join("")}</ul>
<p class="label">Read back</p><ul>${consent.evidence.map((line) => `<li>${esc(line)}</li>`).join("") || "<li>Nothing.</li>"}</ul>
${consent.tc ? `<p class="note">TC string ${esc(consent.tc.excerpt)}: version ${consent.tc.version}, CMP id ${consent.tc.cmpId}, last updated ${esc(consent.tc.lastUpdated)}, purposes with consent [${esc(consent.tc.purposesConsent.join(", "))}], purposes under legitimate interest [${esc(consent.tc.purposesLegitimateInterest.join(", "))}], vendors with consent ${consent.tc.vendorConsentCount}, vendors under legitimate interest ${consent.tc.vendorLegitimateInterestCount}.</p>` : ""}
</details>`
    : ""
}
${
  result.refused.length > 0
    ? `<details><summary>${result.refused.reduce((sum, entry) => sum + entry.count, 0)} requests this tool refused</summary><div class="scroll"><table>
<tr><th>host</th><th>refused because it was</th><th>times</th></tr>
${result.refused.map((entry) => `<tr><td class="mono">${esc(entry.host)}</td><td>${esc(entry.reason)}</td><td>${esc(entry.count)}</td></tr>`).join("\n")}
</table></div></details>`
    : ""
}
<details><summary>${result.requests.length} requests</summary><div class="scroll"><table>
<tr><th>id</th><th>at</th><th></th><th>URL${report.environment.redacted ? " (query values and identifiers replaced by their lengths)" : ""}</th><th>type</th><th>status</th><th>party</th><th>initiator</th><th>cookies (names)</th></tr>
${requestRows(result)}
</table></div></details>
<details><summary>${result.cookies.length} cookies in the jar at the end of this phase</summary><div class="scroll"><table>
<tr><th>id</th><th>name</th><th>domain</th><th>party</th><th>value</th><th>lifetime</th><th>flags</th><th>set by</th></tr>
${result.cookies
  .map(
    (c) =>
      `<tr id="e-${esc(c.id)}"><td class="mono">${esc(c.id)}</td><td class="mono">${esc(c.name)}</td><td class="mono">${esc(c.domain)}</td><td>${c.tracker || c.setByTracker ? `<span class="badge b-bad">${c.tracker ? "tracker domain" : "set by tracker script"}</span>` : esc(c.party)}</td><td>${esc(c.value ?? `${c.valueLength} chars`)}</td><td>${c.lifetimeSeconds === null ? "session" : `${Math.round(c.lifetimeSeconds / 86_400)} days`}</td><td>${esc([c.httpOnly ? "HttpOnly" : "", c.secure ? "Secure" : "", c.sameSite].filter(Boolean).join(" "))}</td><td class="url">${esc([...c.setByRequests.map((id) => `response ${id}`), ...c.setByScripts.map((s) => `script ${s}`)].join("; ") || "not seen")}</td></tr>`,
  )
  .join("\n")}
</table></div></details>
${
  result.storage.length > 0
    ? `<details><summary>${result.storage.length} storage writes</summary><div class="scroll"><table>
<tr><th>id</th><th>kind</th><th>origin</th><th>key</th><th>size</th><th>script on the stack</th></tr>
${result.storage.map((s) => `<tr id="e-${esc(s.id)}"><td class="mono">${esc(s.id)}</td><td>${esc(s.kind)}</td><td class="mono">${esc(s.origin)}</td><td class="mono">${esc(s.key)}</td><td>${s.valueLength}</td><td class="url">${esc(s.script || "inline or unknown")}</td></tr>`).join("\n")}
</table></div></details>`
    : ""
}
${
  result.fingerprinting.length > 0
    ? `<details><summary>${result.fingerprinting.length} fingerprinting-related API groups</summary><div class="scroll"><table>
<tr><th>id</th><th>API</th><th>signal</th><th>calls</th><th>script</th><th>why</th></tr>
${result.fingerprinting.map((f) => `<tr id="e-${esc(f.id)}"><td class="mono">${esc(f.id)}</td><td>${esc(f.api)}</td><td><span class="badge ${f.signal === "likely" ? "b-bad" : "b-warn"}">${esc(f.signal)}</span></td><td class="mono">${esc(Object.entries(f.calls).map(([k, v]) => `${k} ×${v}`).join(", "))}</td><td class="url">${esc(f.script)}</td><td>${esc(f.reason)}</td></tr>`).join("\n")}
</table></div></details>`
    : ""
}`;
}

function list(items: string[], empty: string): string {
  return items.length === 0 ? `<span class="note">${esc(empty)}</span>` : items.map((item) => `<code>${esc(item)}</code>`).join(", ");
}

function comparisonSection(report: Report): string {
  return report.comparison
    .map((c) => {
      const title = `${PHASE_TITLE[c.from]} → ${PHASE_TITLE[c.to].toLowerCase()}`;
      if (!c.comparable) return `<h3>${esc(title)}</h3><p class="note">${esc(c.why ?? "Not comparable.")}</p>`;
      return `<h3>${esc(title)}</h3>
${c.why ? `<p class="interp">${esc(c.why)}</p>` : ""}
<table>
<tr><th>Tracker hosts in both</th><td>${list(c.trackerHostsInBoth, "none")}</td></tr>
<tr><th>Tracker hosts only in the later phase</th><td>${list(c.trackerHostsOnlyInTo, "none")}</td></tr>
<tr><th>Third-party hosts in both</th><td>${list(c.hostsInBoth, "none")}</td></tr>
<tr><th>Third-party hosts only in the earlier phase</th><td>${list(c.hostsOnlyInFrom, "none")}</td></tr>
<tr><th>Third-party hosts only in the later phase</th><td>${list(c.hostsOnlyInTo, "none")}</td></tr>
<tr><th>Cookies in both</th><td>${list(c.cookiesInBoth, "none")}</td></tr>
<tr><th>Cookies only in the later phase</th><td>${list(c.cookiesOnlyInTo, "none")}</td></tr>
<tr><th>Cookies gone in the later phase</th><td>${list(c.cookiesOnlyInFrom, "none")}</td></tr>
</table>`;
    })
    .join("\n");
}

function stabilitySection(report: Report): string {
  const { stability } = report;
  if (stability.runs < 2) {
    return `<p>This report is one run. A site can behave differently on the next visit, so a single run shows what happened once. Run with <code>--runs 3</code> to see which findings repeat.</p>`;
  }
  const row = (label: string, pick: (index: number, phase: Phase) => number | string): string =>
    `<tr><th>${esc(label)}</th>${stability.perRun.flatMap((run) => PHASES.map((phase) => `<td>${esc(pick(run.index - 1, phase))}</td>`)).join("")}</tr>`;
  const get = (i: number, phase: Phase) => stability.perRun[i]?.totals[phase];
  return `<p>${stability.runs} runs, each in fresh profiles. ${stability.stableFindings} findings appeared in every run that reached their phase; ${stability.unstableFindings} did not. The detail above is from run 1.</p>
<div class="scroll"><table>
<tr><th></th>${stability.perRun.map((run) => `<th colspan="3">run ${run.index}</th>`).join("")}</tr>
<tr><th></th>${stability.perRun.map(() => PHASES.map((phase) => `<th>${esc(phase)}</th>`).join("")).join("")}</tr>
${row("Requests", (i, p) => (get(i, p)?.ran ? (get(i, p)?.requests ?? 0) : "–"))}
${row("Third-party hosts", (i, p) => (get(i, p)?.ran ? (get(i, p)?.thirdPartyHosts.length ?? 0) : "–"))}
${row("Tracker hosts", (i, p) => (get(i, p)?.ran ? (get(i, p)?.trackerHosts.length ?? 0) : "–"))}
${row("Cookies", (i, p) => (get(i, p)?.ran ? (get(i, p)?.cookies ?? 0) : "–"))}
</table></div>`;
}

export function renderHtml(report: Report): string {
  const env = report.environment;
  const style = CSS.trim();
  const hash = createHash("sha256").update(style).digest("base64");
  const csp = `default-src 'none'; style-src 'sha256-${hash}'; base-uri 'none'; form-action 'none'`;
  const title = `before-consent: ${report.site}`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${esc(csp)}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta name="generator" content="${esc(`${env.tool} ${env.toolVersion}`)}">
<title>${esc(title)}</title>
<style>${style}</style>
</head>
<body>
<main>
<h1>What <span class="mono">${esc(report.site)}</span> did before consent</h1>
<p class="sub">${esc(report.url)} · ${esc(report.generatedAt.slice(0, 16).replace("T", " "))} UTC · ${esc(env.browser)} ${esc(env.browserVersion)} · ${report.stability.runs} ${report.stability.runs === 1 ? "run" : "runs"} · ${esc(env.tool)} ${esc(env.toolVersion)}</p>

<div class="cols">
${PHASES.map((phase) => summaryCard(report, phase)).join("\n")}
</div>
<p class="note">Numbers are from run 1. "Tracker" means a match on a published list, shown with each finding. The before column is the one a visitor cannot avoid.</p>

<h2>Findings</h2>
<div class="legend"><span><span class="label">Observed</span>what the browser did. Check it against the evidence.</span><span><span class="label">Interpretation</span>what that may mean. Argue with it.</span></div>
${PHASES.map((phase) => findingsSection(report, phase)).join("\n")}

<h2>What changed between phases</h2>
${comparisonSection(report)}

<h2>Stability</h2>
${stabilitySection(report)}

<h2>Evidence</h2>
<p class="note">Every record below has an id. Findings link here. ${env.redacted ? "Query values, cookie values and identifier-like path segments were replaced by their lengths when the report was written; rerun with <code>--raw</code> to keep them." : "This report was written with redaction off. It contains identifiers. Think before sharing it."}</p>
${PHASES.map((phase) => evidenceSection(report, phase)).join("\n")}

<h2>How this run was made</h2>
<table>
<tr><th>Browser</th><td>${esc(env.browser)} ${esc(env.browserVersion)}, ${env.headless ? "headless" : "headed"}, driven by Playwright</td></tr>
<tr><th>Browser sandbox</th><td>${env.sandbox === "on" ? "on" : env.sandbox === "off" ? "off: it could not be started on this machine" : "as the engine ships in Playwright; not changed or checked by this tool"}</td></tr>
<tr><th>User-Agent</th><td class="mono">${esc(env.userAgent)}</td></tr>
<tr><th>Locale, timezone</th><td>${esc(env.locale)}, ${esc(env.timezone)}</td></tr>
<tr><th>Viewport</th><td>${env.viewport.width} × ${env.viewport.height}</td></tr>
<tr><th>Watched for</th><td>${env.settleMs} ms after each page load and each click</td></tr>
<tr><th>Machine</th><td>${esc(env.platform)}, Node ${esc(env.node)}</td></tr>
<tr><th>Vantage point</th><td>${esc(env.vantage)}</td></tr>
<tr><th>Tracker lists</th><td>${env.trackerLists.map((l) => `${esc(l.id)} at <span class="mono">${esc(l.commit.slice(0, 12))}</span> (${esc(l.licence)})`).join("; ")}</td></tr>
</table>
<p>Each run uses two clean browser profiles. The first loads the page and waits (before), then clicks the reject control, waits, and reloads once (after rejecting). The second loads the page, clicks accept and waits (after accepting). Nothing else is clicked, typed or scrolled.</p>

<h2>Limits</h2>
<ul>${report.limits.map((limit) => `<li>${esc(limit)}</li>`).join("")}</ul>

<h2>What regulators have said about tracking before consent</h2>
<p class="interp">${esc(REGULATORS_NOTE)}</p>
<ul>${REGULATORS.map((r) => `<li><a href="${esc(r.url)}" rel="noreferrer noopener">${esc(r.title)}</a> (${esc(r.who)}, ${esc(r.date)}). ${esc(r.says)}</li>`).join("\n")}</ul>

<footer>Generated by <a href="https://github.com/ACHultman/before-consent" rel="noreferrer noopener">before-consent</a> ${esc(env.toolVersion)}. Report id <span class="mono">${esc(report.id)}</span>. This file makes no network requests.</footer>
</main>
</body>
</html>
`;
}
