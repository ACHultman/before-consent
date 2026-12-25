import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { parseBudget } from "../../src/budget.js";
import { loadCnameTargets, loadTrackerList } from "../../src/classify.js";
import { LANGUAGES } from "../../src/lexicon.js";

/** The things that drift apart quietly: versions, pins, and what the documents claim. */
const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (path: string): string => readFileSync(`${root}${path}`, "utf8");
const pkg = JSON.parse(read("package.json")) as { version: string; scripts: Record<string, string>; files: string[]; bin: Record<string, string>; engines: { node: string } };
const DOCS = ["README.md", "SECURITY.md", "CONTRIBUTING.md", "CHANGELOG.md", "docs/method.md", "docs/limits.md", "docs/field-notes.md", "data/README.md"];

describe("versions and pins", () => {
  it("installs the tag that matches package.json, everywhere the README says to", () => {
    const tags = [...read("README.md").matchAll(/before-consent[#@](v\d+\.\d+\.\d+)/g)].map((m) => m[1]);
    expect(tags.length).toBeGreaterThan(4);
    expect(new Set(tags)).toEqual(new Set([`v${pkg.version}`]));
    expect(read("scripts/build-demo.ts")).toContain(`before-consent#v${pkg.version}`);
  });

  it("has a changelog entry for the version", () => {
    expect(read("CHANGELOG.md")).toMatch(new RegExp(`^## ${pkg.version.replaceAll(".", "\\.")} \\(\\d{4}-\\d{2}-\\d{2}\\)$`, "m"));
  });

  it("pins the same mcp-pedant in the script, in CI and in the README's claim", () => {
    const fromScript = /mcp-pedant#(v[\d.]+)/.exec(pkg.scripts.pedant ?? "")?.[1];
    // CI names the commit, with the tag beside it as a comment. Dependabot moves the two together.
    const fromCi = /ACHultman\/mcp-pedant@[0-9a-f]{40} # (v[\d.]+)/.exec(read(".github/workflows/ci.yml"))?.[1];
    expect(fromScript).toBe("v0.3.0");
    expect(fromCi).toBe(fromScript);
  });

  it("names every action it runs by commit, with the version beside it", () => {
    const files = [...readdirSync(`${root}.github/workflows`).map((name) => `.github/workflows/${name}`), "action.yml"];
    const uses = files.flatMap((file) => [...read(file).matchAll(/^\s*(?:- )?uses: (.+)$/gm)].map((m) => m[1] ?? ""));
    expect(uses.length).toBeGreaterThan(10);
    // A tag can be moved to different code. A commit cannot. The one exception is this repository's own action, by path.
    for (const use of uses) expect(use).toMatch(/^(\.\/|[\w.-]+\/[\w.-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+)$/);
  });

  it("ships what the install path needs", () => {
    expect(pkg.files).toEqual(expect.arrayContaining(["dist", "data", "action.yml"]));
    expect(pkg.bin).toEqual({ "before-consent": "dist/cli.js" });
    expect(pkg.scripts.prepare).toBe("npm run build");
    expect(pkg.engines.node).toBe(">=22");
  });
});

describe("the vendored lists", () => {
  const sources = JSON.parse(read("data/SOURCES.json")) as { sources: { id: string; commit: string; licence: string; output: string; repository: string }[] };

  it("are pinned to full commits and named with their licences", () => {
    expect(sources.sources.map((s) => [s.id, s.licence, s.output])).toEqual([
      ["duckduckgo-tracker-blocklists", "CC-BY-NC-SA-4.0", "trackers.json"],
      ["adguard-cname-trackers", "MIT", "cname-targets.json"],
    ]);
    for (const source of sources.sources) expect(source.commit).toMatch(/^[0-9a-f]{40}$/);
  });

  it("carry the commit they were built from, and the licence texts sit beside them", () => {
    const trackers = loadTrackerList(undefined);
    expect(trackers.commit).toBe(sources.sources[0]?.commit);
    expect(trackers.licence).toBe("CC-BY-NC-SA-4.0");
    expect(Object.keys(trackers.trackers).length).toBeGreaterThan(500);
    expect(Object.keys(loadCnameTargets().targets).length).toBeGreaterThan(50);
    const files = readdirSync(`${root}data`);
    expect(files).toEqual(expect.arrayContaining(["LICENSE-CC-BY-NC-SA-4.0.txt", "LICENSE-adguard-cname-trackers.txt", "README.md"]));
    expect(read("data/LICENSE-CC-BY-NC-SA-4.0.txt")).toContain("Attribution-NonCommercial-ShareAlike 4.0 International");
  });

  it("are attributed where a reader will look", () => {
    for (const source of sources.sources) {
      expect(read("data/README.md")).toContain(source.commit);
      expect(read("README.md")).toContain(source.repository.split("/")[1]);
    }
    expect(read("README.md")).toContain("CC BY-NC-SA 4.0");
  });
});

describe("the documents", () => {
  it("exist", () => {
    for (const doc of DOCS) expect(read(doc).length, doc).toBeGreaterThan(400);
  });

  it("have no em dashes, and no legal verdicts of their own", () => {
    for (const doc of DOCS) {
      const text = read(doc);
      expect(text, doc).not.toContain("\u2014");
      expect(text, doc).not.toMatch(/\b(violates|is illegal|is unlawful|breaches) (the )?(GDPR|ePrivacy|law)/i);
    }
  });

  it("count the languages the code has", () => {
    expect(LANGUAGES).toHaveLength(12);
    expect(read("README.md")).toContain("twelve languages");
  });

  it("ship an example budget that parses", () => {
    expect(parseBudget(read("examples/before-consent.budget.json"))).toMatchObject({ requireRejectVerified: true });
    const inline = /```json\n(\{\n {2}"before"[\s\S]*?)```/.exec(read("README.md"))?.[1];
    expect(parseBudget(inline ?? "")).toMatchObject({ before: { maxTrackerRequests: 0 } });
  });
});
