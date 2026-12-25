import http from "node:http";
import net from "node:net";
import tls from "node:tls";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { GuardProxy } from "../../src/guardproxy.js";
import type { Lookup } from "../../src/netguard.js";
import { startFixtures, type Fixtures } from "../fixtures/server.ts";

/**
 * The guard proxy on its own, with no browser: a client speaks to it the way
 * a browser would, and listeners on 127.0.0.1 stand in for the internet.
 *
 * The proxy would refuse to connect to 127.0.0.1, which is the point of it,
 * so the tests use its `dial` hook: the proxy resolves, checks and chooses an
 * address exactly as in a real run, and the hook only changes where the
 * socket for that address is opened. Every assertion about which address was
 * chosen is an assertion about what the hook was asked for.
 */

const PUBLIC = "93.184.216.34";
const PUBLIC_V6 = "2606:2800:220:1:248:1893:25c8:1946";

let fx: Fixtures;
let origin: http.Server;
let originPort: number;
const originHits: string[] = [];
beforeAll(async () => {
  fx = await startFixtures();
  origin = http.createServer((req, res) => {
    originHits.push(`${req.method} ${req.headers.host} ${req.url}`);
    res.writeHead(200, { "content-type": "text/plain" }).end("from the origin");
  });
  await new Promise<void>((resolve) => origin.listen(0, "127.0.0.1", resolve));
  originPort = (origin.address() as net.AddressInfo).port;
});
afterAll(async () => {
  origin.closeAllConnections();
  await new Promise<void>((resolve) => origin.close(() => { resolve(); }));
  await fx.close();
});

interface Harness {
  proxy: GuardProxy;
  /** Every address the proxy opened a socket for, as "address:port". */
  dialled: string[];
  refused: string[];
  port: number;
}

const open: GuardProxy[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((proxy) => proxy.close()));
});

async function harness(lookup: Lookup, to: (address: string, port: number) => { host: string; port: number }): Promise<Harness> {
  const dialled: string[] = [];
  const refused: string[] = [];
  const proxy = new GuardProxy({
    guard: { allowPrivate: false, lookup },
    dial: (address, port) => {
      dialled.push(`${address}:${port}`);
      return to(address, port);
    },
  });
  proxy.sink = (url, reason) => refused.push(`${url} ${reason}`);
  await proxy.start();
  open.push(proxy);
  return { proxy, dialled, refused, port: proxy.address.port };
}

const table = (names: Record<string, string[]>): Lookup => ({
  addresses: (host) => Promise.resolve(names[host] ?? []),
  cnames: () => Promise.resolve([]),
});

/** A plain HTTP request through the proxy, in the absolute form a browser sends. */
function get(port: number, url: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: url, method: "GET", headers: { host: URL.canParse(url) ? new URL(url).host : "shop.example" }, agent: false }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => (body += chunk));
      res.on("end", () => {
        resolve({ status: res.statusCode ?? 0, body });
      });
    });
    req.on("error", reject);
    req.end();
  });
}

/** Ask the proxy for a tunnel. Resolves with the status line and, when it was 200, the open socket. */
function tunnel(port: number, target: string): Promise<{ status: number; socket: net.Socket }> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, "127.0.0.1", () => {
      socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
    });
    let seen = "";
    const onData = (chunk: Buffer): void => {
      seen += chunk.toString("latin1");
      const end = seen.indexOf("\r\n\r\n");
      if (end < 0) return;
      socket.off("data", onData);
      resolve({ status: Number(/^HTTP\/1\.1 (\d{3})/.exec(seen)?.[1] ?? 0), socket });
    };
    socket.on("data", onData);
    socket.on("error", reject);
  });
}

const toOrigin = (): { host: string; port: number } => ({ host: "127.0.0.1", port: originPort });

