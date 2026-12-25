import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { startFixtures, type Fixtures } from "../fixtures/server.ts";
import { BROWSERS, scratch, writeTrackerList } from "../helpers.js";
import type { Report } from "../../src/types.js";

/** The compiled command against the fixture sites: files, summaries, budgets and exit codes. */
const BIN = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));

let fx: Fixtures;
let dir: string;
let trackers: string;
let cleanup: () => void;
beforeAll(async () => {
  fx = await startFixtures();
  ({ dir, remove: cleanup } = scratch());
  trackers = writeTrackerList(dir);
});
afterAll(async () => {
  await fx.close();
  cleanup();
});

interface Result {
  status: number | null;
  stdout: string;
  stderr: string;
}

// Asynchronous on purpose: the fixture server lives in this process, and a synchronous spawn would stop it answering.
function cli(args: readonly string[], env: Record<string, string> = {}): Promise<Result> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      cwd: dir,
      env: { ...(process.env as Record<string, string>), BEFORE_CONSENT_TEST_PROXY: fx.proxy, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (status) => {
      resolve({ status, stdout, stderr });
    });
  });
}
const fixture = (host: string, ...extra: string[]): string[] => [`http://${host}/`, "--allow-private", "--settle", "600", "--delay", "0", "--tracker-list", trackers, "--dns-server", fx.dns, "--quiet", ...extra];
const budget = (name: string, body: unknown): string => {
  const path = join(dir, name);
  writeFileSync(path, typeof body === "string" ? body : JSON.stringify(body));
  return path;
};

describe("arguments", () => {
  it.each([
    [[], /Usage:/, "stdout"],
    [["https://a.example/", "https://b.example/"], /exactly one URL\. This tool does not crawl/, "stderr"],
    [["https://a.example/", "--runs", "50"], /--runs has to be a whole number from 1 to 5/, "stderr"],
    [["https://a.example/", "--browser", "netscape"], /--browser has to be/, "stderr"],
    [["https://a.example/", "--frobnicate"], /Unknown option '--frobnicate'/, "stderr"],
    [["https://a.example/", "--budget", "/no/such/file.json"], /Could not read the budget file/, "stderr"],
    [["javascript:alert(1)"], /Only http and https URLs can be audited/, "stderr"],
    [["http://127.0.0.1:1/"], /Refusing to load this URL: a private, loopback or link-local address/, "stderr"],
    [["http://localhost:1/"], /a local hostname/, "stderr"],
  ] as const)("%j exits 2", async (args, message, stream) => {
    const result = await cli([...args]);
    expect(result.status).toBe(2);
    expect(result[stream]).toMatch(message);
  });

  it("refuses a malformed budget before loading anything", async () => {
    const before = fx.hits.length;
    const result = await cli(fixture("onetrust.test", "--budget", budget("typo.json", { before: { maxTrackerRequest: 0 } })));
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/budget file is not valid: before: Unrecognized key/);
    expect(fx.hits.length).toBe(before);
  });

  it("ignores the test proxy hook unless private addresses were allowed", async () => {
    const before = fx.hits.length;
    const result = await cli(["http://onetrust.test/", "--quiet", "--no-files"]);
    expect(result.status).toBe(2);
    expect(fx.hits.length).toBe(before);
  });
});

