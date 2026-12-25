import { describe, expect, it } from "vitest";

import { CONSENT_CONTEXT, LANGUAGES, lexiconFor, matchLabel, normaliseLabel } from "../../src/lexicon.js";

describe("button labels", () => {
  it("covers twelve languages", () => {
    expect(LANGUAGES).toEqual(["en", "fr", "de", "es", "it", "nl", "pt", "sv", "da", "no", "pl", "fi"]);
  });

  it.each([
    ["Reject All", "reject"],
    ["  REJECT ALL  ", "reject"],
    ["Tout refuser", "reject"],
    ["Alle ablehnen", "reject"],
    ["Rechazar todo", "reject"],
    ["Rifiuta tutto", "reject"],
    ["Alles weigeren", "reject"],
    ["Rejeitar tudo", "reject"],
    ["Avvisa alla", "reject"],
    ["Afvis alle", "reject"],
    ["Odrzuć wszystkie", "reject"],
    ["Hylkää kaikki", "reject"],
    ["Continuer sans accepter →", "reject"],
    ["✕ Decline", "reject"],
    ["Accept all cookies", "accept"],
    ["J’accepte", "accept"],
    ["Alle akzeptieren", "accept"],
    ["Zgadzam się", "accept"],
    ["MORE OPTIONS", "manage"],
    ["Cookie-Einstellungen", "manage"],
    ["Save & Exit", "save"],
    ["Auswahl speichern", "save"],
  ])("%s is %s", (label, intent) => {
    expect(matchLabel(label).map((hit) => hit.intent)).toContain(intent);
  });

  it.each(["Subscribe", "Sign in", "Read more", "Do not sell my personal information", "Accept our apologies for the delay", "", "OK", "Close", "x".repeat(200)])(
    "%s is nothing",
    (label) => {
      expect(matchLabel(label)).toEqual([]);
    },
  );

  it("matches whole labels only, so a refusal is never read as its opposite", () => {
    expect(matchLabel("Do not accept").map((hit) => hit.intent)).toEqual(["reject"]);
    expect(matchLabel("Nicht akzeptieren").map((hit) => hit.intent)).toEqual(["reject"]);
    expect(matchLabel("No aceptar").map((hit) => hit.intent)).toEqual(["reject"]);
  });

  it("has no label that means both reject and accept", () => {
    const reject = new Set(lexiconFor("reject"));
    expect(lexiconFor("accept").filter((label) => reject.has(label))).toEqual([]);
    const manage = new Set(lexiconFor("manage"));
    expect([...lexiconFor("accept"), ...lexiconFor("reject")].filter((label) => manage.has(label))).toEqual([]);
  });

  it("normalises case, quotes, spacing and decoration", () => {
    expect(normaliseLabel("  J’ACCEPTE\u00a0!  ")).toBe("j'accepte");
    expect(normaliseLabel("» Accept  all «")).toBe("accept all");
  });

  it("recognises consent wording in ids and text", () => {
    for (const text of ["onetrust-banner-sdk", "cookie-bar", "Datenschutz", "gdpr_modal", "politique de confidentialité", "sp_message_container"]) {
      expect(CONSENT_CONTEXT.test(text)).toBe(true);
    }
    for (const text of ["newsletter-signup", "hero", "main-nav"]) expect(CONSENT_CONTEXT.test(text)).toBe(false);
  });
});
