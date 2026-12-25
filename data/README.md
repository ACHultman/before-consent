# Vendored data

The code in this repository is MIT. The two files here are not mine and keep their own licences.

| File | Made from | Upstream licence |
| --- | --- | --- |
| `trackers.json` | [duckduckgo/tracker-blocklists](https://github.com/duckduckgo/tracker-blocklists), `web/v6/extension-tds.json`, which DuckDuckGo builds from [Tracker Radar](https://github.com/duckduckgo/tracker-radar) | CC BY-NC-SA 4.0. Copyright 2022 Duck Duck Go, Inc. |
| `cname-targets.json` | [AdguardTeam/cname-trackers](https://github.com/AdguardTeam/cname-trackers), `script/src/cloaked-trackers.json` | MIT. Copyright 2021 Adguard Software Ltd. |

The upstream commits, also in `SOURCES.json` and at the top of each file:

- `duckduckgo/tracker-blocklists` at `d1cb6b9c3a5e232a04a0e516457a15b7d659fc7e`
- `AdguardTeam/cname-trackers` at `bf41e00d1496cf39c0ccd9897afd1135cf474efd`

## What I changed

Both files are reductions, made by `scripts/update-lists.mjs`. Nothing was added.

- `trackers.json` keeps, for each tracker domain, the owner's display name, the categories, the prevalence and fingerprinting scores, the default action, and the path rules that apply everywhere. It drops the surrogates, the per-site exceptions, the rules limited to certain sites or resource types, the CNAME examples and the per-entity domain lists. It also keeps a map from each domain an entity owns to that entity's name.
- `cname-targets.json` is the upstream list turned into a map from domain to company name.

## What the licences mean for you

`trackers.json` is an adapted version of DuckDuckGo's data, so it is under CC BY-NC-SA 4.0 too: attribution, non-commercial use only, and the same licence on anything you derive from it. The text is in `LICENSE-CC-BY-NC-SA-4.0.txt`. The licence does not cover DuckDuckGo's logos or marks, and DuckDuckGo does not endorse this project.

That non-commercial term is DuckDuckGo's, not mine, and it applies to the data file, not to the code. If your use is commercial, replace the file: `--tracker-list <file>` takes any JSON file of the same shape, and the tool works without one (it then reports third parties without naming owners or categories).

`cname-targets.json` is MIT. The notice is in `LICENSE-adguard-cname-trackers.txt`.

## Updating

```sh
npm run update-lists              # rebuild from the pinned commits
npm run update-lists -- --latest  # move the pins to upstream head, then rebuild
```

Read the diff before committing it. The tests pin a few entries so a silent upstream change in shape fails loudly.
