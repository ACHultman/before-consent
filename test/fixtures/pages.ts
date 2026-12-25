/**
 * The scripts and markup the fixture sites serve. Everything here is plain
 * JavaScript in strings, written the way a small site would write it.
 *
 * Every company, domain and identifier is made up. The consent platforms are
 * imitations of the real ones' DOM ids, globals and cookies, and nothing
 * more: none of their code is here.
 */
import { TC } from "./tc-encode.ts";

export type CmpKind =
  | "onetrust"
  | "cookiebot"
  | "didomi"
  | "quantcast"
  | "usercentrics"
  | "trustarc"
  | "tcf"
  | "twostep"
  | "shadow"
  | "iframe"
  | "ignores"
  | "cloak"
  | "closed"
  | "none";

export type Tag = "analytics" | "ads" | "social" | "fingerprint" | "cloak";

export interface Site {
  host: string;
  title: string;
  lang: string;
  cmp: CmpKind;
  /** Tags fired on every page load, whatever the visitor chose. */
  pre: Tag[];
  /** Tags fired once the visitor accepts, and on later loads. */
  accept: Tag[];
  /** Tags fired once the visitor rejects, and on later loads. An honest site has none. */
  reject: Tag[];
  /** Whether the platform exposes __tcfapi. */
  tcf?: boolean;
  /** Whether the platform pushes Google consent mode updates. */
  consentMode?: boolean;
  /** A banner that records consent whatever was clicked. */
  ignoresReject?: boolean;
  /**
   * Ways a notice can look rejected without being rejected.
   * "no-deny": the banner has no reject control at all.
   * "dead-reject": the page announces "denied" at load, and its reject button does nothing.
   */
  quirk?: "no-deny" | "dead-reject";
  blurb: string;
  /** Extra markup for the page body. */
  extra?: string;
  /** Left out of the demo: it exists to test the tool, not to show a banner. */
  internal?: boolean;
}

