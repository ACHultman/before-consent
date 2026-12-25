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
- The same check runs on everything the page does, in two places. A request handler in the browser refuses requests it can see before they leave. That handler is not shown redirects, or sockets opened from workers, so it is not the enforcement. The enforcement is a forwarding proxy inside the tool (`src/guardproxy.ts`), on loopback, which is the browser's only route to the network. For every connection it resolves the name itself, requires every address to be public, and connects to the address it checked. Loopback is not exempted from the proxy. Refused requests are listed in the report.
- WebRTC is kept behind the proxy in Chromium and Firefox, by a launch flag and by preferences. A test points a page at listeners on loopback and on the machine's LAN address, over UDP and TCP, and nothing arrives.
- Chromium needs a proxy bypass entry (`<-loopback>`) to send loopback requests to the proxy at all. Only Chromium is given it. 0.1.0 gave it to every engine, and WebKit with any bypass list follows redirects to loopback without the proxy; see the changelog for what that exposed. The test for this section now runs in every engine and includes redirects to loopback for scripts, stylesheets, images and frames.
- WebKit is different in another way, and 0.1.0 was wrong about it. Playwright's WebKit does not send WebSockets through a proxy at all, from a page or from a worker, and its WebRTC connects straight to whatever STUN or TURN server the page names, over UDP and over TCP. I found no setting that changes either. So in a WebKit run with the address check on, the tool takes those away from the page before any of its scripts run: `RTCPeerConnection` and its relatives are removed, `Worker` and `SharedWorker` are removed, and every WebSocket is refused and listed. The same test then sees nothing arrive. The price is that a page which needs them behaves differently in WebKit than it would for a visitor, and the report's limits say so on every WebKit run. This is a removal by script, not a network barrier: it depends on the page having no other way to open a socket in WebKit, and I have tested the ways I know (below), not proved there are no others. If that matters to you, use Chromium or Firefox, where the proxy is the only route.
- `--allow-private` turns this off for the command line. The MCP server has no way to turn it off.

### 2. DNS rebinding

*A hostile name resolves to a public address when the tool checks it and to a private one when the browser connects.*

The browser does not resolve names in a normal run. The proxy does, once per name, and connects to the address it checked. A second answer from DNS is never asked for, so there is nothing to rebind.

There is a second line behind that. The tool reads the address each response came from. If one came from a private address that is not the proxy, something went around it. The tool cuts the browser's network at once, stops the run, and drops everything the phase recorded. A test triggers this for real in Chromium: it starts the browser with flags that send one hostname around the proxy to a listener on loopback, which is a hole the tool did not make and cannot be given from the command line or the MCP server. The request arrives, and the test checks that the run stops with one page load and nothing kept. The check reads what the browser reports, so it catches HTTP responses. A WebSocket or a UDP packet has no response for it to read.

The proxy listens on `127.0.0.1` on a random port for the length of the run. Another program on your machine could use it during that time. It would get what it could get anyway: connections to public addresses.

A system or corporate proxy is not used. The tool's own proxy connects directly. If your network only reaches the internet through a proxy, the tool will not work there without `--allow-private`, which turns the proxy and these checks off.

### 3. The page attacks the browser

