// Run one fixture site and print the report. For development.
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { audit } from "../dist/audit.js";
import { FIXTURE_TRACKERS } from "../test/fixtures/pages.ts";
import { startFixtures } from "../test/fixtures/server.ts";

const host = process.argv[2] ?? "onetrust.test";
const browser = (process.argv[3] ?? "chromium") as "chromium" | "firefox" | "webkit";
const fx = await startFixtures();
const list = join(tmpdir(), `bc-fixture-trackers-${process.pid}.json`);
writeFileSync(list, JSON.stringify(FIXTURE_TRACKERS));
try {
  const report = await audit({
    url: `http://${host}/`,
    browser,
    allowPrivate: true,
    settleMs: 700,
    hostDelayMs: 0,
    trackerList: list,
    dnsServers: [fx.dns],
    launch: { proxy: { server: fx.proxy } },
    onProgress: (m) => console.error(m),
  });
  if (process.argv[4] === "json") console.log(JSON.stringify(report, null, 1));
  else {
    for (const p of ["before", "reject", "accept"] as const) {
      const ph = report.runs[0]!.phases[p];
      console.log(`\n== ${p} ran=${ph.ran} blocked=${JSON.stringify(ph.blocked)} consent=${JSON.stringify(ph.consent, null, 1)}`);
      console.log(JSON.stringify(report.totals[p]));
      console.log("cookies:", ph.cookies.map((c) => `${c.name}@${c.domain}[${c.party}${c.tracker ? ",T" : ""}]`).join(" "));
      console.log("storage:", ph.storage.map((c) => `${c.kind}:${c.key}<-${c.script}`).join(" "));
      console.log("fp:", ph.fingerprinting.map((c) => `${c.api}:${c.signal}:${JSON.stringify(c.calls)}`).join(" "));
      console.log("notes:", ph.notes.join(" | "));
    }
    console.log("page loads:", fx.pageLoads(host));
    console.log(report.findings.length, "findings");
  }
} finally {
  await fx.close();
}
