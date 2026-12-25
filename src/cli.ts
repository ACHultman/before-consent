#!/usr/bin/env node
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { AuditError, MAX_RUNS, TOOL_NAME, TOOL_VERSION, audit, type AuditOptions } from "./audit.js";
import { checkBudget, parseBudget, type Budget, type BudgetResult } from "./budget.js";
import { renderHtml } from "./html.js";
import { GuardError } from "./netguard.js";
import { budgetText, githubSummary, summarise } from "./text.js";
import type { Report } from "./types.js";

const HELP = `${TOOL_NAME} ${TOOL_VERSION}
Records what a web page sends, stores and loads before you touch its consent
notice, and what changes after you reject and after you accept.

Usage:
  ${TOOL_NAME} <url> [options]     audit one page
  ${TOOL_NAME} mcp                 run as an MCP server on stdio
  ${TOOL_NAME} --version | --help

Output:
  --html <file>          Write the HTML report here. Default: before-consent-<site>.html
  --json <file>          Write the JSON report here, or "-" for stdout. Default: before-consent-<site>.json
  --no-files             Print the summary only.
  --quiet                No progress on stderr.

The run:
  --runs <n>             Repeat the audit n times (1 to ${MAX_RUNS}) and report which findings were stable. Default 1.
  --browser <name>       chromium, firefox or webkit. Default chromium.
  --settle <ms>          How long to watch after each page load and click. Default 6000.
  --no-reload            Do not reload the page after rejecting.
  --no-accept            Skip the accept phase and its page load.
  --delay <ms>           Least time between page loads on one host. Default 5000, never below 2000 for public sites.
  --ua-suffix <text>     Append this to the browser's User-Agent, to say who is visiting and how to reach you.
  --locale <tag>         Browser locale, e.g. de-DE. Default: the browser's.
  --timezone <id>        Browser timezone, e.g. Europe/Berlin. Default: the machine's.
  --headed               Show the browser window.
  --dns-server <addr>    DNS server for CNAME lookups, as ip or ip:port. Repeatable. Default: the system's.
  --tracker-list <file>  A tracker list in the shape of data/trackers.json, or "none".

Safety:
  --allow-private        Allow private, loopback and link-local addresses, for sites on your own network.
  --raw                  Keep query values, cookie values and the TC string in the report. Do not share such a report carelessly.

CI:
  --budget <file>        Check the report against a budget file and set the exit code.
  --github               Also write a job summary and error annotations for GitHub Actions.

Exit codes:
  0  the audit ran, and the budget, if given, passed
  1  the budget failed
  2  bad arguments, or a URL this tool will not load
  3  the page was blocked or did not load, so nothing was audited
  4  the budget could not be decided (it needs a verified rejection and there was none)
  5  the tool itself failed

It loads only the URL you give, up to three times per run. It does not log in, fill forms, crawl, or try to get past a bot check.
https://github.com/ACHultman/before-consent
`;

class UsageError extends Error {
  override name = "UsageError";
}

function integer(value: string | undefined, name: string, min: number, max: number): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new UsageError(`--${name} has to be a whole number from ${min} to ${max}.`);
  return n;
}

