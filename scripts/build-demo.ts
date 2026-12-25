// Builds the static demo in site/: one report per fixture site, an index, and
// the screenshot the README uses.
//
//   npm run demo
//
// It starts the fixture server from the tests, audits each fixture site with
// the built tool, and writes the reports the tool produced, unedited. Nothing
// outside this machine is contacted.
import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { chromium } from "playwright";

import { audit } from "../dist/audit.js";
import { renderHtml } from "../dist/html.js";
import type { Report } from "../dist/types.js";
import { FIXTURE_TRACKERS, SITES } from "../test/fixtures/pages.ts";
import { startFixtures } from "../test/fixtures/server.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const out = join(root, "site");
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, "reports"), { recursive: true });

const esc = (value: unknown): string => String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);

const fx = await startFixtures();
const list = join(tmpdir(), `before-consent-demo-trackers-${process.pid}.json`);
writeFileSync(list, JSON.stringify(FIXTURE_TRACKERS));

const rows: string[] = [];
const reports = new Map<string, Report>();
try {
  for (const site of SITES.filter((s) => !s.internal)) {
    // Two runs for the page that shows the stability table; one for the rest.
    const runs = site.host === "ignores.test" ? 2 : 1;
    const report = await audit({
      url: `http://${site.host}/`,
      allowPrivate: true,
      runs,
      settleMs: 1200,
      hostDelayMs: 0,
      trackerList: list,
      dnsServers: [fx.dns],
      launch: { proxy: { server: fx.proxy } },
      onProgress: (message) => process.stderr.write(`${site.host}: ${message}\n`),
    });
    reports.set(site.host, report);
    writeFileSync(join(out, "reports", `${site.host}.html`), renderHtml(report));
    writeFileSync(join(out, "reports", `${site.host}.json`), `${JSON.stringify(report, null, 2)}\n`);
    const reject = report.runs[0]?.phases.reject.consent;
    const t = report.totals;
    rows.push(
      `<tr><td><a href="reports/${esc(site.host)}.html">${esc(site.host)}</a> <a class="j" href="reports/${esc(site.host)}.json">json</a></td><td>${esc(site.blurb)}</td><td>${t.before.trackerHosts.length}</td><td>${esc(reject?.status ?? "n/a")}${reject?.cmp ? ` <span class="m">${esc(reject.cmp)}</span>` : ""}</td><td>${t.reject.ran ? t.reject.trackerHosts.length : "n/a"}</td><td>${t.accept.ran ? t.accept.trackerHosts.length : "n/a"}</td></tr>`,
    );
  }
} finally {
  await fx.close();
  rmSync(list, { force: true });
}

const css = `
:root{--bg:#fbfaf8;--fg:#1c1b19;--muted:#6b665e;--line:#e2ded6;--card:#fff;--link:#1d4f91}
@media (prefers-color-scheme:dark){:root{--bg:#161512;--fg:#ece8e1;--muted:#a09a8f;--line:#34312b;--card:#1f1d19;--link:#9cc3f5}}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:920px;margin:0 auto;padding:36px 20px 80px}
h1{font-size:30px;margin:0 0 6px}h2{font-size:21px;margin:40px 0 8px;padding-top:14px;border-top:1px solid var(--line)}
a{color:var(--link)}p{margin:10px 0}
code,pre{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:13.5px}
pre{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px 14px;overflow-x:auto}
table{border-collapse:collapse;width:100%;font-size:14px}th,td{text-align:left;vertical-align:top;border-bottom:1px solid var(--line);padding:7px 8px}
th{font-size:12.5px;color:var(--muted)}.m,.j{color:var(--muted);font-size:12.5px}.sub{color:var(--muted)}
.scroll{overflow-x:auto}ol,ul{padding-left:22px}li{margin:5px 0}
`.trim();
const csp = `default-src 'none'; style-src 'sha256-${createHash("sha256").update(css).digest("base64")}'; base-uri 'none'; form-action 'none'`;

const index = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${esc(csp)}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>before-consent: demo and method</title>
<style>${css}</style>
</head>
<body>
<main>
<h1>before-consent</h1>
<p class="sub">What did this page send, store and load before I clicked anything on the consent banner, and what changed after I clicked reject?</p>
<p>This is a static demo. The reports below are what the tool wrote when it audited its own test fixtures: fourteen made-up sites served from localhost, each imitating one consent platform's markup and API. Every company and identifier in them is fictional. The code, the tests and the documentation are at <a href="https://github.com/ACHultman/before-consent">github.com/ACHultman/before-consent</a>.</p>

