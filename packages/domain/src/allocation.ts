import { DomainError } from "./errors";
import { daysBetween, type IsoDate } from "./dates";
import { allocate, floorShare, isMinor, sum, assertMinor } from "./money";

export interface UnitSnapshot {
  code: string;
  /** Named weight vectors, e.g. generalMil, area, residents. Integers, scaled by the caller. */
  weights: Readonly<Record<string, number>>;
}

export type Method = { kind: "equal" } | { kind: "weighted"; weight: string };
export interface MixedComponent {
  id: string;
  /** Relative share of the expense this component carries (positive integer, e.g. 50 and 50). */
  parts: number;
  method: Method;
}
export type Split =
  | { kind: "single"; method: Method }
  | { kind: "mixed"; components: readonly MixedComponent[] }
  /** Each eligible unit pays a fixed amount first; the remainder is split by the method. */
  | { kind: "fixedPlusRemainder"; fixedPerUnitMinor: number; remainder: Method }
  /** Amounts per unit come from the expense (e.g. measured invoices) and must add up exactly. */
  | { kind: "explicit" };
/** No silent renormalization: either the eligible weights are used as they are, or they must hit a fixed total. */
export type Denominator = { kind: "eligible" } | { kind: "fixedTotal"; total: number };

export interface Exclusion {
  unit: string;
  reason: string;
  code: "manager" | "custom";
}
export interface ExemptInfo {
  code: "manager" | "custom";
  reason: string;
}
export interface AllocationLine {
  unit: string;
  amountMinor: number;
  /** Cents above the exact floor share that this unit received from largest-remainder rounding. */
  roundingAdjustmentMinor: number;
  exempt?: ExemptInfo;
}

export interface AllocationInput {
  amountMinor: number;
  units: readonly UnitSnapshot[];
  split: Split;
  denominator: Denominator;
  /** undefined = every unit participates. */
  participants?: readonly string[] | undefined;
  exclusions: readonly Exclusion[];
  /** Rotates the tie order of the eligible units by this many places (stored order). */
  rotationOffset?: number;
  /** Required for split kind "explicit". */
  explicitAmounts?: Readonly<Record<string, number>> | undefined;
}

function componentsOf(split: Split): readonly MixedComponent[] {
  if (split.kind === "single") return [{ id: "main", parts: 1, method: split.method }];
  if (split.kind === "fixedPlusRemainder") return [{ id: "remainder", parts: 1, method: split.remainder }];
  if (split.kind === "explicit") return [];
  const ids = new Set(split.components.map((c) => c.id));
  if (split.components.length === 0 || ids.size !== split.components.length) {
    throw new DomainError("INVALID_SPLIT", "mixed split needs unique, non-empty components");
  }
  for (const c of split.components) {
    if (!isMinor(c.parts) || c.parts <= 0) throw new DomainError("INVALID_SPLIT", "component parts must be positive integers");
  }
  return split.components;
}

