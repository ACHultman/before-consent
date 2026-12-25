/**
 * A decoder for IAB TCF v2 TC strings, written from the specification:
 * https://github.com/InteractiveAdvertisingBureau/GDPR-Transparency-and-Consent-Framework/blob/master/TCFv2/IAB%20Tech%20Lab%20-%20Consent%20string%20and%20vendor%20list%20formats%20v2.md
 *
 * It exists so that "the banner was rejected" is something this tool reads
 * for itself. It decodes; it does not encode and it does not validate against
 * the Global Vendor List.
 */

export class TcStringError extends Error {
  override name = "TcStringError";
}

export interface PublisherRestriction {
  purposeId: number;
  /** 0 not allowed, 1 require consent, 2 require legitimate interest, 3 undefined. */
  restrictionType: number;
  vendorIds: number[];
}

export interface TcString {
  version: number;
  created: Date;
  lastUpdated: Date;
  cmpId: number;
  cmpVersion: number;
  consentScreen: number;
  consentLanguage: string;
  vendorListVersion: number;
  tcfPolicyVersion: number;
  isServiceSpecific: boolean;
  useNonStandardTexts: boolean;
  specialFeatureOptIns: number[];
  purposesConsent: number[];
  purposesLegitimateInterest: number[];
  purposeOneTreatment: boolean;
  publisherCountryCode: string;
  vendorConsents: number[];
  vendorLegitimateInterests: number[];
  publisherRestrictions: PublisherRestriction[];
  disclosedVendors?: number[];
  allowedVendors?: number[];
  publisherTc?: {
    purposesConsent: number[];
    purposesLegitimateInterest: number[];
    customPurposesConsent: number[];
    customPurposesLegitimateInterest: number[];
  };
}

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
/** A TC string longer than this is not one a CMP wrote. Refuse it before allocating for it. */
const MAX_LENGTH = 16_384;
const MAX_VENDOR_ID = 65_535;
/**
 * How many vendor ids all the ranges in one string may expand to. The length cap alone is not enough:
 * a range entry is 33 bits and can name 65,535 ids, and every publisher restriction keeps its own list.
 * A real string, with every vendor on the Global Vendor List under a dozen restrictions, stays far below this.
 */
const MAX_EXPANDED_IDS = 200_000;

/** Counts the ids a string's ranges have expanded to, across all of its segments. */
class Expansion {
  private spent = 0;

  spend(ids: number): void {
    this.spent += ids;
    if (this.spent > MAX_EXPANDED_IDS) throw new TcStringError("The string's vendor ranges expand to more ids than a consent string holds.");
  }
}

class Bits {
  private readonly bits: Uint8Array;
  private pos = 0;

  constructor(
    segment: string,
    private readonly expansion: Expansion,
  ) {
    this.bits = new Uint8Array(segment.length * 6);
    for (let i = 0; i < segment.length; i++) {
      const value = ALPHABET.indexOf(segment.charAt(i));
      if (value < 0) throw new TcStringError("The string has a character outside the base64url alphabet.");
      for (let b = 0; b < 6; b++) this.bits[i * 6 + b] = (value >> (5 - b)) & 1;
    }
  }

  get remaining(): number {
    return this.bits.length - this.pos;
  }

  int(length: number): number {
    if (length > this.remaining) throw new TcStringError("The string ends before its fields do.");
    let value = 0;
    for (let i = 0; i < length; i++) value = value * 2 + (this.bits[this.pos + i] ?? 0);
    this.pos += length;
    return value;
  }

  bool(): boolean {
    return this.int(1) === 1;
  }

  /** Deciseconds since the epoch, in 36 bits. */
  date(): Date {
    return new Date(this.int(36) * 100);
  }

  /** Two letters, six bits each, A is 0. */
  letters(): string {
    const a = this.int(6);
    const b = this.int(6);
    if (a > 25 || b > 25) throw new TcStringError("A two-letter code in the string is not two letters.");
    return String.fromCharCode(65 + a, 65 + b);
  }

  /** A fixed-length bitfield as the list of 1-based positions that are set. */
  set(length: number): number[] {
    const ids: number[] = [];
    for (let i = 1; i <= length; i++) if (this.bool()) ids.push(i);
    return ids;
  }

  /** NumEntries, then single ids or inclusive ranges. */
  ranges(): number[] {
    const entries = this.int(12);
    // A set, so that overlapping ranges cannot make the result larger than the id space.
    // Without it a short hostile string could expand to hundreds of millions of ids.
    const ids = new Set<number>();
    for (let i = 0; i < entries; i++) {
      const isRange = this.bool();
      const start = this.int(16);
      const end = isRange ? this.int(16) : start;
      if (start === 0 || end < start || end > MAX_VENDOR_ID) throw new TcStringError("A vendor range in the string is not a range.");
      // Counted before the loop, so the work is refused and not merely survived.
      this.expansion.spend(end - start + 1);
      for (let id = start; id <= end; id++) ids.add(id);
    }
    return [...ids].sort((a, b) => a - b);
  }

