# Changelog

## 0.1.1 (2026-12-24)

### Found in a second review

A second pass over 0.1.0, looking for ways a page could hurt the person running the tool or get the tool to do more to a site than it says it does. Each item below has a fixture and a test that failed before the fix. None was found in use. If you ran 0.1.0, this is what you were exposed to.

**Things 0.1.0's documents said that were not true**

- **Chromium ran without its sandbox.** SECURITY.md said the page ran "with its sandbox on". Playwright starts Chromium with `--no-sandbox` unless told otherwise, and the tool did not tell it. Every Chromium run in 0.1.0, on every platform, had no renderer sandbox, so a page with a working renderer exploit would have had the run of your user account instead of a sandboxed process. Now the tool asks for the sandbox. Where it cannot start (Linux with user namespaces restricted, root in a container) the tool falls back and says so on stderr and in the report.
- **In WebKit, a redirect to a loopback address went around the address check, and the page could read the answer.** The tool handed every engine a proxy bypass entry that only Chromium understands. Playwright's WebKit, given a bypass list with anything in it, follows a redirect to `127.0.0.1` or `localhost` without the proxy for scripts, stylesheets, images, frames, media and beacons. In my test a page on a public name loaded `<script src>` from its own server, the server answered 302 to a listener on `127.0.0.1`, and the script from loopback ran in the page. So during a `--browser webkit` run of 0.1.0, a hostile page could make GET requests to services on your machine and read any response that works as a script or shows its size as an image. The in-browser check does not see redirects, the proxy never got the request, and the response-address check did not fire for these. LAN addresses were not reachable this way, only loopback. WebKit is no longer given a bypass list, and then it sends loopback to the proxy, which refuses it. I measured this on macOS; I do not know whether Playwright's WebKit on Linux or Windows did the same.
- **In WebKit, WebSockets and WebRTC went around the address check.** The README said WebSockets went through the proxy. In Playwright's WebKit they do not: a page, or a worker, could open `ws://` and `wss://` connections straight to loopback or a LAN address, with a hostname the browser resolved itself, so DNS rebinding worked too. SECURITY.md said WebRTC in WebKit could send UDP and "cannot read anything back". It could also open TCP connections to a TURN server address of the page's choosing. Together that let a hostile page reach, and over a WebSocket talk to, services on your machine and network during a `--browser webkit` run, including through the MCP server. Chromium and Firefox were not affected: I checked both with listeners on private addresses and nothing arrived. WebKit runs with the address check on now remove WebRTC and workers from the page and refuse every WebSocket. That changes how some pages behave in WebKit, and the report says so.

**Ways a page could hold or exhaust the tool**

- **A consent string could make the decoder allocate over a gigabyte.** A TC string of about 16,000 characters with 1,800 publisher restrictions, each naming vendors 1 to 65,535, decoded into 118 million ids: 3.3 seconds and 1.15 GB in my measurement, from a string any page can hand to `__tcfapi`. The cap on ranges was per section, not per string. The decoder now has one budget of 200,000 ids for the whole string and refuses before expanding.
- **A page could keep an audit running for many minutes, or for good.** A page that took the main thread and had a couple of dozen frames made every question the tool asked wait out its own timeout, per frame. The fixture for this, a busy loop and twenty-five frames, was still running after twenty-three minutes on 0.1.0, when I stopped it; it takes fifteen seconds now. There was no limit on the audit as a whole, and the MCP server runs one audit at a time, so one page could block the queue. There is now a three-second liveness check, a forty-frame cap, sixty seconds for a consent choice, bounded teardown, and a ceiling on the whole audit.

**Clicks the good-citizen rules did not allow**

- The check that a "reject" control is safe to click looked at the control and its ancestors in the light DOM. It missed: a span or `role="button"` element inside a submit button; `formaction` and `formmethod` on the button; a `<label for>` pointing at a submit button elsewhere; a button-like element wrapped around a link; a shadow host or slot inside a link; a bare `#` on a page whose `<base>` points elsewhere; an empty `href`; and a fragment link with `target="_blank"`. On a page built like that, by malice or by accident, 0.1.0 submitted the form (three of the fixtures received a POST), followed the link (three received a GET for the linked page), reloaded the page, or opened it again in a new tab: requests the site did not get from a person, and more page loads than the three the tool promises. Eight fixtures, one for each. All are declined now.