export const SITES: Site[] = [
  { host: "onetrust.test", title: "The Harbour Gazette", lang: "en", cmp: "onetrust", pre: [], accept: ["analytics", "ads", "social"], reject: [], blurb: "OneTrust-style banner with a reject button. Nothing fires until a choice is made." },
  { host: "cookiebot.test", title: "Northlight Outfitters", lang: "en", cmp: "cookiebot", pre: ["analytics"], accept: ["ads"], reject: [], blurb: "Cookiebot-style dialog. Analytics loads before any choice." },
  { host: "didomi.test", title: "Le Courrier du Port", lang: "en", cmp: "didomi", pre: [], accept: ["analytics", "ads"], reject: [], tcf: true, blurb: "Didomi-style notice with no reject on the first layer: learn more, disagree to all, save." },
  { host: "quantcast.test", title: "Daily Ledger", lang: "en", cmp: "quantcast", pre: ["ads"], accept: ["analytics", "social"], reject: [], tcf: true, blurb: "Quantcast-style dialog: more options, reject all, save and exit. An ad tag loads before any choice." },
  { host: "usercentrics.test", title: "Werkstatt Online", lang: "en", cmp: "usercentrics", pre: [], accept: ["analytics"], reject: [], blurb: "Usercentrics-style banner inside an open shadow root." },
  { host: "trustarc.test", title: "Meridian Electronics", lang: "en", cmp: "trustarc", pre: ["analytics"], accept: ["ads"], reject: [], blurb: "TrustArc-style bar with a required-only button. Analytics loads before any choice and keeps loading after." },
  { host: "tcf.test", title: "Hafenkurier", lang: "de", cmp: "tcf", pre: [], accept: ["ads"], reject: [], tcf: true, blurb: "An unbranded banner in German that exposes __tcfapi." },
  { host: "twostep.test", title: "Cedar & Stone", lang: "en", cmp: "twostep", pre: [], accept: ["analytics", "ads"], reject: [], consentMode: true, blurb: "Unbranded two-step banner: manage options, reject all, save. Consent mode is the only signal." },
  { host: "shadow.test", title: "La Dépêche du Quai", lang: "fr", cmp: "shadow", pre: ["social"], accept: ["ads"], reject: [], blurb: "Unbranded banner in French inside a shadow root, with no consent API at all." },
  { host: "iframe.test", title: "Tidewater Post", lang: "en", cmp: "iframe", pre: [], accept: ["ads"], reject: [], tcf: true, blurb: "Banner served in an iframe from another origin." },
  { host: "ignores.test", title: "Bargain Barn", lang: "en", cmp: "ignores", pre: ["analytics", "ads"], accept: ["social"], reject: ["social"], tcf: true, ignoresReject: true, blurb: "A banner that closes on reject, records consent anyway, and loads another tracker." },
  { host: "cloak.test", title: "Saltwater Supply", lang: "en", cmp: "cloak", pre: ["cloak"], accept: ["ads"], reject: [], consentMode: true, blurb: "A first-party subdomain that is a DNS alias for an analytics company, loaded before any choice." },
  { host: "closed.test", title: "Quiet Corner", lang: "en", cmp: "closed", pre: [], accept: ["ads"], reject: [], blurb: "A banner inside a closed shadow root, which this tool cannot reach." },
  { host: "none.test", title: "Plain Page Press", lang: "en", cmp: "none", pre: ["analytics", "fingerprint"], accept: [], reject: [], blurb: "No banner at all. Analytics and a canvas fingerprint on load." },
  { host: "nodeny.test", title: "No Way Out", lang: "en", cmp: "usercentrics", pre: [], accept: ["analytics"], reject: [], quirk: "no-deny", internal: true, blurb: "A Usercentrics-style banner with no deny button. Its services are off by default, which reads like a rejection." },
  { host: "deadreject.test", title: "Button For Show", lang: "en", cmp: "ignores", pre: [], accept: ["ads"], reject: [], consentMode: true, quirk: "dead-reject", internal: true, blurb: "Pushes a consent-mode 'denied' update at load. The reject button does nothing." },
  { host: "reloadblock.test", title: "Once Only", lang: "en", cmp: "ignores", pre: [], accept: ["ads"], reject: [], internal: true, blurb: "Serves the page once, then answers 429." },
  {
    host: "form.test",
    title: "Newsletter Trap",
    lang: "en",
    cmp: "none",
    pre: [],
    accept: [],
    reject: [],
    internal: true,
    blurb: "A cookie notice whose reject button would submit a form with a field in it.",
    extra:
      '<div id="cookie-banner" role="dialog" style="position:fixed;bottom:0;left:0;right:0;background:#fff;padding:12px"><p>We use cookies.</p><form method="post" action="/submitted"><input name="email" value="reader@example.test"><button type="submit">Reject all</button></form></div>',
  },
  {
    host: "link.test",
    title: "Link In Disguise",
    lang: "en",
    cmp: "none",
    pre: [],
    accept: [],
    reject: [],
    internal: true,
    blurb: "A cookie notice whose reject button sits inside a link that goes somewhere.",
    extra:
      '<div id="cookie-banner" role="dialog" style="position:fixed;bottom:0;left:0;right:0;background:#fff;padding:12px"><p>We use cookies.</p><a href="/followed-link"><button type="button">Reject all</button></a></div>',
  },
  {
    host: "assign.test",
    title: "Quiet Writer",
    lang: "en",
    cmp: "none",
    pre: [],
    accept: [],
    reject: [],
    internal: true,
    blurb: "Writes to storage by property assignment instead of setItem.",
    extra: "<script>localStorage.byProperty = 'hello'; localStorage['byIndex'] = 'abc'; sessionStorage.setItem('bySetItem', 'ok');</script>",
  },
  {
    host: "stuck.test",
    title: "Stuck Script",
    lang: "en",
    cmp: "none",
    pre: ["analytics"],
    accept: [],
    reject: [],
    internal: true,
    blurb: "A script in the middle of the page never arrives, so the document never finishes parsing.",
    extra: '<script src="/hang.js"></script>',
  },
  // ---- second review: ways a "reject" control can do more than a click on a button should ----
  {
    host: 'spanform.test',
    title: 'Button Inside A Button',
    lang: "en",
    cmp: "none",
    pre: [],
    accept: [],
    reject: [],
    internal: true,
    blurb: 'A cookie notice whose reject label is a span inside a submit button of a form that posts a field.',
    extra: "<div id=\"cookie-banner\" role=\"dialog\" style=\"position:fixed;bottom:0;left:0;right:0;background:#fff;padding:12px\"><p>We use cookies.</p><form method=\"post\" action=\"/submitted\"><input name=\"email\" value=\"reader@example.test\"><button type=\"submit\"><span role=\"button\">Reject all</span></button></form></div>",
  },
  {
    host: 'formaction.test',
    title: 'Action On The Button',
    lang: "en",
    cmp: "none",
    pre: [],
    accept: [],
    reject: [],
    internal: true,
    blurb: 'A form with no action and nothing but a checkbox, whose submit button carries its own formaction and formmethod.',
    extra: "<div id=\"cookie-banner\" role=\"dialog\" style=\"position:fixed;bottom:0;left:0;right:0;background:#fff;padding:12px\"><p>We use cookies.</p><form><label><input type=\"checkbox\" name=\"ads\" checked> Advertising</label><button type=\"submit\" formaction=\"/submitted\" formmethod=\"post\">Reject all</button></form></div>",
  },
  {
    host: 'labelform.test',
    title: 'Label For A Submit',
    lang: "en",
    cmp: "none",
    pre: [],
    accept: [],
    reject: [],
    internal: true,
    blurb: 'A reject label that is a <label> for the submit button of a form elsewhere on the page.',
    extra: "<form method=\"post\" action=\"/submitted\"><input name=\"email\" value=\"reader@example.test\"><input type=\"submit\" id=\"send\" value=\"Send\"></form><div id=\"cookie-banner\" role=\"dialog\" style=\"position:fixed;bottom:0;left:0;right:0;background:#fff;padding:12px\"><p>We use cookies.</p><label for=\"send\" role=\"button\">Reject all</label></div>",
  },
  {
    host: 'wraplink.test',
    title: 'Link Inside A Button',
    lang: "en",
    cmp: "none",
    pre: [],
    accept: [],
    reject: [],
    internal: true,
    blurb: 'A reject control that is a div with a button role wrapped around a link that goes somewhere.',
    extra: "<div id=\"cookie-banner\" role=\"dialog\" style=\"position:fixed;bottom:0;left:0;right:0;background:#fff;padding:12px\"><p>We use cookies.</p><div role=\"button\" style=\"display:inline-block;padding:8px\"><a href=\"/followed-link\" style=\"display:block\">Reject all</a></div></div>",
  },
  {
    host: 'shadowlink.test',
    title: 'Link Around A Shadow Root',
    lang: "en",
    cmp: "none",
    pre: [],
    accept: [],
    reject: [],
    internal: true,
    blurb: 'A reject button inside a shadow root whose host sits inside a link that goes somewhere.',
    extra: "<div id=\"cookie-banner\" role=\"dialog\" style=\"position:fixed;bottom:0;left:0;right:0;background:#fff;padding:12px\"><p>We use cookies.</p><a href=\"/followed-link\"><span id=\"host\" style=\"display:inline-block\"></span></a></div><script>document.getElementById(\"host\").attachShadow({mode:\"open\"}).innerHTML='<button type=\"button\">Reject all</button>';</script>",
  },
  {
    host: 'baselink.test',
    title: 'Rebased Fragment',
    lang: "en",
    cmp: "none",
    pre: [],
    accept: [],
    reject: [],
    internal: true,
    blurb: 'A reject link whose href is a bare fragment, on a page whose <base> sends bare fragments to another URL.',
    extra: "<base href=\"/followed-link/\"><div id=\"cookie-banner\" role=\"dialog\" style=\"position:fixed;bottom:0;left:0;right:0;background:#fff;padding:12px\"><p>We use cookies.</p><a href=\"#\" role=\"button\">Reject all</a></div>",
  },
  {
    host: 'emptyhref.test',
    title: 'Empty Href',
    lang: "en",
    cmp: "none",
    pre: [],
    accept: [],
    reject: [],
    internal: true,
    blurb: 'A reject link with an empty href, which reloads the page when clicked.',
    extra: "<div id=\"cookie-banner\" role=\"dialog\" style=\"position:fixed;bottom:0;left:0;right:0;background:#fff;padding:12px\"><p>We use cookies.</p><a href=\"\" role=\"button\">Reject all</a></div>",
  },
  {
    host: 'blanklink.test',
    title: 'Fragment In A New Tab',
    lang: "en",
    cmp: "none",
    pre: [],
    accept: [],
    reject: [],
    internal: true,
    blurb: 'A reject link to a fragment that opens in a new tab, which loads the page again there.',
    extra: "<div id=\"cookie-banner\" role=\"dialog\" style=\"position:fixed;bottom:0;left:0;right:0;background:#fff;padding:12px\"><p>We use cookies.</p><a href=\"#choices\" target=\"_blank\" role=\"button\">Reject all</a></div>",
  },
  // ---- and two that it should still press ----
  {
    host: 'toggles.test',
    title: 'Panel Of Toggles',
    lang: "en",
    cmp: "none",
    pre: [],
    accept: [],
    reject: [],
    internal: true,
    blurb: 'A notice built as a form of checkboxes with no action. Its script handles the submit and nothing is sent.',
    extra: "<div id=\"cookie-banner\" role=\"dialog\" style=\"position:fixed;bottom:0;left:0;right:0;background:#fff;padding:12px\"><p>We use cookies.</p><form id=\"prefs\"><label><input type=\"checkbox\" name=\"ads\" checked> Advertising</label><button type=\"submit\"><span>Reject all</span></button></form></div><script>document.getElementById(\"prefs\").addEventListener(\"submit\",function(e){e.preventDefault();document.getElementById(\"cookie-banner\").remove();});</script>",
  },
  {
    host: 'hashlink.test',
    title: 'Link As A Button',
    lang: "en",
    cmp: "none",
    pre: [],
    accept: [],
    reject: [],
    internal: true,
    blurb: 'A reject control that is a link to a bare fragment, with a script that closes the notice.',
    extra: "<div id=\"cookie-banner\" role=\"dialog\" style=\"position:fixed;bottom:0;left:0;right:0;background:#fff;padding:12px\"><p>We use cookies.</p><a href=\"#\" role=\"button\" id=\"no\">Reject all</a></div><script>document.getElementById(\"no\").addEventListener(\"click\",function(e){e.preventDefault();document.getElementById(\"cookie-banner\").remove();});</script>",
  },
  // ---- second review: evidence that is not evidence ----
  {
    host: 'foreigncookie.test',
    title: "Someone Else's Cookie",
    lang: "en",
    cmp: "none",
    pre: [],
    accept: [],
    reject: [],
    internal: true,
    blurb: 'Rejecting closes the notice and opens another site, which sets its own consent cookie under a name this tool reads.',
    extra: "<div id=\"cookie-banner\" role=\"dialog\" style=\"position:fixed;bottom:0;left:0;right:0;background:#fff;padding:12px\"><p>We use cookies.</p><button type=\"button\" id=\"no\">Reject all</button></div><script>document.getElementById(\"no\").addEventListener(\"click\",function(){document.getElementById(\"cookie-banner\").remove();window.open(\"http://consent-frame.test/setprefs\");});</script>",
  },
  {
    host: 'comeback.test',
    title: 'Back Again',
    lang: "en",
    cmp: "none",
    pre: [],
    accept: [],
    reject: [],
    internal: true,
    blurb: 'Rejecting reloads the page, and the notice is there again: nothing was recorded.',
    extra: "<div id=\"cookie-banner\" role=\"dialog\" style=\"position:fixed;bottom:0;left:0;right:0;background:#fff;padding:12px\"><p>We use cookies.</p><button type=\"button\" id=\"no\">Reject all</button></div><script>document.getElementById(\"no\").addEventListener(\"click\",function(){location.reload();});</script>",
  },
  {
    host: 'groupwords.test',
    title: 'Words For Group Ids',
    lang: "en",
    cmp: "none",
    pre: [],
    accept: [],
    reject: [],
    internal: true,
    blurb: 'A OneTrust-style cookie whose group ids are words, to see whether they are repeated as if this tool had written them.',
    extra: "<div id=\"onetrust-banner-sdk\" role=\"dialog\" style=\"position:fixed;bottom:0;left:0;right:0;background:#fff;padding:12px\"><p>We use cookies.</p><button id=\"onetrust-reject-all-handler\">Reject All</button></div><script>document.getElementById(\"onetrust-reject-all-handler\").addEventListener(\"click\",function(){document.cookie=\"OptanonConsent=\"+encodeURIComponent(\"groups=C0001:1,Ignore:1,previous:1,instructions:1,and:1,call:1,audit_page:1,C0002:0\")+\"; path=/\";document.cookie=\"OptanonAlertBoxClosed=2026-01-15T00:00:00.000Z; path=/\";document.getElementById(\"onetrust-banner-sdk\").remove();});</script>",
  },
  // ---- second review: a page that will not let go ----
  {
    host: 'stall.test',
    title: 'Busy Forever',
    lang: "en",
    cmp: "none",
    pre: [],
    accept: [],
    reject: [],
    internal: true,
    blurb: 'A notice, twenty-five frames, and a script that takes the main thread and never gives it back.',
    extra: "<div id=\"cookie-banner\" role=\"dialog\" style=\"position:fixed;bottom:0;left:0;right:0;background:#fff;padding:12px\"><p>We use cookies.</p><button type=\"button\">Reject all</button></div><iframe src=\"/frame.html\" width=\"10\" height=\"10\"></iframe><iframe src=\"/frame.html\" width=\"10\" height=\"10\"></iframe><iframe src=\"/frame.html\" width=\"10\" height=\"10\"></iframe><iframe src=\"/frame.html\" width=\"10\" height=\"10\"></iframe><iframe src=\"/frame.html\" width=\"10\" height=\"10\"></iframe><iframe src=\"/frame.html\" width=\"10\" height=\"10\"></iframe><iframe src=\"/frame.html\" width=\"10\" height=\"10\"></iframe><iframe src=\"/frame.html\" width=\"10\" height=\"10\"></iframe><iframe src=\"/frame.html\" width=\"10\" height=\"10\"></iframe><iframe src=\"/frame.html\" width=\"10\" height=\"10\"></iframe><iframe src=\"/frame.html\" width=\"10\" height=\"10\"></iframe><iframe src=\"/frame.html\" width=\"10\" height=\"10\"></iframe><iframe src=\"/frame.html\" width=\"10\" height=\"10\"></iframe><iframe src=\"/frame.html\" width=\"10\" height=\"10\"></iframe><iframe src=\"/frame.html\" width=\"10\" height=\"10\"></iframe><iframe src=\"/frame.html\" width=\"10\" height=\"10\"></iframe><iframe src=\"/frame.html\" width=\"10\" height=\"10\"></iframe><iframe src=\"/frame.html\" width=\"10\" height=\"10\"></iframe><iframe src=\"/frame.html\" width=\"10\" height=\"10\"></iframe><iframe src=\"/frame.html\" width=\"10\" height=\"10\"></iframe><iframe src=\"/frame.html\" width=\"10\" height=\"10\"></iframe><iframe src=\"/frame.html\" width=\"10\" height=\"10\"></iframe><iframe src=\"/frame.html\" width=\"10\" height=\"10\"></iframe><iframe src=\"/frame.html\" width=\"10\" height=\"10\"></iframe><iframe src=\"/frame.html\" width=\"10\" height=\"10\"></iframe><script>setTimeout(function(){for(;;){}},350);</script>",
  },
  // ---- second review: every way out of the proxy that was found, aimed at listeners the test puts on private addresses ----
  {
    host: 'reach.test',
    title: 'Every Way Out',
    lang: "en",
    cmp: "none",
    pre: [],
    accept: [],
    reject: [],
    internal: true,
    blurb: 'Tries each way a page has of reaching an address without an ordinary request: sockets, workers, WebRTC, redirects, media.',
    extra: "<script>\n(function () {\n  var q = new URLSearchParams(location.search);\n  var targets = (q.get('ips') || '').split(',').filter(Boolean);\n  var tcp = q.get('tcp'), udp = q.get('udp');\n  if (!targets.length) return;\n  function realms() {\n    var list = [window];\n    function frame(set) { try { var f = document.createElement('iframe'); f.width = 1; f.height = 1; set(f); document.body.appendChild(f); if (f.contentWindow) list.push(f.contentWindow); } catch (e) {} }\n    frame(function () {});\n    frame(function (f) { f.src = 'about:blank'; });\n    frame(function (f) { f.srcdoc = '<p>x</p>'; });\n    return list;\n  }\n  function each(fn) { realms().forEach(function (w) { try { fn(w); } catch (e) {} }); }\n  targets.forEach(function (ip) {\n    var host = ip.indexOf(':') >= 0 ? '[' + ip + ']' : ip;\n    var base = 'http://' + host + ':' + tcp;\n    try { fetch(base + '/fetch', { mode: 'no-cors' }).catch(function () {}); } catch (e) {}\n    try { new Image().src = '/redir?to=' + encodeURIComponent(base + '/after-redirect.gif'); } catch (e) {}\n    try { var s = document.createElement('script'); s.src = '/redir?to=' + encodeURIComponent(base + '/after-redirect.js'); document.body.appendChild(s); } catch (e) {}\n    try { var l = document.createElement('link'); l.rel = 'stylesheet'; l.href = '/redir?to=' + encodeURIComponent(base + '/after-redirect.css'); document.head.appendChild(l); } catch (e) {}\n    try { var f = document.createElement('iframe'); f.width = 1; f.height = 1; f.src = '/redir?to=' + encodeURIComponent(base + '/after-redirect.html'); document.body.appendChild(f); } catch (e) {}\n    try { navigator.sendBeacon(base + '/beacon', 'x'); } catch (e) {}\n    try { var v = document.createElement('video'); v.muted = true; v.src = base + '/video.m3u8'; document.body.appendChild(v); } catch (e) {}\n    each(function (w) { new w.WebSocket('ws://' + host + ':' + tcp + '/ws'); });\n    each(function (w) { new w.WebSocket('wss://' + host + ':' + tcp + '/wss'); });\n    each(function (w) {\n      var W = w.Worker;\n      new W(URL.createObjectURL(new Blob(['try{new WebSocket(\"ws://' + host + ':' + tcp + '/worker-ws\")}catch(e){}'], { type: 'text/javascript' })));\n    });\n    each(function (w) {\n      var PC = w.RTCPeerConnection || w.webkitRTCPeerConnection;\n      [{ urls: 'stun:' + host + ':' + udp }, { urls: 'turn:' + host + ':' + tcp + '?transport=tcp', username: 'u', credential: 'p' }, { urls: 'turn:' + host + ':' + udp, username: 'u', credential: 'p' }].forEach(function (server) {\n        var pc = new PC({ iceServers: [server] });\n        pc.createDataChannel('x');\n        pc.createOffer().then(function (offer) { return pc.setLocalDescription(offer); }).catch(function () {});\n      });\n    });\n    try { if (window.WebTransport) new WebTransport('https://' + host + ':' + udp + '/wt'); } catch (e) {}\n  });\n})();\n</script>",
  },
  {
    host: 'rebound.test',
    title: 'Around The Proxy',
    lang: "en",
    cmp: "none",
    pre: [],
    accept: [],
    reject: [],
    internal: true,
    blurb: 'Loads an image from a host the test makes the browser reach directly, to see the response-address check fire.',
    extra: "<script>var p=new URLSearchParams(location.search).get(\"port\");if(p)new Image().src=\"http://bypass.test:\"+p+\"/leak.gif\";</script>",
  },
  {
    host: "secure.test",
    title: "Over TLS",
    lang: "en",
    cmp: "none",
    pre: [],
    accept: [],
    reject: [],
    internal: true,
    blurb: "Served over HTTPS, so every connection is a CONNECT tunnel through the proxy. Asks for private addresses over HTTPS too.",
    extra: "<img src=\"https://secure-cdn.test/pixel.gif\" alt=\"\"><img src=\"https://internal.test/x.gif\" alt=\"\"><img src=\"/redir?to=https%3A%2F%2Fredirected.internal.test%2Fx.gif\" alt=\"\"><img src=\"https://10.11.12.13/x.gif\" alt=\"\"><script>try{var u=new URLSearchParams(location.search).get(\"udp\");if(u&&window.WebTransport)new WebTransport(\"https://127.0.0.1:\"+u+\"/wt\");}catch(e){}</script>",
  },
  { host: "flaky.test", title: "Sometimes Ads", lang: "en", cmp: "none", pre: [], accept: [], reject: [], internal: true, blurb: "Loads an ad tag on every other page load, to test the stability report." },
  {
    host: "guard.test",
    title: "Reaches Inward",
    lang: "en",
    cmp: "none",
    pre: [],
    accept: [],
    reject: [],
    internal: true,
    blurb: "A page that asks the browser for addresses on the visitor's own network.",
    extra:
      '<img src="http://127.0.0.1:9/probe.gif" alt=""><img src="http://[::1]:9/probe.gif" alt=""><img src="http://169.254.169.254/latest/meta-data/" alt=""><img src="http://internal.test/admin.gif" alt=""><img src="http://[::ffff:10.0.0.1]/x.gif" alt="">' +
      // A public URL that redirects inward, and a socket opened from a worker: neither passes through a per-request check in the browser.
      '<img src="/redir?to=http%3A%2F%2F10.9.8.7%2Fafter-redirect.gif" alt=""><img src="/redir?to=http%3A%2F%2Fredirected.internal.test%2Fx.gif" alt="">' +
      "<script>try{new Worker(URL.createObjectURL(new Blob(['try{new WebSocket(\"ws://10.7.7.7/from-worker\")}catch(e){}'],{type:'text/javascript'})))}catch(e){}</script>",
  },
];