export function allocateExpense(input: AllocationInput): AllocationLine[] {
  assertMinor(input.amountMinor, "expense amount");
  const codes = input.units.map((u) => u.code);
  if (new Set(codes).size !== codes.length) throw new DomainError("DUPLICATE_UNIT", "duplicate unit codes");
  const excluded = new Map<string, ExemptInfo>();
  for (const e of input.exclusions) {
    if (!codes.includes(e.unit)) throw new DomainError("INVALID_EXCLUSION", "exclusion names an unknown unit");
    if (!excluded.has(e.unit)) excluded.set(e.unit, { code: e.code, reason: e.reason });
  }
  const participants = input.participants ?? codes;
  if (new Set(participants).size !== participants.length || !participants.every((p) => codes.includes(p))) {
    throw new DomainError("INVALID_PARTICIPANTS", "participants must be unique known units");
  }
  const eligible = codes.filter((c) => participants.includes(c) && !excluded.has(c));
  if (eligible.length === 0) throw new DomainError("NO_ELIGIBLE_UNITS", "no eligible units");
  const n = eligible.length;
  const offset = (((input.rotationOffset ?? 0) % n) + n) % n;
  const tie = [...eligible.slice(offset), ...eligible.slice(0, offset)];

  const comps = componentsOf(input.split);
  const total: Record<string, number> = Object.fromEntries(eligible.map((c) => [c, 0]));
  const adj: Record<string, number> = Object.fromEntries(eligible.map((c) => [c, 0]));
  let toSplit = input.amountMinor;
  if (input.split.kind === "fixedPlusRemainder") {
    const f = input.split.fixedPerUnitMinor;
    assertMinor(f, "fixed amount per unit");
    if (f * n > input.amountMinor) throw new DomainError("FIXED_EXCEEDS_AMOUNT", "fixed amounts exceed the expense amount");
    for (const code of eligible) total[code] = f;
    toSplit = input.amountMinor - f * n;
  }
  if (input.split.kind === "explicit") {
    const ex = input.explicitAmounts;
    if (!ex) throw new DomainError("EXPLICIT_AMOUNTS_REQUIRED", "explicit split needs per-unit amounts on the expense");
    for (const [code, a] of Object.entries(ex)) {
      if (!eligible.includes(code)) throw new DomainError("INVALID_PARTICIPANTS", `explicit amount for non-eligible unit ${code}`);
      assertMinor(a, "explicit amount");
      total[code] = a;
    }
    if (sum(Object.values(ex)) !== input.amountMinor) throw new DomainError("EXPLICIT_SUM_MISMATCH", "explicit amounts must add up to the expense amount");
  }
  const amounts =
    comps.length === 0
      ? {}
      : comps.length === 1
        ? { [(comps[0] as MixedComponent).id]: toSplit }
        : allocate(toSplit, Object.fromEntries(comps.map((c) => [c.id, c.parts])), comps.map((c) => c.id));

  for (const comp of comps) {
    const amt = amounts[comp.id] ?? 0;
    const weights: Record<string, number> = {};
    for (const code of eligible) {
      if (comp.method.kind === "equal") weights[code] = 1;
      else {
        const w = input.units.find((u) => u.code === code)?.weights[comp.method.weight];
        if (!isMinor(w) || w < 0) throw new DomainError("MISSING_WEIGHT", `unit ${code} has no valid "${comp.method.weight}" weight`);
        weights[code] = w;
      }
    }
    const den = sum(Object.values(weights));
    if (comp.method.kind === "weighted" && input.denominator.kind === "fixedTotal" && den !== input.denominator.total) {
      throw new DomainError("DENOMINATOR_MISMATCH", `eligible weights sum to ${den}, rule requires ${input.denominator.total}`);
    }
    const part = allocate(amt, weights, tie);
    for (const code of eligible) {
      const got = part[code] ?? 0;
      total[code] = (total[code] ?? 0) + got;
      adj[code] = (adj[code] ?? 0) + (got - floorShare(amt, weights[code] ?? 0, den));
    }
  }
  const lines: AllocationLine[] = [];
  for (const code of codes) {
    const ex = excluded.get(code);
    if (ex) lines.push({ unit: code, amountMinor: 0, roundingAdjustmentMinor: 0, exempt: ex });
    else if (eligible.includes(code)) lines.push({ unit: code, amountMinor: total[code] ?? 0, roundingAdjustmentMinor: adj[code] ?? 0 });
  }
  const check = sum(lines.map((l) => l.amountMinor));
  if (check !== input.amountMinor) throw new DomainError("CONSERVATION_FAILED", "allocated sum differs from expense amount");
  return lines;
}

/* ---------- manager terms and mid-period policy ---------- */

export interface ManagerTerm {
  id: string;
  holder: string;
  /** Explicit units exempt from manager compensation. Empty for an external manager. */
  excludedUnits: readonly string[];
  startsInclusive: IsoDate;
  endsExclusive: IsoDate;
}
export type MidPeriodPolicy = "reject" | "periodStart" | "calendarDays";

export interface Segment {
  from: IsoDate;
  to: IsoDate;
  termId?: string;
}

export function termSegments(terms: readonly ManagerTerm[], start: IsoDate, end: IsoDate): Segment[] {
  const points = new Set<IsoDate>([start, end]);
  for (const t of terms) {
    if (t.startsInclusive > start && t.startsInclusive < end) points.add(t.startsInclusive);
    if (t.endsExclusive > start && t.endsExclusive < end) points.add(t.endsExclusive);
  }
  const sorted = [...points].sort();
  const segs: Segment[] = [];
  for (let i = 0; i < sorted.length - 1; i++) {
    const from = sorted[i] as IsoDate;
    const to = sorted[i + 1] as IsoDate;
    const term = terms.find((t) => t.startsInclusive <= from && from < t.endsExclusive);
    segs.push(term ? { from, to, termId: term.id } : { from, to });
  }
  return segs;
}

