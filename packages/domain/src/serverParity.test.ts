import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { allocateForPeriod, type ManagerTerm, type Split, type Denominator, type MidPeriodPolicy } from "./allocation";
import { monthEndExclusive, monthOf, monthStart, monthsBetween, type Month } from "./dates";

/**
 * Differential fixture for the SQL allocator (migration 7). The client core is the oracle.
 * `UPDATE_GOLDEN=1 pnpm vitest run serverParity` rewrites tests/golden/server-allocation.json.
 * supabase/tests/60_allocation.sql feeds every case to b360.period_lines and compares.
 */
const here = dirname(fileURLToPath(import.meta.url));
const FILE = resolve(here, "../../../tests/golden/server-allocation.json");

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Case {
  id: string;
  month: Month;
  units: { code: string; weights: Record<string, number> }[];
  terms: ManagerTerm[];
  rule: { effectiveFrom: string; split: Split; denominator: Denominator; participants?: string[]; exclusions: { unit: string; reason: string }[]; excludeManagerUnits: boolean; midPeriod: MidPeriodPolicy; rotateRemainder: boolean };
  expense: { amountMinor: number; explicitAmounts?: Record<string, number>; measured?: Record<string, Record<string, number>> };
  expected: { kind: "ok"; amounts: Record<string, number> } | { kind: "error" };
}

