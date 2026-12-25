# Contributing

Issues and pull requests are welcome. The most useful ones are about a consent notice the tool could not operate.

## Reporting a banner it could not handle

Please do not post a report about someone else's site in a public issue. I do not publish per-site results and I would rather the issue tracker did not either.

What I need is the shape of the notice, not the name of the site:

- which consent platform it is, if you can tell
- the markup of the notice and its buttons, trimmed, with the site's name removed
- the outcome the tool reported (`no-banner`, `not-found`, `failed`, `unverified`) and the steps it listed
- what a person has to click to reject

The fix is then a fixture that reproduces it and a change that passes.

## Setup

```sh
git clone https://github.com/ACHultman/before-consent
cd before-consent
npm install
npx playwright install chromium firefox webkit
npm run check
```

Node 22 or later. `npm install` builds `dist/` through the `prepare` script.

| Command | What it does |
| --- | --- |
| `npm run check` | Lint, typecheck, all tests. What CI runs. |
| `npm run test:unit` | The tests that need no browser. A few seconds. |
| `npm test` | Everything. A few minutes, most of it waiting for pages to settle. |
| `npm run pedant` | Audits the MCP server with mcp-pedant. Has to stay at 100. |
| `npm run demo` | Rebuilds `site/` and `docs/report.png` from the fixtures. |
| `npm run update-lists` | Re-fetches the tracker lists at the pinned commits. `-- --latest` moves the pins. |

`BEFORE_CONSENT_TEST_BROWSERS=chromium,firefox,webkit` chooses which engines the integration tests use. The default is whichever are installed.

## Layout

```
src/
  cli.ts            the command, and the `mcp` subcommand
  audit.ts          the run: profiles, phases, pacing, block detection
  recorder.ts       requests, cookies, storage and API calls, and the address guard
  inject.ts         the script that runs in the page
  consent.ts        finding and clicking the notice
  consent-state.ts  reading the choice back and judging it
  tcstring.ts       the TC string decoder
  lexicon.ts        button labels by language
  classify.ts       party, tracker, CNAME cloaking
  netguard.ts       which URLs and addresses may be loaded
  guardproxy.ts     the proxy that enforces that on every connection
  within.ts         a deadline for anything asked of a page
  redact.ts         what is removed from URLs and values
  analyse.ts        findings, comparison, stability
  budget.ts         the budget file and its verdict
  html.ts, text.ts  the reports
  regulators.ts     the sources section
  server.ts         the MCP server
data/               vendored tracker lists, with their licences
test/fixtures/      the imitation sites, the proxy and the DNS stub
test/unit/          no browser
test/integration/   real browsers against the fixtures
```

## The fixtures

Every automated test runs against sites served from `127.0.0.1`. No test touches the network.

`test/fixtures/server.ts` is one HTTP server that the browser uses as a proxy, so `http://onetrust.test/` and `http://analytics-co.test/collect` both arrive at it with their real hostnames, and it counts them. A UDP DNS stub answers for `.test` and serves the one CNAME the cloaking test needs. `test/fixtures/pages.ts` defines the sites: which notice each one imitates and which tags it fires before a choice, after a rejection and after an acceptance. The expected findings in `test/integration/fixtures.test.ts` are computed from that table.

The fixtures imitate the public markup and JavaScript API of each platform: element ids, cookie formats, `__tcfapi`. They contain no vendor code.

HTTPS works the way it does through any proxy: the browser asks for a tunnel, and the fixture server joins it to a TLS server that plays the same sites. Its certificate comes from a certificate authority that `test/fixtures/ca.ts` makes at the start of each run and never writes to disk, so there is no private key in the repository.

`test/integration/hostile.test.ts` holds the pages built to misuse the tool, and `test/integration/guardproxy.test.ts` drives the proxy without a browser. Two things in them need saying. The address tests put listeners on `127.0.0.1` and on the machine's LAN address and assert that nothing arrives, so they bind ports on your machine for a few seconds. And the proxy has a `dial` option that only a test can pass: the proxy still resolves, checks and chooses an address as it would for real, and the hook changes where the socket for that address is opened, because the real answer would be a public address the tests must not touch.

To add a notice: add a site to `pages.ts`, its behaviour to `CMP_JS`, and an entry to `EXPECTED` in the test. If the tool cannot handle it yet, that is the failing test to start from.

## Rules for changes

- **A new claim needs a fixture.** If the tool starts saying something new about a page, there is a fixture page that does that thing and a test with the exact expected output.
- **"Verified" stays narrow.** Nothing may report a choice as verified except `judge()` in `src/consent-state.ts`, from a state that was read back.
- **No legal conclusions.** Findings say what was observed. A test fails on words like "violation".
- **A security claim needs a test in every engine it is made for.** 0.1.0 tested the address guard in Chromium and claimed it for WebKit, where it did not hold.
- **Anything that loops over what a page supplies takes a `Deadline`.** Frames, ranges, restrictions, cookies. The page chooses how many there are.
- **The citizen rules are not options.** Page-load counts, pacing floors, the click rules and the address guard do not get flags to turn them off, apart from `--allow-private`.
- **No evasion.** Nothing that makes the browser harder to recognise as automated.
- **New data needs a licence check.** Say what the licence is and what it requires in `data/README.md`. If it does not allow redistribution, it does not get vendored.
- **TypeScript is strict** and the linter is `strictTypeChecked`. No `any`, no non-null assertions.

## Releasing

1. Update `CHANGELOG.md` and the version in `package.json`. The tag in the README's install commands has to match; a test checks.
2. `npm run check && npm run pedant && npm run demo`.
3. Tag `vX.Y.Z` and push the tag. The release workflow re-runs the checks and creates the GitHub Release.
