/**
 * Redaction and sanitising. A report is meant to be shared, and URLs carry
 * identifiers: session ids, email hashes, click ids. By default a report
 * keeps the names of things and drops their values.
 *
 * Everything that came from the page also goes through `clean` before it is
 * stored, so a report never carries control characters or unbounded strings.
 */

const MAX_URL = 600;

/** Strip control and bidirectional-override characters, collapse whitespace, cap the length. */
export function clean(value: string, max = 300): string {
  const stripped = value
    // C0 and C1 controls, zero-width characters, bidi controls, line and paragraph separators.
    // eslint-disable-next-line no-control-regex -- control characters are exactly what this removes
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return stripped.length > max ? `${stripped.slice(0, max - 1)}…` : stripped;
}

/** A path segment that looks like an identifier: long, or mostly hex or base64. */
function opaque(segment: string): boolean {
  if (segment.length >= 100) return true;
  // A headline slug is long and is not an identifier: words joined by hyphens, few digits.
  const digits = segment.replace(/\D/g, "").length;
  const slug = /^[\p{L}\p{N}]+([-_.][\p{L}\p{N}]+)+$/u.test(segment) && digits / segment.length < 0.2;
  if (segment.length >= 40) return !slug;
  if (segment.length >= 16 && /^[0-9a-f-]+$/i.test(segment)) return true;
  if (segment.length >= 24 && /^[A-Za-z0-9_\-+=%.]+$/.test(segment) && /\d/.test(segment) && /[A-Za-z]/.test(segment) && !segment.includes(".")) {
    return true;
  }
  return false;
}

export interface RedactedUrl {
  url: string;
  host: string;
  queryKeys: string[];
}

/**
 * A URL with its query values replaced by their lengths, identifier-like path
 * segments shortened, and the fragment and any credentials removed.
 * `https://t.example/p/8f3a…[32]?uid=[36]&ev=[8]`. With `raw` the URL is kept
 * as it was, apart from credentials and length.
 */
export function redactUrl(input: string, raw = false): RedactedUrl {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return { url: clean(input.split(/[?#]/)[0] ?? "", MAX_URL), host: "", queryKeys: [] };
  }
  if (url.protocol === "data:" || url.protocol === "blob:") {
    return { url: `${url.protocol}[${input.length}]`, host: "", queryKeys: [] };
  }
  url.username = "";
  url.password = "";
  const host = url.hostname.toLowerCase();
  const queryKeys = [...new Set([...url.searchParams.keys()].map((key) => clean(key, 80)))];
  if (raw) return { url: clean(url.href, 4000), host, queryKeys };
  const path = url.pathname
    .split("/")
    .map((segment) => (opaque(segment) ? `${segment.slice(0, 4)}…[${segment.length}]` : segment))
    .join("/");
  const pairs: string[] = [];
  for (const [key, value] of url.searchParams) {
    if (pairs.length >= 40) {
      pairs.push("…");
      break;
    }
    pairs.push(`${clean(key, 80)}=[${value.length}]`);
  }
  // A query with no "=" at all is one opaque value.
  const bare = url.search.length > 1 && !url.search.includes("=");
  const query = bare ? `?[${url.search.length - 1}]` : pairs.length > 0 ? `?${pairs.join("&")}` : "";
  const fragment = url.hash.length > 1 ? `#[${url.hash.length - 1}]` : "";
  return { url: clean(`${url.protocol}//${url.host}${path}${query}${fragment}`, MAX_URL), host, queryKeys };
}

/** The first and last eight characters of a long token, for showing that two are the same without showing either. */
export function excerpt(token: string): string {
  return token.length <= 20 ? `[${token.length}]` : `${token.slice(0, 8)}…${token.slice(-8)}`;
}
