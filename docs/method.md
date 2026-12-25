# Method

What the tool does, in the order it does it, and where each rule lives in the code.

## The question

What did this page send, store and load before I touched the consent notice, and what changed after I rejected?

Answering it takes three observations of the same page, in browser profiles that have never seen the site:

| Phase | Profile | What happens | What is recorded |
| --- | --- | --- | --- |
| before | A | Load the page. Wait. | Everything from navigation to the end of the wait. |
| reject | A | Find the notice. Click reject. Read the consent state back. Wait. Reload once. Wait. | Everything from the click on, including the reload. |
| accept | B | Load the page. Wait. Click accept. Read the state back. Wait. | Everything from the click on. |

The wait is six seconds by default (`--settle`). It is a fixed time, not "network idle", because a page with an ad slot is never idle and a fixed time is the same on every run.

The reload in the reject phase is there because many consent platforms only block tags at page load. Without it, "after rejecting" would show the click and little else, and would miss what the next page view does under the recorded choice. `--no-reload` skips it.

The accept phase uses a second profile so that the first is never contaminated by an acceptance. What that profile did before its click is counted and not listed: the before phase is profile A's. If no notice was found in profile A, profile B is never opened.

So a run is three page loads: `src/audit.ts`, `runOnce`.

## What is recorded

`src/recorder.ts` attaches to the browser context, so it sees every frame.

**Requests.** Method, URL, resource type, status, the names of query parameters, the size of any request body, the names of cookies sent and set, the time since the phase began, the frame chain, and in Chromium the initiator from the DevTools protocol: its type and the script URLs on its stack. Request and response bodies are never read.

**Cookies.** The whole jar, at the end of each phase. For each cookie: name, domain, path, lifetime, flags, the length of the value, which responses set it by header, and which scripts wrote it through `document.cookie`.

**Storage.** Calls to `localStorage.setItem`, `sessionStorage.setItem` and `indexedDB.open`: the key or database name, the length of the value, and the script on the stack. At the end of each phase the tool also lists what is in local and session storage, and reports any key it did not see being written, with no script named. That catches writes by assignment (`localStorage.x = 1`).

**Fingerprinting-related API calls.** A script injected before the page's own (`src/inject.ts`) wraps a fixed set of APIs and counts calls per script: canvas read-back, `measureText`, WebGL debug renderer info, `OfflineAudioContext`, WebRTC data channels, a handful of `navigator` and `screen` properties, battery status, media device enumeration.

Service workers are blocked, because a service worker makes requests the recorder cannot attribute or refuse.

## Redaction

A report is meant to be passed around, and URLs carry identifiers. By default (`src/redact.ts`):