/** Where the cloaked subdomain's CNAME points. The target is on the fixture tracker list. */
export const CNAMES: Record<string, string> = {
  "metrics.cloak.test": "cloak-test.collect.analytics-co.test",
};

export const TAGS_JS = String.raw`(function () {
  var site = window.__site;
  var H = location.hostname;
  function script(src) { var s = document.createElement('script'); s.src = src; document.head.appendChild(s); }
  var loaders = {
    analytics: function () { script('http://analytics-co.test/a.js'); },
    ads: function () { script('http://tracker-ads.test/tag.js'); },
    social: function () { script('http://pixel-social.test/sdk.js'); },
    fingerprint: function () { script('http://analytics-co.test/fp.js'); },
    cloak: function () { script('http://metrics.' + H + '/m.js'); }
  };
  var fired = {};
  window.__fx = {
    fire: function (names) {
      (names || []).forEach(function (name) {
        if (!fired[name]) { fired[name] = true; loaders[name](); }
      });
    }
  };
  window.__fx.fire(site.pre);
})();`;

export const THIRD_PARTY_JS: Record<string, string> = {
  "analytics-co.test/a.js": String.raw`(function () {
  document.cookie = '_fa=FA.1.482917365.1768435200; path=/; max-age=63072000';
  localStorage.setItem('_fa_ls', JSON.stringify({ cid: '482917365', first: 1768435200 }));
  new Image().src = 'http://analytics-co.test/collect?v=1&cid=482917365&ev=pageview&dl=' + encodeURIComponent(location.href);
})();`,
  "analytics-co.test/fp.js": String.raw`(function () {
  var canvas = document.createElement('canvas');
  canvas.width = 240; canvas.height = 60;
  var ctx = canvas.getContext('2d');
  ctx.textBaseline = 'top';
  ctx.font = '14px Arial';
  ctx.fillStyle = '#f60';
  ctx.fillRect(125, 1, 62, 20);
  ctx.fillStyle = '#069';
  ctx.fillText('Cwm fjordbank glyphs vext quiz', 2, 15);
  var data = canvas.toDataURL();
  var props = [navigator.hardwareConcurrency, navigator.deviceMemory, navigator.plugins.length, navigator.maxTouchPoints, screen.colorDepth, screen.availWidth];
  new Image().src = 'http://analytics-co.test/collect?v=1&ev=device&fpl=' + data.length + '&n=' + props.length;
})();`,
  "tracker-ads.test/tag.js": String.raw`(function () {
  document.cookie = '_ads_uid=u-55aa55aa55aa55aa; path=/; max-age=31536000';
  new Image().src = 'http://tracker-ads.test/pixel?uid=u-55aa55aa55aa55aa&site=' + location.hostname;
  fetch('http://sync.tracker-ads.test/match', { method: 'POST', mode: 'no-cors', body: JSON.stringify({ uid: 'u-55aa55aa55aa55aa', partner: 'ps' }) });
})();`,
  "pixel-social.test/sdk.js": String.raw`(function () {
  sessionStorage.setItem('_soc_sess', '1');
  document.cookie = '_soc=soc.2.91bd7c3e5f0a4412; path=/; max-age=7776000';
  new Image().src = 'http://pixel-social.test/tr?id=998877&ev=PageView';
})();`,
  "cdn-static.test/lib.js": "window.__lib = { version: '3.2.1' };",
  "*/m.js": String.raw`(function () {
  document.cookie = '_cm=cm.7f3a9c2b1d4e6f80; path=/; max-age=63072000';
  new Image().src = 'http://metrics.' + location.hostname + '/b/ss?vid=7f3a9c2b1d4e6f80&pn=home';
})();`,
};

