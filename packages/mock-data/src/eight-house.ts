/**
 * SYNTHETIC 8-house demo case (spec/FINANCE.md "Real 8-house case").
 * No real people, addresses, contacts or amounts. All money is integer minor units (EUR cents).
 *
 * `*Golden` values were produced by running reference/engine.py (the Python executable spec),
 * NOT by app code. They are expected results for the future TypeScript engine (P1a); P0 only
 * checks that the data is internally consistent. Nothing here computes an allocation.
 */

export const CURRENCY = "EUR" as const;
export const TIMEZONE = "Europe/Athens" as const;

export type UnitCode = `U${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8}`;
export interface Unit {
  readonly code: UnitCode;
  readonly ownerLabel: string; // placeholder, never a real name
}

export const UNIT_CODES: readonly UnitCode[] = ["U1", "U2", "U3", "U4", "U5", "U6", "U7", "U8"];

export const units: readonly Unit[] = UNIT_CODES.map((code) => ({
  code,
  ownerLabel: `Owner of ${code} (synthetic)`,
}));

export const building = {
  name: "Demo complex: 8 houses (synthetic)",
  timezone: TIMEZONE,
  currency: CURRENCY,
} as const;

/** Manager term: start inclusive, end exclusive (spec/GOVERNANCE.md). */
export const managerTerm = {
  unit: "U1" as UnitCode,
  startsInclusive: "2027-01-01",
  endsExclusive: "2028-01-01",
  nextCandidate: "U2" as UnitCode,
} as const;

/** Monthly manager fee EUR 60.00, charged to every unit except the manager's own. */
export const managerFee = {
  amountMinor: 6000,
  excludedUnits: ["U1"] as readonly UnitCode[],
  /** Python reference: manager_fee(6000, U1..U8, ["U1"]). 1 x 858 + 6 x 857 = 6000. */
  golden: { U1: 0, U2: 858, U3: 857, U4: 857, U5: 857, U6: 857, U7: 857, U8: 857 } as Readonly<Record<UnitCode, number>>,
} as const;

/** spec/FINANCE.md partial-payment example, for one synthetic unit (U5). */
export const partialPaymentExample = {
  unit: "U5" as UnitCode,
  charges: [
    { id: "oct", label: "October", due: "2026-10-01", remainingMinor: 8500 },
    { id: "nov", label: "November", due: "2026-11-01", remainingMinor: 9500 },
    { id: "dec", label: "December", due: "2026-12-01", remainingMinor: 12000 },
    { id: "extra", label: "Project", due: "2026-12-02", remainingMinor: 8000 },
  ],
  paymentMinor: 10000,
  /** Python reference: payment_allocate(10000, charges) oldest-first. */
  golden: { applied: { oct: 8500, nov: 1500, dec: 0, extra: 0 }, unappliedMinor: 0, remainingAfterMinor: 28000 },
} as const;

/** spec/FINANCE.md reserve example: 15000 + 10% contingency = 16500; 3000 saved; 24 months. */
export const fundExample = {
  goalMinor: 1650000,
  savedMinor: 300000,
  months: 24,
  /** Python reference: funding_schedule(...) -> 24 x 56250 = 1350000. */
  goldenMonthlyMinor: 56250,
} as const;
