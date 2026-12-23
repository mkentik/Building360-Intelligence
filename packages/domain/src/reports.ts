/**
 * Finance reports: annual account statement of a unit, comparison of two periods, variance and liquidity alerts.
 * Read-only apart from the two alert limits. Every figure is integer cents and comes from the ledger or from published expenses.
 */
import { runAsSystem, type Book } from "./book";
import { assertMonth, monthIndex, type IsoDate, type Month } from "./dates";
import { Module, req } from "./module";
import type { Labels } from "./types";

export type MovementKind = "charge" | "payment" | "reversal" | "refund";
export interface AnnualStatement {
  unit: string; year: number; through: IsoDate;
  /** Positive: the unit owes. Negative: the unit has credit. */
  openingMinor: number; closingMinor: number; chargedMinor: number; paidMinor: number; correctedMinor: number;
  movements: { date: IsoDate; kind: MovementKind; reference: string; amountMinor: number; balanceMinor: number }[];
}
export interface MonthRange { from: Month; to: Month }
export interface AlertLimits { warnBp: number; minCashMinor: number }
export type FinanceAlert =
  | { kind: "budget-near" | "budget-over"; serviceId: string; budgetMinor: number; actualMinor: number; usedBp: number }
  | { kind: "unbudgeted"; serviceId: string; actualMinor: number }
  | { kind: "cash-low"; cashMinor: number; limitMinor: number }
  | { kind: "cash-below-payables"; cashMinor: number; payableMinor: number };

/** a / b in basis points, rounded down in size; null when there is nothing to compare with. */
const ratioBp = (a: number, b: number): number | null => (b === 0 ? null : Number((BigInt(a) * 10000n) / BigInt(b)));