**"Verified" that was not backed by this page's evidence**

- Consent cookies were read from the whole cookie jar, so another site's `OptanonConsent` or `notice_gdpr_prefs`, set in a frame or a popup, could be read as this site's record of the choice. Only cookies the page itself would be sent count now.
- If the click reloaded the page and the notice came back, the old notice element was gone and the tool took that for "closed". It now waits for the new document and looks again.

**Page text in the tool's own sentences**

- Three places put page-chosen words into evidence sentences without quotes: OneTrust group ids, the CMP's event status, and Google consent mode values. DNS alias chains were also passed through as they came. A page (or its DNS) could use these to put instructions in front of a model reading an MCP result. They are now limited to id-shaped values, the words the specifications define, and real hostnames. Cookie names and storage keys in findings are quoted.
- The HTML report escaped all of this correctly in 0.1.0. A new test opens a report built from hostile data in a browser with scripts allowed and confirms nothing runs and nothing loads.

### Also in this release

- The HTML report lists the requests the tool refused, as SECURITY.md already said it did. In 0.1.0 they were only in the JSON.
- In WebKit the tool refused the page's own `blob:` and `data:` URLs as "not http", which broke every worker made from a blob. They are let through now, in the runs where workers exist at all.
- The report's environment records whether Chromium's sandbox was on.
- The names of cookies sent with a request are listed in sorted order. They were in header order, which changed between two runs of the same page when two scripts raced to set a cookie. CI found that, in the new test that audits a fixture twice and compares.
- Tests that were admitted gaps: the response-address check is now triggered for real in Chromium; the proxy's address pinning is tested against a resolver that changes its answer; HTTPS goes through the proxy's CONNECT path against fixtures with a certificate authority generated for each test run (no key is committed); and the address guard is tested in all three engines against listeners on private addresses, where 0.1.0 tested it in Chromium only.
- Workflow actions are pinned to commits. Dependabot groups updates weekly and leaves `typescript` and `@types/node` majors to be done by hand.

### What held

For the record, things I tried to break and could not: the address ranges and URL handling in `netguard`; the proxy for HTTP and HTTPS in Chromium and Firefox, including redirects, `localhost`, media, beacons, workers and WebSockets; WebRTC containment in those two; HTML escaping and the report's CSP; output path handling in the CLI; the pacing and blocked-means-stop rules.

## 0.1.0 (2026-12-24)

First release.

- Three-phase audit of one page: before any interaction, after rejecting, after accepting in a second clean profile. Chromium, Firefox and WebKit through Playwright.
- Records requests, cookies, storage writes and fingerprinting-related API calls, with initiators in Chromium.
- Consent notices: adapters for OneTrust, Cookiebot, Didomi, Quantcast/InMobi, Usercentrics and TrustArc; any IAB TCF platform through `__tcfapi`; a fallback on button labels in twelve languages. Two-step flows, open shadow roots, iframes.
- A choice is reported as verified only when the consent state was read back and matches. Own TC string decoder, tested against the IAB specification's examples and the IAB library.
- Tracker classification from a pinned DuckDuckGo snapshot (CC BY-NC-SA 4.0). CNAME cloaking detection with AdGuard's list (MIT). Public Suffix List for first and third party.
- Findings split into observed and interpretation, each linked to its evidence. Values redacted by default. Repeated runs with a stability report.
- Self-contained HTML report with no scripts and a strict CSP. JSON report.
- Budget file, exit codes, and a GitHub Action.
- MCP server over stdio with five tools. Scores 100 on mcp-pedant v0.3.0.
- Refuses non-http(s) URLs and private addresses by default, for the page and for every connection the browser makes. The browser reaches the network through a proxy inside the tool that resolves, checks and pins each address, so redirects, workers, WebSockets and DNS rebinding are covered.