- query values become their lengths: `?uid=[36]&ev=[8]`
- path segments that look like identifiers are shortened: `/u/3f9a…[32]/`
- fragments and credentials are dropped
- cookie values and storage values are recorded as lengths only
- a TC string is shown as its first and last eight characters, because [the CJEU has held](https://curia.europa.eu/jcms/upload/docs/application/pdf/2024-03/cp240044en.pdf) that one can be personal data

`--raw` turns this off. The MCP server has no such switch.

Redaction happens when the record is made, so a report never holds the values. The process does hold raw URLs in memory while it runs.

## First party, third party, tracker

`src/classify.ts`.

**Party.** A request is first-party when its host has the same registrable domain as the audited page, per the Public Suffix List including its private section. So `cdn.example.co.uk` is first-party to `www.example.co.uk`, and `bob.github.io` is third-party to `alice.github.io`.

**Tracker.** A lookup in a pinned snapshot of DuckDuckGo's tracker data. A host is called a tracker when DuckDuckGo blocks it by default, or when one of DuckDuckGo's path rules blocks that particular URL. The second case matters: `connect.facebook.net` is not blocked by default, and `connect.facebook.net/en_US/fbevents.js` is. Hosts the list knows and does not block (CDNs, embeds) get an owner and categories and are not called trackers. I dropped the rules that only apply on certain sites or resource types, so a match never depends on context the tool does not model. That errs toward saying less.

**CNAME cloaking.** For every first-party host, the tool asks DNS for the CNAME chain. If the chain leads outside the site to a domain on DuckDuckGo's list or on AdGuard's list of known cloaking targets, the host is reported as "cloaked", with the chain. [Dimova et al.](https://petsymposium.org/popets/2021/popets-2021-0053.pdf) found this on about 10% of the top 10,000 sites in 2021. `--dns-server` chooses the resolver; the default is your system's. A CNAME to a CDN is recorded and not flagged.

The cloaking check sees CNAMEs only. A tracker reached through an A record to its IP range, or through a reverse proxy on the site's own server, looks first-party and is reported as first-party.

## Finding and operating the notice

`src/consent.ts`. This is the part most likely to be wrong on a site I have not seen.

There are six adapters, for OneTrust, Cookiebot, Didomi, Quantcast/InMobi, Usercentrics and TrustArc. An adapter is a list of plans; a plan is a list of steps; a step is "click the first visible one of these selectors". The first plan is the one-click reject. Later plans are the two-step and three-step flows, for sites configured without a reject button on the first layer.

If no adapter's markers are present, or its plans find nothing, the fallback runs. It collects every visible button-like element in every frame, walking into open shadow roots. It keeps those whose label, normalised, is exactly one of the labels in `src/lexicon.ts` (twelve languages, about 250 reject and accept labels). The match is exact because "accept" is inside "do not accept". The element also has to sit inside something that looks like a consent notice: an ancestor whose id or class says so, or a fixed or dialog ancestor whose text does, or a frame whose document does. Without that, a "Decline" button in a newsletter pop-up would qualify.

If there is no reject control, it tries "manage options", then "reject all" in the panel that opens, then "save". If the panel has no "reject all", it clicks "save" without changing any toggle, and the report says exactly that, because whatever was on by default stayed on.

What it will not click: a link that leaves the document, or a submit control whose form posts, has an action, or has a field other than checkboxes and radios. The check covers the control, everything it sits inside (through shadow roots and slots) and everything inside it, including a `<label>` that points at a control elsewhere, `formaction` and `formmethod` on the button, and a `<base>` that changes where `#` goes. A link with an empty `href` reloads the page and is declined too.

After a click the tool checks that the notice closed. If the click replaced the document, it waits for the new one and looks for the same control again: a notice that comes back after a reload did not close.

What it cannot reach: a closed shadow root, a notice drawn on a canvas, a label that is not in the lexicon, an image button with no text. These come out as "no notice found" or "no control found". One of the fixtures is a closed shadow root for this reason.

## Verifying the choice

`src/consent-state.ts`. A click is not a rejection. After clicking, the tool reads back every consent signal it understands:

| Signal | Read from | A rejection looks like |
| --- | --- | --- |
| IAB TC string | `__tcfapi('getTCData')`, then decoded by `src/tcstring.ts` | No purpose, vendor or special feature has consent, and the CMP's event status is `useractioncomplete` or `tcloaded` |
| OneTrust | `OptanonConsent` cookie | Only the strictly-necessary group is on, and `OptanonAlertBoxClosed` exists |
| Cookiebot | `Cookiebot.consent` | `marketing`, `statistics` and `preferences` are false, and `hasResponse` is true |
| Didomi | `Didomi.getUserStatus()` | No purposes or vendors enabled |
| Usercentrics | `UC_UI.getServicesBaseInfo()` | No non-essential service has consent |
| TrustArc | `notice_gdpr_prefs` cookie | Level 0 only |
| Google consent mode | the last `consent update` in `dataLayer` | `ad_storage` and `analytics_storage` are `denied` |

Each signal that is present votes. Then:

- all present signals match, the flow finished and the notice closed, and the state is not the one that was already there before the click: **verified**
- signals match but the notice is still open, or nothing changed: **clicked, not verified** or **click had no effect**. A platform whose defaults read like a rejection has not recorded one.
- any one does not: **contradicted**. A page that says "denied" in one place and "granted" in another has not recorded a rejection.
- none present, notice closed: **clicked, not verified**
- none present, notice still open: **click had no effect**

A TC string with no consents often still has legitimate-interest flags set. The tool reports that as a second sentence and does not count it against the rejection, because the string cannot say what the visitor was told. You may weigh it differently.

"Verified" is a statement about what the consent platform recorded. Whether the tags on the page then respect it is what the rest of the report is for.

## Findings

`src/analyse.ts`. A finding is one thing that was seen: a tracker host, a cloaked host, a cookie, a storage write, a fingerprinting signal, the outcome of a choice.

Each has:

- **observed**: counts, names, the phase. Checkable against the records.
- **interpretation**, sometimes: what it may mean, in conditional language. Absent when there is nothing to add.
- **evidence**: ids of the records behind it.
- **seen in runs** and **stable**, when there was more than one run.

No finding uses the words "violation", "illegal" or "non-compliant". A test fails if one does.

The fingerprinting heuristics follow the criteria in Englehardt and Narayanan's 2016 measurement study, which Blacklight also uses, simplified:

- canvas, **likely**: text drawn on a canvas at least 16 by 16, then read back losslessly
- fonts, **likely**: `measureText` with 50 or more distinct fonts
- audio, **likely**: an oscillator or compressor rendered through an `OfflineAudioContext`
- WebGL renderer strings, WebRTC data channel plus offer, five or more device properties from one script, battery, media devices: **possible**. These have ordinary uses.

## Repeated runs

`--runs n` does the whole thing n times, in fresh profiles each time, and matches findings across runs by a stable key. A finding is **stable** when every run that reached its phase showed it. The report says how many were and were not, and shows the totals per run.

The detail (request tables, comparison) is always from run 1. The other runs are in the JSON.

The report also records the browser and its version, the User-Agent, locale, timezone, viewport, the wait time, the operating system, the Node version and the commits of the tracker lists. It does not record your IP address or location. It says that the result depends on it.

## The rules, and where they are enforced

| Rule | Where |
| --- | --- |
| Only `http:` and `https:` | `assertAuditable` in `src/netguard.ts` |
| No private, loopback, link-local, CGNAT, multicast or documentation ranges, IPv4 or IPv6, including IPv4 embedded in IPv6 | `isPrivateAddress`, `checkUrl` |
| The same check on every connection the browser makes: subresources, redirects, workers, WebSockets | `src/guardproxy.ts`, a proxy that resolves, checks and pins each address. The route handlers in `src/recorder.ts` refuse what they can see earlier. |
| In WebKit, which sends WebSockets and WebRTC around a proxy: no WebRTC, no workers, no WebSocket that connects | `WEBKIT_REMOVED` and the sealed branch of `attach` in `src/recorder.ts` |
| Chromium runs with its sandbox, or the report says it did not | the launch in `audit`, `environment.sandbox` |
| A page cannot hold the tool: three seconds to answer, forty frames, sixty seconds for a choice, a ceiling on the audit | `Deadline` and `MAX_FRAMES` in `src/within.ts`, `makeChoice`, the watchdog in `audit` |
| A hostname with any private address among its records is refused | `checkUrl` |
| If a response still arrives from a private address, the network is cut, the run stops and the phase's data is dropped | `onResponse` in `src/recorder.ts`, `tainted` in `src/audit.ts` |
| Three page loads per run, five runs at most | `runOnce`, `MAX_RUNS` |
| Two seconds at least between loads on a public site, counted per registrable domain, whatever flags are passed | `pace`, `MIN_PUBLIC_DELAY_MS` |
| Blocked means stop, in any phase: no retry, no second profile, no further runs | `detectBlock`, `runOnce`, the loop in `audit` |
| Click nothing but a consent control: no links that go somewhere, no forms that post or have fields, looking at ancestors and descendants as well as the control | `harmless` inside `pick` in `src/consent.ts` |
| A consent cookie counts only if the page itself would be sent it | `readConsentState` in `src/consent-state.ts` |
| No permissions granted, dialogs dismissed, downloads refused | `open` in `src/audit.ts` |
| The MCP server never allows private addresses or raw values | the `audit_page` handler in `src/server.ts` |

It does not read `robots.txt`. It makes one page view of a URL a person chose, the way a browser does, and does not crawl. If you think that is the wrong call for your site, I would like to hear it.

## What "blocked" means

The tool reports blocked, and stops, when:

- the page request is answered with 401, 403, 407, 429, 451 or 503, or any other 4xx or 5xx
- the page that loads contains a known challenge widget (Cloudflare, DataDome, PerimeterX, Akamai, GeeTest)
- the page has the title of a challenge page and almost no text
- the page is a CAPTCHA and little else
- the connection fails, or the server does not answer within 45 seconds

A page that answers and then stalls while it is being parsed is not blocked. The tool carries on with what loaded and says so in a note.

It does not change its User-Agent, patch `navigator.webdriver`, solve anything, or try again. From outside, a bot check, a rate limit and a regional block look the same, and the report says so.
