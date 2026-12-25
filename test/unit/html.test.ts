import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { renderHtml } from "../../src/html.js";
import { REGULATORS, REGULATORS_NOTE } from "../../src/regulators.js";
import { cookie, phase, report, request, run, verified } from "./synthetic.ts";

const XSS = `"><script>alert(1)</script><img src=x onerror=alert(2)>`;
const hostile = report([
  run(1, {
    before: phase("before", {
      requests: [request("before", "ads.example.org", "tracker", { url: `https://ads.example.org/${XSS}`, initiator: { type: "script", stack: [`https://x.example/${XSS}`], frames: [] } })],
      cookies: [cookie("before", XSS, { setByScripts: [XSS] })],
      storage: [{ id: "s1", phase: "before", kind: "localStorage", origin: "https://site.example", key: XSS, valueLength: 1, script: XSS, party: "first", tracker: false, t: 1 }],
      fingerprinting: [{ id: "f1", phase: "before", api: "canvas", calls: { toDataURL: 1 }, script: XSS, party: "third", tracker: false, signal: "likely", reason: "r" }],
      notes: [XSS],
    }),
    reject: phase("reject", { consent: { ...verified(), steps: [XSS], evidence: [XSS] } }),
  }),
]);
const html = renderHtml(hostile);

describe("the HTML report", () => {
  it("has no script, no external resource and no event handler in it, whatever the page was called", () => {
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/<img/i);
    expect(html).not.toMatch(/<(link|iframe|object|embed|form|video|audio|source|base)\b/i);
    expect(html).not.toMatch(/<[^>]*\son[a-z]+\s*=/i);
    expect(html).not.toMatch(/url\(/i);
    expect(html).not.toMatch(/@import/i);
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("carries a policy that allows its one stylesheet by hash and nothing else", () => {
    const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html)?.[1] ?? "";
    const style = /<style>([\s\S]*?)<\/style>/.exec(html)?.[1] ?? "";
    const hash = createHash("sha256").update(style).digest("base64");
    expect(csp.replace(/&#39;/g, "'")).toBe(`default-src 'none'; style-src 'sha256-${hash}'; base-uri 'none'; form-action 'none'`);
    expect(html.match(/<style/g)).toHaveLength(1);
    expect(html).not.toMatch(/\sstyle="/);
  });

  it("only links out to the sources it cites and to the project", () => {
    const links = [...html.matchAll(/href="(https?:[^"]+)"/g)].map((m) => m[1]);
    const allowed = new Set([...REGULATORS.map((r) => r.url.replace(/&/g, "&amp;")), "https://github.com/ACHultman/before-consent"]);
    expect(links.length).toBeGreaterThan(REGULATORS.length);
    for (const link of links) expect(allowed.has(link ?? "")).toBe(true);
    for (const anchor of html.matchAll(/<a href="https?:[^>]+>/g)) expect(anchor[0]).toContain('rel="noreferrer noopener"');
  });

  it("links findings to evidence rows that exist", () => {
    const targets = new Set([...html.matchAll(/id="(e-[^"]+)"/g)].map((m) => m[1]));
    const links = [...html.matchAll(/href="#(e-[^"]+)"/g)].map((m) => m[1]);
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) expect(targets.has(link)).toBe(true);
  });

  it("labels observation and interpretation, and keeps the legal section separate and caveated", () => {
    expect(html).toContain('<span class="label">Observed</span>');
    expect(html).toContain('<span class="label">Interpretation</span>');
    expect(html).toContain(REGULATORS_NOTE);
    expect(html.indexOf("What regulators have said")).toBeGreaterThan(html.indexOf("<h2>Limits</h2>"));
    expect(REGULATORS_NOTE).toMatch(/not legal advice/);
  });

  it("says a single run is a single run, and shows the table for several", () => {
    expect(html).toContain("This report is one run.");
    const three = renderHtml(report([run(1, {}), run(2, {}), run(3, {})]));
    expect(three).toContain("3 runs, each in fresh profiles.");
    expect(three).toContain('<th colspan="3">run 3</th>');
  });

  it("shows a blocked page as blocked and nothing else", () => {
    const blocked = renderHtml(report([run(1, { before: phase("before", { ran: false, blocked: { reason: "The server answered the page request with HTTP 403.", status: 403 } }), reject: phase("reject", { ran: false }), accept: phase("accept", { ran: false }) })]));
    expect(blocked).toContain('<span class="badge b-bad">blocked</span>');
    expect(blocked).toContain("HTTP 403");
  });
});

describe("the cited sources", () => {
  it("each have a title, a date, an https URL and a sentence", () => {
    expect(REGULATORS.length).toBeGreaterThanOrEqual(6);
    for (const source of REGULATORS) {
      expect(source.url).toMatch(/^https:\/\//);
      expect(source.title.length).toBeGreaterThan(10);
      expect(source.says.length).toBeGreaterThan(40);
      expect(source.date).toMatch(/\d{4}/);
    }
  });
});