async function runAudit(argv: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        html: { type: "string" },
        json: { type: "string" },
        "no-files": { type: "boolean" },
        quiet: { type: "boolean" },
        runs: { type: "string" },
        browser: { type: "string" },
        settle: { type: "string" },
        "no-reload": { type: "boolean" },
        "no-accept": { type: "boolean" },
        delay: { type: "string" },
        "ua-suffix": { type: "string" },
        locale: { type: "string" },
        timezone: { type: "string" },
        headed: { type: "boolean" },
        "dns-server": { type: "string", multiple: true },
        "tracker-list": { type: "string" },
        "allow-private": { type: "boolean" },
        raw: { type: "boolean" },
        budget: { type: "string" },
        github: { type: "boolean" },
      },
    });
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  const { values, positionals } = parsed;
  if (positionals.length !== 1 || !positionals[0]) {
    throw new UsageError(positionals.length === 0 ? "Give one URL to audit." : "Give exactly one URL. This tool does not crawl; run it once per page.");
  }
  const browser = values.browser ?? "chromium";
  if (browser !== "chromium" && browser !== "firefox" && browser !== "webkit") throw new UsageError("--browser has to be chromium, firefox or webkit.");

  // Read the budget before the run, so a typo in it does not cost a page load.
  let budget: Budget | null = null;
  if (values.budget !== undefined) {
    let text: string;
    try {
      text = readFileSync(values.budget, "utf8");
    } catch {
      throw new UsageError(`Could not read the budget file ${values.budget}.`);
    }
    try {
      budget = parseBudget(text);
    } catch (error) {
      throw new UsageError(error instanceof Error ? error.message : String(error));
    }
  }

  const quiet = values.quiet ?? false;
  const options: AuditOptions = {
    url: positionals[0],
    browser: browser,
    reload: !(values["no-reload"] ?? false),
    skipAccept: values["no-accept"] ?? false,
    allowPrivate: values["allow-private"] ?? false,
    raw: values.raw ?? false,
    headless: !(values.headed ?? false),
    onProgress: quiet ? () => undefined : (message) => process.stderr.write(`${message}\n`),
  };
  const runs = integer(values.runs, "runs", 1, MAX_RUNS);
  const settle = integer(values.settle, "settle", 200, 60_000);
  const delay = integer(values.delay, "delay", 0, 600_000);
  if (runs !== undefined) options.runs = runs;
  if (settle !== undefined) options.settleMs = settle;
  if (delay !== undefined) options.hostDelayMs = delay;
  if (values["ua-suffix"] !== undefined) options.userAgentSuffix = values["ua-suffix"];
  if (values.locale !== undefined) options.locale = values.locale;
  if (values.timezone !== undefined) options.timezone = values.timezone;
  if (values["dns-server"] !== undefined) options.dnsServers = values["dns-server"];
  if (values["tracker-list"] !== undefined) options.trackerList = values["tracker-list"];
  // A hook for this project's own tests, which serve fixture sites through a local proxy.
  // It is not an option: a report says it was made from your own network, and that should stay true.
  const testProxy = process.env.BEFORE_CONSENT_TEST_PROXY;
  if (testProxy && options.allowPrivate) options.launch = { proxy: { server: testProxy } };

  const report: Report = await audit(options);

  const jsonToStdout = values.json === "-";
  const say = (text: string): void => {
    (jsonToStdout ? process.stderr : process.stdout).write(`${text}\n`);
  };
  if (!(values["no-files"] ?? false)) {
    const base = `before-consent-${report.site.replace(/[^a-z0-9.-]/gi, "_") || "report"}`;
    const htmlPath = values.html ?? `${base}.html`;
    writeFileSync(htmlPath, renderHtml(report));
    if (jsonToStdout) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    else writeFileSync(values.json ?? `${base}.json`, `${JSON.stringify(report, null, 2)}\n`);
    say(`${summarise(report)}\n\nHTML report: ${htmlPath}${jsonToStdout ? "" : `\nJSON report: ${values.json ?? `${base}.json`}`}`);
  } else {
    if (jsonToStdout) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    say(summarise(report));
  }

  const blocked = report.runs[0]?.phases.before.blocked ?? null;
  let result: BudgetResult | null = null;
  if (budget) {
    result = checkBudget(report, budget);
    say(`\n${budgetText(result)}`);
  }
  if (values.github ?? false) {
    const summaryFile = process.env.GITHUB_STEP_SUMMARY;
    if (summaryFile) appendFileSync(summaryFile, `${githubSummary(report, result)}\n`);
    for (const v of result?.violations ?? []) {
      // Workflow commands end at a newline and treat "::" and "%" specially.
      const message = `${v.phase}: ${v.rule} is ${v.limit}, saw ${v.actual} (${v.items.join(", ")})`.replace(/%/g, "%25").replace(/[\r\n]/g, " ").replace(/::/g, ": :");
      process.stdout.write(`::error title=before-consent budget::${message}\n`);
    }
  }
  if (blocked) return 3;
  if (result?.verdict === "fail") return 1;
  if (result?.verdict === "inconclusive") return 4;
  return 0;
}

async function runServer(args: string[]): Promise<number> {
  if (args.length > 0) throw new UsageError(`unknown argument ${JSON.stringify(args[0])} after "mcp". The server takes none.`);
  // Loaded here so that auditing a page does not pay for the MCP SDK.
  const { serveStdio } = await import("@modelcontextprotocol/server/stdio");
  const { ReportStore, createServer } = await import("./server.js");
  const store = new ReportStore();
  // serveStdio serves whichever protocol era the client's first message speaks,
  // and closes when stdin does.
  const handle = serveStdio(() => createServer({ store }), {
    onerror: (error) => {
      console.error(`${TOOL_NAME}: ${error.message}`);
    },
  });
  // stdout belongs to the protocol. Anything for a human goes to stderr.
  console.error(`${TOOL_NAME} ${TOOL_VERSION} MCP server on stdio`);
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      void handle.close().finally(() => process.exit(0));
    });
  }
  return -1;
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  if (args[0] === "--version" || args[0] === "-v") {
    process.stdout.write(`${TOOL_VERSION}\n`);
    return 0;
  }
  if (args.length === 0 || args[0] === "--help" || args[0] === "-h") {
    process.stdout.write(HELP);
    return args.length === 0 ? 2 : 0;
  }
  if (args[0] === "mcp") return runServer(args.slice(1));
  return runAudit(args);
}

main().then(
  (code) => {
    // No process.exit(): it can cut off output still on its way down a pipe. -1 means the server is running.
    if (code >= 0) process.exitCode = code;
  },
  (error: unknown) => {
    if (error instanceof UsageError || error instanceof GuardError) {
      process.stderr.write(`${TOOL_NAME}: ${error.message}${error instanceof UsageError ? " Try --help." : ""}\n`);
      process.exitCode = 2;
    } else if (error instanceof AuditError) {
      process.stderr.write(`${TOOL_NAME}: ${error.message}\n`);
      process.exitCode = 5;
    } else {
      process.stderr.write(`${TOOL_NAME}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
      process.exitCode = 5;
    }
  },
);
