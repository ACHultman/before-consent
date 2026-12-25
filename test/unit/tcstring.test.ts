import { TCString } from "@iabtechlabtcf/core";
import { describe, expect, it } from "vitest";

import { TcStringError, decodeTcString, describeChoice } from "../../src/tcstring.js";
import { TC, encodeTc } from "../fixtures/tc-encode.ts";

/**
 * The examples are the ones printed in the IAB specification ("Consent string
 * and vendor list formats v2"). The expected values were read off the
 * specification's field tables by hand and are also checked against the
 * IAB's own decoder, so the two cannot be wrong in the same way.
 */
const SPEC_CORE_AND_DISCLOSED = "CQSbk4AQSbk4ANwAAAENAwCgAAAAAAAAAAYgACPAAAAA.IDKQA4AAgAKAGQAygAAA";
const SPEC_WITH_PUBLISHER = "CQSbk4AQSbk4ANwAAAENAwCgAAAAAAAAAAYgACPAAAAA.IDKQA4AAgAKAGQAygAAA.YAAAAAAAAAAA";

const ids = (vector: { forEach(callback: (value: boolean, id: number) => void): void }): number[] => {
  const out: number[] = [];
  vector.forEach((value, id) => {
    if (value) out.push(id);
  });
  return out;
};

describe("the IAB's published examples", () => {
  it("decodes the core string and disclosed vendors segment", () => {
    const tc = decodeTcString(SPEC_CORE_AND_DISCLOSED);
    expect(tc).toMatchObject({
      version: 2,
      cmpId: 880,
      cmpVersion: 0,
      consentScreen: 0,
      consentLanguage: "EN",
      vendorListVersion: 48,
      tcfPolicyVersion: 2,
      isServiceSpecific: true,
      useNonStandardTexts: false,
      specialFeatureOptIns: [],
      purposesConsent: [],
      purposesLegitimateInterest: [],
      purposeOneTreatment: false,
      publisherCountryCode: "DE",
      vendorConsents: [1, 2, 3, 4],
      vendorLegitimateInterests: [],
      publisherRestrictions: [],
      disclosedVendors: [1, 2, 3, 4, 5, 100, 404],
    });
    expect(tc.created.toISOString()).toBe("2025-06-03T00:00:00.000Z");
    expect(tc.lastUpdated.toISOString()).toBe("2025-06-03T00:00:00.000Z");
    expect(tc.publisherTc).toBeUndefined();
  });

  it("decodes the publisher TC segment when it is there", () => {
    const tc = decodeTcString(SPEC_WITH_PUBLISHER);
    expect(tc.disclosedVendors).toEqual([1, 2, 3, 4, 5, 100, 404]);
    expect(tc.publisherTc).toEqual({ purposesConsent: [], purposesLegitimateInterest: [], customPurposesConsent: [], customPurposesLegitimateInterest: [] });
  });

  it("agrees with the IAB's own decoder on both", () => {
    for (const example of [SPEC_CORE_AND_DISCLOSED, SPEC_WITH_PUBLISHER]) {
      const mine = decodeTcString(example);
      const theirs = TCString.decode(example);
      expect(mine.cmpId).toBe(theirs.cmpId);
      expect(mine.created.getTime()).toBe(theirs.created.getTime());
      expect(mine.vendorConsents).toEqual(ids(theirs.vendorConsents));
      expect(mine.disclosedVendors).toEqual(ids(theirs.vendorsDisclosed));
      expect(mine.consentLanguage).toBe(theirs.consentLanguage);
      expect(mine.publisherCountryCode).toBe(theirs.publisherCountryCode);
    }
  });
});

