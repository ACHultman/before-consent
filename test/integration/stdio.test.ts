import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { describe, expect, it } from "vitest";

import { ERAS, call, textOf } from "../helpers.js";

/**
 * The compiled program as a real child process, the way an MCP client starts
 * it. test/build.ts has already compiled it.
 */
const BIN = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));
const { version } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string };
const run = (...args: string[]) => spawnSync(process.execPath, [BIN, ...args], { encoding: "utf8" });

async function connect(mode: (typeof ERAS)[number]["mode"]): Promise<Client> {
  const client = new Client({ name: "stdio-test", version: "0" }, { versionNegotiation: { mode } });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [BIN, "mcp"], stderr: "ignore" }));
  return client;
}

describe("the command line", () => {
  it("prints its version and exits", () => {
    expect(run("--version")).toMatchObject({ status: 0, stdout: `${version}\n`, stderr: "" });
  });

  it("prints help that names its exit codes and its rules", () => {
    const help = run("--help");
    expect(help.status).toBe(0);
    expect(help.stdout).toContain("Exit codes:");
    expect(help.stdout).toContain("--allow-private");
    expect(help.stdout).toContain("does not log in, fill forms, crawl");
  });

  it("refuses an argument after mcp instead of sitting on stdin", () => {
    expect(run("mcp", "--verbose")).toMatchObject({ status: 2, stdout: "" });
    expect(run("mcp", "--verbose").stderr).toMatch(/unknown argument "--verbose"/);
  });
});

describe.each(ERAS)("the built server over stdio, $era", ({ mode, negotiated }) => {
  it("serves the same session a host would have", async () => {
    const client = await connect(mode);
    try {
      expect(client.getNegotiatedProtocolVersion()).toBe(negotiated);
      expect(client.getServerVersion()).toMatchObject({ name: "before-consent", version });
      expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(["audit_page", "list_reports", "compare_phases", "explain_tracker", "get_report"]);
      const explained = await call(client, "explain_tracker", { domain: "www.google-analytics.com" });
      expect(explained.structuredContent).toMatchObject({ listed: true, matched_entry: "google-analytics.com" });
      const refused = await call(client, "audit_page", { url: "http://127.0.0.1:1/" });
      expect(refused.isError).toBe(true);
      expect(textOf(refused)).toMatch(/the MCP server never does/);
    } finally {
      await client.close();
    }
  });
});

describe("the process", () => {
  it("writes only protocol messages to stdout, and exits when stdin closes", async () => {
    const child = spawn(process.execPath, [BIN, "mcp"], { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    const request = {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "raw", version: "0" } },
    };
    child.stdin.write(`${JSON.stringify(request)}\n`);
    await once(child.stdout, "data");
    child.stdin.end();
    const [code] = (await once(child, "exit")) as [number | null];
    expect(code).toBe(0);
    const lines = stdout.split("\n").filter(Boolean);
    expect(lines.length).toBeGreaterThan(0);
    for (const text of lines) expect(JSON.parse(text)).toMatchObject({ jsonrpc: "2.0" });
    expect(stderr).toContain(`before-consent ${version} MCP server on stdio`);
  });
});