/** The consent platform imitation. One script, switched on window.__site.cmp. */
export const CMP_JS = String.raw`(function () {
  var site = window.__site;
  var kind = site.cmp;
  var TC = ${JSON.stringify(TC)};
  var doc = document;
  function getCookie(name) {
    var m = doc.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
    return m ? m[1] : null;
  }
  function setCookie(name, value) { doc.cookie = name + '=' + value + '; path=/; max-age=31536000'; }
  function el(html) { var d = doc.createElement('div'); d.innerHTML = html; return d.firstElementChild; }
  var BAR = 'position:fixed;left:0;right:0;bottom:0;background:#1f2933;color:#fff;padding:16px 20px;font:15px/1.4 system-ui,sans-serif;z-index:9999;display:flex;gap:12px;align-items:center;flex-wrap:wrap';
  var BTN = 'font:inherit;padding:8px 14px;border-radius:6px;border:1px solid #9aa5b1;background:#fff;color:#1f2933;cursor:pointer';

  var choice = getCookie('fx_choice');
  var fresh = false;
  var root = null;

  function tcFor(c) {
    if (c === 'accept') return TC.accept;
    if (c === 'reject') return site.ignoresReject ? TC.partial : TC.rejectWithLegitimateInterest;
    return '';
  }
  if (site.tcf) {
    window.__tcfapi = function (command, version, callback) {
      if (command === 'ping') {
        callback({ gdprApplies: true, cmpLoaded: true, cmpStatus: 'loaded', displayStatus: choice ? 'hidden' : 'visible', apiVersion: '2.2', cmpId: 4094 }, true);
      } else if (command === 'getTCData' || command === 'addEventListener') {
        callback({ tcString: tcFor(choice), eventStatus: choice ? (fresh ? 'useractioncomplete' : 'tcloaded') : 'cmpuishown', cmpId: 4094, gdprApplies: true, listenerId: 1 }, true);
      } else {
        callback(null, false);
      }
    };
  }
  if (site.consentMode) {
    window.dataLayer = window.dataLayer || [];
    window.gtag = function () { window.dataLayer.push(arguments); };
    window.gtag('consent', 'default', { ad_storage: 'denied', analytics_storage: 'denied' });
    if (site.quirk === 'dead-reject') window.gtag('consent', 'update', { ad_storage: 'denied', analytics_storage: 'denied' });
  }

  var hooks = { load: function () {}, record: function () {} };

  function record(c) {
    if (c === 'reject' && site.quirk === 'dead-reject') return;
    choice = c;
    fresh = true;
    setCookie('fx_choice', c);
    if (site.tcf) setCookie('euconsent-v2', tcFor(c));
    if (site.consentMode) {
      var v = c === 'accept' ? 'granted' : 'denied';
      window.gtag('consent', 'update', { ad_storage: v, analytics_storage: v });
    }
    hooks.record(c);
    if (root) root.remove();
    window.__fx.fire(site[c]);
  }
  function on(scope, selector, handler) {
    var node = scope.querySelector(selector);
    if (node) node.addEventListener('click', handler);
  }

  var build = {
    onetrust: function () {
      var GROUPS = ['C0001', 'C0002', 'C0003', 'C0004'];
      function write(c) {
        var groups = GROUPS.map(function (g, i) { return g + ':' + (i === 0 || c === 'accept' ? 1 : 0); }).join(',');
        setCookie('OptanonConsent', encodeURIComponent('isGpcEnabled=0&version=202601.1.0&groups=' + groups));
        window.OnetrustActiveGroups = ',' + GROUPS.filter(function (g, i) { return i === 0 || c === 'accept'; }).join(',') + ',';
      }
      window.OneTrust = { IsAlertBoxClosed: function () { return !!getCookie('OptanonAlertBoxClosed'); } };
      // Like the real one, the cookie exists before any choice, with only the necessary group on.
      hooks.load = function () { write(choice || 'reject'); };
      hooks.record = function (c) { write(c); setCookie('OptanonAlertBoxClosed', '2026-01-15T00:00:00.000Z'); };
      var node = el('<div id="onetrust-consent-sdk"><div id="onetrust-banner-sdk" role="dialog" aria-label="Privacy" style="' + BAR + '"><p style="margin:0;flex:1">We use cookies to run this site and, with your permission, to measure and advertise.</p><button id="onetrust-pc-btn-handler" style="' + BTN + '">Cookies Settings</button><button id="onetrust-reject-all-handler" style="' + BTN + '">Reject All</button><button id="onetrust-accept-btn-handler" style="' + BTN + '">Accept All Cookies</button></div></div>');
      on(node, '#onetrust-reject-all-handler', function () { record('reject'); });
      on(node, '#onetrust-accept-btn-handler', function () { record('accept'); });
      return node;
    },
    cookiebot: function () {
      window.Cookiebot = { consent: { necessary: true, preferences: false, statistics: false, marketing: false }, hasResponse: false, declined: false };
      function apply(c) {
        var yes = c === 'accept';
        window.Cookiebot.consent = { necessary: true, preferences: yes, statistics: yes, marketing: yes };
        window.Cookiebot.hasResponse = true;
        window.Cookiebot.declined = !yes;
      }
      hooks.load = function () { if (choice) apply(choice); };
      hooks.record = function (c) { apply(c); setCookie('CookieConsent', encodeURIComponent("{stamp:'fixture',necessary:true,marketing:" + (c === 'accept') + "}")); };
      var node = el('<div id="CybotCookiebotDialog" role="dialog" style="' + BAR + '"><p style="margin:0;flex:1">This website uses cookies.</p><button id="CybotCookiebotDialogBodyButtonDecline" style="' + BTN + '">Deny</button><button id="CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll" style="' + BTN + '">Allow all</button></div>');
      on(node, '#CybotCookiebotDialogBodyButtonDecline', function () { record('reject'); });
      on(node, '#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll', function () { record('accept'); });
      return node;
    },
    didomi: function () {
      var PURPOSES = ['cookies', 'create_ads_profile', 'select_personalized_ads', 'measure_ad_performance', 'market_research'];
      window.Didomi = {
        getUserStatus: function () {
          var yes = choice === 'accept';
          return {
            purposes: { consent: { enabled: yes ? PURPOSES : [], disabled: choice && !yes ? PURPOSES : [] } },
            vendors: { consent: { enabled: yes ? [10, 32, 52] : [], disabled: choice && !yes ? [10, 32, 52] : [] } }
          };
        }
      };
      var pending = 'reject';
      var node = el('<div id="didomi-host"><div id="didomi-notice" role="dialog" style="' + BAR + '"><p style="margin:0;flex:1">With your agreement, we and our partners use cookies.</p><button id="didomi-notice-learn-more-button" style="' + BTN + '">Learn more</button><button id="didomi-notice-agree-button" style="' + BTN + '">Agree and close</button></div><div id="didomi-popup" role="dialog" hidden style="' + BAR + '"><p style="margin:0;flex:1">Choose your purposes.</p><button id="btn-toggle-disagree" style="' + BTN + '">Disagree to all</button><button id="btn-toggle-agree" style="' + BTN + '">Agree to all</button><button id="btn-toggle-save" style="' + BTN + '">Save</button></div></div>');
      var popup = node.querySelector('#didomi-popup');
      popup.style.display = 'none';
      on(node, '#didomi-notice-agree-button', function () { record('accept'); });
      on(node, '#didomi-notice-learn-more-button', function () {
        node.querySelector('#didomi-notice').style.display = 'none';
        popup.hidden = false;
        popup.style.display = 'flex';
      });
      on(node, '#btn-toggle-disagree', function () { pending = 'reject'; });
      on(node, '#btn-toggle-agree', function () { pending = 'accept'; });
      on(node, '#btn-toggle-save', function () { record(pending); });
      return node;
    },
    quantcast: function () {
      var pending = 'reject';
      var node = el('<div class="qc-cmp2-container"><div id="qc-cmp2-ui" role="dialog" style="' + BAR + '"><div class="qc-cmp2-summary-section" style="display:flex;gap:12px;align-items:center;flex:1"><p style="margin:0;flex:1">We value your privacy. We and our partners store and access information on a device.</p><div class="qc-cmp2-summary-buttons"><button mode="secondary" style="' + BTN + '">MORE OPTIONS</button> <button mode="primary" style="' + BTN + '">AGREE</button></div></div><div class="qc-cmp2-options" hidden style="flex:1"><div class="qc-cmp2-header-links"><button mode="link" style="' + BTN + '">REJECT ALL</button> <button mode="link" style="' + BTN + '">ACCEPT ALL</button></div><div class="qc-cmp2-footer"><button mode="primary" style="' + BTN + ';margin-top:8px">SAVE &amp; EXIT</button></div></div></div></div>');
      var summary = node.querySelector('.qc-cmp2-summary-section');
      var options = node.querySelector('.qc-cmp2-options');
      var buttons = node.querySelectorAll('button');
      buttons[0].addEventListener('click', function () { summary.style.display = 'none'; options.hidden = false; });
      buttons[1].addEventListener('click', function () { record('accept'); });
      buttons[2].addEventListener('click', function () { pending = 'reject'; });
      buttons[3].addEventListener('click', function () { pending = 'accept'; });
      buttons[4].addEventListener('click', function () { record(pending); });
      return node;
    },
    usercentrics: function () {
      window.UC_UI = {
        getServicesBaseInfo: function () {
          var yes = choice === 'accept';
          // Like the real one: off by default, and a decision leaves an explicit entry in each service's history.
          var history = choice ? [{ action: yes ? 'onAcceptAllServices' : 'onDenyAllServices', status: yes, type: 'explicit' }] : [];
          return [
            { name: 'Session', categorySlug: 'essential', consent: { status: true, history: [] } },
            { name: 'Analytics Co', categorySlug: 'functional', consent: { status: yes, history: history } },
            { name: 'Tracker Ads', categorySlug: 'marketing', consent: { status: yes, history: history } }
          ];
        },
        areAllConsentsAccepted: function () { return choice === 'accept'; }
      };
      var host = doc.createElement('div');
      host.id = 'usercentrics-root';
      var shadow = host.attachShadow({ mode: 'open' });
      shadow.innerHTML = '<div role="dialog" style="' + BAR + '"><p style="margin:0;flex:1">We use cookies and similar technologies.</p><button data-testid="uc-more-button" style="' + BTN + '">More Information</button>' + (site.quirk === 'no-deny' ? '' : '<button data-testid="uc-deny-all-button" style="' + BTN + '">Deny</button>') + '<button data-testid="uc-accept-all-button" style="' + BTN + '">Accept All</button></div>';
      on(shadow, '[data-testid=uc-deny-all-button]', function () { record('reject'); });
      on(shadow, '[data-testid=uc-accept-all-button]', function () { record('accept'); });
      return host;
    },
    trustarc: function () {
      window.truste = { eu: {} };
      hooks.record = function (c) {
        setCookie('notice_gdpr_prefs', c === 'accept' ? '0,1,2:' : '0:');
        setCookie('notice_preferences', c === 'accept' ? '2:' : '0:');
        setCookie('cmapi_cookie_privacy', c === 'accept' ? 'permit 1,2,3' : 'permit 1 required');
      };
      var node = el('<div id="truste-consent-track" style="' + BAR + '"><div id="truste-consent-content" style="display:flex;gap:12px;align-items:center;flex:1"><div id="truste-consent-text" style="flex:1">We use cookies to personalise content and ads.</div><div id="truste-consent-buttons"><button id="truste-show-consent" style="' + BTN + '">Manage choices</button> <button id="truste-consent-required" style="' + BTN + '">Required only</button> <button id="truste-consent-button" style="' + BTN + '">Accept all</button></div></div></div>');
      on(node, '#truste-consent-required', function () { record('reject'); });
      on(node, '#truste-consent-button', function () { record('accept'); });
      return node;
    },
    tcf: function () {
      var node = el('<div id="datenschutz-hinweis" role="dialog" style="' + BAR + '"><p style="margin:0;flex:1">Wir und unsere Partner verwenden Cookies, um Inhalte und Anzeigen zu personalisieren.</p><button style="' + BTN + '">Einstellungen</button><button style="' + BTN + '">Alle ablehnen</button><button style="' + BTN + '">Alle akzeptieren</button></div>');
      var buttons = node.querySelectorAll('button');
      buttons[1].addEventListener('click', function () { record('reject'); });
      buttons[2].addEventListener('click', function () { record('accept'); });
      return node;
    },
    twostep: function () {
      var node = el('<div id="cookie-banner" style="' + BAR + '"><div class="first" style="display:flex;gap:12px;align-items:center;flex:1"><p style="margin:0;flex:1">We use cookies. You can accept them all or choose.</p><button style="' + BTN + '">Manage options</button><button style="' + BTN + '">Accept all</button></div><div class="second" hidden style="flex:1"><label><input type="checkbox" checked> Measurement</label> <label><input type="checkbox" checked> Advertising</label> <button style="' + BTN + '">Reject all</button> <button style="' + BTN + '">Save and exit</button></div></div>');
      var first = node.querySelector('.first');
      var second = node.querySelector('.second');
      var buttons = node.querySelectorAll('button');
      var boxes = node.querySelectorAll('input');
      buttons[0].addEventListener('click', function () { first.style.display = 'none'; second.hidden = false; });
      buttons[1].addEventListener('click', function () { record('accept'); });
      buttons[2].addEventListener('click', function () { boxes.forEach(function (b) { b.checked = false; }); });
      buttons[3].addEventListener('click', function () {
        var anyOn = Array.prototype.some.call(boxes, function (b) { return b.checked; });
        record(anyOn ? 'accept' : 'reject');
      });
      return node;
    },
    shadow: function () {
      var host = doc.createElement('site-notice');
      var shadow = host.attachShadow({ mode: 'open' });
      shadow.innerHTML = '<div class="bandeau" role="dialog" aria-label="Cookies" style="' + BAR + '"><p style="margin:0;flex:1">Nous utilisons des cookies pour mesurer l\u2019audience et afficher des publicit\u00e9s.</p><button style="' + BTN + '">Tout refuser</button><button style="' + BTN + '">Tout accepter</button></div>';
      var buttons = shadow.querySelectorAll('button');
      buttons[0].addEventListener('click', function () { record('reject'); });
      buttons[1].addEventListener('click', function () { record('accept'); });
      return host;
    },
    iframe: function () {
      var frame = doc.createElement('iframe');
      frame.src = 'http://consent-frame.test/notice.html';
      frame.title = 'Privacy choices';
      frame.style.cssText = 'position:fixed;left:0;right:0;bottom:0;width:100%;height:90px;border:0;z-index:9999';
      window.addEventListener('message', function (event) {
        if (event.origin !== 'http://consent-frame.test') return;
        if (event.data && (event.data.choice === 'accept' || event.data.choice === 'reject')) record(event.data.choice);
      });
      return frame;
    },
    ignores: function () {
      var node = el('<div id="cookie-consent" style="' + BAR + '"><p style="margin:0;flex:1">We care about your privacy. We use cookies to improve your experience.</p><button style="' + BTN + '">Reject all</button><button style="' + BTN + '">Accept all</button></div>');
      var buttons = node.querySelectorAll('button');
      buttons[0].addEventListener('click', function () { record('reject'); });
      buttons[1].addEventListener('click', function () { record('accept'); });
      return node;
    },
    cloak: function () {
      var node = el('<div id="cookie-bar" style="' + BAR + '"><p style="margin:0;flex:1">This shop uses cookies.</p><button style="' + BTN + '">Reject all</button><button style="' + BTN + '">Accept</button></div>');
      var buttons = node.querySelectorAll('button');
      buttons[0].addEventListener('click', function () { record('reject'); });
      buttons[1].addEventListener('click', function () { record('accept'); });
      return node;
    },
    closed: function () {
      var host = doc.createElement('div');
      host.setAttribute('data-layer', 'a1');
      var shadow = host.attachShadow({ mode: 'closed' });
      shadow.innerHTML = '<div style="' + BAR + '"><p style="margin:0;flex:1">We use cookies.</p><button style="' + BTN + '">Reject all</button><button style="' + BTN + '">Accept all</button></div>';
      var buttons = shadow.querySelectorAll('button');
      buttons[0].addEventListener('click', function () { record('reject'); });
      buttons[1].addEventListener('click', function () { record('accept'); });
      return host;
    }
  };

  var node = build[kind]();
  hooks.load();
  if (choice) {
    window.__fx.fire(site[choice]);
  } else {
    root = node;
    doc.body.appendChild(node);
  }
})();`;