<h2>Reports from the fixtures</h2>
<div class="scroll"><table>
<tr><th>Fixture</th><th>What it imitates</th><th>Tracker hosts before</th><th>Reject</th><th>Tracker hosts after reject</th><th>New tracker hosts after accept</th></tr>
${rows.join("\n")}
</table></div>
<p class="sub">Start with <a href="reports/ignores.test.html">ignores.test</a> (a banner that records consent whatever you click; two runs, so it shows the stability table), <a href="reports/cloak.test.html">cloak.test</a> (a first-party subdomain that is a DNS alias for a tracker) and <a href="reports/shadow.test.html">shadow.test</a> (a click the tool could not verify, and says so).</p>

<h2>Method</h2>
<ol>
<li><b>Before.</b> A clean browser profile loads the page and waits. Nothing is clicked or scrolled. Every request, cookie, storage write and call to a fixed set of fingerprinting-related APIs is recorded.</li>
<li><b>After rejecting.</b> In the same profile the tool looks for a consent notice: six adapters for known platforms, then a fallback that reads button labels in twelve languages. It clicks reject, following two-step flows where it has to. Then it reads the consent state back: the TC string from <code>__tcfapi</code>, decoded by its own decoder, or the platform's cookie or API. It waits, reloads once, and waits again.</li>
<li><b>After accepting.</b> A second clean profile loads the page, clicks accept, and waits. Only what happens after the click is listed.</li>
</ol>
<p>A choice is reported as <b>verified</b> only when a consent state was read back and matches. If it was read back and does not match, it is <b>contradicted</b>. If a button was clicked and nothing could be read, it is <b>clicked, not verified</b>. If the tool cannot find or operate the notice it says so and reports the before phase alone.</p>
<p>Each request is classified as first or third party with the Public Suffix List, and as a tracker by lookup in a pinned snapshot of DuckDuckGo's tracker data. First-party hostnames are resolved through DNS, and one that is an alias for a listed tracker is reported with its CNAME chain. Every finding links to the records behind it. Query values and cookie values are replaced by their lengths unless you ask otherwise.</p>
<p>Findings have two parts, kept apart: what was observed, and what it may mean. There are no legal conclusions. A separate section lists what regulators have published, with sources.</p>
<p>The long version: <a href="https://github.com/ACHultman/before-consent/blob/main/docs/method.md">docs/method.md</a>. What it cannot see: <a href="https://github.com/ACHultman/before-consent/blob/main/docs/limits.md">docs/limits.md</a>.</p>

<h2>Why there is no box to type a URL into</h2>
<p>A page that loads any URL you give it, from my server, is an open proxy with a privacy logo on it. It would let anyone make my server visit a site of their choosing, which is a way to probe networks, launder scraping, and get my address blocked for everyone else. Running a scanning service also means deciding who may scan what, handling complaints from site owners, and keeping reports about other people's sites. That is a different responsibility from publishing a tool.</p>
<p>So the tool runs on your machine, from your network, against the URL you chose:</p>
<pre>npx -y github:ACHultman/before-consent#v0.1.0 https://example.com</pre>
<p>That is also the honest version of the measurement. What a site does depends on where the visitor is. A report from my server would say what the site does to my server.</p>

<h2>Prior art</h2>
<p><a href="https://themarkup.org/blacklight">Blacklight</a> from The Markup and <a href="https://webbkoll.5july.net/">Webbkoll</a> from dataskydd.net both load a page in a headless browser and report what it did. Neither documents any interaction with a consent notice; Webbkoll says it visits "without clicking on anything". The EDPS <a href="https://www.edps.europa.eu/edps-inspection-software_en">Website Evidence Collector</a> gathers evidence for regulators. This tool adds the comparison across three consent states with a verified choice, repeated runs with a stability report, a budget check for CI, and an MCP server. It tests less than Blacklight does: no key logging test, no session-recording test, one page per run.</p>
</main>
</body>
</html>
`;
writeFileSync(join(out, "index.html"), index);
writeFileSync(join(out, ".nojekyll"), "");

// The README screenshot: the top of a real fixture report, as a browser draws it.
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1180, height: 1500 }, deviceScaleFactor: 2, colorScheme: "light" });
  await page.goto(pathToFileURL(join(out, "reports", "ignores.test.html")).href);
  await page.screenshot({ path: join(root, "docs", "report.png"), clip: { x: 0, y: 0, width: 1180, height: 1500 } });
} finally {
  await browser.close();
}

const total = [...reports.values()].reduce((sum, report) => sum + report.findings.length, 0);
console.log(`site/: ${reports.size} reports, ${total} findings, index.html. docs/report.png updated.`);
