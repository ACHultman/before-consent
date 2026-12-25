/**
 * A minimal TC string encoder, for fixtures only. It writes the core segment
 * with bitfield vendor sections and no publisher restrictions. The decoder
 * under test is checked against the IAB's own library, not against this.
 */
export interface TcInput {
  cmpId: number;
  created: Date;
  purposesConsent?: number[];
  purposesLegitimateInterest?: number[];
  specialFeatureOptIns?: number[];
  vendorConsents?: number[];
  vendorLegitimateInterests?: number[];
  policyVersion?: number;
}

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

export function encodeTc(input: TcInput): string {
  const bits: number[] = [];
  const int = (value: number, length: number): void => {
    for (let i = length - 1; i >= 0; i--) bits.push(Math.floor(value / 2 ** i) % 2);
  };
  const set = (ids: number[] | undefined, length: number): void => {
    for (let i = 1; i <= length; i++) bits.push(ids?.includes(i) ? 1 : 0);
  };
  const letters = (code: string): void => {
    int(code.charCodeAt(0) - 65, 6);
    int(code.charCodeAt(1) - 65, 6);
  };
  const vendors = (ids: number[] | undefined): void => {
    const max = Math.max(0, ...(ids ?? []));
    int(max, 16);
    int(0, 1);
    set(ids, max);
  };
  int(2, 6);
  int(Math.round(input.created.getTime() / 100), 36);
  int(Math.round(input.created.getTime() / 100), 36);
  int(input.cmpId, 12);
  int(1, 12);
  int(1, 6);
  letters("EN");
  int(120, 12);
  int(input.policyVersion ?? 4, 6);
  int(1, 1);
  int(0, 1);
  set(input.specialFeatureOptIns, 12);
  set(input.purposesConsent, 24);
  set(input.purposesLegitimateInterest, 24);
  int(0, 1);
  letters("CA");
  vendors(input.vendorConsents);
  vendors(input.vendorLegitimateInterests);
  int(0, 12);
  while (bits.length % 6 !== 0) bits.push(0);
  let out = "";
  for (let i = 0; i < bits.length; i += 6) {
    out += ALPHABET.charAt(bits.slice(i, i + 6).reduce((value, bit) => value * 2 + bit, 0));
  }
  return out;
}

const created = new Date("2026-01-15T00:00:00Z");
const ALL = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

/** The strings the fixture consent platforms hand out. 4094 is not a registered CMP id. */
export const TC = {
  /** Nothing consented, nothing under legitimate interest. */
  reject: encodeTc({ cmpId: 4094, created }),
  /** Nothing consented, but legitimate interest left on, as many "reject all" buttons do. */
  rejectWithLegitimateInterest: encodeTc({ cmpId: 4094, created, purposesLegitimateInterest: [2, 7, 9, 10], vendorLegitimateInterests: [10, 32, 755] }),
  /** Everything. */
  accept: encodeTc({
    cmpId: 4094,
    created,
    purposesConsent: ALL,
    purposesLegitimateInterest: [2, 7, 9, 10],
    specialFeatureOptIns: [1],
    vendorConsents: [10, 32, 52, 755, 793],
    vendorLegitimateInterests: [10, 32, 755],
  }),
  /** What a banner that ignores "reject" writes: some purposes and vendors still consented. */
  partial: encodeTc({ cmpId: 4094, created, purposesConsent: [1, 3, 4], vendorConsents: [32, 755] }),
};