describe("plain HTTP through the guard proxy", () => {
  it("connects to the address it checked, and sends the path, not the absolute URL", async () => {
    const h = await harness(table({ "shop.example": [PUBLIC] }), toOrigin);
    const before = originHits.length;
    expect(await get(h.port, "http://shop.example/a/b?c=d")).toEqual({ status: 200, body: "from the origin" });
    expect(h.dialled).toEqual([`${PUBLIC}:80`]);
    expect(originHits.slice(before)).toEqual(["GET shop.example /a/b?c=d"]);
    expect(h.refused).toEqual([]);
  });

  it("uses the port in the URL, and prefers IPv4 when a name has both", async () => {
    const h = await harness(table({ "dual.example": [PUBLIC_V6, PUBLIC] }), toOrigin);
    expect((await get(h.port, "http://dual.example:8080/")).status).toBe(200);
    expect(h.dialled).toEqual([`${PUBLIC}:8080`]);
  });

  it.each([
    ["http://127.0.0.1:8080/admin", "a private, loopback or link-local address"],
    ["http://[::1]/", "a private, loopback or link-local address"],
    ["http://169.254.169.254/latest/meta-data/", "a private, loopback or link-local address"],
    ["http://[::ffff:10.0.0.1]/", "a private, loopback or link-local address"],
    ["http://localhost:3000/", "a local hostname"],
    ["http://router.lan/", "a local hostname"],
    ["http://inside.example/", "the hostname resolves to a private, loopback or link-local address"],
    ["http://mixed.example/", "the hostname resolves to a private, loopback or link-local address"],
    ["http://nowhere.example/", "the hostname did not resolve"],
    ["http://user:secret@shop.example/", "the URL carries credentials"],
  ])("refuses %s and opens no socket for it", async (url, reason) => {
    const h = await harness(table({ "shop.example": [PUBLIC], "inside.example": ["192.168.1.10"], "mixed.example": [PUBLIC, "10.0.0.5"] }), toOrigin);
    const before = originHits.length;
    const answer = await get(h.port, url);
    expect(answer.status).toBe(403);
    expect(h.dialled).toEqual([]);
    expect(originHits.length).toBe(before);
    expect(h.refused).toHaveLength(1);
    expect(h.refused[0]).toContain(reason);
  });

  it("answers 400 to a request that is not in proxy form, and to a scheme it does not carry", async () => {
    const h = await harness(table({}), toOrigin);
    expect((await get(h.port, "/just-a-path")).status).toBe(400);
    expect((await get(h.port, "ftp://shop.example/file")).status).toBe(400);
    expect(h.dialled).toEqual([]);
  });

  it("answers 502 when the checked address does not accept the connection", async () => {
    // A port nothing listens on: bind one, note it, close it.
    const spare = net.createServer();
    await new Promise<void>((resolve) => spare.listen(0, "127.0.0.1", resolve));
    const dead = (spare.address() as net.AddressInfo).port;
    await new Promise<void>((resolve) => spare.close(() => { resolve(); }));
    const h = await harness(table({ "down.example": [PUBLIC] }), () => ({ host: "127.0.0.1", port: dead }));
    expect((await get(h.port, "http://down.example/")).status).toBe(502);
  });
});

describe("DNS rebinding", () => {
  it("connects to the address from the answer it checked, whatever the name says next", async () => {
    // The first answer is public. Every later one is the visitor's own router.
    let asked = 0;
    const rebinding: Lookup = {
      addresses: () => Promise.resolve(asked++ === 0 ? [PUBLIC] : ["192.168.1.1"]),
      cnames: () => Promise.resolve([]),
    };
    const h = await harness(rebinding, toOrigin);
    expect((await get(h.port, "http://rebind.example/first")).status).toBe(200);
    // One question was asked for that connection, and the socket went to its answer.
    expect(asked).toBe(1);
    expect(h.dialled).toEqual([`${PUBLIC}:80`]);
    // The next connection asks again, gets the private answer, and is refused: no socket, nothing at the origin.
    const before = originHits.length;
    expect((await get(h.port, "http://rebind.example/second")).status).toBe(403);
    expect(h.dialled).toEqual([`${PUBLIC}:80`]);
    expect(originHits.length).toBe(before);
    expect(h.refused[0]).toContain("resolves to a private");
  });

  it("does the same for a tunnel", async () => {
    let asked = 0;
    const rebinding: Lookup = {
      addresses: () => Promise.resolve(asked++ === 0 ? [PUBLIC] : ["127.0.0.1"]),
      cnames: () => Promise.resolve([]),
    };
    const h = await harness(rebinding, () => ({ host: "127.0.0.1", port: fx.tls.port }));
    const first = await tunnel(h.port, "rebind.example:443");
    expect(first.status).toBe(200);
    first.socket.destroy();
    const second = await tunnel(h.port, "rebind.example:443");
    expect(second.status).toBe(403);
    second.socket.destroy();
    expect(h.dialled).toEqual([`${PUBLIC}:443`]);
  });
});