export interface PeriodRuleView {
  split: Split;
  denominator: Denominator;
  participants?: readonly string[] | undefined;
  exclusions: readonly { unit: string; reason: string }[];
  excludeManagerUnits: boolean;
  midPeriod: MidPeriodPolicy;
}

export interface PeriodAllocationArgs {
  amountMinor: number;
  units: readonly UnitSnapshot[];
  rule: PeriodRuleView;
  terms: readonly ManagerTerm[];
  start: IsoDate;
  endExclusive: IsoDate;
  rotationOffset: number;
  explicitAmounts?: Readonly<Record<string, number>> | undefined;
}
export interface PeriodAllocation {
  lines: AllocationLine[];
  segments: Segment[];
}

function exclusionsFor(rule: PeriodRuleView, term: ManagerTerm | undefined): Exclusion[] {
  const base: Exclusion[] = rule.exclusions.map((e) => ({ unit: e.unit, reason: e.reason, code: "custom" }));
  if (rule.excludeManagerUnits && term) {
    for (const u of term.excludedUnits) base.push({ unit: u, reason: `manager term ${term.id}`, code: "manager" });
  }
  return base;
}

export function allocateForPeriod(a: PeriodAllocationArgs): PeriodAllocation {
  const segments = a.rule.excludeManagerUnits ? termSegments(a.terms, a.start, a.endExclusive) : [{ from: a.start, to: a.endExclusive }];
  const termOf = (s: Segment) => a.terms.find((t) => t.id === s.termId);
  const run = (amount: number, term: ManagerTerm | undefined) =>
    allocateExpense({
      amountMinor: amount,
      units: a.units,
      split: a.rule.split,
      denominator: a.rule.denominator,
      participants: a.rule.participants,
      exclusions: exclusionsFor(a.rule, term),
      rotationOffset: a.rotationOffset,
      explicitAmounts: a.explicitAmounts,
    });
  if (segments.length > 1 && a.rule.split.kind === "explicit") throw new DomainError("MID_PERIOD_CHANGE", "explicit amounts cannot be split across manager terms");
  if (segments.length === 1) return { lines: run(a.amountMinor, termOf(segments[0] as Segment)), segments };
  if (a.rule.midPeriod === "reject") {
    throw new DomainError("MID_PERIOD_CHANGE", "manager changes inside the period: the rule needs an approved mid-period policy");
  }
  if (a.rule.midPeriod === "periodStart") return { lines: run(a.amountMinor, termOf(segments[0] as Segment)), segments };
  // calendarDays: split the expense across segments by days, allocate each part under that segment's manager.
  const days = Object.fromEntries(segments.map((s, i) => [String(i), daysBetween(s.from, s.to)]));
  const perSegment = allocate(a.amountMinor, days, segments.map((_, i) => String(i)));
  const merged = new Map<string, AllocationLine>();
  const exemptEverywhere = new Map<string, number>();
  segments.forEach((s, i) => {
    for (const l of run(perSegment[String(i)] ?? 0, termOf(s))) {
      const cur = merged.get(l.unit) ?? { unit: l.unit, amountMinor: 0, roundingAdjustmentMinor: 0 };
      cur.amountMinor += l.amountMinor;
      cur.roundingAdjustmentMinor += l.roundingAdjustmentMinor;
      if (l.exempt) {
        exemptEverywhere.set(l.unit, (exemptEverywhere.get(l.unit) ?? 0) + 1);
        if (!cur.exempt) cur.exempt = l.exempt;
      }
      merged.set(l.unit, cur);
    }
  });
  const lines = [...merged.values()].map((l) => {
    if (l.exempt && (exemptEverywhere.get(l.unit) ?? 0) < segments.length) {
      const { exempt: _drop, ...rest } = l;
      void _drop;
      return rest;
    }
    return l;
  });
  const order = a.units.map((u) => u.code);
  lines.sort((x, y) => order.indexOf(x.unit) - order.indexOf(y.unit));
  return { lines, segments };
}
