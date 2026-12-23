import { DomainError } from "./errors";
import type { IsoDate } from "./dates";

/** Money is always an integer number of minor units (EUR cents) held in a safe integer. */
export function isMinor(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n);
}
export function assertMinor(n: unknown, label = "amount", min = 0): asserts n is number {
  if (!isMinor(n) || n < min) throw new DomainError("INVALID_AMOUNT", `${label} must be an integer number of cents >= ${min}`);
}
export const sum = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0);

/** floor(amount * weight / denominator) computed in BigInt (amount * weight may exceed 2^53). */
export function floorShare(amount: number, weight: number, denominator: number): number {
  return Number((BigInt(amount) * BigInt(weight)) / BigInt(denominator));
}

/**
 * Deterministic largest-remainder allocation. Port of reference/engine.py `allocate`.
 * Ties on the remainder are broken by `tieOrder` (default: sorted keys). Result sums to `amount` exactly.
 */
export function allocate(
  amount: number,
  weights: Readonly<Record<string, number>>,
  tieOrder?: readonly string[],
): Record<string, number> {
  assertMinor(amount, "amount");
  const keys = Object.keys(weights);
  if (keys.length === 0) throw new DomainError("INVALID_WEIGHTS", "no participants");
  let den = 0n;
  for (const k of keys) {
    const w = weights[k];
    if (!isMinor(w) || w < 0) throw new DomainError("INVALID_WEIGHTS", "weights must be non-negative integers");
    den += BigInt(w);
  }
  if (den <= 0n) throw new DomainError("NO_PARTICIPATING_WEIGHT", "no participating weight");
  const order = tieOrder ? [...tieOrder] : [...keys].sort();
  if (order.length !== keys.length || new Set(order).size !== order.length || !keys.every((k) => order.includes(k))) {
    throw new DomainError("INVALID_TIE_ORDER", "tie order must list every participant exactly once");
  }
  const rank = new Map(order.map((k, i) => [k, i] as const));
  const a = BigInt(amount);
  const parts = keys.map((k) => {
    const raw = a * BigInt(weights[k] ?? 0);
    return { k, q: raw / den, r: raw % den };
  });
  const out: Record<string, number> = {};
  let assigned = 0;
  for (const p of parts) {
    out[p.k] = Number(p.q);
    assigned += Number(p.q);
  }
  const left = amount - assigned;
  const ranked = [...parts].sort((x, y) => (x.r === y.r ? (rank.get(x.k) ?? 0) - (rank.get(y.k) ?? 0) : x.r > y.r ? -1 : 1));
  for (const p of ranked.slice(0, left)) out[p.k] = (out[p.k] ?? 0) + 1;
  return out;
}

export interface OpenCharge {
  id: string;
  due: IsoDate;
  remaining: number;
}

/** Oldest-first (due date, then id) unless explicit ids are given. Port of `payment_allocate`. */
export function paymentAllocate(
  amount: number,
  charges: readonly OpenCharge[],
  explicit?: readonly string[] | null,
): { applied: Record<string, number>; unapplied: number } {
  assertMinor(amount, "payment");
  for (const c of charges) assertMinor(c.remaining, "remaining");
  const index = new Map(charges.map((c) => [c.id, c] as const));
  if (index.size !== charges.length) throw new DomainError("DUPLICATE_CHARGE", "duplicate charge id");
  let order: OpenCharge[];
  if (explicit == null) {
    order = [...charges].sort((a, b) => (a.due === b.due ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.due < b.due ? -1 : 1));
  } else {
    if (new Set(explicit).size !== explicit.length || !explicit.every((i) => index.has(i))) {
      throw new DomainError("INVALID_SELECTED_CHARGES", "invalid selected charges");
    }
    order = explicit.map((i) => index.get(i) as OpenCharge);
  }
  const applied: Record<string, number> = {};
  let unapplied = amount;
  for (const c of order) {
    const pay = Math.min(unapplied, c.remaining);
    applied[c.id] = pay;
    unapplied -= pay;
  }
  return { applied, unapplied };
}

/** Equal installments; the FINAL installment carries the remainder (owner decision 2026-12-20). */
export function fundingSchedule(goal: number, saved: number, months: number): number[] {
  assertMinor(goal, "goal");
  assertMinor(saved, "saved");
  assertMinor(months, "months", 1);
  const remaining = Math.max(0, goal - saved);
  const extra = remaining % months;
  const base = (remaining - extra) / months;
  const schedule = Array.from({ length: months }, () => base);
  schedule[months - 1] = base + extra;
  return schedule;
}

export interface JournalLineLike {
  account: string;
  debit: number;
  credit: number;
}
/** One journal, one currency: every line is a pure debit or a pure credit, totals equal. */
export function journalBalanced(lines: readonly JournalLineLike[]): boolean {
  if (lines.length < 2) return false;
  let d = 0;
  let c = 0;
  for (const l of lines) {
    if (!l.account || !isMinor(l.debit) || !isMinor(l.credit)) return false;
    if (!((l.debit > 0 && l.credit === 0) || (l.credit > 0 && l.debit === 0))) return false;
    d += l.debit;
    c += l.credit;
  }
  return d === c;
}

export function nextCandidate(sequence: readonly string[], current: string, approvedSkips: readonly string[]): string | null {
  if (new Set(sequence).size !== sequence.length || !sequence.includes(current) || !approvedSkips.every((s) => sequence.includes(s))) {
    throw new DomainError("INVALID_SEQUENCE", "invalid sequence");
  }
  const i = sequence.indexOf(current);
  for (const k of [...sequence.slice(i + 1), ...sequence.slice(0, i)]) if (!approvedSkips.includes(k)) return k;
  return null;
}
