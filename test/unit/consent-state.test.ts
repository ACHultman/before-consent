import { describe, expect, it } from "vitest";

import { judge, signature, parseOptanonGroups, parseTrustArcPrefs, type ConsentState } from "../../src/consent-state.js";
import { decodeTcString } from "../../src/tcstring.js";
import { TC } from "../fixtures/tc-encode.ts";

const empty: ConsentState = { tcfApi: false, tc: null, tcError: null, onetrust: null, cookiebot: null, didomi: null, usercentrics: null, trustarc: null, consentMode: null };
const tc = (raw: string, eventStatus = "useractioncomplete"): ConsentState["tc"] => ({ decoded: decodeTcString(raw), raw, eventStatus, gdprApplies: true });

describe("deciding whether a choice was recorded", () => {
  it("says unknown when nothing can be read", () => {
    expect(judge("reject", empty, "heuristic")).toEqual({ judgement: "unknown", evidence: [], tc: null });
  });

  it("verifies a rejection from a TC string with no consents, and mentions legitimate interest", () => {
    const v = judge("reject", { ...empty, tcfApi: true, tc: tc(TC.rejectWithLegitimateInterest) }, "tcf-generic");
    expect(v.judgement).toBe("match");
    expect(v.evidence[0]).toMatch(/no purpose, vendor or special feature has consent/);
    expect(v.evidence[1]).toMatch(/legitimate interest set for 4 purposes and 3 vendors/);
    expect(v.tc).toMatchObject({ cmpId: 4094, purposesConsent: [], vendorConsentCount: 0, vendorLegitimateInterestCount: 3 });
  });

  it("does not show the whole TC string unless asked", () => {
    const state = { ...empty, tcfApi: true, tc: tc(TC.accept) };
    expect(judge("accept", state, null).tc?.excerpt).toMatch(/^.{8}….{8}$/);
    expect(judge("accept", state, null, true).tc?.excerpt).toBe(TC.accept);
  });

  it("contradicts a rejection when the string still carries consent", () => {
    const v = judge("reject", { ...empty, tcfApi: true, tc: tc(TC.partial) }, "tcf-generic");
    expect(v.judgement).toBe("mismatch");
    expect(v.evidence[0]).toMatch(/consent is set for 3 purposes, 2 vendors/);
  });

  it("verifies an acceptance, and contradicts one that recorded nothing", () => {
    expect(judge("accept", { ...empty, tc: tc(TC.accept) }, null).judgement).toBe("match");
    expect(judge("accept", { ...empty, tc: tc(TC.reject) }, null).judgement).toBe("mismatch");
  });

  it("does not trust a string the platform has not marked as the result of a user action", () => {
    const v = judge("reject", { ...empty, tcfApi: true, tc: tc(TC.reject, "cmpuishown") }, "tcf-generic");
    expect(v.judgement).toBe("unknown");
    expect(v.evidence[0]).toMatch(/has not marked a user action as complete/);
  });

  it("says so when __tcfapi is there and returns nothing, or returns rubbish", () => {
    expect(judge("reject", { ...empty, tcfApi: true }, null).evidence).toEqual(["__tcfapi is present but returned no TC string."]);
    expect(judge("reject", { ...empty, tcfApi: true, tcError: "The string ends before its fields do." }, null)).toMatchObject({ judgement: "unknown" });
  });

  it("reads OneTrust groups, and only once OneTrust says the box was closed", () => {
    const groups = { on: ["C0001"], off: ["C0002", "C0003", "C0004"] };
    expect(judge("reject", { ...empty, onetrust: { ...groups, closed: true } }, "onetrust").judgement).toBe("match");
    expect(judge("reject", { ...empty, onetrust: { ...groups, closed: false } }, "onetrust").judgement).toBe("unknown");
    expect(judge("reject", { ...empty, onetrust: { on: ["C0001", "C0004"], off: ["C0002"], closed: true } }, "onetrust").judgement).toBe("mismatch");
    expect(judge("accept", { ...empty, onetrust: { on: ["C0001", "C0002"], off: [], closed: true } }, "onetrust").judgement).toBe("match");
    expect(judge("accept", { ...empty, onetrust: { ...groups, closed: true } }, "onetrust").judgement).toBe("mismatch");
  });

  it("reads Cookiebot, Didomi, Usercentrics and TrustArc state", () => {
    const declined = { hasResponse: true, declined: true, marketing: false, statistics: false, preferences: false };
    expect(judge("reject", { ...empty, cookiebot: declined }, "cookiebot").judgement).toBe("match");
    expect(judge("reject", { ...empty, cookiebot: { ...declined, marketing: true } }, "cookiebot").judgement).toBe("mismatch");
    expect(judge("reject", { ...empty, cookiebot: { ...declined, hasResponse: false } }, "cookiebot").judgement).toBe("unknown");
    expect(judge("reject", { ...empty, didomi: { enabled: 0, disabled: 5, vendorsEnabled: 0 } }, "didomi").judgement).toBe("match");
    expect(judge("reject", { ...empty, didomi: { enabled: 2, disabled: 3, vendorsEnabled: 0 } }, "didomi").judgement).toBe("mismatch");
    expect(judge("reject", { ...empty, didomi: { enabled: 0, disabled: 0, vendorsEnabled: 0 } }, "didomi").judgement).toBe("unknown");
    expect(judge("accept", { ...empty, usercentrics: { total: 3, optional: 2, optionalOn: 2, interacted: true } }, "usercentrics").judgement).toBe("match");
    expect(judge("reject", { ...empty, usercentrics: { total: 3, optional: 2, optionalOn: 1, interacted: false } }, "usercentrics").judgement).toBe("mismatch");
    expect(judge("reject", { ...empty, usercentrics: { total: 1, optional: 0, optionalOn: 0, interacted: true } }, "usercentrics").judgement).toBe("unknown");
    expect(judge("reject", { ...empty, trustarc: { levels: [0] } }, "trustarc").judgement).toBe("match");
    expect(judge("reject", { ...empty, trustarc: { levels: [0, 1, 2] } }, "trustarc").judgement).toBe("mismatch");
    expect(judge("accept", { ...empty, trustarc: { levels: [0, 1, 2] } }, "trustarc").judgement).toBe("match");
  });

  it("does not take a platform's defaults for a rejection", () => {
    // Usercentrics services are off until someone accepts. Off with no decision on record proves nothing.
    const untouched = judge("reject", { ...empty, usercentrics: { total: 3, optional: 2, optionalOn: 0, interacted: false } }, "usercentrics");
    expect(untouched.judgement).toBe("unknown");
    expect(untouched.evidence[0]).toMatch(/no explicit decision on record/);
    expect(judge("reject", { ...empty, usercentrics: { total: 3, optional: 2, optionalOn: 0, interacted: true } }, "usercentrics").judgement).toBe("match");
    // A TC string from a CMP that says the GDPR does not apply is not a record of a choice.
    const elsewhere = judge("reject", { ...empty, tc: { decoded: decodeTcString(TC.reject), raw: TC.reject, eventStatus: "tcloaded", gdprApplies: false } }, "tcf-generic");
    expect(elsewhere.judgement).toBe("unknown");
    expect(elsewhere.evidence[0]).toMatch(/gdprApplies false/);
  });

  it("gives the same signature to the same state, and a different one when anything readable changes", () => {
    const denied: ConsentState = { ...empty, consentMode: { ad: "denied", analytics: "denied", updates: 1 } };
    expect(signature(denied)).toBe(signature({ ...denied }));
    expect(signature({ ...denied, consentMode: { ad: "denied", analytics: "denied", updates: 2 } })).not.toBe(signature(denied));
    expect(signature({ ...empty, tc: tc(TC.reject, "cmpuishown") })).not.toBe(signature({ ...empty, tc: tc(TC.reject, "useractioncomplete") }));
  });

  it("reads Google consent mode updates", () => {
    expect(judge("reject", { ...empty, consentMode: { ad: "denied", analytics: "denied", updates: 1 } }, "heuristic").judgement).toBe("match");
    expect(judge("reject", { ...empty, consentMode: { ad: "granted", analytics: "denied", updates: 1 } }, "heuristic").judgement).toBe("mismatch");
    expect(judge("accept", { ...empty, consentMode: { ad: "granted", analytics: "granted", updates: 1 } }, "heuristic").judgement).toBe("match");
  });

  it("lets one disagreeing signal outvote the rest", () => {
    const v = judge("reject", { ...empty, tc: tc(TC.reject), consentMode: { ad: "granted", analytics: "granted", updates: 1 } }, "tcf-generic");
    expect(v.judgement).toBe("mismatch");
    expect(v.evidence).toHaveLength(2);
  });
});

describe("parsing consent cookies", () => {
  it("reads the groups out of OptanonConsent", () => {
    const value = encodeURIComponent("isGpcEnabled=0&datestamp=Thu+Jan+15+2026&version=202601.1.0&groups=C0001:1,C0002:0,C0003:0,C0004:1&hosts=");
    expect(parseOptanonGroups(value)).toEqual({ on: ["C0001", "C0004"], off: ["C0002", "C0003"] });
    expect(parseOptanonGroups("groups=1%3A1%2C2%3A0")).toEqual({ on: ["1"], off: ["2"] });
  });

  it("returns null for an OptanonConsent it cannot read", () => {
    expect(parseOptanonGroups("isGpcEnabled=0")).toBeNull();
    expect(parseOptanonGroups("%E0%A4%A")).toBeNull();
    expect(parseOptanonGroups("groups=<script>:1")).toBeNull();
  });

  it("reads TrustArc preference levels", () => {
    expect(parseTrustArcPrefs("0:")).toEqual([0]);
    expect(parseTrustArcPrefs("0,1,2:")).toEqual([0, 1, 2]);
    expect(parseTrustArcPrefs("0%3A")).toEqual([0]);
    expect(parseTrustArcPrefs("garbage")).toBeNull();
  });
});
