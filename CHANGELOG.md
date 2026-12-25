# Changelog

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