describe("strings with consent in them", () => {
  it("agrees with the IAB's decoder on every fixture string", () => {
    for (const value of Object.values(TC)) {
      const mine = decodeTcString(value);
      const theirs = TCString.decode(value);
      expect(mine.purposesConsent).toEqual(ids(theirs.purposeConsents));
      expect(mine.purposesLegitimateInterest).toEqual(ids(theirs.purposeLegitimateInterests));
      expect(mine.specialFeatureOptIns).toEqual(ids(theirs.specialFeatureOptins));
      expect(mine.vendorConsents).toEqual(ids(theirs.vendorConsents));
      expect(mine.vendorLegitimateInterests).toEqual(ids(theirs.vendorLegitimateInterests));
      expect(mine.tcfPolicyVersion).toBe(Number(theirs.policyVersion));
    }
  });

  it("agrees with the IAB's decoder on two hundred generated strings", () => {
    // A fixed seed, so a failure can be reproduced.
    let seed = 20260115;
    const random = (): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const pick = (max: number, chance: number): number[] => Array.from({ length: max }, (_, i) => i + 1).filter(() => random() < chance);
    for (let i = 0; i < 200; i++) {
      const value = encodeTc({
        cmpId: 1 + Math.floor(random() * 4000),
        created: new Date(Date.UTC(2020 + Math.floor(random() * 6), Math.floor(random() * 12), 1 + Math.floor(random() * 27))),
        purposesConsent: pick(24, random()),
        purposesLegitimateInterest: pick(24, random()),
        specialFeatureOptIns: pick(12, random()),
        vendorConsents: pick(1 + Math.floor(random() * 900), random()),
        vendorLegitimateInterests: pick(1 + Math.floor(random() * 300), random()),
      });
      const mine = decodeTcString(value);
      const theirs = TCString.decode(value);
      expect(mine.cmpId).toBe(theirs.cmpId);
      expect(mine.created.getTime()).toBe(theirs.created.getTime());
      expect(mine.purposesConsent).toEqual(ids(theirs.purposeConsents));
      expect(mine.purposesLegitimateInterest).toEqual(ids(theirs.purposeLegitimateInterests));
      expect(mine.specialFeatureOptIns).toEqual(ids(theirs.specialFeatureOptins));
      expect(mine.vendorConsents).toEqual(ids(theirs.vendorConsents));
      expect(mine.vendorLegitimateInterests).toEqual(ids(theirs.vendorLegitimateInterests));
    }
  });

  it("decodes range-encoded vendor sections and publisher restrictions", () => {
    // Written bit by bit: the fixture encoder only writes bitfields.
    const bits: number[] = [];
    const int = (value: number, length: number): void => {
      for (let i = length - 1; i >= 0; i--) bits.push(Math.floor(value / 2 ** i) % 2);
    };
    int(2, 6); int(17_000_000_000, 36); int(17_000_000_000, 36); int(7, 12); int(3, 12); int(1, 6);
    int(3, 6); int(17, 6); // "DR"
    int(99, 12); int(4, 6); int(1, 1); int(0, 1);
    int(0b100000000000, 12); // special feature 1
    int(0b101000000000000000000000, 24); // purposes 1 and 3
    int(0, 24); int(0, 1);
    int(5, 6); int(17, 6); // "FR"
    // vendor consents: max 500, ranges: 10, 20-22, 500
    int(500, 16); int(1, 1); int(3, 12);
    int(0, 1); int(10, 16);
    int(1, 1); int(20, 16); int(22, 16);
    int(0, 1); int(500, 16);
    // vendor legitimate interests: none
    int(0, 16); int(0, 1);
    // one publisher restriction: purpose 2, require consent, vendors 7-8
    int(1, 12); int(2, 6); int(1, 2); int(1, 12); int(1, 1); int(7, 16); int(8, 16);
    while (bits.length % 6 !== 0) bits.push(0);
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let value = "";
    for (let i = 0; i < bits.length; i += 6) value += alphabet.charAt(bits.slice(i, i + 6).reduce((v, b) => v * 2 + b, 0));

    const mine = decodeTcString(value);
    expect(mine).toMatchObject({
      cmpId: 7,
      consentLanguage: "DR",
      publisherCountryCode: "FR",
      specialFeatureOptIns: [1],
      purposesConsent: [1, 3],
      vendorConsents: [10, 20, 21, 22, 500],
      vendorLegitimateInterests: [],
      publisherRestrictions: [{ purposeId: 2, restrictionType: 1, vendorIds: [7, 8] }],
    });
    const theirs = TCString.decode(value);
    expect(mine.vendorConsents).toEqual(ids(theirs.vendorConsents));
    for (const vendor of [7, 8]) {
      expect(theirs.publisherRestrictions.getRestrictions(vendor).map((r) => [r.purposeId, r.restrictionType])).toEqual([[2, 1]]);
    }
    expect(theirs.publisherRestrictions.getRestrictions(9)).toEqual([]);
  });
});

describe("what a string says about a choice", () => {
  it("calls a string with no consents a rejection, and notes legitimate interest separately", () => {
    expect(describeChoice(decodeTcString(TC.reject))).toEqual({ anyConsent: false, allPurposesConsented: false, legitimateInterestRemains: false });
    expect(describeChoice(decodeTcString(TC.rejectWithLegitimateInterest))).toEqual({ anyConsent: false, allPurposesConsented: false, legitimateInterestRemains: true });
  });

  it("does not call a partial consent a rejection or a full acceptance", () => {
    expect(describeChoice(decodeTcString(TC.partial))).toMatchObject({ anyConsent: true, allPurposesConsented: false });
    expect(describeChoice(decodeTcString(TC.accept))).toMatchObject({ anyConsent: true, allPurposesConsented: true });
  });
});

