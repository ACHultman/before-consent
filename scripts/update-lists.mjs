#!/usr/bin/env node
// Rebuilds data/trackers.json and data/cname-targets.json from pinned upstream commits.
//
//   node scripts/update-lists.mjs                 rebuild from the commits pinned in data/SOURCES.json
//   node scripts/update-lists.mjs --latest        move both pins to the upstream heads first
//
// The upstream files are downloaded to memory, reduced to the fields the
// classifier reads, and written sorted so a diff shows what changed.
import { readFileSync, writeFileSync } from "node:fs";

const root = new URL("../data/", import.meta.url);
const sourcesPath = new URL("SOURCES.json", root);
const sources = JSON.parse(readFileSync(sourcesPath, "utf8"));
const latest = process.argv.includes("--latest");

async function get(url) {
  const response = await fetch(url, { headers: { "user-agent": "before-consent update-lists" } });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response;
}

async function head(repo, branch) {
  const body = await (await get(`https://api.github.com/repos/${repo}/commits/${branch}`)).json();
  return body.sha;
}

const ddg = sources.sources.find((s) => s.id === "duckduckgo-tracker-blocklists");
const adguard = sources.sources.find((s) => s.id === "adguard-cname-trackers");
if (latest) {
  ddg.commit = await head(ddg.repository, "main");
  adguard.commit = await head(adguard.repository, "master");
}

const tds = await (await get(`https://raw.githubusercontent.com/${ddg.repository}/${ddg.commit}/${ddg.path}`)).json();
const cloaked = await (
  await get(`https://raw.githubusercontent.com/${adguard.repository}/${adguard.commit}/${adguard.path}`)
).json();

// trackers.json: [domain, owner, categories[], prevalence, fingerprinting 0-3, default action]
const sorted = (object) => Object.keys(object).sort();
const trackers = {};
for (const domain of sorted(tds.trackers)) {
  const t = tds.trackers[domain];
  trackers[domain] = {
    owner: t.owner?.displayName ?? t.owner?.name ?? "",
    categories: [...(t.categories ?? [])].sort(),
    prevalence: t.prevalence ?? 0,
    fingerprinting: t.fingerprinting ?? 0,
    action: t.default ?? "ignore",
  };
  // Path rules, in upstream order: the first that matches a URL decides.
  // Rules limited to certain sites or resource types are left out, so a
  // match here never depends on context this tool does not model.
  const rules = (t.rules ?? [])
    .filter((r) => typeof r.rule === "string" && !r.options)
    .map((r) => [r.rule, r.action === "ignore" ? "ignore" : "block"]);
  if (rules.length > 0) trackers[domain].rules = rules;
}
// Domains an entity owns that are not themselves listed as trackers. Used to
// say who owns a host, not to call it a tracker.
const owners = {};
for (const domain of sorted(tds.domains)) {
  if (!(domain in trackers)) owners[domain] = tds.entities[tds.domains[domain]]?.displayName ?? tds.domains[domain];
}
writeFileSync(
  new URL("trackers.json", root),
  JSON.stringify(
    {
      source: `https://github.com/${ddg.repository}`,
      commit: ddg.commit,
      path: ddg.path,
      licence: ddg.licence,
      note: "Reduced from the upstream file by scripts/update-lists.mjs: surrogates, per-site exceptions, rules limited by site or resource type, CNAME examples and per-entity domain lists were dropped. Not the upstream file.",
      trackers,
      owners,
    },
    null,
    1,
  ) + "\n",
);

// cname-targets.json: domain a CNAME can point at -> company
const targets = {};
for (const entry of cloaked) {
  for (const domain of entry.domains) targets[domain.toLowerCase()] = entry.company_name;
}
writeFileSync(
  new URL("cname-targets.json", root),
  JSON.stringify(
    {
      source: `https://github.com/${adguard.repository}`,
      commit: adguard.commit,
      path: adguard.path,
      licence: adguard.licence,
      note: "Reduced from the upstream file by scripts/update-lists.mjs to a domain to company map.",
      targets: Object.fromEntries(sorted(targets).map((k) => [k, targets[k]])),
    },
    null,
    1,
  ) + "\n",
);

sources.retrieved = new Date().toISOString().slice(0, 10);
writeFileSync(sourcesPath, JSON.stringify(sources, null, 2) + "\n");
console.log(
  `trackers.json: ${Object.keys(trackers).length} tracker domains, ${Object.keys(owners).length} owned domains (${ddg.commit.slice(0, 12)})`,
);
console.log(`cname-targets.json: ${Object.keys(targets).length} CNAME targets (${adguard.commit.slice(0, 12)})`);
