import { describe, expect, it } from "vitest";
import {
  UNIT_CODES, units, managerFee, managerTerm, partialPaymentExample, fundExample,
} from "./eight-house";

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);

describe("8-house synthetic fixture", () => {
  it("has exactly eight unique units U1..U8", () => {
    expect(units.map((u) => u.code)).toEqual(["U1", "U2", "U3", "U4", "U5", "U6", "U7", "U8"]);
    expect(new Set(units.map((u) => u.code)).size).toBe(8);
  });

  it("manager fee golden values conserve EUR 60.00 exactly and exclude only U1", () => {
    const values = UNIT_CODES.map((c) => managerFee.golden[c]);
    expect(sum(values)).toBe(managerFee.amountMinor);
    expect(managerFee.golden.U1).toBe(0);
    expect(managerFee.excludedUnits).toEqual(["U1"]);
    expect(values.filter((v) => v === 858)).toHaveLength(1);
    expect(values.filter((v) => v === 857)).toHaveLength(6);
  });

  it("manager term is end-exclusive and the next candidate is not the current manager", () => {
    expect(managerTerm.endsExclusive > managerTerm.startsInclusive).toBe(true);
    expect(managerTerm.nextCandidate).not.toBe(managerTerm.unit);
  });

  it("partial payment golden: EUR 100 pays 85 + 15, EUR 280 remains, nothing unapplied", () => {
    const p = partialPaymentExample;
    const totalDue = sum(p.charges.map((c) => c.remainingMinor));
    expect(totalDue).toBe(38000);
    const applied = sum(Object.values(p.golden.applied));
    expect(applied + p.golden.unappliedMinor).toBe(p.paymentMinor);
    expect(totalDue - applied).toBe(p.golden.remainingAfterMinor);
  });

  it("reserve example: (16500 - 3000) EUR over 24 months = 56250 cents per month, exact", () => {
    const f = fundExample;
    expect((f.goalMinor - f.savedMinor) % f.months).toBe(0);
    expect((f.goalMinor - f.savedMinor) / f.months).toBe(f.goldenMonthlyMinor);
  });

  it("every money value is a safe integer (no floats)", () => {
    const all = [
      managerFee.amountMinor, ...Object.values(managerFee.golden),
      ...partialPaymentExample.charges.map((c) => c.remainingMinor), partialPaymentExample.paymentMinor,
      ...Object.values(partialPaymentExample.golden.applied),
      fundExample.goalMinor, fundExample.savedMinor, fundExample.goldenMonthlyMinor,
    ];
    for (const v of all) expect(Number.isSafeInteger(v)).toBe(true);
  });

  it("contains no email addresses, phone numbers or IBANs (synthetic only)", () => {
    const text = JSON.stringify({ units, managerTerm, managerFee, partialPaymentExample });
    expect(text).not.toMatch(/@/);
    expect(text).not.toMatch(/\+\d[\d\s]{7,}|\b\d{10,}\b/); // phone-like; ISO dates (2027-01-01) must not match
    expect(text).not.toMatch(/\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/);
  });
});
