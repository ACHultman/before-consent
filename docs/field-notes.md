# Field notes

The tests run against fixtures I wrote, which proves the tool agrees with me. This is what happened when it met sites I did not write.

## What I did

On 24 December 2026 I ran the tool once each against the home pages of sixteen large public sites: ten news sites and six retailers, in Canada, the United States, the United Kingdom, France, Germany, Spain, Italy and the Netherlands. I meant to do ten. The first ten went badly enough that I added six more to have something to say about banners.

Each was one default run from a home connection in Vancouver: headless Chromium, three page loads at most, five seconds apart, one site at a time. One site was visited a second time, because the first attempt hung the tool and I needed to know the fix worked. No site was run more than that.

I am not naming the sites and I am not publishing the reports. This is a note about the tool. Sixteen single visits from one city say nothing reliable about any one of those sites, and the method page explains why.

## What happened

| Outcome | Sites |
| --- | --- |
| Blocked or did not load | 8 |
| Loaded, and the tool found no notice | 3 |
| Loaded, a notice was there, the tool could not find a way to reject | 2 |
| Loaded, reject clicked, click had no effect | 1 |
| Loaded, reject clicked, state read back did not match a rejection | 1 |
| Loaded, reject clicked and verified | 1 |

So: sixteen sites, eight audited at all, one verified rejection.

### Blocked: 8 of 16

- Five answered the first request with HTTP 403. On at least two of those the 403 page loaded a commercial bot-detection vendor's challenge script.
- One closed the connection with a protocol error, which is another way of saying no.
- Two timed out. One of them never answered. The other did answer, and its page then stalled; at the time the tool counted that as not loaded. It now carries on with a note in that case. I did not go back to check the change on that site, so it is tested on a fixture only.

Five of the six retailers are in this group. News sites did better: three of ten.

This is the main thing I learned. A headless browser that says "Headless" in its User-Agent is turned away by about half of large sites, and by nearly all large retailers I tried. The tool reports that and stops, which is the rule. It also means that for a lot of the sites people most want to ask about, the answer from this tool is "blocked".

### No notice found: 3 of the 8 that loaded

Three sites loaded and the tool saw nothing it recognised as a consent notice. None of the three loaded anything from a consent platform I know by hostname. All three are European sites being visited from Canada.

I do not know whether a person would have seen a notice. The tool cannot tell "no notice for this visitor" from "a notice I cannot see", and I did not check by eye. Those three reports contain a before phase and nothing else, which is what they should contain.

### Notices it could not operate: 2

- One loaded a known consent platform and exposed `__tcfapi`, and showed no notice the tool could find. Most likely the platform decided a visitor from Canada did not need one. The tool reported "no control found".
- One showed a notice with a way to accept and no way to reject that the tool recognised. The tool reported "no control found" for reject. In the second profile it accepted, and verified the acceptance from the TC string.

### Notices it operated: 3

- **Verified.** A two-step flow inside an iframe from the platform's own origin: "manage", then "reject all". The TC string read back had no consents and the CMP marked the user action complete. Accept was verified too.
- **Contradicted.** One click on a reject control. The TC string read back had no purposes and no vendors, and one special feature opt-in set. By the rule the tool applies, that is not a clean rejection, so it said "contradicted". I think that is the right word for what the string says and I would not build a larger claim on one bit from one visit.
- **Click had no effect.** A site that offers a subscription as the alternative to accepting. The tool found "manage" and then a reject control, clicked both, and the notice stayed. It reported "click had no effect" and no after-reject phase. In the second profile it found no accept control either.

## What that says about the tool

**The adapters are untested on real sites.** All three notices the tool operated were handled by the generic path: `__tcfapi` plus button labels. The six platform adapters (OneTrust, Cookiebot, Didomi, Quantcast, Usercentrics, TrustArc) were not exercised once on a page that loaded. The only site that loaded one of those platforms was one of the timeouts. They pass on my imitations of each platform. That is all I can say for them.

**The verification held up.** In three operated notices it produced three different answers, and each one matches what was read back. It did not call anything verified that was not.

**The fallback is carrying the weight.** Iframe notices, two-step flows and TCF decoding all worked on real pages.

**Pay-or-consent walls defeat it.** At least one of the sixteen had one, and the notice with no reject may have been a second. There is no reject to click, and the tool says so.

**It hung once.** One page left a frame in a state where a question to it never returned, and the tool waited forever. Every question to a page now has a deadline. Fixtures did not find that; a real site did, on the twelfth try.

## What the before phase showed

For the eight that loaded, before any interaction:

| | Lowest | Median | Highest |
| --- | --- | --- | --- |
| Requests | 44 | 123 | 521 |
| Third-party requests | 7 | 27 | 290 |
| Hosts on the tracker list | 0 | 1 | 28 |
| Cookies in the jar | 3 | 10 | 38 |

- Three of the eight contacted no host on the tracker list before a choice. Two contacted twenty or more.
- Two had a first-party subdomain that is a DNS alias for a listed tracker.
- One had two fingerprinting signals rated likely (canvas and audio) before any choice. One had one rated possible.
- On the three sites where accept was verified, the click on accept was followed within six seconds by first contact with 56, 124 and 133 hosts on the tracker list.

Eight sites is an anecdote. I am giving the numbers so that the next person can compare, and for no other reason.

## What I would do next

- Test the adapters against real deployments, starting with the two most common platforms. That needs sites that load, which means someone running this against their own site, or a staging copy.
- Find out what the three "no notice" sites show a person. If they show one, that is a gap in detection I cannot see from here.
- Run from a European network. Most of these sites treat a Canadian visitor differently, and the question the tool asks matters most where the rules are strictest.