export class Reports extends Module<{ limits: AlertLimits }> {
  constructor(book: Book, private readonly position: (userId: string) => { operatingCashMinor: number; supplierPayableMinor: number }, private readonly budget: (userId: string, year: number) => { serviceId: string; budgetMinor: number; actualMinor: number }[]) {
    super(book, "reports", () => ({ limits: { warnBp: 9000, minCashMinor: 0 } }));
  }
  /** One unit, one calendar year, by date of posting. A resident gets only their own unit (the same rule as for monthly statements). */
  annualStatement(userId: string, unit: string, year: number): AnnualStatement {
    const now = this.book.unitBalanceFor(userId, unit); // checks the permission first
    req(Number.isSafeInteger(year) && year >= 2000 && year <= 2100, "INVALID_YEAR", "year from 2000 to 2100");
    const journals = runAsSystem(this.book, () => this.book.journals("system"));
    let balance = 0, opening = 0;
    const movements: AnnualStatement["movements"] = [];
    const total = { chargedMinor: 0, paidMinor: 0, correctedMinor: 0 };
    let closing = 0;
    for (const j of journals) {
      const amount = j.lines.filter((l) => l.account === `ar:${unit}` || l.account === `credit:${unit}`).reduce((s, l) => s + l.debit - l.credit, 0);
      if (amount === 0) continue; // also a credit that pays a charge: it changes nothing in total
      balance += amount;
      const day = this.book.dayOf(j.at);
      const y = Number(day.slice(0, 4));
      if (y < year) opening = balance;
      if (y <= year) closing = balance;
      if (y !== year) continue;
      const kind: MovementKind = j.reverses ? "reversal" : j.eventKey.startsWith("refund:") ? "refund" : j.source.type === "payment" ? "payment" : "charge";
      if (kind === "charge") total.chargedMinor += amount; else if (kind === "payment") total.paidMinor -= amount; else total.correctedMinor += amount;
      movements.push({ date: day, kind, reference: j.source.id, amountMinor: amount, balanceMinor: balance });
    }
    // The ledger and the open charges are two independent ways to the same number. A difference must never be printed.
    req(balance === now.outstandingMinor - now.creditMinor, "STATEMENT_MISMATCH", "the ledger and the open charges differ");
    const today = this.today();
    return { unit, year, through: today < `${year}-12-31` ? today : `${year}-12-31`, openingMinor: opening, closingMinor: closing, ...total, movements };
  }
  /** Published expenses per service in two ranges of months. */
  comparePeriods(userId: string, a: MonthRange, b: MonthRange) {
    this.need(userId, "report:read");
    for (const r of [a, b]) { assertMonth(r.from); assertMonth(r.to); req(monthIndex(r.from) <= monthIndex(r.to), "INVALID_RANGE", "the first month is after the last month"); }
    const list = runAsSystem(this.book, () => this.book.expenses("system")).filter((e) => e.status === "published");
    const sum = (r: MonthRange, service?: string) => list.filter((e) => e.period >= r.from && e.period <= r.to && (!service || e.serviceId === service)).reduce((s, e) => s + e.amountMinor, 0);
    const row = (x: number, y: number) => ({ aMinor: x, bMinor: y, changeMinor: y - x, changeBp: ratioBp(y - x, x) });
    const services = [...new Set(list.map((e) => e.serviceId))].sort();
    return {
      sameLength: monthIndex(a.to) - monthIndex(a.from) === monthIndex(b.to) - monthIndex(b.from),
      rows: services.map((s) => ({ serviceId: s, ...row(sum(a, s), sum(b, s)) })).filter((r) => r.aMinor !== 0 || r.bMinor !== 0),
      total: row(sum(a), sum(b)),
    };
  }
  /** Names for the reports, without the rules behind the services. */
  serviceNames(userId: string): Record<string, Labels> {
    this.need(userId, "report:read");
    return Object.fromEntries(runAsSystem(this.book, () => this.book.viewConfig("system")).services.map((s) => [s.id, { ...s.labels }]));
  }
  limits(userId: string): AlertLimits {
    this.need(userId, "report:read");
    return { ...this.st.limits };
  }
  setLimits(userId: string, l: AlertLimits): void {
    this.need(userId, "budget:manage");
    req(Number.isSafeInteger(l.warnBp) && l.warnBp >= 1 && l.warnBp <= 10000, "INVALID_LIMIT", "the warning level is above 0 and at most 100%");
    req(Number.isSafeInteger(l.minCashMinor) && l.minCashMinor >= 0, "INVALID_LIMIT", "the lowest cash amount is in cents and not negative");
    this.st.limits = { warnBp: l.warnBp, minCashMinor: l.minCashMinor };
    this.done(userId, "report.limits", undefined, { ...this.st.limits });
  }
  /** Computed on each call. Building totals only, never the debt of a unit. */
  alerts(userId: string, year: number): FinanceAlert[] {
    this.need(userId, "report:read");
    const out: FinanceAlert[] = [];
    for (const r of this.budget(userId, year)) {
      if (r.actualMinor <= 0) continue;
      if (r.budgetMinor === 0) { out.push({ kind: "unbudgeted", serviceId: r.serviceId, actualMinor: r.actualMinor }); continue; }
      const over = r.actualMinor > r.budgetMinor;
      if (over || BigInt(r.actualMinor) * 10000n >= BigInt(r.budgetMinor) * BigInt(this.st.limits.warnBp)) out.push({ kind: over ? "budget-over" : "budget-near", serviceId: r.serviceId, budgetMinor: r.budgetMinor, actualMinor: r.actualMinor, usedBp: ratioBp(r.actualMinor, r.budgetMinor) ?? 0 });
    }
    const p = runAsSystem(this.book, () => this.position("system")); // operating cash: without the money of the reserves
    if (p.operatingCashMinor < this.st.limits.minCashMinor) out.push({ kind: "cash-low", cashMinor: p.operatingCashMinor, limitMinor: this.st.limits.minCashMinor });
    if (p.supplierPayableMinor > 0 && p.operatingCashMinor < p.supplierPayableMinor) out.push({ kind: "cash-below-payables", cashMinor: p.operatingCashMinor, payableMinor: p.supplierPayableMinor });
    return out;
  }
}
