import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { allocate, fundingSchedule, journalBalanced, nextCandidate, paymentAllocate, floorShare } from "./money";
import { allocateExpense, allocateForPeriod, type ManagerTerm, type UnitSnapshot } from "./allocation";
import { DomainError } from "./errors";

const here = dirname(fileURLToPath(import.meta.url));
const golden = JSON.parse(readFileSync(resolve(here, "../../../tests/golden/golden.json"), "utf8"));

const U = ["U1", "U2", "U3", "U4", "U5", "U6", "U7", "U8"];
const units: UnitSnapshot[] = U.map((code, i) => ({ code, weights: { mil: [150, 150, 125, 125, 125, 125, 100, 100][i] as number } }));
const equal = { kind: "single", method: { kind: "equal" } } as const;
const rule = (over: object = {}) => ({
  split: equal, denominator: { kind: "eligible" } as const, exclusions: [], excludeManagerUnits: true, midPeriod: "reject" as const, ...over,
});

describe("Python golden parity (reference/engine.py is the oracle)", () => {
  it("allocate: 600 cases match exactly (incl. ties, zero weights, > 2^53 products)", () => {
    expect(golden.allocate.length).toBe(600);
    for (const c of golden.allocate) expect(allocate(c.amount, c.weights, c.tieOrder ?? undefined)).toEqual(c.expected);
  });
  it("manager fee cases match (equal weights over eligible units, rotation offset)", () => {
    for (const c of golden.managerFee) {
      const eligible = c.units.filter((u: string) => !c.excluded.includes(u));
      const o = c.offset % eligible.length;
      const split = allocate(c.amount, Object.fromEntries(eligible.map((k: string) => [k, 1])), [...eligible.slice(o), ...eligible.slice(0, o)]);
      const got = Object.fromEntries(c.units.map((u: string) => [u, split[u] ?? 0]));
      expect(got).toEqual(c.expected);
      const lines = allocateExpense({
        amountMinor: c.amount, units: c.units.map((code: string) => ({ code, weights: {} })), split: equal, denominator: { kind: "eligible" },
        exclusions: c.excluded.map((unit: string) => ({ unit, reason: "x", code: "manager" as const })), rotationOffset: c.offset,
      });
      expect(Object.fromEntries(lines.map((l) => [l.unit, l.amountMinor]))).toEqual(c.expected);
    }
  });
  it("payment allocation cases match", () => {
    for (const c of golden.payment) {
      const r = paymentAllocate(c.payment, c.charges, c.explicit);
      expect(r.applied).toEqual(c.applied);
      expect(r.unapplied).toBe(c.unapplied);
    }
  });
  it("funding schedule cases match (final-installment true-up)", () => {
    for (const c of golden.funding) expect(fundingSchedule(c.goal, c.saved, c.months)).toEqual(c.expected);
    expect(fundingSchedule(100, 0, 3)).toEqual([33, 33, 34]);
  });
  it("rotation candidate cases match", () => {
    for (const c of golden.nextCandidate) expect(nextCandidate(c.sequence, c.current, c.skips)).toBe(c.expected);
  });
});

describe("primitives", () => {
  it("rejects floats, negatives, zero participating weight, bad tie order", () => {
    expect(() => allocate(1.1, { x: 1 })).toThrow(DomainError);
    expect(() => allocate(-1, { x: 1 })).toThrow(DomainError);
    expect(() => allocate(100, { x: 0 })).toThrow(DomainError);
    expect(() => allocate(1, { x: -1 })).toThrow(DomainError);
    expect(() => allocate(1, { a: 1, b: 1 }, ["a"])).toThrow(DomainError);
  });
  it("1 cent over 8 units goes to the first in tie order only", () => {
    const r = allocate(1, Object.fromEntries(U.map((u) => [u, 1])));
    expect(Object.values(r).reduce((a, b) => a + b, 0)).toBe(1);
    expect(r["U1"]).toBe(1);
  });
  it("is exact above 2^53 for the intermediate product", () => {
    const r = allocate(9_000_000_000_000_000, { a: 999_999_999_999, b: 1 });
    expect((r["a"] as number) + (r["b"] as number)).toBe(9_000_000_000_000_000);
    expect(floorShare(9_000_000_000_000_000, 1, 1_000_000_000_000)).toBe(9000);
  });
  it("journalBalanced mirrors the reference rules", () => {
    expect(journalBalanced([{ account: "bank", debit: 100, credit: 0 }, { account: "AR", debit: 0, credit: 100 }])).toBe(true);
    expect(journalBalanced([{ account: "bank", debit: 100, credit: 0 }, { account: "AR", debit: 0, credit: 99 }])).toBe(false);
    expect(journalBalanced([{ account: "bank", debit: 100, credit: 100 }, { account: "AR", debit: 0, credit: 0 }])).toBe(false);
  });
  it("funding: final installment carries the remainder, 24 x 56250 for the spec example", () => {
    expect(fundingSchedule(1650000, 300000, 24)).toEqual(Array(24).fill(56250));
    expect(fundingSchedule(100, 110, 3)).toEqual([0, 0, 0]);
  });
});

