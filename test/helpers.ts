import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Client } from "@modelcontextprotocol/client";

import { audit, type AuditOptions } from "../src/audit.js";
import type { BrowserName, Phase, Report } from "../src/types.js";
import { FIXTURE_TRACKERS } from "./fixtures/pages.ts";
import type { Fixtures } from "./fixtures/server.ts";

/**
 * The two protocol eras a server has to serve today. The SDK client defaults
 * to the 2025 handshake, so a test that does not ask for 2026-07-28 never
 * exercises it.
 */
export const ERAS = [
  { era: "2026-07-28", mode: { pin: "2026-07-28" }, negotiated: "2026-07-28" },
  { era: "the 2025 handshake", mode: "legacy", negotiated: "2025-11-25" },
] as const;

/** A throwaway directory, removed by the returned function. */
export function scratch(): { dir: string; remove: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "before-consent-test-"));
  return { dir, remove: () => { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } };
}

/** Which engines the browser tests use. CI narrows this per operating system. */
export const BROWSERS = (process.env.BEFORE_CONSENT_TEST_BROWSERS ?? "chromium,firefox,webkit")
  .split(",")
  .map((name) => name.trim())
  .filter((name): name is BrowserName => name === "chromium" || name === "firefox" || name === "webkit");

/** Write the fixture tracker list where the audit can read it. */
export function writeTrackerList(dir: string): string {
  const path = join(dir, "fixture-trackers.json");
  writeFileSync(path, JSON.stringify(FIXTURE_TRACKERS));
  return path;
}

/** Audit options that point a run at the fixture server, with short waits. */
export function fixtureOptions(fx: Fixtures, trackerList: string, host: string, extra: Partial<AuditOptions> = {}): AuditOptions {
  return {
    url: `http://${host}/`,
    allowPrivate: true,
    settleMs: 700,
    hostDelayMs: 0,
    trackerList,
    dnsServers: [fx.dns],
    launch: { proxy: { server: fx.proxy } },
    ...extra,
  };
}

export const auditFixture = (fx: Fixtures, trackerList: string, host: string, extra: Partial<AuditOptions> = {}): Promise<Report> =>
  audit(fixtureOptions(fx, trackerList, host, extra));

/** The parts of a phase the fixture tests assert on, in a comparable shape. */
export function shape(report: Report, phase: Phase) {
  const result = report.runs[0]?.phases[phase];
  if (!result) throw new Error("no run");
  const totals = report.totals[phase];
  return {
    ran: result.ran,
    status: result.consent?.status ?? null,
    cmp: result.consent?.cmp ?? null,
    location: result.consent?.location ?? null,
    trackerHosts: totals.trackerHosts,
    thirdPartyHosts: totals.thirdPartyHosts,
    cloakedHosts: totals.cloakedHosts,
    cookies: result.cookies.map((c) => c.name).sort(),
    storage: result.storage.map((s) => `${s.kind}:${s.key}`).sort(),
  };
}

export interface ToolResult {
  isError?: boolean;
  content: { type: string; text?: string }[];
  structuredContent?: Record<string, unknown>;
}

export async function call(client: Client, name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
  return (await client.callTool({ name, arguments: args })) as ToolResult;
}

export const textOf = (result: ToolResult): string => result.content.map((block) => block.text ?? "").join("\n");