describe("HTTPS through the guard proxy", () => {
  it("opens a tunnel to the checked address and carries a TLS session it cannot read", async () => {
    const h = await harness(table({ "secure.test": [PUBLIC] }), () => ({ host: "127.0.0.1", port: fx.tls.port }));
    const { status, socket } = await tunnel(h.port, "secure.test:443");
    expect(status).toBe(200);
    expect(h.dialled).toEqual([`${PUBLIC}:443`]);
    // The handshake is with the fixture's TLS server, verified against the test CA: the proxy is not in the middle of it.
    const secure = tls.connect({ socket, servername: "secure.test", ca: fx.tls.ca });
    await new Promise<void>((resolve, reject) => {
      secure.once("secureConnect", resolve);
      secure.once("error", reject);
    });
    expect(secure.authorized).toBe(true);
    const before = fx.hits.length;
    secure.write("GET /style.css HTTP/1.1\r\nHost: secure.test\r\nConnection: close\r\n\r\n");
    let answer = "";
    for await (const chunk of secure) answer += (chunk as Buffer).toString("utf8");
    expect(answer).toMatch(/^HTTP\/1\.1 200 OK/);
    expect(answer).toContain("font:16px");
    expect(fx.hits.slice(before)).toMatchObject([{ host: "secure.test", path: "/style.css", secure: true }]);
  });

  it("will not carry a session for a name the certificate does not cover: the client sees that, not the proxy", async () => {
    const h = await harness(table({ "elsewhere.example": [PUBLIC] }), () => ({ host: "127.0.0.1", port: fx.tls.port }));
    const { status, socket } = await tunnel(h.port, "elsewhere.example:443");
    expect(status).toBe(200);
    const secure = tls.connect({ socket, servername: "elsewhere.example", ca: fx.tls.ca });
    const error = await new Promise<NodeJS.ErrnoException>((resolve) => {
      secure.once("error", resolve);
    });
    expect(error.code).toBe("ERR_TLS_CERT_ALTNAME_INVALID");
  });

  it.each([
    ["127.0.0.1:443", "a private, loopback or link-local address"],
    ["[::1]:443", "a private, loopback or link-local address"],
    ["10.0.0.5:8443", "a private, loopback or link-local address"],
    ["169.254.169.254:80", "a private, loopback or link-local address"],
    ["localhost:443", "a local hostname"],
    ["inside.example:443", "the hostname resolves to a private, loopback or link-local address"],
    ["mixed.example:443", "the hostname resolves to a private, loopback or link-local address"],
    ["user@secure.test:443", "the URL carries credentials"],
  ])("refuses a tunnel to %s and opens no socket for it", async (target, reason) => {
    const h = await harness(table({ "inside.example": ["fd00::1"], "mixed.example": [PUBLIC, "172.16.0.9"] }), () => ({ host: "127.0.0.1", port: fx.tls.port }));
    const { status, socket } = await tunnel(h.port, target);
    socket.destroy();
    expect(status).toBe(403);
    expect(h.dialled).toEqual([]);
    expect(h.refused).toHaveLength(1);
    expect(h.refused[0]).toContain(reason);
  });

  it.each(["secure.test", "secure.test:0", "secure.test:70000", "secure.test:443/path", ":443"])("answers 400 to the malformed tunnel target %s", async (target) => {
    const h = await harness(table({ "secure.test": [PUBLIC] }), () => ({ host: "127.0.0.1", port: fx.tls.port }));
    const { status, socket } = await tunnel(h.port, target);
    socket.destroy();
    expect(status).toBe(400);
    expect(h.dialled).toEqual([]);
  });
});

describe("the proxy itself", () => {
  it("listens on loopback only", async () => {
    const h = await harness(table({}), toOrigin);
    expect(h.proxy.address.ip).toBe("127.0.0.1");
    expect(h.proxy.url).toBe(`http://127.0.0.1:${h.port}`);
  });

  it("drops every open tunnel when it closes", async () => {
    const h = await harness(table({ "secure.test": [PUBLIC] }), () => ({ host: "127.0.0.1", port: fx.tls.port }));
    const { socket } = await tunnel(h.port, "secure.test:443");
    const closed = new Promise<void>((resolve) => socket.once("close", () => { resolve(); }));
    await h.proxy.close();
    await closed;
    expect(socket.destroyed).toBe(true);
  });
});