describe("expense allocation", () => {
  it("EUR 60 manager fee: manager U1 exempt, U2 gets 8.58, U3..U8 get 8.57 each", () => {
    const lines = allocateForPeriod({
      amountMinor: 6000, units, rule: rule(), start: "2027-01-01", endExclusive: "2027-02-01", rotationOffset: 0,
      terms: [{ id: "T1", holder: "A", excludedUnits: ["U1"], startsInclusive: "2027-01-01", endsExclusive: "2028-01-01" }],
    }).lines;
    expect(lines.map((l) => l.amountMinor)).toEqual([0, 858, 857, 857, 857, 857, 857, 857]);
    expect(lines[0]?.exempt?.code).toBe("manager");
    expect(lines.filter((l) => l.amountMinor === 857)).toHaveLength(6);
    expect(lines.reduce((s, l) => s + l.amountMinor, 0)).toBe(6000);
  });
  it("manager change at a month boundary shifts the exemption to U3 and U1 pays", () => {
    const terms: ManagerTerm[] = [
      { id: "T1", holder: "A", excludedUnits: ["U1"], startsInclusive: "2027-01-01", endsExclusive: "2027-02-01" },
      { id: "T2", holder: "B", excludedUnits: ["U3"], startsInclusive: "2027-02-01", endsExclusive: "2028-01-01" },
    ];
    const feb = allocateForPeriod({ amountMinor: 6000, units, rule: rule(), terms, start: "2027-02-01", endExclusive: "2027-03-01", rotationOffset: 0 });
    expect(feb.lines.map((l) => l.amountMinor)).toEqual([858, 857, 0, 857, 857, 857, 857, 857]);
    expect(feb.lines[2]?.exempt?.code).toBe("manager");
  });
  it("manager with several units: only the explicitly listed units are exempt", () => {
    const terms: ManagerTerm[] = [{ id: "T", holder: "A", excludedUnits: ["U1"], startsInclusive: "2027-01-01", endsExclusive: "2028-01-01" }];
    const l = allocateForPeriod({ amountMinor: 6000, units, rule: rule(), terms, start: "2027-01-01", endExclusive: "2027-02-01", rotationOffset: 0 }).lines;
    expect(l.filter((x) => x.exempt)).toHaveLength(1);
  });
  it("external manager: nobody exempt, 8 x 750", () => {
    const l = allocateForPeriod({ amountMinor: 6000, units, rule: rule(), terms: [{ id: "T", holder: "Firm", excludedUnits: [], startsInclusive: "2027-01-01", endsExclusive: "2028-01-01" }], start: "2027-01-01", endExclusive: "2027-02-01", rotationOffset: 0 }).lines;
    expect(l.map((x) => x.amountMinor)).toEqual(Array(8).fill(750));
  });
  it("ownership shares: 1000 mil total, exact conservation and proportional result", () => {
    const l = allocateExpense({ amountMinor: 24000, units, split: { kind: "single", method: { kind: "weighted", weight: "mil" } }, denominator: { kind: "fixedTotal", total: 1000 }, exclusions: [] });
    expect(l.map((x) => x.amountMinor)).toEqual([3600, 3600, 3000, 3000, 3000, 3000, 2400, 2400]);
  });
  it("fixed total mismatch is rejected, never renormalized", () => {
    expect(() => allocateExpense({ amountMinor: 100, units, split: { kind: "single", method: { kind: "weighted", weight: "mil" } }, denominator: { kind: "fixedTotal", total: 1000 }, exclusions: [{ unit: "U1", reason: "x", code: "custom" }] })).toThrow(/DENOMINATOR|weights sum/);
  });
  it("mixed 50% equal + 50% shares conserves cents (EUR 1234.57)", () => {
    const l = allocateExpense({
      amountMinor: 123457, units, denominator: { kind: "eligible" }, exclusions: [],
      split: { kind: "mixed", components: [{ id: "eq", parts: 50, method: { kind: "equal" } }, { id: "sh", parts: 50, method: { kind: "weighted", weight: "mil" } }] },
    });
    expect(l.reduce((s, x) => s + x.amountMinor, 0)).toBe(123457);
    expect((l[0] as { amountMinor: number }).amountMinor).toBeGreaterThan((l[7] as { amountMinor: number }).amountMinor);
    expect(l.every((x) => x.roundingAdjustmentMinor >= 0 && x.roundingAdjustmentMinor <= 2)).toBe(true);
  });
  it("rejects: no eligible units, duplicate units, unknown exclusion, missing weight, bad mixed parts", () => {
    const all = U.map((u) => ({ unit: u, reason: "x", code: "custom" as const }));
    expect(() => allocateExpense({ amountMinor: 1, units, split: equal, denominator: { kind: "eligible" }, exclusions: all })).toThrow(/no eligible/);
    expect(() => allocateExpense({ amountMinor: 1, units: [units[0] as UnitSnapshot, units[0] as UnitSnapshot], split: equal, denominator: { kind: "eligible" }, exclusions: [] })).toThrow(/duplicate/);
    expect(() => allocateExpense({ amountMinor: 1, units, split: equal, denominator: { kind: "eligible" }, exclusions: [{ unit: "U9", reason: "x", code: "custom" }] })).toThrow(/unknown unit/);
    expect(() => allocateExpense({ amountMinor: 1, units, split: { kind: "single", method: { kind: "weighted", weight: "area" } }, denominator: { kind: "eligible" }, exclusions: [] })).toThrow(/no valid/);
    expect(() => allocateExpense({ amountMinor: 1, units, denominator: { kind: "eligible" }, exclusions: [], split: { kind: "mixed", components: [{ id: "a", parts: 0, method: { kind: "equal" } }] } })).toThrow(/positive/);
  });
  it("participants subset: only listed houses share a facility", () => {
    const l = allocateExpense({ amountMinor: 1000, units, split: equal, denominator: { kind: "eligible" }, exclusions: [], participants: ["U2", "U4"] });
    expect(l.map((x) => [x.unit, x.amountMinor])).toEqual([["U2", 500], ["U4", 500]]);
  });
  it("rotation of the remainder changes who gets the extra cent, deterministically", () => {
    const a = allocateExpense({ amountMinor: 6000, units, split: equal, denominator: { kind: "eligible" }, exclusions: [{ unit: "U1", reason: "m", code: "manager" }], rotationOffset: 0 });
    const b = allocateExpense({ amountMinor: 6000, units, split: equal, denominator: { kind: "eligible" }, exclusions: [{ unit: "U1", reason: "m", code: "manager" }], rotationOffset: 1 });
    expect(a[1]?.amountMinor).toBe(858);
    expect(b[2]?.amountMinor).toBe(858);
  });
  it("1 cent across 8 units conserves", () => {
    const l = allocateExpense({ amountMinor: 1, units, split: equal, denominator: { kind: "eligible" }, exclusions: [] });
    expect(l.reduce((s, x) => s + x.amountMinor, 0)).toBe(1);
  });
});

