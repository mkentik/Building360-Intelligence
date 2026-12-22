/**
 * Reserve funds, future works and projects (M08/M09/M10). Money moves only through the Book's
 * append-only ledger (fund:{id} accounts). Plans and forecasts are arithmetic in integer cents.
 */
import { runAsSystem, type Book } from "./book";
import { DomainError } from "./errors";
import { Module, clone, req, text } from "./module";
import { allocate, fundingSchedule } from "./money";
import { assertMonth, monthFromIndex, monthIndex, monthsBetween, type Month } from "./dates";
import type { Labels } from "./types";

export type FundPurpose = "general" | "emergency" | "project";
export interface Fund {
  id: string; labels: Labels; purpose: FundPurpose; targetMinor: number; deadline: Month; startMonth: Month;
  contingencyBp: number; inflationBpPerYear: number; weighting: { kind: "equal" } | { kind: "weighted"; weight: string };
  participants?: string[]; exemptions: { unit: string; reason: string }[]; autoStopAtTarget: boolean;
  status: "active" | "reached" | "closed"; issuedMonths: Month[]; evidence: string;
}
export interface TransferRequest { id: string; from: string; to: string; amountMinor: number; reason: string; requestedBy: string; approvals: string[]; required: number; status: "pending" | "executed" | "rejected"; journalId?: string }
export interface Milestone { id: string; name: string; amountMinor: number; due: string; status: "planned" | "paid"; evidence?: string; paidAt?: string }
export interface Project { id: string; name: string; fundId: string; budgetMinor: number; contractor: string; milestones: Milestone[]; status: "planned" | "in_progress" | "completed" }
export interface CapexItem { id: string; name: string; year: number; estimateMinor: number; fundId?: string }
interface FundState { funds: Fund[]; transfers: TransferRequest[]; projects: Project[]; capex: CapexItem[]; approvalsRequired: number }

/** a * (10000 + bp) / 10000, rounded up (prudent), integer only. */
const upBp = (a: number, bp: number) => Number((BigInt(a) * BigInt(10000 + bp) + 9999n) / 10000n);

