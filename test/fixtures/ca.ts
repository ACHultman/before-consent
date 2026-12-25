/**
 * A certificate authority that exists for the length of one test run.
 *
 * The HTTPS fixtures need a certificate a TLS client will accept. Node can
 * make keys and signatures and cannot make a certificate, so this writes the
 * few dozen bytes of X.509 by hand: a CA certificate, and a leaf signed by it
 * for the fixture hostnames. The keys are generated each time and never
 * leave memory, so there is no private key in the repository to be flagged,
 * leaked or trusted by mistake.
 */
import { generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";

const tlv = (tag: number, content: Buffer): Buffer => {
  const length = content.length;
  const head = length < 0x80 ? [length] : length < 0x100 ? [0x81, length] : [0x82, length >> 8, length & 0xff];
  return Buffer.concat([Buffer.from([tag, ...head]), content]);
};
const seq = (...parts: Buffer[]): Buffer => tlv(0x30, Buffer.concat(parts));
const set = (...parts: Buffer[]): Buffer => tlv(0x31, Buffer.concat(parts));
const explicit = (n: number, content: Buffer): Buffer => tlv(0xa0 + n, content);
/** A non-negative INTEGER: a leading zero byte when the top bit is set, so it is not read as negative. */
const integer = (bytes: Buffer): Buffer => tlv(0x02, (bytes[0] ?? 0) & 0x80 ? Buffer.concat([Buffer.from([0]), bytes]) : bytes);
const bitString = (bytes: Buffer): Buffer => tlv(0x03, Buffer.concat([Buffer.from([0]), bytes]));
const octets = (bytes: Buffer): Buffer => tlv(0x04, bytes);
const utf8 = (text: string): Buffer => tlv(0x0c, Buffer.from(text, "utf8"));
const TRUE = Buffer.from([0x01, 0x01, 0xff]);

function oid(dotted: string): Buffer {
  const [first = 0, second = 0, ...rest] = dotted.split(".").map(Number);
  const bytes = [first * 40 + second];
  for (const arc of rest) {
    const chunk = [arc & 0x7f];
    for (let value = arc >> 7; value > 0; value >>= 7) chunk.unshift((value & 0x7f) | 0x80);
    bytes.push(...chunk);
  }
  return tlv(0x06, Buffer.from(bytes));
}

/** UTCTime: two-digit year, to the second, in UTC. */
function time(date: Date): Buffer {
  const text = date.toISOString().replace(/[-:T]/g, "").slice(2, 14);
  return tlv(0x17, Buffer.from(`${text}Z`, "ascii"));
}

const ECDSA_SHA256 = seq(oid("1.2.840.10045.4.3.2"));
const name = (commonName: string): Buffer => seq(set(seq(oid("2.5.4.3"), utf8(commonName))));
const extension = (id: string, critical: boolean, value: Buffer): Buffer => seq(oid(id), ...(critical ? [TRUE] : []), octets(value));

function certificate(options: { subject: string; issuer: string; subjectKey: KeyObject; issuerKey: KeyObject; extensions: Buffer[] }): Buffer {
  const now = Date.now();
  const tbs = seq(
    explicit(0, integer(Buffer.from([2]))), // version 3
    integer(Buffer.concat([Buffer.from([0x01]), randomBytes(8)])),
    ECDSA_SHA256,
    name(options.issuer),
    // A day either side: long enough for any test run, far too short to be worth stealing.
    seq(time(new Date(now - 86_400_000)), time(new Date(now + 86_400_000))),
    name(options.subject),
    options.subjectKey.export({ type: "spki", format: "der" }),
    explicit(3, seq(...options.extensions)),
  );
  return seq(tbs, ECDSA_SHA256, bitString(sign("sha256", tbs, options.issuerKey)));
}

const pem = (der: Buffer): string => `-----BEGIN CERTIFICATE-----\n${(der.toString("base64").match(/.{1,64}/g) ?? []).join("\n")}\n-----END CERTIFICATE-----\n`;

export interface TestCa {
  /** The CA certificate, for a client to trust. */
  ca: string;
  /** The leaf's certificate chain and key, for the server. */
  cert: string;
  key: string;
}

/** Make a CA and one leaf certificate naming every host given. */
export function makeTestCa(hosts: string[]): TestCa {
  const caKeys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const leafKeys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const caName = "before-consent test CA (made for one test run)";
  const caCert = certificate({
    subject: caName,
    issuer: caName,
    subjectKey: caKeys.publicKey,
    issuerKey: caKeys.privateKey,
    extensions: [
      extension("2.5.29.19", true, seq(TRUE)), // basicConstraints: a CA
      extension("2.5.29.15", true, bitString(Buffer.from([0x06]))), // keyUsage: keyCertSign, cRLSign
    ],
  });
  const leafCert = certificate({
    subject: hosts[0] ?? "fixture.test",
    issuer: caName,
    subjectKey: leafKeys.publicKey,
    issuerKey: caKeys.privateKey,
    extensions: [
      extension("2.5.29.19", true, seq()), // basicConstraints: not a CA
      extension("2.5.29.37", false, seq(oid("1.3.6.1.5.5.7.3.1"))), // extKeyUsage: serverAuth
      extension("2.5.29.17", false, seq(...hosts.map((host) => tlv(0x82, Buffer.from(host, "ascii"))))), // subjectAltName
    ],
  });
  return {
    ca: pem(caCert),
    cert: pem(leafCert) + pem(caCert),
    key: leafKeys.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}
