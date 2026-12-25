# Limits

What this tool cannot see, cannot do, or can get wrong. If a report matters to you, read this first.

## It sees one visit, from one place, by a robot

**Vantage point.** The run connects from your machine's network. A site can serve a different notice, or none, depending on the country it thinks you are in. A run from Vancouver says what the site does to a visitor from Vancouver. `--locale` and `--timezone` change what the browser claims, not where the packets come from. The tool adds no proxy or VPN and does not record your location. If you run it through your own VPN, the report cannot tell.

**Run-to-run variation.** Ad auctions, A/B tests, rotating tags and caches make two visits differ. `--runs` measures that and marks findings as stable or not. Stable across three runs in one minute is still not stable across a week.

**Bot detection.** The browser is headless, and Chromium says so in its User-Agent. Half of the large sites I tried blocked it, and the report says "blocked". Others serve it something subtly different: fewer ads, more fingerprinting, no banner. The tool cannot tell when that happens. The Markup found the same with Blacklight and measured it as "very similar, but not exactly the same" as a residential visit.

**One page.** It loads the URL you give. Other pages on the site may behave differently.

**No interaction.** It does not scroll, hover, click around or log in. Tags that fire on scroll or on a second page view are not seen. Sites that treat scrolling as consent, which regulators say it is not, will look quieter here than they are to a person.

**A fixed wait.** Six seconds after each load and each click. A tag that fires at ten seconds is missed. `--settle` changes it.

## It sees the browser's side only

**Server-side tracking is invisible.** If the site's own server forwards your visit to an ad platform, the browser makes one first-party request and nothing here looks different. This is a growing share of tracking and this tool cannot see any of it.

**First-party proxies.** A tracker reached through a path on the site's own domain looks first-party. The CNAME check catches DNS aliases only.

**Who wrote a cookie or a storage key is partly the page's word.** Attribution comes from the script URL on the stack when the write happened. A script can give itself another name. Storage written by assignment is found afterwards and has no script at all. A cookie's writers are tracked by name, so two cookies with one name on different subdomains share them.

**Request bodies are not read.** The tool records that a POST happened and how big it was, not what was in it.

**Service workers are blocked** so that every request can be attributed. A site that depends on one may behave differently.

**Initiators are Chromium's.** The script stack for a request comes from the DevTools protocol and exists only in Chromium. It does not cover requests made inside cross-origin iframes, and Chromium reports an image beacon created from script as parser-initiated with no stack. Firefox and WebKit runs have the frame chain only.

## Consent state it cannot verify

**"Verified" means recorded, not honoured.** A verified rejection means the consent platform wrote down a rejection. Whether each vendor's tag respects it is a different question, which the request log speaks to and cannot settle.

**Unknown platforms.** There are adapters for six consent platforms and a decoder for TCF. A custom banner with no machine-readable state comes out as "clicked, not verified" at best. That is the honest answer, and it means the after-reject numbers for that site describe "after a button was pressed".

**Legitimate interest.** A TC string after "reject all" often keeps legitimate-interest flags. The tool reports them and does not judge them.

**Signals it does not read.** The Global Privacy Platform (`__gpp`), US state privacy strings, and Global Privacy Control are not read or sent. Google's consent mode is read from `dataLayer` only, and only `ad_storage` and `analytics_storage`.

**Banners it cannot operate.** Closed shadow roots, canvas-drawn notices, image-only buttons, labels outside the lexicon, flows longer than three steps, and anything behind a pay-or-consent wall. The report says "no control found" or "no notice found", and reports the before phase alone.

**It may click something a person could not.** If the browser cannot click a control because something covers it, the tool sends the click event directly. A control hidden by an ancestor's opacity or parked off screen can pass its visibility test.

**It may click the wrong thing.** The fallback matches button labels inside something that looks like a consent notice. It can be fooled by a page built to fool it, and occasionally by one that was not. The report lists every click it made so you can check.

**No reject does not mean no choice.** If the tool finds no notice, the site may have none for your region, or may have one the tool cannot see. It cannot tell which.

## Classification is a list lookup

**The list is incomplete and has opinions.** "Tracker" means "DuckDuckGo blocks this by default, at the pinned commit". A new tracker is not on it. A listed host may be doing something ordinary on this page. DuckDuckGo's categories are theirs.

**The list ages.** The snapshot is pinned so that two runs classify the same way. `npm run update-lists -- --latest` moves it.

**Party is by name.** Two domains owned by one company are third-party to each other here. The list's owner field says who owns what, where it knows.

**The data is non-commercial.** The DuckDuckGo snapshot is CC BY-NC-SA 4.0. See [data/README.md](../data/README.md).

## Fingerprinting detection is a heuristic

It counts calls to APIs that fingerprinting scripts use. It cannot see what a script did with the values. Drawing text on a canvas and reading it back is how canvas fingerprinting works, and it is also how some charting and emoji-detection code works. "Likely" and "possible" mean what they say.

A script can detect that the APIs are wrapped, and behave differently. The wrappers keep `toString()` native and nothing more.

A script that fingerprints with an API the tool does not wrap is not seen.

## The address checks

The browser reaches the network through a proxy inside the tool that refuses private addresses and connects to the address it checked. That covers redirects, workers, WebSockets and DNS rebinding. What it does not cover:

- WebRTC in WebKit. Chromium and Firefox are told to keep WebRTC behind the proxy. I have no such switch for Playwright's WebKit, so a page there can send UDP packets to an address it picks.
- Networks that need a proxy to reach the internet. The tool's proxy connects directly and does not chain to yours.
- `--allow-private`, which turns all of it off. That is what the flag is for.

[SECURITY.md](../SECURITY.md) has the detail.

## What I have not verified

- The six platform adapters work on my imitations of each platform. None has been exercised on a real site that loaded: [field-notes.md](field-notes.md). Platforms change their markup. The Usercentrics check in particular depends on how the real platform records an explicit decision, which I have read about and not observed.
- The response-address check behind the proxy has no test that triggers it for real.
- The lexicon was written by one English speaker with a search engine. The labels are ones I could find in use. Some will be wrong or missing.
- Firefox and WebKit pass a cross-section of the fixtures. The field runs were Chromium only.
- Windows and macOS are covered by CI, not by my own use on real sites.

## Nothing here is a legal conclusion

The report says what a browser did. Whether that needed consent depends on what each request was for, where the visitor and the site are, and which law applies. The EU and UK rules require consent before non-essential storage. Canada's guidance allows opt-out for some advertising under conditions. A request log does not contain the purpose of a request. The section on what regulators have said is there so you can read the sources yourself.