export class Funds extends Module<FundState> {
  constructor(book: Book) {
    super(book, "funds", () => ({ funds: [], transfers: [], projects: [], capex: [], approvalsRequired: 1 }));
  }
  list(userId: string) {
    this.need(userId, "fund:read");
    return this.st.funds.map((f) => ({ ...clone(f), balanceMinor: this.book.fundBalance(f.id) }));
  }
  create(userId: string, input: Omit<Fund, "id" | "status" | "issuedMonths">): Fund {
    this.need(userId, "fund:manage");
    assertMonth(input.deadline, "deadline"); assertMonth(input.startMonth, "start");
    req(monthsBetween(input.startMonth, input.deadline) >= 0, "INVALID_RANGE", "deadline must not be before the start");
    req(Number.isSafeInteger(input.targetMinor) && input.targetMinor > 0, "INVALID_TARGET", "target must be positive cents");
    for (const bp of [input.contingencyBp, input.inflationBpPerYear]) req(Number.isSafeInteger(bp) && bp >= 0 && bp <= 5000, "INVALID_RATE", "rates are 0-5000 basis points");
    text(input.labels.el, "Greek name"); text(input.labels.en, "English name"); text(input.evidence, "decision reference");
    const units = this.book.unitCodes();
    req(!input.participants || input.participants.every((u) => units.includes(u)), "INVALID_PARTICIPANTS", "unknown unit");
    req(input.exemptions.every((e) => units.includes(e.unit) && e.reason.trim()), "INVALID_EXEMPTION", "exemptions need a unit and a reason");
    if (input.weighting.kind === "weighted") { const w = this.book.unitWeights(); const key = input.weighting.weight; req(units.every((u) => Number.isSafeInteger(w[u]?.[key])), "MISSING_WEIGHT", "every unit needs this weight"); }
    const f: Fund = { ...clone(input), id: this.id("FUND"), status: "active", issuedMonths: [] };
    this.st.funds.push(f);
    this.done(userId, "fund.create", f.id, { targetMinor: f.targetMinor });
    return clone(f);
  }
  private fund(id: string): Fund {
    const f = this.st.funds.find((x) => x.id === id);
    if (!f) throw new DomainError("NOT_FOUND", "fund not found");
    return f;
  }
  /** Target adjusted for contingency and compound annual inflation until the deadline. */
  adjustedTarget(f: Pick<Fund, "targetMinor" | "contingencyBp" | "inflationBpPerYear" | "startMonth" | "deadline">, inflationBp = f.inflationBpPerYear): number {
    let t = upBp(f.targetMinor, f.contingencyBp);
    const months = monthsBetween(f.startMonth, f.deadline);
    for (let y = 0; y < (months - (months % 12)) / 12; y++) t = upBp(t, inflationBp);
    return t;
  }
  /** Contribution due for a month: remaining / months left, true-up in the last month (approved [33,33,34] rule). */
  monthlyContribution(fundId: string, month: Month): number {
    const f = this.fund(fundId);
    if (f.status !== "active") return 0;
    const left = monthsBetween(month, f.deadline) + 1;
    if (left <= 0 || monthsBetween(f.startMonth, month) < 0) return 0;
    const saved = this.book.fundBalance(f.id);
    return fundingSchedule(this.adjustedTarget(f), Math.min(saved, this.adjustedTarget(f)), left)[0] ?? 0;
  }
  /** Per-unit split of a month's contribution. Exempt units get an exemption record, never a zero charge. */
  preview(fundId: string, month: Month) {
    const f = this.fund(fundId);
    const amount = this.monthlyContribution(fundId, month);
    const exempt = new Set(f.exemptions.map((e) => e.unit));
    const active = new Set(this.book.activeUnitCodes());
    const units = (f.participants ?? this.book.unitCodes()).filter((u) => !exempt.has(u) && active.has(u));
    const w = this.book.unitWeights();
    const weights = Object.fromEntries(units.map((u) => [u, f.weighting.kind === "equal" ? 1 : (w[u]?.[f.weighting.weight] ?? 0)]));
    const lines = amount > 0 ? allocate(amount, weights, units) : {};
    return { amountMinor: amount, lines, exemptions: clone(f.exemptions) };
  }
  issue(userId: string, fundId: string, month: Month, dueDate: string, key: string) {
    this.need(userId, "fund:manage", fundId);
    const f = this.fund(fundId);
    req(!f.issuedMonths.includes(month), "ALREADY_ISSUED", "contributions for this month were already issued");
    const pv = this.preview(fundId, month);
    if (pv.amountMinor === 0) {
      if (f.autoStopAtTarget && this.book.fundBalance(f.id) >= this.adjustedTarget(f)) { f.status = "reached"; this.done(userId, "fund.target-reached", f.id); }
      return { chargeIds: [] as string[], amountMinor: 0 };
    }
    return this.book.transaction(() => {
      const ids = this.book.postFundCharges(userId, { fundId, label: f.labels, dueDate, key, lines: Object.entries(pv.lines).map(([unit, amountMinor]) => ({ unit, amountMinor })) });
      f.issuedMonths.push(month);
      for (const e of f.exemptions) this.book.audit(userId, "fund.exempt", f.id, { unit: e.unit, month });
      if (f.autoStopAtTarget && this.book.fundBalance(f.id) >= this.adjustedTarget(f)) f.status = "reached";
      this.done(userId, "fund.issue", f.id, { month, amountMinor: pv.amountMinor });
      return { chargeIds: ids, amountMinor: pv.amountMinor };
    });
  }
  /** Assessed vs collected per fund, from ledger charges. */
  collections(userId: string, fundId: string) {
    this.need(userId, "fund:read", fundId);
    const ch = runAsSystem(this.book, () => this.book.allCharges("system")).filter((c) => c.kind === "fund" && c.fundId === fundId && c.status !== "reversed");
    const assessed = ch.reduce((a, c) => a + c.amountMinor, 0);
    const outstanding = ch.reduce((a, c) => a + c.outstandingMinor, 0);
    return { assessedMinor: assessed, collectedMinor: assessed - outstanding, outstandingMinor: outstanding, balanceMinor: this.book.fundBalance(fundId), targetMinor: this.adjustedTarget(this.fund(fundId)) };
  }
  /** Month-by-month projection. collectionBp = expected share collected (10000 = all). */
  forecast(userId: string, fundId: string, months: number, scenario: { inflationBpPerYear?: number; collectionBp?: number } = {}) {
    this.need(userId, "fund:read", fundId);
    const f = this.fund(fundId);
    req(Number.isSafeInteger(months) && months >= 1 && months <= 360, "INVALID_RANGE", "1-360 months");
    const target = this.adjustedTarget(f, scenario.inflationBpPerYear ?? f.inflationBpPerYear);
    const coll = scenario.collectionBp ?? 10000;
    let bal = this.book.fundBalance(fundId);
    const start = monthIndex(this.today().slice(0, 7));
    const points: { month: Month; balanceMinor: number; contributionMinor: number }[] = [];
    for (let i = 0; i < months; i++) {
      const m = monthFromIndex(start + i);
      const left = monthsBetween(m, f.deadline) + 1;
      const c = left > 0 ? (fundingSchedule(target, Math.min(bal, target), left)[0] ?? 0) : 0;
      const got = Number((BigInt(c) * BigInt(coll)) / 10000n);
      bal += got;
      points.push({ month: m, balanceMinor: bal, contributionMinor: got });
    }
    const reach = points.find((p) => p.balanceMinor >= target)?.month ?? null;
    return { targetMinor: target, points, reachesTarget: reach, shortfallAtDeadlineMinor: Math.max(0, target - (points.find((p) => p.month === f.deadline)?.balanceMinor ?? bal)), label: "Estimate (arithmetic projection, not a guarantee)" };
  }
  /** Interfund transfers need approvals by people other than the requester. */
  requestTransfer(userId: string, input: { from: string; to: string; amountMinor: number; reason: string }): TransferRequest {
    this.need(userId, "fund:manage", input.from);
    this.fund(input.from); this.fund(input.to);
    req(Number.isSafeInteger(input.amountMinor) && input.amountMinor > 0, "INVALID_AMOUNT", "positive cents");
    const t: TransferRequest = { ...clone(input), reason: text(input.reason, "reason"), id: this.id("FTR"), requestedBy: userId, approvals: [], required: this.st.approvalsRequired, status: "pending" };
    this.st.transfers.push(t);
    this.done(userId, "fund.transfer.request", t.id, { amountMinor: t.amountMinor });
    return clone(t);
  }
  approveTransfer(userId: string, id: string) {
    this.need(userId, "fund:approve", id);
    const t = this.st.transfers.find((x) => x.id === id);
    if (!t) throw new DomainError("NOT_FOUND", "transfer not found");
    req(t.status === "pending", "NOT_PENDING", "this transfer is not pending");
    req(t.requestedBy !== userId, "SELF_APPROVAL", "the requester cannot approve their own transfer");
    req(!t.approvals.includes(userId), "ALREADY_APPROVED", "already approved");
    return this.book.transaction(() => {
      t.approvals.push(userId);
      if (t.approvals.length >= t.required) {
        t.journalId = runAsSystem(this.book, () => this.book.postFundTransfer(userId, { from: t.from, to: t.to, amountMinor: t.amountMinor, reason: t.reason, key: `ftr:${t.id}` }));
        t.status = "executed";
      }
      this.done(userId, "fund.transfer.approve", t.id);
      return clone(t);
    });
  }
  rejectTransfer(userId: string, id: string, reason: string) {
    this.need(userId, "fund:approve", id);
    const t = this.st.transfers.find((x) => x.id === id);
    if (!t || t.status !== "pending") throw new DomainError("NOT_PENDING", "transfer not pending");
    const why = text(reason, "reason");
    t.status = "rejected";
    this.done(userId, "fund.transfer.reject", id, { reason: why });
  }
  transfers(userId: string) { this.need(userId, "fund:read"); return clone(this.st.transfers); }