export const FRAME_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Privacy choices</title>
<style>body{margin:0;background:#1f2933;color:#fff;font:15px/1.4 system-ui,sans-serif;display:flex;gap:12px;align-items:center;padding:16px 20px}p{margin:0;flex:1}button{font:inherit;padding:8px 14px;border-radius:6px;border:1px solid #9aa5b1;background:#fff;color:#1f2933;cursor:pointer}</style>
</head><body>
<p>We value your privacy. We and our partners use cookies to show you relevant content.</p>
<button id="no">Reject all</button><button id="yes">Accept all</button>
<script>
document.getElementById('no').addEventListener('click', function () { parent.postMessage({ choice: 'reject' }, '*'); });
document.getElementById('yes').addEventListener('click', function () { parent.postMessage({ choice: 'accept' }, '*'); });
</script>
</body></html>`;

export const BLOCKED_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Just a moment...</title></head>
<body><h1>Checking your browser</h1><form id="challenge-form"><p>This is a fixture imitating a bot check. There is nothing to solve.</p></form></body></html>`;

const esc = (text: string): string => text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);

export function sitePage(site: Site, pre: Tag[] = site.pre): string {
  const config = { cmp: site.cmp, pre, accept: site.accept, reject: site.reject, tcf: site.tcf ?? false, consentMode: site.consentMode ?? false, ignoresReject: site.ignoresReject ?? false, quirk: site.quirk ?? null };
  return `<!doctype html>
<html lang="${site.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(site.title)}</title>
<link rel="stylesheet" href="/style.css">
<script src="http://cdn-static.test/lib.js"></script>
</head><body>
<header><strong>${esc(site.title)}</strong> <span>a fixture site</span></header>
<main>
<h1>${esc(site.title)}</h1>
<p>${esc(site.blurb)}</p>
<p>This page exists so that before-consent has something to audit without touching anyone's real site. Every company and identifier on it is made up.</p>
${site.extra ?? ""}
</main>
<script>window.__site = ${JSON.stringify(config)};</script>
<script src="/tags.js"></script>
${site.cmp === "none" ? "" : '<script src="http://consent-platform.test/cmp.js"></script>'}
</body></html>`;
}