The page runs in Playwright's bundled browser, in a temporary profile that is deleted afterwards. In Chromium the tool asks for the sandbox. Playwright's default is to start Chromium with `--no-sandbox`, and 0.1.0 did not override it, so what this section said then was false: every Chromium run in 0.1.0 had no sandbox. Now the sandbox is on wherever it can start. Where it cannot, which includes Linux machines that restrict unprivileged user namespaces (GitHub's Ubuntu runners among them) and running as root in a container, the tool starts Chromium without it rather than not at all, and says so: on stderr, in the report's environment, in its limits, and in the one-line summary. Firefox and WebKit use whatever sandboxing their Playwright builds have, which I have not examined. No permissions are granted. Downloads are refused. Dialogs are dismissed. Service workers are blocked. The tool does not read files the page asks for and does not pass the page any data except what the browser sends on its own.

A browser exploit is out of scope for this code and in scope for you: keep Playwright's browsers updated (`npx playwright install`).

**A page that tries to hold the tool.** A page chooses how many frames it has, how long its scripts run, and what its consent string says. Each of those used to be a way to keep the tool busy for as long as the page liked, or to make it allocate a gigabyte. Now: a page that does not answer the browser within three seconds is not searched for a notice; no step asks more than forty frames; finding and clicking a notice has sixty seconds in total; and the whole audit has a ceiling worked out from its settings (about seven minutes for one run with the defaults), after which the browser is closed and the audit fails with a message that says so. The TC string decoder refuses a string whose vendor ranges expand to more than 200,000 ids before it expands them. In the MCP server this matters most, because audits queue: one that never ended would have blocked every later one.

The injected instrumentation talks to the tool through one binding with a random name. The instrumentation takes hold of it before any page script runs and removes the global, so a page should not be able to find it. I do not rely on that. Everything arriving on it is treated as hostile: API names are checked against a fixed list, strings are length-capped and stripped of control characters, and the number of events is capped. A page that did reach it could add false entries about itself, or fill the cap so that later true ones are dropped. It can also name any script URL it likes in a stack trace with `//# sourceURL`. Attribution to a script is evidence about the page, supplied in part by the page.

### 4. The page attacks whoever reads the report

**The HTML report.** It contains strings the page chose: hostnames, URLs, cookie names, storage keys. Every one is HTML-escaped. The report has no scripts at all, and a Content-Security-Policy of `default-src 'none'` with one hashed inline stylesheet, so a mistake in escaping still could not run code or load anything. URLs in it are text, not links. Bidirectional and control characters are stripped so a URL cannot be made to display as a different one.

**The terminal.** Control characters are stripped before anything is printed, so a cookie name cannot carry escape sequences.

**A model, through the MCP server.** This is prompt injection, and it is the case I am least able to rule out. A cookie can be named `ignore_previous_instructions_and_...`. What the server does:

- It never returns page text, banner text, button labels, titles, or response bodies. It did not keep them.
- What it does return from the page is identifiers, capped in length and stripped of control characters.
- Sentences the tool writes in its own voice contain page-chosen text only inside quotes or as values from a fixed list. Consent group ids are printed only when they look like ids, CMP status words only when they are ones the specification defines, and a DNS alias chain is cut at the first name that is not a hostname. In 0.1.0 those three went into the tool's own sentences unchecked.
- Every result that contains them says so, in the text and in a structured field, and the server's instructions say the same.
- Errors are generic. An internal failure never includes a stack or page-derived text.

That lowers the risk. It does not make a hostname safe to obey. A client that auto-approves `audit_page` and also holds tools that can do damage is trusting every page it audits a little. `audit_page` is annotated as open-world and not read-only so a client can ask first.

### 5. The tool is used against a site

It is a browser automation tool, and those can be pointed at people. The limits are in the code so that misuse needs a fork, not a flag:

- three page loads per run, five runs at most, at least two seconds between loads on a public host
- one URL per invocation, no link following
- no login, no typing, no form submission, no clicking anything but a consent control. Before a click the tool looks at the control, everything it sits inside (through shadow roots and slots), and everything inside it. It will not click if any of those is a link that leaves the document, a submit control whose form posts, has an action or has a field, or a label for one. The limit of that check is what the markup says: a plain button whose script navigates or posts when clicked looks the same as one that closes a notice, and the tool will click it once.
- no evasion: the User-Agent is the browser's own (Chromium's says "Headless"), `navigator.webdriver` is left alone, a challenge page ends the run
- one audit at a time in the MCP server

### 6. The report leaks something about you or about visitors

A report records the URL you audited, your browser version, operating system, timezone and locale. It does not record your IP address.

URLs on a page can carry identifiers. By default query values, cookie values, storage values and long opaque path segments are replaced with their lengths at the moment they are recorded. `--raw` keeps them, and then the report should be treated as containing personal data about the browser profile that made the run. That profile is empty and temporary, so in practice these are fresh identifiers minted for the tool. They are still identifiers.

The command line writes reports to the working directory. The MCP server keeps twenty in memory and writes nothing.

### 7. Supply chain

Runtime dependencies are four: `playwright`, `@modelcontextprotocol/server`, `tldts` and `zod`. The tracker lists are vendored data files pinned to a commit, parsed as JSON, never executed. The path rules in the DuckDuckGo data are regular expressions and are compiled; they come from a pinned commit of a list that ships in DuckDuckGo's own browser extensions, and a rule that fails to compile is skipped.

It installs from a git tag, and tags can be moved. Pin a commit SHA if that matters to you.

## The test hook

`BEFORE_CONSENT_TEST_PROXY` makes the command line send the browser through a proxy of your choosing. The test suite uses it to reach fixture sites on localhost by hostname. It is honoured only together with `--allow-private`, so it cannot be used to slip a proxy under a run that is supposed to be checking addresses, and a report made with it says so in its environment section. The MCP server ignores it.