describe.runIf(BROWSERS.includes("chromium"))("a run", () => {
  it("writes an HTML and a JSON report and prints a summary", async () => {
    const result = await cli(fixture("cookiebot.test"));
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Before any interaction");
    expect(result.stdout).toContain("tracker hosts (1): analytics-co.test");
    expect(result.stdout).toContain("choice: verified (cookiebot, main document)");
    expect(result.stdout).toContain("HTML report: before-consent-cookiebot.test.html");
    const report = JSON.parse(readFileSync(join(dir, "before-consent-cookiebot.test.json"), "utf8")) as Report;
    expect(report).toMatchObject({ schema: "before-consent/report/1", site: "cookiebot.test" });
    // The hook is a proxy, and the report does not pretend otherwise.
    expect(report.environment.vantage).toMatch(/test hook/);
    const html = readFileSync(join(dir, "before-consent-cookiebot.test.html"), "utf8");
    expect(html).toContain("<!DOCTYPE html>");
    expect(html).toContain("analytics-co.test");
    expect(html).not.toMatch(/<script/i);
  });

  it("prints JSON to stdout when asked, with the summary on stderr", async () => {
    const result = await cli(fixture("none.test", "--json", "-", "--html", join(dir, "none.html")));
    expect(result.status).toBe(0);
    expect((JSON.parse(result.stdout) as Report).totals.before.trackerHosts).toEqual(["analytics-co.test"]);
    expect(result.stderr).toContain("fingerprinting signals: 1 likely, 1 possible");
    expect(existsSync(join(dir, "none.html"))).toBe(true);
  });

  it("exits 3 when the page is blocked", async () => {
    const result = await cli(fixture("blocked.test", "--no-files"));
    expect(result.status).toBe(3);
    expect(result.stdout).toMatch(/blocked: The server answered the page request with HTTP 403/);
  });
});

describe.runIf(BROWSERS.includes("chromium"))("a budget in CI", () => {
  const zero = { before: { maxTrackerRequests: 0, maxCloakedHosts: 0 }, afterReject: { maxTrackerRequests: 0 }, requireRejectVerified: true };

  it("exits 0 for a site that keeps to it", async () => {
    const result = await cli(fixture("onetrust.test", "--no-files", "--no-accept", "--budget", budget("zero.json", zero)));
    expect(result.stdout).toContain("Budget: pass");
    expect(result.status).toBe(0);
  });

  it("exits 1 for a site that does not, names what put it over, and writes GitHub output", async () => {
    const summary = join(dir, "summary.md");
    const result = await cli(fixture("trustarc.test", "--no-files", "--no-accept", "--github", "--budget", budget("zero.json", zero)), { GITHUB_STEP_SUMMARY: summary });
    expect(result.status).toBe(1);
    expect(result.stdout).toMatch(/Budget: fail\n {2}run 1, before: maxTrackerRequests is 0, saw 2 \(analytics-co\.test\) \[1a-r\d+, 1a-r\d+\]\n {2}run 1, reject: maxTrackerRequests is 0, saw 2 \(analytics-co\.test\)/);
    expect(result.stdout).toContain("::error title=before-consent budget::before: maxTrackerRequests is 0, saw 2 (analytics-co.test)");
    const md = readFileSync(summary, "utf8");
    expect(md).toContain("## before-consent: `trustarc.test`");
    expect(md).toContain("**Budget: fail**");
    expect(md).toContain("| Tracker hosts | 1 | 1 | n/a |");
  });

  it("exits 1 when the banner ignored the rejection", async () => {
    const result = await cli(fixture("ignores.test", "--no-files", "--no-accept", "--budget", budget("verify.json", { requireRejectVerified: true })));
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("the consent state read back does not match a rejection");
  });

  it("exits 4, not 0, when it needs a verified rejection and could not get one", async () => {
    const result = await cli(fixture("shadow.test", "--no-files", "--no-accept", "--budget", budget("verify.json", { requireRejectVerified: true })));
    expect(result.status).toBe(4);
    expect(result.stdout).toContain("Budget: inconclusive");
    expect(result.stdout).toContain('the result was "unverified"');
  });

  it("lets allowed hosts through", async () => {
    const allow = { before: { maxThirdPartyRequests: 0, allowHosts: ["cdn-static.test", "consent-platform.test"] } };
    expect((await cli(fixture("onetrust.test", "--no-files", "--no-accept", "--no-reload", "--budget", budget("allow.json", allow)))).status).toBe(0);
    expect((await cli(fixture("cookiebot.test", "--no-files", "--no-accept", "--no-reload", "--budget", budget("allow.json", allow)))).status).toBe(1);
  });
});
