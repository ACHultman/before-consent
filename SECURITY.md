# Security

## Reporting

Use GitHub's private vulnerability reporting: the "Report a vulnerability" button under the Security tab of this repository. Please do not open a public issue for something exploitable. I will answer within a week. This is a one-person project and there is no bounty.

Only the latest release is supported.

## What this tool is, from a security point of view

It is a program that loads a page you name in a real browser and writes down what the page did. The page is not trusted. Neither is anything the page says about itself. An MCP client can ask it to load a page on a model's say-so, which means the URL may not be trusted either.

## Threat model

### 1. The URL points somewhere it should not

*Someone gets the tool to load `http://169.254.169.254/`, `http://localhost:8080/admin`, or a router.* From the command line that someone is you. Through the MCP server it may be a model that read a hostile web page.

What the code does (`src/netguard.ts`):

- Only `http:` and `https:`. URLs with credentials are refused.
- Literal addresses in private, loopback, link-local, CGNAT, multicast, documentation and reserved ranges are refused, for IPv4 and IPv6, including IPv4 embedded in IPv6 (mapped, NAT64, 6to4).
- Names such as `localhost`, `*.local`, `*.internal`, and single-label names are refused.
- Other names are resolved, and refused if any A or AAAA record is private. Any, not all, so a name with one public and one private record does not get through.
- The same check runs on every request the page makes, including redirects, subresources, iframes and WebSockets, before the request leaves. Refused requests are listed in the report.
- `--allow-private` turns this off for the command line. The MCP server has no way to turn it off.

### 2. DNS rebinding

*A hostile name resolves to a public address when the tool checks it and to a private one when the browser connects.* The browser does its own resolution and Playwright offers no way to pin an address for it, so the check before the request cannot close this alone.

What the code does: it reads the address each response actually came from. If that is private, the run stops, the phase is reported as blocked, and everything recorded in it is dropped. Nothing read from a private address reaches a report.

What is left: the request was already sent. A hostile page can make the tool send one blind GET, or a POST with a body the page chose, to an address on your network, and learn nothing from it directly. That is the same exposure as opening the page in your own browser, which has no such check. It is not nothing, particularly through the MCP server. If you run the MCP server somewhere with sensitive services on the local network, run it in a container or network namespace that cannot reach them.

A proxy hides the remote address from the browser. The only supported use of a proxy is the test hook, described below.

### 3. The page attacks the browser

The page runs in Playwright's bundled browser with its sandbox on, in a temporary profile that is deleted afterwards. No permissions are granted. Downloads are refused. Dialogs are dismissed. Service workers are blocked. The tool does not read files the page asks for and does not pass the page any data except what the browser sends on its own.

A browser exploit is out of scope for this code and in scope for you: keep Playwright's browsers updated (`npx playwright install`).

The injected instrumentation talks to the tool through one binding with a random name. The page can find it and call it. So everything arriving on it is treated as hostile: API names are checked against a fixed list, strings are length-capped and stripped of control characters, and the number of events is capped. The worst a page can do is add false entries about itself to its own report.

### 4. The page attacks whoever reads the report

**The HTML report.** It contains strings the page chose: hostnames, URLs, cookie names, storage keys. Every one is HTML-escaped. The report has no scripts at all, and a Content-Security-Policy of `default-src 'none'` with one hashed inline stylesheet, so a mistake in escaping still could not run code or load anything. URLs in it are text, not links. Bidirectional and control characters are stripped so a URL cannot be made to display as a different one.

**The terminal.** Control characters are stripped before anything is printed, so a cookie name cannot carry escape sequences.

**A model, through the MCP server.** This is prompt injection, and it is the case I am least able to rule out. A cookie can be named `ignore_previous_instructions_and_...`. What the server does:

- It never returns page text, banner text, button labels, titles, or response bodies. It did not keep them.
- What it does return from the page is identifiers, capped in length and stripped of control characters.
- Every result that contains them says so, in the text and in a structured field, and the server's instructions say the same.
- Errors are generic. An internal failure never includes a stack or page-derived text.

That lowers the risk. It does not make a hostname safe to obey. A client that auto-approves `audit_page` and also holds tools that can do damage is trusting every page it audits a little. `audit_page` is annotated as open-world and not read-only so a client can ask first.

### 5. The tool is used against a site

It is a browser automation tool, and those can be pointed at people. The limits are in the code so that misuse needs a fork, not a flag:

- three page loads per run, five runs at most, at least two seconds between loads on a public host
- one URL per invocation, no link following
- no login, no typing, no form submission, no clicking anything but a consent control
- no evasion: the User-Agent says "Headless", `navigator.webdriver` is left alone, a challenge page ends the run
- one audit at a time in the MCP server

### 6. The report leaks something about you or about visitors

A report records the URL you audited, your browser version, operating system, timezone and locale. It does not record your IP address.

URLs on a page can carry identifiers. By default query values, cookie values, storage values and long opaque path segments are replaced with their lengths at the moment they are recorded. `--raw` keeps them, and then the report should be treated as containing personal data about the browser profile that made the run. That profile is empty and temporary, so in practice these are fresh identifiers minted for the tool. They are still identifiers.

The command line writes reports to the working directory. The MCP server keeps twenty in memory and writes nothing.

### 7. Supply chain

Runtime dependencies are four: `playwright`, `@modelcontextprotocol/server`, `tldts` and `zod`. The tracker lists are vendored data files pinned to a commit, parsed as JSON, never executed. The path rules in the DuckDuckGo data are regular expressions and are compiled; they come from a pinned commit of a list that ships in DuckDuckGo's own browser extensions, and a rule that fails to compile is skipped.

It installs from a git tag, and tags can be moved. Pin a commit SHA if that matters to you.

## The test hook

`BEFORE_CONSENT_TEST_PROXY` makes the command line send the browser through a proxy. The test suite uses it to reach fixture sites on localhost by hostname. It is honoured only together with `--allow-private`, so it cannot be used to slip a proxy under a run that is supposed to be checking addresses, and a report made with it says so in its environment section. The MCP server ignores it.