  /** MaxVendorId, then either a bitfield or ranges. Used for both vendor sections and the optional segments. */
  vendors(): number[] {
    const maxId = this.int(16);
    const isRange = this.bool();
    if (!isRange) return this.set(maxId);
    const ids = this.ranges();
    if (ids.some((id) => id > maxId)) throw new TcStringError("A vendor id in the string is above its own maximum.");
    return ids;
  }
}

function decodeCore(bits: Bits): Omit<TcString, "disclosedVendors" | "allowedVendors" | "publisherTc"> {
  const version = bits.int(6);
  if (version !== 2) throw new TcStringError(`This is a version ${version} string. Only TCF v2 is decoded.`);
  const created = bits.date();
  const lastUpdated = bits.date();
  const cmpId = bits.int(12);
  const cmpVersion = bits.int(12);
  const consentScreen = bits.int(6);
  const consentLanguage = bits.letters();
  const vendorListVersion = bits.int(12);
  const tcfPolicyVersion = bits.int(6);
  const isServiceSpecific = bits.bool();
  const useNonStandardTexts = bits.bool();
  const specialFeatureOptIns = bits.set(12);
  const purposesConsent = bits.set(24);
  const purposesLegitimateInterest = bits.set(24);
  const purposeOneTreatment = bits.bool();
  const publisherCountryCode = bits.letters();
  const vendorConsents = bits.vendors();
  const vendorLegitimateInterests = bits.vendors();
  const publisherRestrictions: PublisherRestriction[] = [];
  const count = bits.int(12);
  for (let i = 0; i < count; i++) {
    const purposeId = bits.int(6);
    const restrictionType = bits.int(2);
    publisherRestrictions.push({ purposeId, restrictionType, vendorIds: bits.ranges() });
  }
  return {
    version,
    created,
    lastUpdated,
    cmpId,
    cmpVersion,
    consentScreen,
    consentLanguage,
    vendorListVersion,
    tcfPolicyVersion,
    isServiceSpecific,
    useNonStandardTexts,
    specialFeatureOptIns,
    purposesConsent,
    purposesLegitimateInterest,
    purposeOneTreatment,
    publisherCountryCode,
    vendorConsents,
    vendorLegitimateInterests,
    publisherRestrictions,
  };
}

/** Decode a TC string. Throws TcStringError when it is not one. */
export function decodeTcString(input: string): TcString {
  if (typeof input !== "string" || input.length === 0) throw new TcStringError("The string is empty.");
  if (input.length > MAX_LENGTH) throw new TcStringError("The string is too long to be a TC string.");
  const [coreSegment = "", ...rest] = input.split(".");
  // Padding is not part of the format, but some CMPs add it.
  const strip = (segment: string): string => segment.replace(/=+$/, "");
  const expansion = new Expansion();
  const result: TcString = decodeCore(new Bits(strip(coreSegment), expansion));
  for (const raw of rest) {
    const segment = strip(raw);
    if (segment.length === 0) continue;
    const bits = new Bits(segment, expansion);
    const type = bits.int(3);
    if (type === 1) result.disclosedVendors = bits.vendors();
    else if (type === 2) result.allowedVendors = bits.vendors();
    else if (type === 3) {
      const purposesConsent = bits.set(24);
      const purposesLegitimateInterest = bits.set(24);
      const custom = bits.int(6);
      result.publisherTc = {
        purposesConsent,
        purposesLegitimateInterest,
        customPurposesConsent: bits.set(custom),
        customPurposesLegitimateInterest: bits.set(custom),
      };
    }
    // An unknown segment type is skipped: the specification reserves the rest.
  }
  return result;
}

/**
 * What a decoded string says about the choice that was made, in the terms
 * this tool reports. "rejected" here means: no purpose has consent and no
 * vendor has consent. Legitimate interest flags are reported separately,
 * because a "reject all" control often leaves them on and the string alone
 * cannot say whether that is what the visitor was told.
 */
export function describeChoice(tc: TcString): {
  anyConsent: boolean;
  allPurposesConsented: boolean;
  legitimateInterestRemains: boolean;
} {
  const anyConsent = tc.purposesConsent.length > 0 || tc.vendorConsents.length > 0 || tc.specialFeatureOptIns.length > 0;
  // Purposes 1 to 10 exist in policy version 2, 1 to 11 from version 4.
  const purposes = tc.tcfPolicyVersion >= 4 ? 11 : 10;
  const allPurposesConsented = Array.from({ length: purposes }, (_, i) => i + 1).every((id) => tc.purposesConsent.includes(id));
  const legitimateInterestRemains = tc.purposesLegitimateInterest.length > 0 || tc.vendorLegitimateInterests.length > 0;
  return { anyConsent, allPurposesConsented, legitimateInterestRemains };
}