function build(): Case[] {
  const r = rng(360);
  const int = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1)); // eslint-disable-line no-restricted-properties
  const pick = <T,>(xs: readonly T[]): T => xs[int(0, xs.length - 1)] as T;
  const out: Case[] = [];
  const kinds = ["equal", "weighted", "weightedArea", "mixed", "fixed", "explicit", "measured", "manager60"] as const;
  for (let i = 0; i < 400; i++) {
    const kind = i < 8 ? kinds[i] as (typeof kinds)[number] : pick(kinds);
    const month: Month = `2027-${String(int(1, 12)).padStart(2, "0")}` as Month;
    const n = kind === "manager60" ? 8 : int(3, 9);
    const units = Array.from({ length: n }, (_, k) => ({ code: `U${k + 1}`, weights: { mil: kind === "manager60" ? [150, 150, 125, 125, 125, 125, 100, 100][k] as number : int(1, 400), area: int(20, 180) } }));
    const codes = units.map((u) => u.code);
    let split: Split;
    let amount = kind === "manager60" ? 6000 : int(1, 3_000_000);
    const expense: Case["expense"] = { amountMinor: amount };
    if (kind === "equal" || kind === "manager60") split = { kind: "single", method: { kind: "equal" } };
    else if (kind === "weighted") split = { kind: "single", method: { kind: "weighted", weight: "mil" } };
    else if (kind === "weightedArea") split = { kind: "single", method: { kind: "weighted", weight: "area" } };
    else if (kind === "mixed") {
      const m = int(2, 3);
      split = { kind: "mixed", components: Array.from({ length: m }, (_, k) => ({ id: `c${k}`, parts: int(1, 60), method: pick([{ kind: "equal" }, { kind: "weighted", weight: "mil" }, { kind: "weighted", weight: "area" }] as const) })) };
    } else if (kind === "fixed") split = { kind: "fixedPlusRemainder", fixedPerUnitMinor: int(0, Math.max(1, Math.floor(amount / (n * 2)))), remainder: pick([{ kind: "equal" }, { kind: "weighted", weight: "mil" }] as const) }; // eslint-disable-line no-restricted-properties
    else if (kind === "measured") {
      split = { kind: "single", method: { kind: "weighted", weight: "measured:water" } };
      expense.measured = { water: Object.fromEntries(codes.map((c) => [c, int(0, 40)])) };
    } else {
      split = { kind: "explicit" };
      const w = codes.map(() => int(0, 100));
      let left = amount;
      const ex: Record<string, number> = {};
      codes.forEach((c, k) => { const v = k === codes.length - 1 ? left : Math.min(left, Math.floor((amount * (w[k] as number)) / 300)); ex[c] = v; left -= v; }); // eslint-disable-line no-restricted-properties
      expense.explicitAmounts = ex;
    }
    const plain = kind === "explicit" || kind === "manager60";
    const participants = !plain && r() < 0.25 ? codes.filter(() => r() < 0.75) : undefined;
    const exclusions = !plain && r() < 0.25 ? [{ unit: pick(codes), reason: "custom" }] : [];
    const useTerms = kind === "manager60" || (r() < 0.45);
    const terms: ManagerTerm[] = [];
    if (useTerms) {
      const start = monthStart(month);
      const end = monthEndExclusive(month);
      const midDay = `${month}-${String(int(2, 27)).padStart(2, "0")}`;
      const shape = kind === "manager60" ? 0 : int(0, 2);
      if (shape === 0) terms.push({ id: "T1", holder: "A", excludedUnits: kind === "manager60" ? ["U1"] : r() < 0.7 ? [pick(codes)] : [], startsInclusive: "2026-01-01", endsExclusive: "2030-01-01" });
      else if (shape === 1) { terms.push({ id: "T1", holder: "A", excludedUnits: [pick(codes)], startsInclusive: "2026-01-01", endsExclusive: midDay }); terms.push({ id: "T2", holder: "B", excludedUnits: [pick(codes)], startsInclusive: midDay, endsExclusive: "2030-01-01" }); }
      else { terms.push({ id: "T1", holder: "A", excludedUnits: [pick(codes)], startsInclusive: start, endsExclusive: end }); }
    }
    const effective = `2027-${String(int(1, Number(month.slice(5)))).padStart(2, "0")}-01`;
    const rule: Case["rule"] = {
      effectiveFrom: effective, split, denominator: { kind: "eligible" }, exclusions,
      excludeManagerUnits: kind === "manager60" ? true : plain ? false : r() < 0.7,
      midPeriod: pick(["reject", "periodStart", "calendarDays"] as const), rotateRemainder: r() < 0.6,
    };
    if (participants) rule.participants = participants;
    // A fixed total denominator that does hold for the full register, used when nobody is left out.
    if (!participants && exclusions.length === 0 && terms.length === 0 && (kind === "weighted" || kind === "weightedArea") && r() < 0.5) {
      const wn = kind === "weighted" ? "mil" : "area";
      rule.denominator = { kind: "fixedTotal", total: units.reduce((s, u) => s + (u.weights as Record<string, number>)[wn]!, 0) };
    }
    if (kind === "manager60") { rule.midPeriod = "reject"; rule.rotateRemainder = false; rule.exclusions = []; }
    let expected: Case["expected"];
    try {
      const inPeriod = new Set(codes);
      const alloc = allocateForPeriod({
        amountMinor: amount, terms: terms.map((t) => ({ ...t, excludedUnits: t.excludedUnits.filter((u) => inPeriod.has(u)) })), start: monthStart(month), endExclusive: monthEndExclusive(month),
        explicitAmounts: expense.explicitAmounts,
        units: expense.measured ? units.map((u) => ({ ...u, weights: { ...u.weights, ...Object.fromEntries(Object.entries(expense.measured ?? {}).map(([k, v]) => [`measured:${k}`, v[u.code] ?? 0])) } })) : units,
        rotationOffset: rule.rotateRemainder ? monthsBetween(monthOf(rule.effectiveFrom), month) : 0,
        rule: { split, denominator: rule.denominator, participants: rule.participants, exclusions: rule.exclusions, excludeManagerUnits: rule.excludeManagerUnits, midPeriod: rule.midPeriod },
      });
      expected = { kind: "ok", amounts: Object.fromEntries(alloc.lines.filter((l) => l.amountMinor !== 0).map((l) => [l.unit, l.amountMinor])) };
    } catch {
      expected = { kind: "error" };
    }
    amount = 0;
    out.push({ id: `case-${i}-${kind}`, month, units, terms, rule, expense, expected });
  }
  return out;
}

describe("server allocation parity fixture", () => {
  const cases = build();
  it("covers every method, exemptions, manager terms, mid-period policies and refusals", () => {
    const kinds = new Set(cases.map((c) => c.rule.split.kind));
    expect([...kinds].sort()).toEqual(["explicit", "fixedPlusRemainder", "mixed", "single"]);
    expect(cases.some((c) => c.expense.measured)).toBe(true);
    expect(cases.some((c) => c.terms.length === 2)).toBe(true);
    expect(cases.filter((c) => c.expected.kind === "ok").length).toBeGreaterThan(250);
    expect(cases.filter((c) => c.expected.kind === "error").length).toBeGreaterThan(5);
    const eur60 = cases.find((c) => c.id.endsWith("manager60"));
    expect(eur60?.expected).toEqual({ kind: "ok", amounts: { U2: 858, U3: 857, U4: 857, U5: 857, U6: 857, U7: 857, U8: 857 } });
  });
  it("matches the committed fixture (run with UPDATE_GOLDEN=1 to rewrite it)", () => {
    const text = JSON.stringify(cases);
    if (process.env["UPDATE_GOLDEN"] === "1" || !existsSync(FILE)) writeFileSync(FILE, text + "\n");
    expect(readFileSync(FILE, "utf8").trim()).toBe(text);
  });
});
