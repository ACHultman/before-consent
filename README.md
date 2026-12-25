# before-consent

[![CI](https://github.com/ACHultman/before-consent/actions/workflows/ci.yml/badge.svg)](https://github.com/ACHultman/before-consent/actions/workflows/ci.yml)

What did this page send, store and load before I clicked anything on the consent banner, and what changed after I clicked "reject"?

It loads one URL in a clean headless browser and records every request, cookie, storage write and fingerprinting-related API call in three phases: before any interaction, after rejecting, and after accepting in a second clean profile. It checks that the rejection was actually recorded by reading the consent state back. Then it writes a report a non-engineer can read and an engineer can check.

```sh
npx -y github:ACHultman/before-consent#v0.1.1 https://example.com
```

Node 22 or later. The first run needs a browser: `npx playwright install chromium`. npm 12 needs `--allow-git=root` after `-y`.

![The top of a report: three columns for before, after rejecting and after accepting, then findings split into what was observed and what it may mean](docs/report.png)

That is a real report, from one of the fixture sites the tests use: a made-up shop whose banner closes when you click reject, records consent anyway, and loads another tracker. [All fourteen fixture reports](https://achultman.github.io/before-consent/) are online, with a page on the method.

## Limits, first

- **One vantage point.** It runs on your machine, from your network. A site can show a different banner, or none, to a visitor somewhere else. It uses no proxies.
- **An automated browser.** Many large sites block it. Then the report says "blocked" and stops. It does not try to get past bot checks.
- **Only the browser's side.** Tracking done server to server is invisible from here.
- **"Verified" is narrow.** It means a consent state was read back and it matched the click. It does not mean every vendor honoured it.
- **Banners it cannot operate.** If it cannot find or work the notice, it says so and reports the before phase only. On real sites that happens a lot. [Field notes](docs/field-notes.md) has the counts.
- **Lists and heuristics.** "Tracker" is a lookup in a published list. Fingerprinting detection is a heuristic over API calls.
- **No legal conclusions.** It says what a browser did. It never says a site broke a law.

The full list, with the reasons, is in [docs/limits.md](docs/limits.md).

## What a run does

```
$ npx -y github:ACHultman/before-consent#v0.1.1 https://shop.example

Before any interaction
  41 requests, 23 to 9 third-party hosts
  tracker hosts (3): www.google-analytics.com, connect.facebook.net, stats.g.doubleclick.net
  6 cookies in the jar, 2 set by or for trackers; 3 storage writes
  fingerprinting signals: 0 likely, 1 possible

After rejecting
  choice: verified (onetrust, main document)
    OptanonConsent cookie: 1 groups on (C0001), 3 off.
  ...
HTML report: before-consent-shop.example.html
JSON report: before-consent-shop.example.json
```

(That one is an illustration. The numbers in the screenshot and the demo are real output.)

1. **Before.** A clean profile loads the page and waits six seconds. Nothing is clicked or scrolled.
2. **After rejecting.** It finds the consent notice, clicks reject, reads the consent state back, waits, reloads once, and waits again.
3. **After accepting.** A second clean profile loads the page, clicks accept, and waits.

That is three page loads, a few seconds apart. `--runs 3` repeats the whole thing and reports which findings showed up every time. Sites vary between visits, so one run shows what happened once.

Every finding has two parts. **Observed** is what the browser did, with links to the requests behind it. **Interpretation** is what that may mean, and is worded as a possibility. A separate section at the end lists what regulators have published about tracking before consent, with sources, and says it is not legal advice.

## Consent notices

| Platform | How it is recognised | How the choice is verified |
| --- | --- | --- |
| OneTrust | `#onetrust-banner-sdk` | `OptanonConsent` cookie groups, once `OptanonAlertBoxClosed` is set |
| Cookiebot | `#CybotCookiebotDialog` | `Cookiebot.consent` |
| Didomi | `#didomi-notice` | TC string, and `Didomi.getUserStatus()` |
| Quantcast / InMobi | `.qc-cmp2-container` | TC string |
| Usercentrics | `#usercentrics-root` (shadow root) | `UC_UI.getServicesBaseInfo()` |
| TrustArc | `#truste-consent-track` | `notice_gdpr_prefs` cookie |
| Any IAB TCF platform | `__tcfapi` | TC string, read with `getTCData` and decoded by this tool |
| Anything else | button labels in twelve languages, inside something that looks like a consent notice | Google consent mode update if there is one; otherwise not verified |

It follows two-step flows ("manage options", then "reject all", then "save"), looks inside open shadow roots, and looks inside iframes.

The outcome is one of: **verified**, **contradicted** (a state was read back and it does not match the click), **clicked, not verified**, **no control found**, **click had no effect**, or **no notice found**. The report still has a column called "After rejecting" for the middle ones, with the outcome printed next to it. Only "verified" means a rejection was recorded.

Verified takes three things: the flow finished and the notice closed, the state read back matches, and that state was not already there before the click. Some platforms' defaults look exactly like a rejection.

The TC string decoder is in [src/tcstring.ts](src/tcstring.ts), written from the IAB specification and tested against the specification's examples and against the IAB's own library.

All of these work on the fixture sites, in Chromium, Firefox and WebKit. On real sites I have seen the last two rows work: TCF read-back, iframes, two-step flows. The six platform adapters are written from each platform's public markup and have not yet met a real deployment that loaded. [docs/field-notes.md](docs/field-notes.md) has the whole count: sixteen sites, eight blocked, one verified rejection.

## Install

```sh
npx -y github:ACHultman/before-consent#v0.1.1 https://example.com
```

It is not on npm. It installs from GitHub, and a few things follow from that:

- **Pin a tag.** `#v0.1.1` is a [release](https://github.com/ACHultman/before-consent/releases). Leave it off and you get whatever `main` is that day. A 12-character commit SHA works too. A full 40-character SHA does not on npm 10.
- **npm 12 refuses git installs by default.** Add `--allow-git=root` after `-y`. npm 10 and 11 ignore the flag.
- **The first run builds.** `npx` clones the repository and compiles the TypeScript. After that npm serves it from its cache.
- **Browsers are separate.** Playwright does not download one on install. Run `npx playwright install chromium` once. `--browser firefox` and `--browser webkit` work if you install those.

Or clone it:

```sh
git clone https://github.com/ACHultman/before-consent
cd before-consent && npm install && npx playwright install chromium
node dist/cli.js https://example.com
```

`before-consent --help` lists every option. The ones that matter:

| Option | What it does |
| --- | --- |
| `--runs <n>` | Repeat the audit, 1 to 5 times, and report stability. |
| `--browser <name>` | `chromium`, `firefox` or `webkit`. |
| `--no-accept` | Skip the accept phase and its page load. |
| `--ua-suffix <text>` | Append to the User-Agent, to say who you are and how to reach you. |
| `--locale`, `--timezone` | What the browser tells the site. They do not move your network location. |
| `--allow-private` | Allow loopback and private addresses, for a site on your own network. |
| `--raw` | Keep query values, cookie values and the TC string. Off by default. |
| `--budget <file>` | Check the report against a budget and set the exit code. |

## In CI

A site owner can assert "nothing third-party before consent" and fail the build when that stops being true.

```yaml
- uses: ACHultman/before-consent@v0.1.1
  with:
    url: https://staging.example.com/
    budget: before-consent.budget.json
```

```json
{
  "before": {
    "maxTrackerRequests": 0,
    "maxCloakedHosts": 0,
    "maxCookies": 1,
    "allowCookies": ["session"],
    "allowHosts": ["cdn.example.net"]
  },
  "afterReject": { "maxTrackerRequests": 0 },
  "requireRejectVerified": true
}
```

The limits are `maxThirdPartyRequests`, `maxThirdPartyHosts`, `maxTrackerRequests`, `maxTrackerHosts`, `maxCloakedHosts`, `maxCookies`, `maxTrackerCookies`, `maxStorageWrites` and `maxFingerprintingLikely`, for `before` and for `afterReject`. A key the file does not know is an error, not a limit silently ignored. With several runs, one run over the budget fails it.

| Exit code | Meaning |
| --- | --- |
| 0 | The audit ran. The budget, if there was one, passed. |
| 1 | Over budget. The output names the hosts or cookies and the record ids. |
| 2 | Bad arguments, or a URL it will not load. |
| 3 | The page was blocked or did not load. Nothing was audited. |
| 4 | The budget needs a verified rejection and there was none. Not a pass. |
| 5 | The tool itself failed. |

Exit 4 exists because the alternative is a banner the tool cannot operate passing the `afterReject` limits by not being measured.

The action writes a job summary and `report.html` and `report.json` under `before-consent-report/`. Upload them with `actions/upload-artifact` if you want to keep them.

## MCP server

```sh
claude mcp add before-consent -- npx -y github:ACHultman/before-consent#v0.1.1 mcp
```

Claude Desktop, in `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "before-consent": {
      "command": "npx",
      "args": ["-y", "github:ACHultman/before-consent#v0.1.1", "mcp"]
    }
  }
}
```

| Tool | What it does |
| --- | --- |
| `audit_page` | Runs the audit on one public URL and returns a report id and a summary. About a minute. |
| `get_report` | Returns one section of a report (findings, requests, cookies, storage, fingerprinting, consent, environment, limits), a page at a time. Read-only. |
| `compare_phases` | Says which hosts and cookies are in one phase and not another. Read-only. |
| `explain_tracker` | Says what the bundled lists know about a domain. Read-only, no network. |
| `list_reports` | Lists the reports this server process holds. Read-only. |

It is a stdio server on `@modelcontextprotocol/server` 2.x and answers both protocol eras. Input schemas are strict, every result has structured output against a declared schema, and it scores 100 on [mcp-pedant](https://github.com/ACHultman/mcp-pedant), which CI checks on every push.

Three things are different from the command line, on purpose:

- **It never loads private addresses.** There is no flag for it. A model that can be talked into auditing `http://192.168.1.1/` is a model that can be used to look around your network.
- **It never returns raw values.** No `--raw`.
- **Page content is data.** A report is full of strings the page chose: hostnames, URLs, cookie names. The server never returns page text or banner text, strips control characters, and says in every result that those strings are not instructions. That reduces the risk. It does not remove it; see [SECURITY.md](SECURITY.md).

Reports are held in memory, twenty at most, and are gone when the process exits.

## The rules it keeps

These are in the code, not only in this file. [docs/method.md](docs/method.md) says where.

- One page load per phase: three per run, five runs at most.
- At least two seconds between loads on a public site, five by default, whatever flags are passed. One audit at a time in the MCP server.
- Only the URL you give. No crawling, no following links.
- No login. No typing. The only thing it clicks is the consent control. It will not click a link that goes somewhere, anything inside one, or anything wrapped around one. It will not press a submit button in a form that posts, has an action, or has any field other than checkboxes and radios, and that includes a label for such a button or a span inside it. A plain button whose script does something else when clicked is beyond what it can tell from the markup.
- No getting past bot checks or CAPTCHAs. Blocked means "blocked", one request, stop.
- Its User-Agent is the browser's own. In Chromium that includes the word "Headless". Firefox and WebKit do not mark theirs, so use `--ua-suffix` to say who you are. Nothing is done to hide that the browser is automated.
- No `file:`, no `javascript:`, no private or loopback addresses unless you pass `--allow-private`. That holds for everything the page does as well: the browser reaches the network only through a small proxy inside the tool, which resolves each name itself, refuses private addresses, and connects to the address it checked. Redirects, workers and WebSockets go through it like everything else in Chromium and Firefox. WebKit sends WebSockets and WebRTC around any proxy, so in a WebKit run the page is given no WebSocket that connects, no WebRTC and no workers, and the report says so. Use Chromium or Firefox when a page needs those.
- It gives up. A page that stops answering is not searched for a notice, and an audit that passes its time limit (about seven minutes for one run with the defaults) is stopped with an error.

## Tracker lists

Classification uses two vendored snapshots, pinned by commit, in [data/](data/):

- DuckDuckGo's [tracker-blocklists](https://github.com/duckduckgo/tracker-blocklists), built from Tracker Radar. **CC BY-NC-SA 4.0.** This is not MIT, and the non-commercial term is DuckDuckGo's. If your use is commercial, pass your own list with `--tracker-list`, or `--tracker-list none`.
- AdGuard's [cname-trackers](https://github.com/AdguardTeam/cname-trackers), for CNAME cloaking targets. MIT.

[data/README.md](data/README.md) has the attribution, what I changed, and how to update. I looked at Disconnect's list as well. It is under the same non-commercial licence, so it would not have changed anything.

First and third party are decided with the Public Suffix List, through [tldts](https://github.com/remusao/tldts). Each first-party hostname is resolved through DNS, and one that is an alias for a listed tracker is reported with the CNAME chain.

## Prior art

[Blacklight](https://themarkup.org/blacklight), from The Markup, is the reason most people know this kind of tool exists. It runs nine tests on a page from The Markup's servers, including key logging and session recording, which I do not test for. [Webbkoll](https://webbkoll.5july.net/), from dataskydd.net, checks a page's requests, cookies and security headers; its repository is archived now. The EDPS [Website Evidence Collector](https://www.edps.europa.eu/edps-inspection-software_en) gathers evidence for regulators and is the most careful of the three about what counts as evidence.

None of them documents clicking the consent notice. Webbkoll says it visits "without clicking on anything". So what they report is the before phase. The limits their authors and users have pointed out are the usual ones for this kind of measurement: one visit, from a data centre, by a bot, on pages the tool chose.

What this adds: the three-phase comparison with a verified choice, repeated runs with a stability report, evidence links from every finding, a budget check for CI, and an MCP server. It runs from your own network, which fixes the data-centre problem and replaces it with "your network is one place".

What it does not add: it tests less than Blacklight (no key logging, no session recording, one page), it is not a hosted service, and it is not a research crawler. For measuring thousands of sites, use [OpenWPM](https://github.com/openwpm/OpenWPM). For clicking banners in your own browser, use [Consent-O-Matic](https://github.com/cavi-au/Consent-O-Matic) or DuckDuckGo's [autoconsent](https://github.com/duckduckgo/autoconsent), which know far more banners than my six adapters do.

The question itself is not new either. Matte, Bielova and Santos crawled 22,949 European sites in 2019 and found 27 that stored a positive consent after an explicit opt-out, and 141 that registered consent before any choice ([Do Cookie Banners Respect my Choice?](https://arxiv.org/abs/1911.09964), IEEE S&P 2020). This is a small tool for asking that about one site.

## Development

```sh
npm install
npx playwright install chromium firefox webkit
npm run check    # lint, typecheck, tests
npm run pedant   # audit the MCP server with mcp-pedant
npm run demo     # rebuild site/ and the README screenshot from the fixtures
```

Every automated test runs against fixture sites served from localhost: the fourteen imitation sites in the demo, twenty-six more that exist only to trip the tool up (a redirect to a private address, a reject button that submits a form, a reload that answers 429, a page that never gives the main thread back, a page that tries every way it has of reaching a private address), and a DNS stub for the CNAME case. The tests touch no real site. [CONTRIBUTING.md](CONTRIBUTING.md) has the layout, [SECURITY.md](SECURITY.md) the threat model, and [CHANGELOG.md](CHANGELOG.md) what changed.

The project layout and conventions for the MCP server come from [careful-mcp-server](https://github.com/ACHultman/careful-mcp-server).

## Related

- [mcp-pedant](https://github.com/ACHultman/mcp-pedant): the reviewer. It audits an MCP server and cites the spec for each finding.
- [mcp-stickler](https://github.com/ACHultman/mcp-stickler): the proxy. It sits between a client and a stdio server and enforces a policy.
- [careful-mcp-server](https://github.com/ACHultman/careful-mcp-server): the starter. It writes a TypeScript MCP server that passes the review.
- [claude-plugins](https://github.com/ACHultman/claude-plugins): the marketplace. It installs my MCP servers as Claude Code plugins.

## Licence

MIT for the code. Adam Hultman. The tracker data in `data/` keeps its own licences: CC BY-NC-SA 4.0 for the DuckDuckGo snapshot, MIT for AdGuard's.
