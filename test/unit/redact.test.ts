import { describe, expect, it } from "vitest";

import { clean, excerpt, redactUrl } from "../../src/redact.js";

describe("redacting a URL", () => {
  it("keeps parameter names and replaces values with their lengths", () => {
    const r = redactUrl("https://t.example.com/collect?uid=3f9a2c1e-77aa-4b0f-9c1d-000000000001&ev=pageview&email=jo%40example.org");
    expect(r.url).toBe("https://t.example.com/collect?uid=[36]&ev=[8]&email=[14]");
    expect(r.queryKeys).toEqual(["uid", "ev", "email"]);
    expect(r.host).toBe("t.example.com");
    expect(r.url).not.toContain("jo");
  });

  it("shortens path segments that look like identifiers and leaves words alone", () => {
    expect(redactUrl("https://x.example/u/3f9a2c1e77aa4b0f9c1d000000000001/profile").url).toBe("https://x.example/u/3f9a…[32]/profile");
    expect(redactUrl("https://x.example/articles/2026/a-long-but-ordinary-headline-about-ferries").url).toBe("https://x.example/articles/2026/a-long-but-ordinary-headline-about-ferries");
    expect(redactUrl("https://x.example/p/dGhpcyBpcyBhIHRva2VuIHZhbHVlMTIz").url).toContain("…[32]");
  });

  it("drops credentials and fragments, and keeps the port", () => {
    expect(redactUrl("https://user:secret@x.example:8443/a#access_token=abc").url).toBe("https://x.example:8443/a#[16]");
  });

  it("treats a query with no equals sign as one value", () => {
    expect(redactUrl("https://x.example/p?a1b2c3d4e5").url).toBe("https://x.example/p?[10]");
  });

  it("does not echo data: or blob: URLs", () => {
    expect(redactUrl("data:text/html,<script>alert(1)</script>").url).toBe("data:[40]");
  });

  it("keeps everything but credentials when asked for raw", () => {
    expect(redactUrl("https://u:p@x.example/a?b=secret", true).url).toBe("https://x.example/a?b=secret");
  });

  it("copes with something that is not a URL", () => {
    expect(redactUrl("::::?token=abc")).toEqual({ url: "::::", host: "", queryKeys: [] });
  });

  it("caps the number of parameters and the length", () => {
    const many = `https://x.example/?${Array.from({ length: 80 }, (_, i) => `k${i}=v`).join("&")}`;
    expect(redactUrl(many).url.split("&")).toHaveLength(41);
    expect(redactUrl(`https://x.example/${"a/".repeat(2000)}`).url.length).toBeLessThanOrEqual(600);
  });
});

describe("cleaning a string from the page", () => {
  it("removes control characters, bidi overrides and zero-width characters", () => {
    expect(clean("a\u0000b\u001b[31mc\u202egnp.exe\u200bd\nnew line")).toBe("a b [31mc gnp.exe d new line");
  });

  it("caps the length", () => {
    expect(clean("x".repeat(1000), 50)).toHaveLength(50);
  });

  it("shows only the ends of a token", () => {
    expect(excerpt("CQSbk4AQSbk4ANwAAAENAwCgAAAAAAAAAAYgACPAAAAA")).toBe("CQSbk4AQ…ACPAAAAA");
    expect(excerpt("short")).toBe("[5]");
  });
});