describe("things that are not TC strings", () => {
  it.each([
    ["an empty string", ""],
    ["a character outside the alphabet", "CQSbk4AQSbk4ANw AAAENAwCg"],
    ["a string that stops mid-field", "CQSbk4AQSbk4"],
    ["a version 1 string", "BOEFEAyOEFEAyAHABDENAI4AAAB9vABAASA"],
    ["something far too long", "C".repeat(20_000)],
  ])("refuses %s", (_name, value) => {
    expect(() => decodeTcString(value)).toThrow(TcStringError);
  });

  it("refuses a range that runs backwards", () => {
    const bits: number[] = [];
    const int = (value: number, length: number): void => {
      for (let i = length - 1; i >= 0; i--) bits.push(Math.floor(value / 2 ** i) % 2);
    };
    int(2, 6); int(0, 36); int(0, 36); int(1, 12); int(1, 12); int(0, 6); int(0, 12); int(1, 12); int(2, 6); int(0, 2); int(0, 12); int(0, 24); int(0, 24); int(0, 1); int(0, 12);
    int(50, 16); int(1, 1); int(1, 12); int(1, 1); int(40, 16); int(30, 16);
    while (bits.length % 6 !== 0) bits.push(0);
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let value = "";
    for (let i = 0; i < bits.length; i += 6) value += alphabet.charAt(bits.slice(i, i + 6).reduce((v, b) => v * 2 + b, 0));
    expect(() => decodeTcString(value)).toThrow(/not a range/);
  });

  it("tolerates base64 padding, which some platforms add", () => {
    expect(decodeTcString(`${TC.accept}==`).purposesConsent).toHaveLength(11);
  });
});

/** The fields before the vendor sections, as bits, with nothing consented. */
function coreHead(put: (value: number, width: number) => void): void {
  put(2, 6); // version
  put(0, 36); // created
  put(0, 36); // updated
  put(1, 12); // cmpId
  put(1, 12); // cmpVersion
  put(0, 6); // consentScreen
  put(4 * 64 + 13, 12); // "EN"
  put(1, 12); // vendorListVersion
  put(4, 6); // tcfPolicyVersion
  put(1, 1); // isServiceSpecific
  put(0, 1); // useNonStandardTexts
  put(0, 12); // specialFeatureOptIns
  put(0, 24); // purposesConsent
  put(0, 24); // purposesLegitimateInterest
  put(0, 1); // purposeOneTreatment
  put(4 * 64 + 13, 12); // publisherCountryCode
}

function bitWriter(): { put: (value: number, width: number) => void; text: () => string } {
  let bits = "";
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  return {
    put: (value, width) => {
      bits += value.toString(2).padStart(width, "0");
    },
    text: () => (bits.padEnd(Math.ceil(bits.length / 6) * 6, "0").match(/.{6}/g) ?? []).map((six) => alphabet[parseInt(six, 2)]).join(""),
  };
}

describe("a string built to be expensive", () => {
  it("refuses 200 copies of the range 1..65535 without expanding them", () => {
    // About a thousand characters. Expanded naively that is 13 million ids.
    const { put, text } = bitWriter();
    coreHead(put);
    put(65535, 16); // maxVendorId
    put(1, 1); // range encoding
    put(200, 12); // entries
    for (let i = 0; i < 200; i++) {
      put(1, 1);
      put(1, 16);
      put(65535, 16);
    }
    put(0, 16); // vendor legitimate interest: max id 0
    put(0, 1);
    put(0, 12); // no publisher restrictions
    const started = Date.now();
    expect(() => decodeTcString(text())).toThrow(/expand to more ids/);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it("refuses 1,800 publisher restrictions that each name every vendor", () => {
    // Found in the second review: 15,944 characters, under the length cap, that v0.1.0 decoded
    // into 118 million ids. It took three seconds and 1.1 GB, in the process running the tool.
    const { put, text } = bitWriter();
    coreHead(put);
    put(0, 16); // no vendor consents
    put(0, 1);
    put(0, 16); // no vendor legitimate interests
    put(0, 1);
    put(1800, 12);
    for (let i = 0; i < 1800; i++) {
      put(i % 64, 6); // purpose
      put(0, 2); // restriction type
      put(1, 12); // one entry
      put(1, 1); // a range
      put(1, 16);
      put(65535, 16);
    }
    const string = text();
    expect(string.length).toBeLessThan(16_384);
    const before = process.memoryUsage().heapUsed;
    const started = Date.now();
    expect(() => decodeTcString(string)).toThrow(TcStringError);
    expect(Date.now() - started).toBeLessThan(500);
    expect(process.memoryUsage().heapUsed - before).toBeLessThan(40 * 1024 * 1024);
  });

  it("still decodes the largest string a real platform could write", () => {
    // Every vendor id up to 2,000 with consent and legitimate interest, and twelve restrictions naming all of them.
    const { put, text } = bitWriter();
    coreHead(put);
    for (let section = 0; section < 2; section++) {
      put(2000, 16);
      put(1, 1);
      put(1, 12);
      put(1, 1);
      put(1, 16);
      put(2000, 16);
    }
    put(12, 12);
    for (let purpose = 1; purpose <= 12; purpose++) {
      put(purpose, 6);
      put(1, 2);
      put(1, 12);
      put(1, 1);
      put(1, 16);
      put(2000, 16);
    }
    const tc = decodeTcString(text());
    expect(tc.vendorConsents).toHaveLength(2000);
    expect(tc.vendorLegitimateInterests.at(-1)).toBe(2000);
    expect(tc.publisherRestrictions).toHaveLength(12);
    expect(tc.publisherRestrictions[11]).toMatchObject({ purposeId: 12, restrictionType: 1 });
    expect(tc.publisherRestrictions[11]?.vendorIds).toHaveLength(2000);
  });
});