describe("mid-period manager change policy", () => {
  const terms: ManagerTerm[] = [
    { id: "T1", holder: "A", excludedUnits: ["U1"], startsInclusive: "2027-01-01", endsExclusive: "2027-01-17" },
    { id: "T2", holder: "B", excludedUnits: ["U3"], startsInclusive: "2027-01-17", endsExclusive: "2028-01-01" },
  ];
  const base = { amountMinor: 3100, units, terms, start: "2027-01-01", endExclusive: "2027-02-01", rotationOffset: 0 };
  it("default policy rejects (fail closed)", () => {
    expect(() => allocateForPeriod({ ...base, rule: rule() })).toThrow(/mid-period/);
  });
  it("periodStart uses the manager in office on day 1", () => {
    const r = allocateForPeriod({ ...base, rule: rule({ midPeriod: "periodStart" }) });
    expect(r.lines[0]?.amountMinor).toBe(0);
    expect(r.lines[2]?.amountMinor).toBeGreaterThan(0);
  });
  it("calendarDays splits 16/15 days; both managers' units pay only for the days they are not in office; sum conserved", () => {
    const r = allocateForPeriod({ ...base, rule: rule({ midPeriod: "calendarDays" }) });
    expect(r.segments).toHaveLength(2);
    expect(r.lines.reduce((s, l) => s + l.amountMinor, 0)).toBe(3100);
    expect(r.lines[0]?.amountMinor).toBeGreaterThan(0); // U1 pays for the second part
    expect(r.lines[2]?.amountMinor).toBeGreaterThan(0); // U3 pays for the first part
    expect(r.lines[0]?.exempt).toBeUndefined();
  });
});
