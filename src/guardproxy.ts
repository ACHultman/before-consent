import http from "node:http";
import net from "node:net";

import { checkUrl, type GuardOptions } from "./netguard.js";

/**
 * A forwarding proxy on loopback that the audited browser sends everything
 * through. It exists because checking a URL before the browser requests it is
 * not enough: the browser follows redirects, opens sockets from workers and
 * resolves names again, all without asking.
 *
 * Every connection the browser wants is decided here, at the moment it is
 * made: the name is resolved by this process, every address has to be public,
 * and the connection goes to the address that was checked, not to whatever the
 * name says a second later. That is what closes DNS rebinding.
 *
 * It reads nothing. HTTPS passes through as an opaque tunnel, and plain HTTP
 * is piped without being parsed past the request line and headers.
 */

export interface GuardProxyOptions {
  guard: GuardOptions;
  /**
   * Tests only: forward allowed connections to this proxy instead of
   * connecting directly, so fixture hostnames can be served from localhost.
   */
  upstream?: string | undefined;
  /**
   * Tests only: where to open the socket for an address that passed the check. The check itself, the
   * choice of address and everything after the connection are the real ones. It is how the tests
   * stand a listener on 127.0.0.1 in for a public address, which nothing else here would let them reach.
   */
  dial?: ((address: string, port: number) => { host: string; port: number }) | undefined;
}

const HOP_BY_HOP = new Set(["proxy-connection", "proxy-authorization", "connection", "keep-alive", "te", "trailer", "upgrade"]);
const CONNECT_TIMEOUT_MS = 15_000;

/** IPv4 first: a machine with no IPv6 route is common, and a failed first attempt is a slow page. */
const ordered = (addresses: string[]): string[] => [...addresses.filter((a) => net.isIPv4(a)), ...addresses.filter((a) => !net.isIPv4(a))];

type Dial = (address: string, port: number) => { host: string; port: number };
const direct: Dial = (address, port) => ({ host: address, port });

function connectTo(addresses: string[], port: number, dial: Dial = direct): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const queue = ordered(addresses);
    const attempt = (): void => {
      const address = queue.shift();
      if (address === undefined) {
        reject(new Error("no address answered"));
        return;
      }
      const socket = net.connect({ ...dial(address, port), timeout: CONNECT_TIMEOUT_MS });
      socket.once("connect", () => {
        socket.setTimeout(0);
        socket.removeAllListeners("error");
        resolve(socket);
      });
      const next = (): void => {
        socket.destroy();
        attempt();
      };
      socket.once("timeout", next);
      socket.once("error", next);
    };
    attempt();
  });
}

export class GuardProxy {
  private readonly server = http.createServer();
  private readonly sockets = new Set<net.Socket>();
  private readonly upstream: { host: string; port: number } | null;
  private readonly dial: Dial;
  private port = 0;
  /** Where refusals are reported. The audit points this at whichever profile is open. */
  sink: (url: string, reason: string) => void = () => undefined;

  constructor(private readonly options: GuardProxyOptions) {
    if (options.upstream) {
      const url = new URL(options.upstream);
      this.upstream = { host: url.hostname, port: Number(url.port) };
    } else {
      this.upstream = null;
    }
    this.dial = options.dial ?? direct;
    this.server.on("connection", (socket) => {
      this.track(socket);
    });
    this.server.on("request", (req, res) => {
      void this.onRequest(req, res).catch(() => {
        res.destroy();
      });
    });
    this.server.on("connect", (req, socket: net.Socket, head: Buffer) => {
      void this.onConnect(req, socket, head).catch(() => {
        socket.destroy();
      });
    });
    this.server.on("clientError", (_error, socket) => {
      socket.destroy();
    });
  }

  /** The proxy's own endpoint. A response the browser says came from anywhere else did not go through it. */
  get address(): { ip: string; port: number } {
    return { ip: "127.0.0.1", port: this.port };
  }

