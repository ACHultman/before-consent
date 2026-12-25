/**
 * The fixture harness: one HTTP server on 127.0.0.1 that plays every site
 * and every third party, and one DNS server on 127.0.0.1 that answers for
 * them.
 *
 * The browser is pointed at the HTTP server as its proxy, so a request for
 * http://onetrust.test/ arrives here with that host in it and never touches
 * the network. The audit's DNS lookups (addresses and CNAME chains) are
 * pointed at the DNS server, which is how the CNAME-cloaking fixture works.
 *
 * HTTPS works the way it does through any proxy: the browser asks for a
 * tunnel with CONNECT, and the tunnel is joined to a TLS server here that
 * plays the same sites, with a certificate from a CA made for this run.
 */
import { createSocket, type Socket } from "node:dgram";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createTlsServer } from "node:https";
import { connect, type AddressInfo } from "node:net";

import { makeTestCa } from "./ca.ts";

import { BLOCKED_HTML, CMP_JS, CNAMES, FRAME_HTML, SITES, STYLE_CSS, TAGS_JS, THIRD_PARTY_JS, sitePage } from "./pages.ts";

const GIF = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

export interface Hit {
  host: string;
  path: string;
  method: string;
  /** When it arrived, in milliseconds since the epoch. */
  at: number;
  /** True when it arrived over TLS. */
  secure: boolean;
}

export interface Fixtures {
  /** Pass to Playwright as launch.proxy.server. */
  proxy: string;
  /** Pass to the audit as a DNS server. */
  dns: string;
  /** The TLS side: where it listens, and the CA certificate a client has to trust to talk to it. */
  tls: { port: number; ca: string };
  /** Every tunnel the proxy was asked for, as host:port, oldest first. */
  tunnels: string[];
  /** Every request the HTTP server has answered, oldest first. */
  hits: Hit[];
  /** How many times each site's front page has been loaded. */
  pageLoads(host: string): number;
  close(): Promise<void>;
}

function respond(res: ServerResponse, status: number, type: string, body: string | Buffer, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store", "content-length": Buffer.byteLength(body), ...headers });
  res.end(body);
}

function handle(req: IncomingMessage, res: ServerResponse, hits: Hit[], secure = false): void {
  // Through a proxy the request line carries the whole URL. Direct, only the path.
  let url: URL;
  try {
    url = new URL(req.url ?? "/", `${secure ? "https" : "http"}://${req.headers.host ?? "unknown.test"}`);
  } catch {
    respond(res, 400, "text/plain", "bad request");
    return;
  }
  const host = url.hostname;
  const path = url.pathname;
  hits.push({ host, path, method: req.method ?? "GET", at: Date.now(), secure });
  req.resume();

  const js = (body: string): void => {
    respond(res, 200, "text/javascript; charset=utf-8", body);
  };
  const site = SITES.find((s) => s.host === host);
  if (site) {
    if (path === "/") {
      // flaky.test shows an ad tag on its first, third, fifth... load, like a site in an A/B test.
      const loads = hits.filter((hit) => hit.host === host && hit.path === "/").length;
      if (host === "reloadblock.test" && loads > 1) {
        respond(res, 429, "text/html; charset=utf-8", "<!doctype html><title>Too many requests</title><p>Slow down.</p>");
        return;
      }
      const page = host === "flaky.test" ? sitePage(site, loads % 2 === 1 ? ["ads"] : []) : sitePage(site);
      respond(res, 200, "text/html; charset=utf-8", page, { "set-cookie": "sid=s-3c9e1f7a2b4d6e80; Path=/; HttpOnly" });
    } else if (path === "/redir") {
      res.writeHead(302, { location: url.searchParams.get("to") ?? "/" }).end();
    } else if (path === "/frame.html") {
      respond(res, 200, "text/html; charset=utf-8", "<!doctype html><title>A frame</title><p>A frame on the site's own origin.</p>");
    } else if (path === "/hang.js") {
      // Never answered. The connection is dropped when the fixtures close.
    } else if (path === "/style.css") respond(res, 200, "text/css; charset=utf-8", STYLE_CSS);
    else if (path === "/tags.js") js(TAGS_JS);
    else if (path === "/favicon.ico") respond(res, 204, "image/x-icon", "");
    else respond(res, 404, "text/plain", "not found");
    return;
  }
  if (host === "blocked.test") {
    respond(res, 403, "text/html; charset=utf-8", BLOCKED_HTML);
    return;
  }
  if (host.startsWith("metrics.") && SITES.some((s) => `metrics.${s.host}` === host)) {
    if (path === "/m.js") js(THIRD_PARTY_JS["*/m.js"] ?? "");
    else respond(res, 200, "image/gif", GIF);
    return;
  }
  const script = THIRD_PARTY_JS[`${host}${path}`];
  if (script !== undefined) {
    js(script);
    return;
  }
  if (host === "consent-platform.test" && path === "/cmp.js") {
    js(CMP_JS);
    return;
  }
  if (host === "consent-frame.test" && path === "/notice.html") {
    respond(res, 200, "text/html; charset=utf-8", FRAME_HTML);
    return;
  }
  if (host === "consent-frame.test" && path === "/setprefs") {
    // Another site recording its own visitor's choice, in its own cookie, under a name this tool reads.
    respond(res, 200, "text/html; charset=utf-8", "<!doctype html><title>Preferences saved</title><p>Saved.</p>", { "set-cookie": "notice_gdpr_prefs=0:; Path=/; Max-Age=3600" });
    return;
  }
  if (["analytics-co.test", "tracker-ads.test", "pixel-social.test"].includes(host)) {
    respond(res, 200, "image/gif", GIF);
    return;
  }
  if (host === "secure-cdn.test") {
    respond(res, 200, "image/gif", GIF);
    return;
  }
  if (host === "sync.tracker-ads.test") {
    respond(res, 204, "text/plain", "");
    return;
  }
  respond(res, 404, "text/plain", "not found");
}

