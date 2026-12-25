import { describe, expect, it } from "vitest";

import { GuardError, assertAuditable, checkUrl, isLocalName, isPrivateAddress, type Lookup } from "../../src/netguard.js";

const lookup = (table: Record<string, string[]>): Lookup => ({
  addresses: (host) => Promise.resolve(table[host] ?? []),
  cnames: () => Promise.resolve([]),
});

describe("which addresses are private", () => {
  it.each([
    "127.0.0.1", "127.255.255.254", "10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0",
    "224.0.0.1", "255.255.255.255", "198.18.0.1", "192.0.2.1",
    "::1", "::", "fe80::1", "fe80::1%en0", "fc00::1", "fd12:3456::1", "ff02::1", "2001:db8::1",
    "::ffff:127.0.0.1", "::ffff:10.0.0.1", "::ffff:7f00:1", "::ffff:c0a8:101", "[::1]", "64:ff9b::a00:1", "2002:7f00:1::", "2002:c0a8:101::1", "::127.0.0.1",
    "not-an-address", "",
  ])("%s is", (address) => {
    expect(isPrivateAddress(address)).toBe(true);
  });

  it.each(["93.184.216.34", "8.8.8.8", "1.1.1.1", "172.32.0.1", "172.15.255.255", "100.128.0.1", "2606:4700:4700::1111", "2a00:1450:4001::200e", "::ffff:8.8.8.8", "64:ff9b::808:808", "2002:808:808::1"])(
    "%s is not",
    (address) => {
      expect(isPrivateAddress(address)).toBe(false);
    },
  );

  it.each(["localhost", "LOCALHOST", "app.localhost", "printer.local", "db.internal", "router.lan", "intranet", "nas.home.arpa", "localhost."])("%s is a local name", (name) => {
    expect(isLocalName(name)).toBe(true);
  });

  it("does not call an ordinary name local", () => {
    expect(isLocalName("example.com")).toBe(false);
  });
});

describe("checking a URL before the browser may request it", () => {
  const strict = { allowPrivate: false, lookup: lookup({ "example.com": ["93.184.216.34"], "mixed.example": ["93.184.216.34", "10.0.0.5"], "inside.example": ["192.168.0.10"], "v6.example": ["fd00::1"] }) };

  it("allows a name whose every address is public", async () => {
    expect(await checkUrl("https://example.com/a?b=c", strict)).toMatchObject({ allowed: true, addresses: ["93.184.216.34"] });
  });

  it("refuses a name with one private address among public ones", async () => {
    expect(await checkUrl("https://mixed.example/", strict)).toMatchObject({ allowed: false, reason: expect.stringContaining("resolves to a private") as string });
  });

  it.each([
    ["http://inside.example/", "resolves to a private"],
    ["http://v6.example/", "resolves to a private"],
    ["http://127.0.0.1:8080/", "a private, loopback or link-local address"],
    ["http://[::1]/", "a private, loopback or link-local address"],
    ["http://[::ffff:169.254.169.254]/latest/meta-data/", "a private, loopback or link-local address"],
    ["http://2130706433/", "a private, loopback or link-local address"],
    ["http://0x7f.1/", "a private, loopback or link-local address"],
    ["http://localhost:3000/", "a local hostname"],
    ["http://nowhere.example/", "did not resolve"],
    ["file:///etc/passwd", "not an http or https URL"],
    ["javascript:alert(1)", "not an http or https URL"],
    ["chrome://settings", "not an http or https URL"],
    ["https://user:pass@example.com/", "credentials"],
    ["not a url", "not a URL"],
  ])("refuses %s", async (url, reason) => {
    const verdict = await checkUrl(url, strict);
    expect(verdict.allowed).toBe(false);
    expect(verdict.reason).toContain(reason);
  });

  it("refuses when the lookup itself fails", async () => {
    const broken: Lookup = { addresses: () => Promise.reject(new Error("boom")), cnames: () => Promise.resolve([]) };
    expect(await checkUrl("https://example.com/", { allowPrivate: false, lookup: broken })).toMatchObject({ allowed: false });
  });

  it("allows private addresses only when told to, and still only over http", async () => {
    const loose = { allowPrivate: true, lookup: lookup({}) };
    expect((await checkUrl("http://127.0.0.1:8080/", loose)).allowed).toBe(true);
    expect((await checkUrl("http://shop.test/", loose)).allowed).toBe(true);
    expect((await checkUrl("file:///etc/passwd", loose)).allowed).toBe(false);
  });

  it("lets a page open a websocket but not start an audit on one", async () => {
    expect((await checkUrl("wss://example.com/socket", strict)).allowed).toBe(true);
    await expect(assertAuditable("wss://example.com/socket", strict)).rejects.toThrow(GuardError);
  });

  it("says what was wrong in words when the first URL is refused", async () => {
    await expect(assertAuditable("http://192.168.1.1/", strict)).rejects.toThrow(/--allow-private/);
    await expect(assertAuditable("ftp://example.com/", strict)).rejects.toThrow(/Only http and https/);
    await expect(assertAuditable("example.com", strict)).rejects.toThrow(/not a URL/);
    expect((await assertAuditable("https://example.com/x", strict)).hostname).toBe("example.com");
  });
});