  createProject(userId: string, input: { name: string; fundId: string; budgetMinor: number; contractor: string; milestones: { name: string; amountMinor: number; due: string }[] }): Project {
    this.need(userId, "project:manage");
    this.fund(input.fundId);
    const total = input.milestones.reduce((a, m) => a + m.amountMinor, 0);
    req(input.milestones.length > 0 && input.milestones.every((m) => Number.isSafeInteger(m.amountMinor) && m.amountMinor > 0), "INVALID_MILESTONES", "milestones need positive amounts");
    req(total === input.budgetMinor, "BUDGET_MISMATCH", "milestones must add up to the budget");
    const p: Project = { id: this.id("PRJ"), name: text(input.name, "name", 120), fundId: input.fundId, budgetMinor: input.budgetMinor, contractor: text(input.contractor, "contractor", 120), status: "planned",
      milestones: input.milestones.map((m) => ({ id: this.id("MS"), name: text(m.name, "milestone", 120), amountMinor: m.amountMinor, due: m.due, status: "planned" as const })) };
    this.st.projects.push(p);
    this.done(userId, "project.create", p.id, { budgetMinor: p.budgetMinor });
    return clone(p);
  }
  /** Progress payment: spends from the project fund with evidence; the ledger refuses overspending. */
  payMilestone(userId: string, projectId: string, milestoneId: string, evidence: string) {
    this.need(userId, "project:manage", projectId);
    const p = this.st.projects.find((x) => x.id === projectId);
    const m = p?.milestones.find((x) => x.id === milestoneId);
    if (!p || !m) throw new DomainError("NOT_FOUND", "milestone not found");
    req(m.status === "planned", "ALREADY_PAID", "milestone already paid");
    return this.book.transaction(() => {
      runAsSystem(this.book, () => this.book.postFundSpend(userId, { fundId: p.fundId, amountMinor: m.amountMinor, purpose: `${p.name}: ${m.name}`, evidence: text(evidence, "evidence"), key: `ms:${m.id}` }));
      m.status = "paid"; m.evidence = evidence; m.paidAt = this.today();
      p.status = p.milestones.every((x) => x.status === "paid") ? "completed" : "in_progress";
      this.done(userId, "project.milestone.paid", m.id, { amountMinor: m.amountMinor });
      return clone(p);
    });
  }
  projects(userId: string) { this.need(userId, "fund:read"); return clone(this.st.projects); }
  addCapex(userId: string, input: Omit<CapexItem, "id">) {
    this.need(userId, "project:manage");
    req(Number.isSafeInteger(input.year) && input.year >= 2000 && input.year <= 2100, "INVALID_YEAR", "year");
    const c = { ...clone(input), name: text(input.name, "name", 120), id: this.id("CPX") };
    this.st.capex.push(c);
    this.done(userId, "capex.add", c.id);
    return clone(c);
  }
  capexByYear(userId: string) {
    this.need(userId, "fund:read");
    const by: Record<number, number> = {};
    for (const c of this.st.capex) by[c.year] = (by[c.year] ?? 0) + c.estimateMinor;
    return by;
  }
  /** Operating cash vs restricted reserves vs receivables (M08-08). */
  position(userId: string) {
    this.need(userId, "fund:read");
    const fundsTotal = this.st.funds.reduce((a, f) => a + this.book.fundBalance(f.id), 0);
    const allFundIds = new Set(this.st.funds.map((f) => f.id));
    const charges = runAsSystem(this.book, () => this.book.allCharges("system"));
    const fundReceivable = charges.filter((c) => c.kind === "fund" && c.fundId && allFundIds.has(c.fundId)).reduce((a, c) => a + c.outstandingMinor, 0);
    const receivables = charges.reduce((a, c) => a + c.outstandingMinor, 0);
    const cash = this.book.accountBalance("bank", "debit") + this.book.accountBalance("cash", "debit") + this.book.accountBalance("provider:clearing", "debit");
    const restricted = fundsTotal - fundReceivable;
    return { cashMinor: cash, restrictedCashMinor: restricted, operatingCashMinor: cash - restricted, receivablesMinor: receivables, fundReceivablesMinor: fundReceivable, supplierPayableMinor: this.book.accountBalance("payable:supplier", "credit"), managerOwedMinor: this.book.accountBalance("payable:manager-advance", "credit"), managerFeePayableMinor: this.book.accountBalance("payable:manager", "credit"),
      /** Cash after paying every unpaid supplier and the manager, if they were paid today. Projection only; actual cash is cashMinor. */
      projectedLiquidityMinor: cash - restricted - this.book.accountBalance("payable:supplier", "credit") - this.book.accountBalance("payable:manager-advance", "credit") };
  }
}