// ---- DNS --------------------------------------------------------------------

function encodeName(name: string): Buffer {
  const parts = name.split(".").filter(Boolean);
  return Buffer.concat([...parts.map((part) => Buffer.concat([Buffer.from([part.length]), Buffer.from(part, "ascii")])), Buffer.from([0])]);
}

/** Answer one query. A for any .test name is 127.0.0.1; CNAME for the names in CNAMES; nothing else exists. */
function answer(query: Buffer): Buffer | null {
  if (query.length < 17) return null;
  let offset = 12;
  const labels: string[] = [];
  for (;;) {
    const length = query[offset];
    if (length === undefined || length > 63) return null;
    offset++;
    if (length === 0) break;
    labels.push(query.subarray(offset, offset + length).toString("ascii").toLowerCase());
    offset += length;
  }
  const qtype = query.readUInt16BE(offset);
  const question = query.subarray(12, offset + 4);
  const name = labels.join(".");
  const records: Buffer[] = [];
  const record = (type: number, data: Buffer): Buffer => {
    const head = Buffer.alloc(10);
    head.writeUInt16BE(type, 0);
    head.writeUInt16BE(1, 2);
    head.writeUInt32BE(60, 4);
    head.writeUInt16BE(data.length, 8);
    // 0xc00c points back at the name in the question.
    return Buffer.concat([Buffer.from([0xc0, 0x0c]), head, data]);
  };
  const alias = CNAMES[name];
  const known = name.endsWith(".test");
  if (qtype === 5 && alias) records.push(record(5, encodeName(alias)));
  else if (qtype === 1 && known) records.push(record(1, Buffer.from([127, 0, 0, 1])));
  const header = Buffer.alloc(12);
  query.copy(header, 0, 0, 2);
  header.writeUInt16BE(known ? 0x8180 : 0x8183, 2); // NOERROR, or NXDOMAIN
  header.writeUInt16BE(1, 4);
  header.writeUInt16BE(records.length, 6);
  return Buffer.concat([header, question, ...records]);
}

export async function startFixtures(): Promise<Fixtures> {
  const hits: Hit[] = [];
  const http: Server = createServer((req, res) => {
    handle(req, res, hits);
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  const httpPort = (http.address() as AddressInfo).port;

  const ca = makeTestCa([...SITES.map((site) => site.host), "secure-cdn.test"]);
  const https = createTlsServer({ key: ca.key, cert: ca.cert }, (req, res) => {
    handle(req, res, hits, true);
  });
  await new Promise<void>((resolve) => https.listen(0, "127.0.0.1", resolve));
  const httpsPort = (https.address() as AddressInfo).port;
  // A tunnel to port 443 of any fixture name ends at the TLS server. Nothing else is tunnelled anywhere.
  const tunnels: string[] = [];
  const tunnelled = new Set<{ destroy(): void }>();
  http.on("connect", (req, client, head: Buffer) => {
    tunnels.push(req.url ?? "");
    tunnelled.add(client);
    client.on("close", () => tunnelled.delete(client));
    client.on("error", () => undefined);
    if (!/^[a-z0-9.-]+\.test:443$/.test(req.url ?? "")) {
      client.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
      return;
    }
    const upstream = connect(httpsPort, "127.0.0.1", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.on("error", () => client.destroy());
    client.on("close", () => upstream.destroy());
  });

  const dns: Socket = createSocket("udp4");
  dns.on("message", (message, remote) => {
    const reply = answer(message);
    if (reply) dns.send(reply, remote.port, remote.address);
  });
  await new Promise<void>((resolve) => dns.bind(0, "127.0.0.1", resolve));
  const dnsPort = dns.address().port;

  return {
    proxy: `http://127.0.0.1:${httpPort}`,
    dns: `127.0.0.1:${dnsPort}`,
    tls: { port: httpsPort, ca: ca.ca },
    tunnels,
    hits,
    pageLoads: (host) => hits.filter((hit) => hit.host === host && hit.path === "/").length,
    close: async () => {
      for (const socket of tunnelled) socket.destroy();
      http.closeAllConnections();
      https.closeAllConnections();
      await new Promise<void>((resolve) => http.close(() => { resolve(); }));
      await new Promise<void>((resolve) => https.close(() => { resolve(); }));
      await new Promise<void>((resolve) => dns.close(() => { resolve(); }));
    },
  };
}