  get url(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.server.once("error", reject);
      // Loopback only: nothing off this machine can use it.
      this.server.listen(0, "127.0.0.1", () => {
        resolve();
      });
    });
    const address = this.server.address();
    if (address === null || typeof address === "string") throw new Error("the guard proxy did not get a port");
    this.port = address.port;
  }

  async close(): Promise<void> {
    for (const socket of this.sockets) socket.destroy();
    await new Promise<void>((resolve) => {
      this.server.close(() => {
        resolve();
      });
    });
  }

  private track(socket: net.Socket): void {
    this.sockets.add(socket);
    socket.once("close", () => this.sockets.delete(socket));
    socket.on("error", () => undefined);
  }

  /** Plain HTTP: the browser sends the absolute URL. */
  private async onRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    let url: URL;
    try {
      url = new URL(req.url ?? "");
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (url.protocol !== "http:") {
      res.writeHead(400).end();
      return;
    }
    const verdict = await checkUrl(url.href, this.options.guard);
    if (!verdict.allowed) {
      this.sink(url.href, verdict.reason);
      res.writeHead(403, { "content-type": "text/plain", connection: "close" }).end("Refused by before-consent.");
      return;
    }
    const headers: http.OutgoingHttpHeaders = {};
    for (const [name, value] of Object.entries(req.headers)) {
      if (value !== undefined && !HOP_BY_HOP.has(name)) headers[name] = value;
    }
    const target = this.upstream
      ? // Through the test proxy, still in absolute form so it knows the host.
        { host: this.upstream.host, port: this.upstream.port, path: url.href }
      : { ...this.dial(ordered(verdict.addresses)[0] ?? "", url.port === "" ? 80 : Number(url.port)), path: `${url.pathname}${url.search}` };
    const out = http.request({ ...target, method: req.method, headers, setHost: false, agent: false, timeout: 60_000 });
    out.on("socket", (socket) => {
      this.track(socket);
    });
    out.on("timeout", () => out.destroy());
    out.on("error", () => {
      if (!res.headersSent) res.writeHead(502, { connection: "close" });
      res.end();
    });
    out.on("response", (answer) => {
      const answerHeaders: http.OutgoingHttpHeaders = {};
      for (const [name, value] of Object.entries(answer.headers)) {
        if (value !== undefined && name !== "connection" && name !== "keep-alive" && name !== "proxy-connection") answerHeaders[name] = value;
      }
      res.writeHead(answer.statusCode ?? 502, answer.statusMessage, answerHeaders);
      answer.pipe(res);
      answer.on("error", () => res.destroy());
    });
    req.pipe(out);
    req.on("error", () => out.destroy());
    res.on("close", () => out.destroy());
  }

  /** HTTPS and WebSockets: the browser asks for a tunnel to host:port. */
  private async onConnect(req: http.IncomingMessage, client: net.Socket, head: Buffer): Promise<void> {
    this.track(client);
    const match = /^(\[[0-9a-fA-F:.]+\]|[^:[\]]+):(\d{1,5})$/.exec(req.url ?? "");
    const host = match?.[1];
    const port = Number(match?.[2] ?? 0);
    if (!host || port < 1 || port > 65535) {
      client.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      return;
    }
    // The scheme is not known here and does not matter: the check is on the host.
    const asUrl = `${port === 443 ? "https" : "http"}://${host}:${port}/`;
    const verdict = await checkUrl(asUrl, this.options.guard);
    if (!verdict.allowed) {
      this.sink(asUrl, verdict.reason);
      client.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    let server: net.Socket;
    try {
      if (this.upstream) {
        server = await connectTo([this.upstream.host], this.upstream.port);
        this.track(server);
        server.write(`CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n\r\n`);
        // The upstream's own answer is passed on as the answer to the browser.
      } else {
        server = await connectTo(verdict.addresses, port, this.dial);
        this.track(server);
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      }
    } catch {
      client.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
      return;
    }
    if (head.length > 0) server.write(head);
    server.pipe(client);
    client.pipe(server);
    const end = (): void => {
      server.destroy();
      client.destroy();
    };
    server.once("close", end);
    client.once("close", end);
    server.once("error", end);
    client.once("error", end);
  }
}