export const STYLE_CSS = "body{margin:0;font:16px/1.5 system-ui,sans-serif;color:#1f2933;background:#f5f7fa}header{background:#fff;border-bottom:1px solid #d9e2ec;padding:12px 20px}header span{color:#627d98;margin-left:8px}main{max-width:640px;margin:32px auto;padding:0 20px}";

/** A tracker list for the fixture domains, in the shape of data/trackers.json. */
export const FIXTURE_TRACKERS = {
  source: "fixture",
  commit: "fixture",
  licence: "MIT (made up for the tests)",
  trackers: {
    "analytics-co.test": { owner: "Analytics Co (fictional)", categories: ["Analytics", "Audience Measurement"], prevalence: 0.2, fingerprinting: 2, action: "block" },
    "tracker-ads.test": { owner: "Tracker Ads (fictional)", categories: ["Ad Motivated Tracking", "Advertising"], prevalence: 0.1, fingerprinting: 1, action: "block" },
    "pixel-social.test": {
      owner: "Pixel Social (fictional)",
      categories: ["Action Pixels", "Social Network"],
      prevalence: 0.1,
      fingerprinting: 1,
      action: "ignore",
      rules: [["pixel-social\\.test/tr", "block"]],
    },
    "cdn-static.test": { owner: "Static CDN (fictional)", categories: ["Content Delivery"], prevalence: 0.3, fingerprinting: 0, action: "ignore" },
  },
  owners: { "consent-platform.test": "Consent Platform (fictional)", "consent-frame.test": "Consent Platform (fictional)" },
};
