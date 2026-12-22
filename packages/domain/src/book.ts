import { DomainError, PermissionDenied } from "./errors";
import {
  assertIsoDate, assertMonth, monthEndExclusive, monthOf, monthStart, monthsBetween, type IsoDate, type Month, dateIn } from "./dates";
import { assertMinor, journalBalanced, paymentAllocate, sum } from "./money";
import { allocateForPeriod, termSegments, type AllocationLine, type ManagerTerm, type Segment } from "./allocation";
import { ACTION_FEATURE, DELEGABLE, GRANTABLE_BY, ROLE_ACTIONS, type Action } from "./permissions";
import type {
  AuditEntry, BookState, Charge, ChargeStatus, Disbursement, ExemptionRecord, Expense, Journal, JournalLine, Labels, Membership, Payment, Period,
  Receipt, RecurringExpense, Reversal, RuleVersion, Service, Statement, StatementLine, Unit,
} from "./types";

export type Clock = () => string;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

function deepFreeze<T>(o: T): T {
  if (o !== null && typeof o === "object" && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o as object)) deepFreeze(v);
  }
  return o;
}
/** Freezes every stored financial record (append-only history) but keeps the lists appendable. */
function freezeRecords(s: BookState) {
  for (const k of ["charges", "payments", "receipts", "reversals", "journals", "audit"] as const) for (const r of s[k] as unknown[]) deepFreeze(r);
}
export function canonical(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  const entries = Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1));
  return `{${entries.map(([k, x]) => `${JSON.stringify(k)}:${canonical(x)}`).join(",")}}`;
}
/** FNV-1a 64-bit. Detects a stale preview; not a security hash. */
export function fingerprint(s: string): string {
  let h = 0xcbf29ce484222325n;
  for (const b of new TextEncoder().encode(s)) h = ((h ^ BigInt(b)) * 0x100000001b3n) & 0xffffffffffffffffn;
  return h.toString(16).padStart(16, "0");
}
const pad = (n: number, w: number) => String(n).padStart(w, "0");

export type RuleInput = Omit<RuleVersion, "id" | "approvedBy" | "approvedAt">;
export interface ServiceInput {
  id: string;
  labels: Labels;
  category: string;
  payer: Service["payer"];
  payableTo: Service["payableTo"];
  rule: RuleInput;
}
export interface ExpensePreview {
  expenseId: string;
  serviceId: string;
  description: string;
  amountMinor: number;
  ruleVersionId: string;
  segments: Segment[];
  lines: AllocationLine[];
}
export interface PeriodPreview {
  month: Month;
  dueDate: IsoDate;
  expenses: ExpensePreview[];
  totalsByUnit: Record<string, number>;
  exemptions: ExemptionRecord[];
  totalMinor: number;
  token: string;
}
export interface CreateBookInput {
  orgId: string;
  buildingId: string;
  name: string;
  timezone?: string;
  units: Unit[];
  /** A new property that will be built with the structure wizard starts with no units. */
  allowEmpty?: boolean;
  memberships: (Omit<Membership, "id" | "orgId" | "buildingId">)[];
}
interface JournalDraft {
  eventKey: string;
  memo: string;
  lines: JournalLine[];
  source: Journal["source"];
  reverses?: string;
}

/** Trusted-core hooks. Set in the Book static block below. Not exported from the package index. */
let enterSystem: (b: Book) => () => void;

/**
 * Runs fn with permission checks skipped, for modules that already authorized the caller.
 * Internal to this package: `index.ts` does not export it and the package `exports` map blocks deep imports.
 * The system flag is an ES private field, so no other code can set it on a Book.
 */
export function runAsSystem<T>(book: Book, fn: () => T): T {
  const leave = enterSystem(book);
  try { return fn(); } finally { leave(); }
}

export type AccessGuard = (userId: string) => boolean;
/** Dated view of the unit register, supplied by the property-structure module. Units are never deleted from the register. */
export interface UnitProvider {
  /** Units that take part in billing on this date, with the weights that apply on this date. */
  activeAt(date: IsoDate): Unit[];
  /** Weights of any registered unit (also an archived one) on this date. */
  weightsOf(code: string, date: IsoDate): Record<string, number> | undefined;
}

export class Book {
  #system = 0;
  #guard: AccessGuard | null = null;
  #entitled: ((feature: string) => boolean) | null = null;
  #units: UnitProvider | null = null;
  static {
    enterSystem = (b) => { b.#system += 1; return () => { b.#system -= 1; }; };
  }
  private s: BookState;
  private readonly clock: Clock;
  private listeners = new Set<() => void>();

  private constructor(state: BookState, clock: Clock) {
    this.s = state;
    this.clock = clock;
  }

  /* ---------------- construction / persistence ---------------- */
  static create(input: CreateBookInput, clock: Clock): Book {
    const codes = input.units.map((u) => u.code);
    if (new Set(codes).size !== codes.length || (codes.length === 0 && !input.allowEmpty)) throw new DomainError("DUPLICATE_UNIT", "units must be unique and non-empty");
    const state: BookState = {
      version: 1, orgId: input.orgId, buildingId: input.buildingId, name: input.name, timezone: input.timezone ?? "Europe/Athens", currency: "EUR",
      units: clone(input.units), memberships: [], managerTerms: [], services: [], recurring: [], expenses: [], periods: [], charges: [],
      payments: [], receipts: [], reversals: [], journals: [], audit: [], idem: {}, counters: {}, refunds: [], settlements: [], disbursements: [], ext: {},
    };
    const b = new Book(state, clock);
    for (const m of input.memberships) b.addMembershipRecord(m);
    b.log("system", "book.create", "ok", input.buildingId);
    return b;
  }
  static restore(state: BookState, clock: Clock): Book {
    const c = clone(state);
    const b = new Book({ ...c, refunds: c.refunds ?? [], settlements: c.settlements ?? [], disbursements: c.disbursements ?? [], ext: c.ext ?? {} }, clock);
    freezeRecords(b.s);
    const bad = b.integrityProblems();
    if (bad.length) throw new DomainError("INTEGRITY_FAILED", `stored history failed verification: ${bad[0]}`);
    return b;
  }
  snapshot(): BookState {
    return clone(this.s);
  }
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private txDepth = 0;
  private pendingChange = false;
  /** Listeners (for example a store that saves) run only for committed state: inside a transaction the call waits for its end. */
  private changed() {
    if (this.txDepth > 0) { this.pendingChange = true; return; }
    for (const l of this.listeners) l();
  }
  private now(): string {
    return this.clock();
  }
  private today(): IsoDate {
    return dateIn(this.now(), this.s.timezone);
  }
  private nextId(prefix: string, width = 4): string {
    const n = (this.s.counters[prefix] ?? 0) + 1;
    this.s.counters[prefix] = n;
    return `${prefix}-${pad(n, width)}`;
  }
  get orgId(): string {
    return this.s.orgId;
  }
  get buildingId(): string {
    return this.s.buildingId;
  }
  get currentDate(): IsoDate {
    return this.today();
  }

  /* ---------------- audit and access ---------------- */
  private log(userId: string, action: string, outcome: AuditEntry["outcome"], entity?: string, detail?: Record<string, string | number>) {
    const e: AuditEntry = { seq: this.s.audit.length + 1, at: this.now(), userId, action, outcome, ...(entity ? { entity } : {}), ...(detail ? { detail } : {}) };
    this.s.audit.push(deepFreeze(e));
  }
  private activeMemberships(userId: string): Membership[] {
    const t = this.today();
    return this.s.memberships.filter(
      (m) => m.userId === userId && m.orgId === this.s.orgId && m.buildingId === this.s.buildingId && m.validFrom <= t && (m.validTo === undefined || t < m.validTo),
    );
  }
  /** Server-derived: roles come from effective-dated memberships stored here, never from the caller. */
  can(userId: string, action: Action, unit?: string): boolean {
    if (this.#guard && this.#system === 0 && !this.#guard(userId)) return false;
    for (const m of this.activeMemberships(userId)) {
      const granted = ROLE_ACTIONS[m.role].includes(action) || (m.delegated?.includes(action) === true && DELEGABLE.includes(action));
      if (!granted) continue;
      // Every ":own" action is limited to the member's own unit (deny by default).
      if (action.endsWith(":own")) {
        if (unit !== undefined && m.unit === unit) return true;
        continue;
      }
      const feature = ACTION_FEATURE[action];
      if (feature && this.#system === 0 && this.#entitled && !this.#entitled(feature)) continue; // the plan does not include it
      return true;
    }
    return false;
  }
  /** Binds the book to the plan. After this call actions that belong to a plan feature are denied when the plan lacks it. Set once. */
  setEntitlementGuard(fn: (feature: string) => boolean): void {
    if (this.#entitled) throw new DomainError("GUARD_SET", "entitlement guard is already set");
    this.#entitled = fn;
  }
  /**
   * Binds the book to an authentication layer. After this call a user id is accepted only if the guard says
   * it belongs to a currently valid session. A guard can be set once and cannot be removed.
   */
  setAccessGuard(guard: AccessGuard): void {
    if (this.#guard) throw new DomainError("GUARD_SET", "access guard is already set");
    this.#guard = guard;
  }
  get guarded(): boolean { return this.#guard !== null; }
  private need(userId: string, action: Action, entity?: string, unit?: string) {
    if (this.#system > 0) return;
    if (!this.can(userId, action, unit)) {
      this.log(userId, action, "denied", entity);
      this.changed();
      throw new PermissionDenied(action);
    }
  }
  private needRead(userId: string, kind: "statement" | "receipt", unit: string) {
    if (this.#system > 0 || this.can(userId, `${kind}:read:any`) || this.can(userId, `${kind}:read:own`, unit)) return;
    this.log(userId, `${kind}:read`, "denied", unit);
    this.changed();
    throw new PermissionDenied(`${kind}:read`);
  }
  private needAny(userId: string, actions: Action[]) {
    if (this.#system > 0 || actions.some((a) => this.can(userId, a))) return;
    this.log(userId, actions[0] as string, "denied");
    this.changed();
    throw new PermissionDenied(actions[0] as string);
  }
  /* ---------------- kernel API for feature modules ---------------- */
  /** Non-sensitive building identity (no member or finance data). */
  info(): { orgId: string; buildingId: string; name: string; currency: string; timezone: string } {
    return { orgId: this.s.orgId, buildingId: this.s.buildingId, name: this.s.name, currency: this.s.currency, timezone: this.s.timezone };
  }
  todayIso(): IsoDate {
    return this.today();
  }
  /** The calendar date of a recorded moment in the time zone of the building. */
  dayOf(iso: string): IsoDate {
    return dateIn(iso, this.s.timezone);
  }
  /** Units the user is linked to through an active membership. */
  unitsOf(userId: string): string[] {
    return [...new Set(this.activeMemberships(userId).map((m) => m.unit).filter((u): u is string => !!u))];
  }
  rolesOf(userId: string): string[] {
    return [...new Set(this.activeMemberships(userId).map((m) => m.role))];
  }
  /** Throws PermissionDenied (and audits it) unless the user may do the action. */
  authorize(userId: string, action: Action, entity?: string, unit?: string): void {
    this.need(userId, action, entity, unit);
  }
  audit(userId: string, action: string, entity?: string, detail?: Record<string, string | number>): void {
    this.log(userId, action, "ok", entity, detail);
  }
  newId(prefix: string, width = 4): string {
    return this.nextId(prefix, width);
  }
  nowIso(): string {
    return this.now();
  }
  unitCodes(): string[] {
    return this.s.units.map((u) => u.code);
  }
  /** Weights of every registered unit on a date (today by default). Archived units keep their last weights. */
  unitWeights(date?: IsoDate): Record<string, Record<string, number>> {
    const d = date ?? this.today();
    return Object.fromEntries(this.s.units.map((u) => [u.code, { ...(this.#units?.weightsOf(u.code, d) ?? u.weights) }]));
  }
  /** Units that take part in billing on a date. Without a structure module, every registered unit. */
  unitsAt(date: IsoDate): Unit[] {
    return clone(this.#units ? this.#units.activeAt(date) : this.s.units);
  }
  activeUnitCodes(date?: IsoDate): string[] {
    return this.unitsAt(date ?? this.today()).map((u) => u.code);
  }
  /** The register of every unit ever created (archived units included). */
  unitRegistry(): Unit[] {
    return clone(this.s.units);
  }
  /** Latest month that can no longer take new rules or structure changes: published or closed. */
  lockedThrough(): Month | undefined {
    const m = [...this.s.periods.map((p) => p.month), ...(this.s.closedThrough ? [this.s.closedThrough] : [])].sort().pop();
    return m;
  }
  publishedPeriodCount(): number {
    return this.s.periods.length;
  }
  /** Changes who takes part in a rule version that has not yet affected any published period. Used by structure changes after approval. */
  amendRuleVersion(userId: string, serviceId: string, ruleId: string, patch: { participants?: string[]; exclusions?: { unit: string; reason: string }[] }): void {
    this.need(userId, "rule:approve", serviceId);
    const svc = this.s.services.find((x) => x.id === serviceId);
    const rule = svc?.rules.find((r) => r.id === ruleId);
    if (!svc || !rule) throw new DomainError("NOT_FOUND", "rule version not found");
    const lk = this.lockedThrough();
    if (lk && rule.effectiveFrom < monthEndExclusive(lk)) throw new DomainError("RETROACTIVE_RULE", "this rule version already affects a published period");
    const known = (u: string) => this.s.units.some((x) => x.code === u);
    if (patch.participants && (!patch.participants.length || !patch.participants.every(known))) throw new DomainError("INVALID_PARTICIPANTS", "participants must be known units");
    if (patch.exclusions && !patch.exclusions.every((e) => known(e.unit) && e.reason.trim())) throw new DomainError("INVALID_EXCLUSION", "each exclusion needs a known unit and a reason");
    const i = this.s.services.indexOf(svc);
    this.s.services[i] = { ...svc, rules: svc.rules.map((r) => (r.id === ruleId ? { ...r, ...(patch.participants ? { participants: [...patch.participants] } : {}), ...(patch.exclusions ? { exclusions: patch.exclusions.map((e) => ({ ...e })) } : {}) } : r)) };
    this.log(userId, "rule.amend", "ok", serviceId, { rule: ruleId });
    this.changed();
  }
  /** Installed once by the property-structure module. A second call is refused. */
  setUnitProvider(p: UnitProvider): void {
    if (this.#units) throw new DomainError("ALREADY_SET", "the unit provider is already installed");
    this.#units = p;
  }
  /** Adds a new unit to the register. Existing units are never changed or removed. Called by the structure module after authorization. */
  registerUnit(userId: string, u: Unit): void {
    this.need(userId, "building:configure", u.code);
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/.test(u.code)) throw new DomainError("INVALID_UNIT_CODE", "unit code: 1-32 letters, digits, dot, dash or underscore");
    if (this.s.units.some((x) => x.code === u.code)) throw new DomainError("DUPLICATE_UNIT", "unit code already exists; codes are never reused");
    for (const v of Object.values(u.weights)) if (!Number.isSafeInteger(v) || v < 0) throw new DomainError("INVALID_WEIGHT", "weights are non-negative integers");
    this.s.units.push(clone(u));
    this.log(userId, "unit.register", "ok", u.code);
    this.changed();
  }
  /** Module state stored inside the book so snapshot, restore and backup include it. */
  ext<T>(name: string, init: () => T): T {
    if (!(name in this.s.ext)) this.s.ext[name] = init();
    return this.s.ext[name] as T;
  }
  touch(): void {
    this.changed();
  }
  /** All-or-nothing: on any error the whole state returns to what it was before. */
  transaction<T>(fn: () => T): T {
    const before = clone(this.s);
    const pendingBefore = this.pendingChange;
    this.txDepth += 1;
    let result: T;
    try {
      result = fn();
    } catch (e) {
      this.s = before;
      freezeRecords(this.s);
      this.pendingChange = pendingBefore; // a rolled-back change is never announced
      this.txDepth -= 1;
      throw e;
    }
    this.txDepth -= 1;
    if (this.txDepth === 0 && this.pendingChange) { this.pendingChange = false; this.changed(); }
    return result;
  }
  private requireOpenDate(date: IsoDate) {
    if (this.s.closedThrough && date < monthEndExclusive(this.s.closedThrough)) throw new DomainError("PERIOD_CLOSED", `postings dated on or before ${this.s.closedThrough} are closed`);
  }
  closeThrough(userId: string, month: Month, reason: string): void {
    this.need(userId, "period:close", month);
    assertMonth(month);
    if (this.s.closedThrough && month <= this.s.closedThrough) throw new DomainError("ALREADY_CLOSED", "already closed through this month");
    if (!reason.trim()) throw new DomainError("REASON_REQUIRED", "a reason is required");
    const problems = this.integrityProblems();
    if (problems.length) throw new DomainError("INTEGRITY_FAILED", problems[0] as string);
    this.s.closedThrough = month;
    this.log(userId, "period.close", "ok", month, { reason });
    this.changed();
  }
  reopenTo(userId: string, month: Month | null, reason: string): void {
    this.need(userId, "period:close", "reopen");
    if (!reason.trim()) throw new DomainError("REASON_REQUIRED", "reopening needs a reason");
    if (month === null) delete this.s.closedThrough;
    else { assertMonth(month); if (!this.s.closedThrough || month >= this.s.closedThrough) throw new DomainError("INVALID_RANGE", "reopen must move the close date back"); this.s.closedThrough = month; }
    this.log(userId, "period.reopen", "ok", month ?? "all", { reason });
    this.changed();
  }
  get closedThrough(): Month | undefined {
    return this.s.closedThrough;
  }
  /** Restricted fund contributions: one charge per unit, credited to the fund (not to operating revenue). */
  postFundCharges(userId: string, input: { fundId: string; label: Labels; dueDate: IsoDate; lines: { unit: string; amountMinor: number }[]; key: string }): string[] {
    this.need(userId, "fund:manage", input.fundId);
    return this.idem("fundcharge", input.key, input, () => {
      assertIsoDate(input.dueDate, "due date");
      this.requireOpenDate(input.dueDate);
      const billed = input.lines.filter((l) => l.amountMinor > 0);
      for (const l of billed) { this.requireUnit(l.unit); assertMinor(l.amountMinor, "contribution", 1); }
      if (!billed.length) throw new DomainError("NOTHING_TO_POST", "no positive contributions");
      const total = sum(billed.map((l) => l.amountMinor));
      const postingId = this.nextId("FC");
      const now = this.now();
      const charges: Charge[] = billed.map((l) => deepFreeze({ id: this.nextId("C"), kind: "fund" as const, fundId: input.fundId, unit: l.unit, amountMinor: l.amountMinor, dueDate: input.dueDate, label: input.label, reference: postingId, createdAt: now }));
      this.commitJournals([{ eventKey: `fund:${postingId}`, memo: `Fund contributions ${input.fundId}`, source: { type: "charge", id: postingId }, lines: [...billed.map((l) => ({ account: `ar:${l.unit}`, debit: l.amountMinor, credit: 0 })), { account: `fund:${input.fundId}`, debit: 0, credit: total }] }]);
      this.s.charges.push(...charges);
      this.log(userId, "fund.contributions", "ok", input.fundId, { totalMinor: total, charges: charges.length });
      this.changed();
      return charges.map((c) => c.id);
    });
  }
  /** Moves restricted money between funds (approval is checked by the funds module). */
  postFundTransfer(userId: string, input: { from: string; to: string; amountMinor: number; reason: string; key: string }): string {
    this.need(userId, "fund:manage", input.from);
    return this.idem("fundxfer", input.key, input, () => {
      assertMinor(input.amountMinor, "transfer", 1);
      if (input.from === input.to) throw new DomainError("INVALID_TRANSFER", "source and target must differ");
      if (this.balanceOf(`fund:${input.from}`, "credit") < input.amountMinor) throw new DomainError("INSUFFICIENT_FUND", "the source fund balance is too low");
      const [jid] = this.commitJournals([{ eventKey: `fundxfer:${input.key}`, memo: `Interfund transfer: ${input.reason}`, source: { type: "charge", id: input.key }, lines: [{ account: `fund:${input.from}`, debit: input.amountMinor, credit: 0 }, { account: `fund:${input.to}`, debit: 0, credit: input.amountMinor }] }]);
      this.log(userId, "fund.transfer", "ok", input.from, { to: input.to, amountMinor: input.amountMinor });
      this.changed();
      return jid as string;
    });
  }
  /** Restricted spending: reduces the fund and creates a supplier liability. */
  postFundSpend(userId: string, input: { fundId: string; amountMinor: number; purpose: string; evidence: string; key: string }): string {
    this.need(userId, "fund:manage", input.fundId);
    return this.idem("fundspend", input.key, input, () => {
      assertMinor(input.amountMinor, "spend", 1);
      if (!input.evidence.trim()) throw new DomainError("EVIDENCE_REQUIRED", "spending from a fund needs evidence");
      if (this.balanceOf(`fund:${input.fundId}`, "credit") < input.amountMinor) throw new DomainError("INSUFFICIENT_FUND", "the fund balance is too low");
      const [jid] = this.commitJournals([{ eventKey: `fundspend:${input.key}`, memo: `Fund spend: ${input.purpose}`, source: { type: "charge", id: input.key }, lines: [{ account: `fund:${input.fundId}`, debit: input.amountMinor, credit: 0 }, { account: "payable:supplier", debit: 0, credit: input.amountMinor }] }]);
      this.log(userId, "fund.spend", "ok", input.fundId, { amountMinor: input.amountMinor });
      this.changed();
      return jid as string;
    });
  }
  fundBalance(fundId: string): number {
    return this.balanceOf(`fund:${fundId}`, "credit");
  }
  accountBalance(account: string, normal: "debit" | "credit"): number {
    return this.balanceOf(account, normal);
  }
  /** Pays back unused credit to a unit. */
  refundCredit(userId: string, input: { unit: string; amountMinor: number; method: "bank" | "cash"; reason: string; key: string }): string {
    this.need(userId, "refund:issue", input.unit);
    return this.idem("refund", input.key, input, () => {
      this.requireUnit(input.unit);
      assertMinor(input.amountMinor, "refund", 1);
      if (!input.reason.trim()) throw new DomainError("REASON_REQUIRED", "a reason is required");
      if (this.balanceOf(`credit:${input.unit}`, "credit") < input.amountMinor) throw new DomainError("INSUFFICIENT_CREDIT", "refund exceeds the unit's credit");
      const id = this.nextId("RF");
      const [jid] = this.commitJournals([{ eventKey: `refund:${id}`, memo: `Refund ${input.reason}`, source: { type: "payment", id }, lines: [{ account: `credit:${input.unit}`, debit: input.amountMinor, credit: 0 }, { account: input.method, debit: 0, credit: input.amountMinor }] }]);
      this.s.refunds.push(deepFreeze({ id, unit: input.unit, amountMinor: input.amountMinor, method: input.method, date: this.today(), reason: input.reason, by: userId, journalId: jid as string }));
      this.log(userId, "refund.issue", "ok", id, { amountMinor: input.amountMinor });
      this.changed();
      return id;
    });
  }
  /** One invoice, several services (M07-04). All parts are checked first; either every part is drafted or none. The parts must add up to the invoice total. */
  draftSplitExpense(userId: string, input: { month: Month; totalMinor: number; date: IsoDate; description: string; evidence: string; supplier?: string; invoiceRef?: string; parts: { serviceId: string; amountMinor: number; description?: string }[] }): Expense[] {
    this.need(userId, "expense:draft");
    assertMinor(input.totalMinor, "invoice total", 1);
    if (input.parts.length < 2) throw new DomainError("SPLIT_NEEDS_PARTS", "a split invoice needs at least two parts");
    for (const p of input.parts) assertMinor(p.amountMinor, "part amount", 1);
    if (sum(input.parts.map((p) => p.amountMinor)) !== input.totalMinor) throw new DomainError("SPLIT_SUM_MISMATCH", "the parts must add up to the invoice total");
    for (const p of input.parts) {
      const svc = this.s.services.find((x) => x.id === p.serviceId);
      if (!svc) throw new DomainError("NOT_FOUND", "service not found");
      if (!svc.enabled) throw new DomainError("SERVICE_DISABLED", "this service is disabled; no new charges without an approved rule");
    }
    if (this.s.closedThrough && input.month <= this.s.closedThrough) throw new DomainError("PERIOD_CLOSED", "this month is closed");
    const group = this.nextId("IG");
    const before = this.s.expenses.length;
    const snapshotCounter = this.s.counters["E"] ?? 0;
    try {
      return input.parts.map((p) => this.draftExpense(userId, { serviceId: p.serviceId, month: input.month, amountMinor: p.amountMinor, description: p.description ?? input.description, evidence: input.evidence, date: input.date, ...(input.supplier ? { supplier: input.supplier } : {}), ...(input.invoiceRef ? { invoiceRef: input.invoiceRef } : {}), invoiceGroup: group }));
    } catch (e) {
      this.s.expenses.length = before; this.s.counters["E"] = snapshotCounter; // undo: no half-drafted invoice
      throw e;
    }
  }
  /** Expenses at or above this amount need a second person's approval before the period can be published. null turns the rule off. */
  setApprovalThreshold(userId: string, amountMinor: number | null, evidence: string): void {
    this.need(userId, "rule:approve");
    if (amountMinor !== null) assertMinor(amountMinor, "approval threshold", 1);
    if (!evidence.trim()) throw new DomainError("EVIDENCE_REQUIRED", "a decision reference is required");
    this.ext<{ minor: number | null; evidence: string }>("approvals", () => ({ minor: null, evidence: "" })).minor = amountMinor;
    this.ext<{ minor: number | null; evidence: string }>("approvals", () => ({ minor: null, evidence: "" })).evidence = evidence;
    this.log(userId, "approval.threshold", "ok", undefined, { amountMinor: amountMinor ?? 0 });
    this.changed();
  }
  approvalThreshold(): number | null { return this.ext<{ minor: number | null }>("approvals", () => ({ minor: null })).minor; }
  /** Expenses still waiting for approval, for the selected month. */
  pendingApprovals(userId: string, month: Month): Expense[] {
    this.need(userId, "expense:approve");
    const t = this.approvalThreshold();
    return clone(this.s.expenses.filter((e) => e.period === month && e.status === "draft" && !e.sharedRef && t !== null && e.amountMinor >= t && !e.approval));
  }
  approveExpense(userId: string, expenseId: string, note: string): Expense {
    this.need(userId, "expense:approve", expenseId);
    const e = this.s.expenses.find((x) => x.id === expenseId);
    if (!e) throw new DomainError("NOT_FOUND", "expense not found");
    if (e.status !== "draft") throw new DomainError("ALREADY_PUBLISHED", "published expenses cannot be approved");
    if (e.draftedBy === userId) throw new DomainError("SEPARATION_OF_DUTIES", "the person who entered an expense cannot approve it");
    if (e.approval) throw new DomainError("ALREADY_APPROVED", "this expense is already approved");
    if (!note.trim()) throw new DomainError("REASON_REQUIRED", "an approval note is required");
    e.approval = { by: userId, at: this.now(), note };
    this.log(userId, "expense.approve", "ok", e.id, { amountMinor: e.amountMinor });
    this.changed();
    return clone(e);
  }
  private requireApprovals(month: Month): void {
    const t = this.approvalThreshold();
    if (t === null) return;
    const waiting = this.s.expenses.filter((e) => e.period === month && e.status === "draft" && !e.sharedRef && e.amountMinor >= t && !e.approval);
    if (waiting.length > 0) throw new DomainError("APPROVAL_REQUIRED", `${waiting.length} expense(s) at or above the approval threshold wait for a second person`);
  }
  /**
   * Pay a supplier. Entering an invoice never moves cash; this does. `source` "manager" means the manager paid personally:
   * the supplier debt is replaced by a debt to the manager (payable:manager-advance), not by a cash outflow.
   * Cash cannot go below zero. A bank account can only be overdrawn with an explicit confirmation.
   */
  paySupplier(userId: string, input: { amountMinor: number; source: "bank" | "cash" | "manager"; date: IsoDate; reference: string; supplier?: string; confirmOverdraft?: boolean; key: string }): string {
    this.need(userId, "supplier:pay");
    return this.idem("paysupplier", input.key, { ...input, key: undefined }, () => {
      assertMinor(input.amountMinor, "payment to supplier", 1);
      assertIsoDate(input.date, "payment date");
      if (input.date > this.today()) throw new DomainError("FUTURE_DATE", "payment date cannot be in the future");
      if (!input.reference.trim()) throw new DomainError("REFERENCE_REQUIRED", "a payment reference or evidence note is required");
      if (!["bank", "cash", "manager"].includes(input.source)) throw new DomainError("INVALID_METHOD", "unknown payment source");
      this.requireOpenDate(input.date);
      if (this.balanceOf("payable:supplier", "credit") < input.amountMinor) throw new DomainError("INSUFFICIENT_PAYABLE", "the payment is larger than the unpaid supplier invoices");
      if (input.source === "cash" && this.balanceOf("cash", "debit") < input.amountMinor) throw new DomainError("INSUFFICIENT_CASH", "there is not enough cash; cash cannot go below zero");
      if (input.source === "bank" && this.balanceOf("bank", "debit") < input.amountMinor && !input.confirmOverdraft) throw new DomainError("OVERDRAFT_NOT_CONFIRMED", "the bank balance is too low; confirm the overdraft explicitly");
      const id = this.nextId("DB");
      const credit = input.source === "manager" ? "payable:manager-advance" : input.source;
      const [jid] = this.commitJournals([{ eventKey: `disb:${id}`, memo: `Supplier payment ${input.reference}`, source: { type: "payment", id }, lines: [{ account: "payable:supplier", debit: input.amountMinor, credit: 0 }, { account: credit, debit: 0, credit: input.amountMinor }] }]);
      this.dis().push(deepFreeze({ id, kind: "supplier" as const, amountMinor: input.amountMinor, source: input.source, date: input.date, reference: input.reference, ...(input.supplier ? { supplier: input.supplier } : {}), by: userId, journalId: jid as string }));
      this.log(userId, "supplier.pay", "ok", id, { amountMinor: input.amountMinor, source: input.source });
      this.changed();
      return id;
    });
  }
  /** Repay the manager for supplier invoices the manager paid personally. Cannot exceed what is owed to the manager. */
  reimburseManager(userId: string, input: { amountMinor: number; method: "bank" | "cash"; date: IsoDate; reference: string; key: string }): string {
    this.need(userId, "supplier:pay");
    return this.idem("reimburse", input.key, { ...input, key: undefined }, () => {
      assertMinor(input.amountMinor, "reimbursement", 1);
      assertIsoDate(input.date, "payment date");
      if (input.date > this.today()) throw new DomainError("FUTURE_DATE", "payment date cannot be in the future");
      if (!input.reference.trim()) throw new DomainError("REFERENCE_REQUIRED", "a payment reference or evidence note is required");
      if (input.method !== "bank" && input.method !== "cash") throw new DomainError("INVALID_METHOD", "unknown payment method");
      this.requireOpenDate(input.date);
      if (this.balanceOf("payable:manager-advance", "credit") < input.amountMinor) throw new DomainError("INSUFFICIENT_PAYABLE", "this is more than the manager is owed");
      if (this.balanceOf(input.method, "debit") < input.amountMinor) throw new DomainError("INSUFFICIENT_CASH", "there is not enough money in this account");
      const id = this.nextId("DB");
      const [jid] = this.commitJournals([{ eventKey: `disb:${id}`, memo: `Manager reimbursement ${input.reference}`, source: { type: "payment", id }, lines: [{ account: "payable:manager-advance", debit: input.amountMinor, credit: 0 }, { account: input.method, debit: 0, credit: input.amountMinor }] }]);
      this.dis().push(deepFreeze({ id, kind: "reimbursement" as const, amountMinor: input.amountMinor, source: input.method, date: input.date, reference: input.reference, by: userId, journalId: jid as string }));
      this.log(userId, "manager.reimburse", "ok", id, { amountMinor: input.amountMinor });
      this.changed();
      return id;
    });
  }
  disbursements(userId: string): Disbursement[] { this.need(userId, "ledger:read"); return clone(this.dis()); }
  private dis(): Disbursement[] { return (this.s.disbursements ??= []); }
  /** Provider settlement moves money from the provider clearing account to the bank. */
  postSettlement(userId: string, input: { amountMinor: number; date: IsoDate; reference: string; key: string }): string {
    this.need(userId, "bank:reconcile", input.reference);
    return this.idem("settle", input.key, input, () => {
      assertMinor(input.amountMinor, "settlement", 1);
      if (this.balanceOf("provider:clearing", "debit") < input.amountMinor) throw new DomainError("SETTLEMENT_EXCEEDS_CLEARING", "settlement exceeds confirmed provider payments");
      const id = this.nextId("ST");
      const [jid] = this.commitJournals([{ eventKey: `settle:${id}`, memo: `Provider settlement ${input.reference}`, source: { type: "payment", id }, lines: [{ account: "bank", debit: input.amountMinor, credit: 0 }, { account: "provider:clearing", debit: 0, credit: input.amountMinor }] }]);
      this.s.settlements.push(deepFreeze({ id, amountMinor: input.amountMinor, date: input.date, reference: input.reference, journalId: jid as string }));
      this.log(userId, "provider.settlement", "ok", id, { amountMinor: input.amountMinor });
      this.changed();
      return id;
    });
  }
  /** Read-only lists for modules and reports. */
  allCharges(userId: string) {
    this.need(userId, "ledger:read", "charges");
    const paid = this.paidMap();
    const rev = this.reversedCharges();
    return clone(this.s.charges.map((c) => ({ ...c, status: this.statusOf(c, paid, rev), outstandingMinor: this.outstandingOf(c, paid, rev) })));
  }
  allPayments(userId: string) {
    this.need(userId, "ledger:read", "payments");
    const rev = this.reversedPayments();
    return clone(this.s.payments.map((p) => ({ ...p, reversed: rev.has(p.id) })));
  }
  private requireUnit(code: string): Unit {
    const u = this.s.units.find((x) => x.code === code);
    if (!u) throw new DomainError("UNKNOWN_UNIT", "unknown unit");
    return u;
  }
  private idem<T>(op: string, key: string, request: unknown, run: () => T): T {
    if (typeof key !== "string" || key.length === 0 || key.length > 128) throw new DomainError("IDEMPOTENCY_KEY_REQUIRED", "an idempotency key (1-128 chars) is required");
    const k = `${op}:${key}`;
    const req = canonical(request);
    const prev = this.s.idem[k];
    if (prev) {
      if (prev.request !== req) throw new DomainError("IDEMPOTENCY_CONFLICT", "this key was already used with a different request");
      return JSON.parse(prev.response) as T;
    }
    const result = run();
    this.s.idem[k] = { request: req, response: JSON.stringify(result) };
    return result;
  }

  /* ---------------- journals (append-only) ---------------- */
  private commitJournals(drafts: JournalDraft[]): string[] {
    const keys = new Set(this.s.journals.map((j) => j.eventKey));
    for (const d of drafts) {
      if (keys.has(d.eventKey)) throw new DomainError("DUPLICATE_EVENT", "this event was already posted");
      if (!journalBalanced(d.lines)) throw new DomainError("UNBALANCED_JOURNAL", "journal does not balance");
      keys.add(d.eventKey);
    }
    return drafts.map((d) => {
      const j: Journal = { id: this.nextId("J"), seq: this.s.journals.length + 1, at: this.now(), eventKey: d.eventKey, memo: d.memo, lines: d.lines, source: d.source, ...(d.reverses ? { reverses: d.reverses } : {}) };
      this.s.journals.push(deepFreeze(j));
      return j.id;
    });
  }
  private journalByKey(key: string): Journal {
    const j = this.s.journals.find((x) => x.eventKey === key);
    if (!j) throw new DomainError("NOT_FOUND", "original journal not found");
    return j;
  }
  private balanceOf(account: string, normal: "debit" | "credit"): number {
    let d = 0;
    let c = 0;
    for (const j of this.s.journals) for (const l of j.lines) if (l.account === account) { d += l.debit; c += l.credit; }
    return normal === "debit" ? d - c : c - d;
  }

  /* ---------------- derived state ---------------- */
  private reversedPayments(): Set<string> {
    return new Set(this.s.reversals.filter((r) => r.kind === "payment").map((r) => r.targetId));
  }
  private reversedCharges(): Set<string> {
    return new Set(this.s.reversals.filter((r) => r.kind === "charge").map((r) => r.targetId));
  }
  private paidMap(): Map<string, number> {
    const rev = this.reversedPayments();
    const m = new Map<string, number>();
    for (const p of this.s.payments) if (!rev.has(p.id)) for (const a of p.allocations) m.set(a.chargeId, (m.get(a.chargeId) ?? 0) + a.amountMinor);
    return m;
  }
  private outstandingOf(c: Charge, paid: Map<string, number>, rev: Set<string>): number {
    return rev.has(c.id) ? 0 : c.amountMinor - (paid.get(c.id) ?? 0);
  }
  private statusOf(c: Charge, paid: Map<string, number>, rev: Set<string>): ChargeStatus {
    if (rev.has(c.id)) return "reversed";
    const p = paid.get(c.id) ?? 0;
    return p === 0 ? "open" : p === c.amountMinor ? "paid" : "partial";
  }
  private openCharges(unit: string) {
    const paid = this.paidMap();
    const rev = this.reversedCharges();
    return this.s.charges
      .filter((c) => c.unit === unit)
      .map((c) => ({ id: c.id, due: c.dueDate, remaining: this.outstandingOf(c, paid, rev) }))
      .filter((c) => c.remaining > 0);
  }
  private unitBalance(unit: string): number {
    return sum(this.openCharges(unit).map((c) => c.remaining));
  }

  /* ---------------- configuration ---------------- */
  viewConfig(userId: string) {
    this.needAny(userId, ["service:manage", "expense:draft", "period:preview", "building:configure", "ledger:read", "statement:read:any"]);
    return clone({ name: this.s.name, timezone: this.s.timezone, units: this.s.units, services: this.s.services, managerTerms: this.s.managerTerms, recurring: this.s.recurring, memberships: this.s.memberships });
  }
  private addMembershipRecord(m: Omit<Membership, "id" | "orgId" | "buildingId">): Membership {
    const rec: Membership = { ...clone(m), id: this.nextId("M"), orgId: this.s.orgId, buildingId: this.s.buildingId };
    this.s.memberships.push(rec);
    return rec;
  }
  /**
   * Atomic manager authority transfer. Only the rotation module calls this, after it verified the
   * appointment approvals and the signed handover. Ends every active manager membership at `date`
   * and starts the new one; the date alone never grants authority.
   */
  transferManagerAuthority(newUserId: string, date: IsoDate, reference: string): Membership {
    assertIsoDate(date, "transfer date");
    if (!reference.trim()) throw new DomainError("REFERENCE_REQUIRED", "appointment reference required");
    for (const m of this.s.memberships) if (m.role === "manager" && m.validFrom <= date && (m.validTo === undefined || date < m.validTo)) {
      if (m.validFrom === date) throw new DomainError("INVALID_RANGE", "the current term started today");
      m.validTo = date;
      this.log("system", "membership.end", "ok", m.id, { reason: "manager handover" });
    }
    const rec = this.addMembershipRecord({ userId: newUserId, role: "manager", validFrom: date });
    this.log("system", "manager.authority.transfer", "ok", rec.id, { user: newUserId, reference });
    this.changed();
    return clone(rec);
  }
  managerTermsView(): ManagerTerm[] {
    return clone(this.s.managerTerms);
  }
  /** Used only by the invitation flow, after a manager-created invitation was verified. */
  grantByInvitation(newUserId: string, invitationId: string, input: { role: Membership["role"]; unit?: string }): Membership {
    if (input.role === "platform_ops" || input.role === "org_admin") throw new DomainError("ROLE_NOT_INVITABLE", "this role cannot be granted by invitation");
    if (input.unit) this.requireUnit(input.unit);
    const rec = this.addMembershipRecord({ userId: newUserId, role: input.role, validFrom: this.today(), ...(input.unit ? { unit: input.unit } : {}) });
    this.log(newUserId, "membership.grant.invitation", "ok", rec.id, { invitation: invitationId, role: input.role });
    this.changed();
    return clone(rec);
  }
  grantMembership(userId: string, input: Omit<Membership, "id" | "orgId" | "buildingId">): Membership {
    this.need(userId, "member:manage", input.userId);
    const myRoles = this.activeMemberships(userId).map((m) => m.role);
    const allowed = myRoles.some((r) => GRANTABLE_BY[r]?.includes(input.role));
    if (!allowed) { this.log(userId, "member:grant", "denied", input.userId); this.changed(); throw new PermissionDenied("member:grant"); }
    if (input.userId === userId) { this.log(userId, "member:grant-self", "denied", input.userId); this.changed(); throw new PermissionDenied("member:grant-self"); }
    assertIsoDate(input.validFrom, "validFrom");
    if (input.validTo !== undefined && input.validTo <= input.validFrom) throw new DomainError("INVALID_RANGE", "validTo must be after validFrom");
    if ((input.role === "owner" || input.role === "tenant") && (!input.unit || !this.s.units.some((u) => u.code === input.unit))) throw new DomainError("UNIT_REQUIRED", "owner and tenant memberships need a known unit");
    const bad = (input.delegated ?? []).find((a) => !DELEGABLE.includes(a));
    if (bad) throw new DomainError("NOT_DELEGABLE", "this action cannot be delegated");
    const rec = this.addMembershipRecord(input);
    this.log(userId, "member:grant", "ok", rec.id, { role: rec.role, user: rec.userId });
    this.changed();
    return clone(rec);
  }
  revokeMembership(userId: string, membershipId: string, endExclusive: IsoDate): void {
    this.need(userId, "member:manage", membershipId);
    const i = this.s.memberships.findIndex((m) => m.id === membershipId);
    const m = this.s.memberships[i];
    if (!m) throw new DomainError("NOT_FOUND", "membership not found");
    if (m.userId === userId) { this.log(userId, "member:revoke-self", "denied", membershipId); this.changed(); throw new PermissionDenied("member:revoke-self"); }
    assertIsoDate(endExclusive, "end");
    if (endExclusive <= m.validFrom) throw new DomainError("INVALID_RANGE", "end must be after start");
    this.s.memberships[i] = { ...m, validTo: endExclusive };
    this.log(userId, "member:revoke", "ok", membershipId);
    this.changed();
  }
  setManagerTerms(userId: string, terms: Omit<ManagerTerm, "id">[]): ManagerTerm[] {
    this.need(userId, "building:configure", "managerTerms");
    const sorted = [...terms].sort((a, b) => (a.startsInclusive < b.startsInclusive ? -1 : 1));
    sorted.forEach((t, i) => {
      assertIsoDate(t.startsInclusive, "term start");
      assertIsoDate(t.endsExclusive, "term end");
      if (t.endsExclusive <= t.startsInclusive) throw new DomainError("INVALID_RANGE", "term end must be after start");
      if (!t.excludedUnits.every((u) => this.s.units.some((x) => x.code === u))) throw new DomainError("INVALID_EXCLUSION", "term excludes an unknown unit");
      const prev = sorted[i - 1];
      if (prev && t.startsInclusive < prev.endsExclusive) throw new DomainError("OVERLAPPING_TERMS", "primary manager terms must not overlap");
    });
    const next: ManagerTerm[] = sorted.map((t, i) => ({ ...clone(t), id: `T-${pad(i + 1, 4)}` }));
    for (const p of this.s.periods) {
      const a = JSON.stringify(termSegments(this.s.managerTerms, monthStart(p.month), monthEndExclusive(p.month)).map(this.segSig(this.s.managerTerms)));
      const b = JSON.stringify(termSegments(next, monthStart(p.month), monthEndExclusive(p.month)).map(this.segSig(next)));
      if (a !== b) throw new DomainError("TERMS_LOCKED", "a published period depends on the existing manager terms");
    }
    this.s.managerTerms = next;
    this.log(userId, "managerTerms.set", "ok", "managerTerms", { count: next.length });
    this.changed();
    return clone(next);
  }
  private segSig(terms: readonly ManagerTerm[]) {
    return (s: Segment) => [s.from, s.to, terms.find((t) => t.id === s.termId)?.excludedUnits.join(",") ?? ""];
  }

  /* ---------------- services and dated rules ---------------- */
  private validateRule(r: RuleInput, serviceHasRules: boolean) {
    assertIsoDate(r.effectiveFrom, "effectiveFrom");
    if (!r.evidence.trim()) throw new DomainError("EVIDENCE_REQUIRED", "a source decision or evidence reference is required");
    const known = (u: string) => this.s.units.some((x) => x.code === u);
    if (r.participants && (!r.participants.length || !r.participants.every(known))) throw new DomainError("INVALID_PARTICIPANTS", "participants must be known units");
    if (!r.exclusions.every((e) => known(e.unit) && e.reason.trim())) throw new DomainError("INVALID_EXCLUSION", "each exclusion needs a known unit and a reason");
    const methods = r.split.kind === "single" ? [r.split.method] : r.split.kind === "mixed" ? r.split.components.map((c) => c.method) : r.split.kind === "fixedPlusRemainder" ? [r.split.remainder] : [];
    if (r.split.kind === "fixedPlusRemainder" && !(Number.isSafeInteger(r.split.fixedPerUnitMinor) && r.split.fixedPerUnitMinor >= 0)) throw new DomainError("INVALID_SPLIT", "fixed amount must be a non-negative integer of cents");
    if (r.split.kind === "mixed" && (!r.split.components.length || !r.split.components.every((c) => Number.isSafeInteger(c.parts) && c.parts > 0))) throw new DomainError("INVALID_SPLIT", "mixed parts must be positive integers");
    for (const m of methods) {
      // Weights named "measured:*" come with each expense (consumption, usage days), not from the unit register.
      if (m.kind === "weighted" && !m.weight.startsWith("measured:") && !this.s.units.every((u) => Number.isSafeInteger(u.weights[m.weight]) && (u.weights[m.weight] as number) >= 0)) {
        throw new DomainError("MISSING_WEIGHT", `every unit needs a non-negative integer "${m.weight}" weight`);
      }
    }
    if (r.denominator.kind === "fixedTotal" && !(Number.isSafeInteger(r.denominator.total) && r.denominator.total > 0)) throw new DomainError("INVALID_DENOMINATOR", "fixed total must be a positive integer");
    // No silent retroactive edits: a new version may not affect any published period.
    const lastPublished = this.s.periods.map((p) => p.month).sort().pop();
    if (serviceHasRules && lastPublished && r.effectiveFrom < monthEndExclusive(lastPublished)) {
      throw new DomainError("RETROACTIVE_RULE", "a new rule version must start after the last published period");
    }
  }
  defineService(userId: string, input: ServiceInput): Service {
    this.need(userId, "service:manage", input.id);
    this.need(userId, "rule:approve", input.id);
    if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(input.id)) throw new DomainError("INVALID_ID", "service id: 2-40 chars, a-z 0-9 and hyphen");
    if (this.s.services.some((s) => s.id === input.id)) throw new DomainError("DUPLICATE_SERVICE", "service id already exists");
    if (!input.labels.el.trim() || !input.labels.en.trim()) throw new DomainError("LABEL_REQUIRED", "Greek and English labels are required");
    this.validateRule(input.rule, false);
    const svc: Service = {
      id: input.id, labels: clone(input.labels), category: input.category, payer: input.payer, payableTo: input.payableTo, enabled: true,
      rules: [{ ...clone(input.rule), id: this.nextId("RV"), approvedBy: userId, approvedAt: this.now() }],
    };
    this.s.services.push(svc);
    this.log(userId, "service.define", "ok", svc.id);
    this.changed();
    return clone(svc);
  }
  addRuleVersion(userId: string, serviceId: string, rule: RuleInput): Service {
    this.need(userId, "rule:approve", serviceId);
    const i = this.s.services.findIndex((s) => s.id === serviceId);
    const svc = this.s.services[i];
    if (!svc) throw new DomainError("NOT_FOUND", "service not found");
    this.validateRule(rule, true);
    const last = svc.rules[svc.rules.length - 1];
    if (last && rule.effectiveFrom <= last.effectiveFrom) throw new DomainError("RULE_ORDER", "a new version must start after the current one");
    const next: Service = { ...svc, rules: [...svc.rules, { ...clone(rule), id: this.nextId("RV"), approvedBy: userId, approvedAt: this.now() }] };
    this.s.services[i] = next;
    this.log(userId, "rule.add", "ok", serviceId, { from: rule.effectiveFrom });
    this.changed();
    return clone(next);
  }
  setServiceEnabled(userId: string, serviceId: string, enabled: boolean): void {
    this.need(userId, "service:manage", serviceId);
    const i = this.s.services.findIndex((s) => s.id === serviceId);
    const svc = this.s.services[i];
    if (!svc) throw new DomainError("NOT_FOUND", "service not found");
    this.s.services[i] = { ...svc, enabled };
    this.log(userId, enabled ? "service.enable" : "service.disable", "ok", serviceId);
    this.changed();
  }
  private ruleAt(svc: Service, date: IsoDate): RuleVersion | undefined {
    return [...svc.rules].sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? -1 : 1)).filter((r) => r.effectiveFrom <= date).pop();
  }

  /* ---------------- expenses ---------------- */
  private requireOpenMonth(month: Month) {
    assertMonth(month);
    if (this.s.periods.some((p) => p.month === month)) throw new DomainError("PERIOD_LOCKED", "this period is already published");
  }
  addRecurring(userId: string, input: Omit<RecurringExpense, "id">): RecurringExpense {
    this.need(userId, "expense:draft", input.serviceId);
    assertMonth(input.startsMonth, "start month");
    if (input.endsMonth !== undefined) { assertMonth(input.endsMonth, "end month"); if (input.endsMonth < input.startsMonth) throw new DomainError("INVALID_RANGE", "end before start"); }
    assertMinor(input.amountMinor, "amount", 1);
    if (!this.s.services.some((s) => s.id === input.serviceId)) throw new DomainError("NOT_FOUND", "service not found");
    const rec: RecurringExpense = { ...clone(input), id: this.nextId("RE") };
    this.s.recurring.push(rec);
    this.log(userId, "recurring.add", "ok", rec.id);
    this.changed();
    return clone(rec);
  }
  generateRecurring(userId: string, month: Month): Expense[] {
    this.need(userId, "expense:draft", month);
    this.requireOpenMonth(month);
    const made: Expense[] = [];
    for (const r of this.s.recurring) {
      if (month < r.startsMonth || (r.endsMonth !== undefined && month > r.endsMonth)) continue;
      const svc = this.s.services.find((s) => s.id === r.serviceId);
      if (!svc?.enabled) continue;
      const key = `rec:${r.id}:${month}`;
      if (this.s.expenses.some((e) => e.key === key)) continue;
      const e: Expense = { id: this.nextId("E"), serviceId: r.serviceId, period: month, kind: "recurring", amountMinor: r.amountMinor, description: r.description, evidence: `recurring:${r.id}`, date: monthStart(month), recurringId: r.id, status: "draft", key, draftedBy: userId };
      this.s.expenses.push(e);
      made.push(e);
    }
    this.log(userId, "recurring.generate", "ok", month, { created: made.length });
    this.changed();
    return clone(made);
  }
  draftExpense(userId: string, input: { serviceId: string; month: Month; amountMinor: number; description: string; evidence: string; date: IsoDate; kind?: "exceptional" | "seasonal"; measured?: Record<string, Record<string, number>>; explicitAmounts?: Record<string, number>; supplier?: string; invoiceRef?: string; sharedRef?: { sharedId: string }; invoiceGroup?: string }): Expense {
    this.need(userId, "expense:draft", input.serviceId);
    if (input.sharedRef) {
      if (!/^[A-Za-z0-9:_-]{6,80}$/.test(input.sharedRef.sharedId)) throw new DomainError("INVALID_SHARED_REF", "the shared expense id is not valid");
      if (this.s.expenses.some((x) => x.sharedRef?.sharedId === input.sharedRef?.sharedId)) throw new DomainError("SHARED_ALREADY_POSTED", "this share is already in the ledger");
    }
    this.requireOpenMonth(input.month);
    assertMinor(input.amountMinor, "amount", 1);
    assertIsoDate(input.date, "expense date");
    if (!input.description.trim() || !input.evidence.trim()) throw new DomainError("EVIDENCE_REQUIRED", "description and evidence (invoice or decision reference) are required");
    const svc = this.s.services.find((s) => s.id === input.serviceId);
    if (!svc) throw new DomainError("NOT_FOUND", "service not found");
    if (!svc.enabled) throw new DomainError("SERVICE_DISABLED", "this service is disabled; no new charges without an approved rule");
    for (const vec of Object.values(input.measured ?? {})) for (const [u, v] of Object.entries(vec)) { this.requireUnit(u); if (!Number.isSafeInteger(v) || v < 0) throw new DomainError("INVALID_MEASUREMENT", "measurements must be non-negative integers"); }
    if (input.explicitAmounts) { for (const [u, v] of Object.entries(input.explicitAmounts)) { this.requireUnit(u); assertMinor(v, "unit amount"); } if (sum(Object.values(input.explicitAmounts)) !== input.amountMinor) throw new DomainError("EXPLICIT_SUM_MISMATCH", "unit amounts must add up to the expense"); }
    const e: Expense = {
      id: this.nextId("E"), serviceId: input.serviceId, period: input.month, kind: input.kind ?? "exceptional", amountMinor: input.amountMinor, description: input.description, evidence: input.evidence, date: input.date, status: "draft", key: `exc:${this.s.counters["E"] ?? 0}`,
      ...(input.measured ? { measured: clone(input.measured) } : {}), ...(input.explicitAmounts ? { explicitAmounts: { ...input.explicitAmounts } } : {}),
      ...(input.supplier ? { supplier: input.supplier } : {}), ...(input.invoiceRef ? { invoiceRef: input.invoiceRef } : {}),
      ...(input.sharedRef ? { sharedRef: { sharedId: input.sharedRef.sharedId } } : {}),
      draftedBy: userId, ...(input.invoiceGroup ? { invoiceGroup: input.invoiceGroup } : {}),
    };
    this.s.expenses.push(e);
    this.log(userId, "expense.draft", "ok", e.id, { amountMinor: e.amountMinor });
    this.changed();
    return clone(e);
  }
  deleteDraftExpense(userId: string, expenseId: string): void {
    this.need(userId, "expense:draft", expenseId);
    const i = this.s.expenses.findIndex((e) => e.id === expenseId);
    const e = this.s.expenses[i];
    if (!e) throw new DomainError("NOT_FOUND", "expense not found");
    if (e.status !== "draft") throw new DomainError("PERIOD_LOCKED", "published expenses are immutable");
    this.s.expenses.splice(i, 1);
    this.log(userId, "expense.delete-draft", "ok", expenseId);
    this.changed();
  }
  expenses(userId: string, month?: Month): Expense[] {
    this.needAny(userId, ["expense:draft", "period:preview", "ledger:read", "statement:read:any"]);
    return clone(this.s.expenses.filter((e) => month === undefined || e.period === month));
  }

  /* ---------------- period preview and publish ---------------- */
  private computePreview(month: Month, dueDate?: IsoDate): PeriodPreview {
    assertMonth(month);
    if (this.s.periods.some((p) => p.month === month)) throw new DomainError("PERIOD_LOCKED", "this period is already published");
    const drafts = this.s.expenses.filter((e) => e.period === month && e.status === "draft").sort((a, b) => (a.id < b.id ? -1 : 1));
    if (drafts.length === 0) throw new DomainError("NO_EXPENSES", "no expenses to bill in this period");
    const due = dueDate ?? `${month}-15`;
    assertIsoDate(due, "due date");
    const start = monthStart(month);
    const end = monthEndExclusive(month);
    const periodUnits = this.unitsAt(start);
    const inPeriod = new Set(periodUnits.map((u) => u.code));
    const terms = this.s.managerTerms.map((t) => ({ ...t, excludedUnits: t.excludedUnits.filter((u) => inPeriod.has(u)) }));
    const expenses: ExpensePreview[] = drafts.map((e) => {
      const svc = this.s.services.find((s) => s.id === e.serviceId);
      if (!svc) throw new DomainError("NOT_FOUND", "service not found");
      if (!svc.enabled) throw new DomainError("SERVICE_DISABLED", "a disabled service cannot generate new charges");
      const rule = this.ruleAt(svc, start);
      if (!rule) throw new DomainError("NO_RULE", "no approved rule is effective for this period");
      const alloc = allocateForPeriod({
        amountMinor: e.amountMinor, terms, start, endExclusive: end, explicitAmounts: e.explicitAmounts,
        units: e.measured ? periodUnits.map((u) => ({ ...u, weights: { ...u.weights, ...Object.fromEntries(Object.entries(e.measured ?? {}).map(([k, v]) => [`measured:${k}`, v[u.code] ?? 0])) } })) : periodUnits,
        rotationOffset: rule.rotateRemainder ? monthsBetween(monthOf(rule.effectiveFrom), month) : 0,
        rule: { split: rule.split, denominator: rule.denominator, participants: rule.participants?.filter((u) => inPeriod.has(u)), exclusions: rule.exclusions.filter((x) => inPeriod.has(x.unit)), excludeManagerUnits: rule.excludeManagerUnits, midPeriod: rule.midPeriod },
      });
      return { expenseId: e.id, serviceId: e.serviceId, description: e.description, amountMinor: e.amountMinor, ruleVersionId: rule.id, segments: alloc.segments, lines: alloc.lines };
    });
    const totalsByUnit: Record<string, number> = {};
    const exemptions: ExemptionRecord[] = [];
    for (const x of expenses) for (const l of x.lines) {
      totalsByUnit[l.unit] = (totalsByUnit[l.unit] ?? 0) + l.amountMinor;
      if (l.exempt) exemptions.push({ expenseId: x.expenseId, unit: l.unit, code: l.exempt.code, reason: l.exempt.reason });
    }
    const totalMinor = sum(expenses.map((x) => x.amountMinor));
    const token = fingerprint(canonical({ month, due, units: periodUnits, terms, expenses: expenses.map((x) => [x.expenseId, x.serviceId, x.amountMinor, x.ruleVersionId, x.lines]) }));
    return { month, dueDate: due, expenses, totalsByUnit, exemptions, totalMinor, token };
  }
  previewPeriod(userId: string, month: Month, dueDate?: IsoDate): PeriodPreview {
    this.need(userId, "period:preview", month);
    return clone(this.computePreview(month, dueDate));
  }
  publishPeriod(userId: string, month: Month, token: string, key: string, dueDate?: IsoDate): { month: Month; chargeIds: string[]; journalIds: string[]; token: string } {
    this.need(userId, "period:publish", month);
    return this.idem("publish", key, { month, token, dueDate }, () => {
      if (this.s.closedThrough && month <= this.s.closedThrough) throw new DomainError("PERIOD_CLOSED", "this month is closed");
      if (this.s.periods.some((p) => p.month === month)) throw new DomainError("PERIOD_ALREADY_PUBLISHED", "a period can be published only once; correct it with a reversal or adjustment");
      this.requireApprovals(month);
      const pv = this.computePreview(month, dueDate);
      if (pv.token !== token) throw new DomainError("STALE_PREVIEW", "the data changed since the preview; preview again");
      const chargeDrafts: Omit<Charge, "id">[] = [];
      const journals: JournalDraft[] = [];
      const now = this.now();
      for (const x of pv.expenses) {
        const svc = this.s.services.find((s) => s.id === x.serviceId) as Service;
        journals.push({
          eventKey: `expense:${x.expenseId}:accrual`, memo: `Accrue expense ${x.expenseId}`, source: { type: "expense", id: x.expenseId },
          lines: [{ account: `expense:${svc.id}`, debit: x.amountMinor, credit: 0 }, { account: `payable:${svc.payableTo}`, debit: 0, credit: x.amountMinor }],
        });
        const billed = x.lines.filter((l) => l.amountMinor > 0); // exempt units get no zero-value posting
        journals.push({
          eventKey: `expense:${x.expenseId}:charges`, memo: `Charge units for expense ${x.expenseId}`, source: { type: "expense", id: x.expenseId },
          lines: [...billed.map((l) => ({ account: `ar:${l.unit}`, debit: l.amountMinor, credit: 0 })), { account: "revenue:contributions", debit: 0, credit: sum(billed.map((l) => l.amountMinor)) }],
        });
        for (const l of billed) chargeDrafts.push({ kind: "expense", periodMonth: month, expenseId: x.expenseId, serviceId: svc.id, payer: svc.payer, unit: l.unit, amountMinor: l.amountMinor, dueDate: pv.dueDate, label: svc.labels, ruleVersionId: x.ruleVersionId, roundingAdjustmentMinor: l.roundingAdjustmentMinor, createdAt: now });
      }
      const journalIds = this.commitJournals(journals);
      const charges: Charge[] = chargeDrafts.map((c) => deepFreeze({ ...c, id: this.nextId("C") }));
      this.s.charges.push(...charges);
      this.s.expenses = this.s.expenses.map((e) => (e.period === month && e.status === "draft" ? deepFreeze({ ...e, status: "published" as const }) : e));
      const period: Period = { month, publishedAt: now, publishedBy: userId, previewToken: token, dueDate: pv.dueDate, expenseIds: pv.expenses.map((x) => x.expenseId), chargeIds: charges.map((c) => c.id), exemptions: pv.exemptions };
      this.s.periods.push(deepFreeze(period));
      this.log(userId, "period.publish", "ok", month, { charges: charges.length, totalMinor: pv.totalMinor });
      for (const ex of pv.exemptions) this.log(userId, "charge.exempt", "ok", ex.expenseId, { unit: ex.unit, code: ex.code, reason: ex.reason });
      this.changed();
      return { month, chargeIds: period.chargeIds, journalIds, token };
    });
  }

  /* ---------------- opening balances, adjustments, reversals ---------------- */
  importOpeningBalances(userId: string, rows: { unit: string; amountMinor: number }[], asOf: IsoDate, key: string): string[] {
    this.need(userId, "building:configure", "opening");
    return this.idem("opening", key, { rows, asOf }, () => {
      assertIsoDate(asOf, "as of");
      if (new Set(rows.map((r) => r.unit)).size !== rows.length) throw new DomainError("DUPLICATE_UNIT", "duplicate units in the import");
      for (const r of rows) { this.requireUnit(r.unit); assertMinor(r.amountMinor, "opening balance", 0); }
      const ids: string[] = [];
      for (const r of rows.filter((x) => x.amountMinor > 0)) {
        const c: Charge = deepFreeze({ id: this.nextId("C"), kind: "opening", unit: r.unit, amountMinor: r.amountMinor, dueDate: asOf, label: { el: "Αρχικό υπόλοιπο", en: "Opening balance" }, createdAt: this.now() });
        this.commitJournals([{ eventKey: `charge:${c.id}`, memo: "Opening balance", source: { type: "charge", id: c.id }, lines: [{ account: `ar:${r.unit}`, debit: r.amountMinor, credit: 0 }, { account: "equity:opening", debit: 0, credit: r.amountMinor }] }]);
        this.s.charges.push(c);
        ids.push(c.id);
      }
      this.log(userId, "opening.import", "ok", asOf, { rows: ids.length });
      this.changed();
      return ids;
    });
  }
  postAdjustment(userId: string, input: { unit: string; amountMinor: number; reason: string; referencesChargeId?: string; dueDate?: IsoDate; key: string }): string {
    this.need(userId, "charge:adjust", input.unit);
    return this.idem("adjust", input.key, { ...input, key: undefined }, () => {
      this.requireUnit(input.unit);
      assertMinor(input.amountMinor, "adjustment", 1);
      if (!input.reason.trim()) throw new DomainError("REASON_REQUIRED", "a reason is required");
      if (input.referencesChargeId && !this.s.charges.some((c) => c.id === input.referencesChargeId)) throw new DomainError("NOT_FOUND", "referenced charge not found");
      const due = input.dueDate ?? this.today();
      assertIsoDate(due, "due date");
      const c: Charge = deepFreeze({ id: this.nextId("C"), kind: "adjustment", unit: input.unit, amountMinor: input.amountMinor, dueDate: due, label: { el: "Διόρθωση", en: "Adjustment" }, reference: input.referencesChargeId ? `${input.referencesChargeId}: ${input.reason}` : input.reason, createdAt: this.now() });
      this.commitJournals([{ eventKey: `charge:${c.id}`, memo: `Adjustment: ${input.reason}`, source: { type: "charge", id: c.id }, lines: [{ account: `ar:${c.unit}`, debit: c.amountMinor, credit: 0 }, { account: "revenue:contributions", debit: 0, credit: c.amountMinor }] }]);
      this.s.charges.push(c);
      this.log(userId, "charge.adjust", "ok", c.id, { amountMinor: c.amountMinor });
      this.changed();
      return c.id;
    });
  }
  reverseCharge(userId: string, chargeId: string, reason: string, key: string): string {
    this.need(userId, "charge:reverse", chargeId);
    return this.idem("revcharge", key, { chargeId, reason }, () => {
      const c = this.s.charges.find((x) => x.id === chargeId);
      if (!c) throw new DomainError("NOT_FOUND", "charge not found");
      if (!reason.trim()) throw new DomainError("REASON_REQUIRED", "a reason is required");
      if (this.reversedCharges().has(chargeId)) throw new DomainError("ALREADY_REVERSED", "charge already reversed");
      if ((this.paidMap().get(chargeId) ?? 0) > 0) throw new DomainError("CHARGE_HAS_PAYMENTS", "reverse the payments applied to this charge first");
      const originalKey = c.kind === "expense" ? `expense:${c.expenseId}:charges` : c.kind === "fund" ? `fund:${c.reference}` : `charge:${c.id}`;
      const creditSide = c.kind === "fund" ? `fund:${c.fundId}` : c.kind === "opening" ? "equity:opening" : "revenue:contributions";
      const orig = this.journalByKey(originalKey);
      const [jid] = this.commitJournals([{ eventKey: `reverse:charge:${c.id}`, memo: `Reversal of charge ${c.id}: ${reason}`, source: { type: "reversal", id: c.id }, reverses: orig.id, lines: [{ account: creditSide, debit: c.amountMinor, credit: 0 }, { account: `ar:${c.unit}`, debit: 0, credit: c.amountMinor }] }]);
      const r: Reversal = deepFreeze({ id: this.nextId("X"), kind: "charge", targetId: c.id, reason, by: userId, at: this.now(), journalIds: [jid as string] });
      this.s.reversals.push(r);
      this.log(userId, "charge.reverse", "ok", c.id);
      this.changed();
      return r.id;
    });
  }

  /* ---------------- payments and receipts ---------------- */
  private issue(userId: string, p: Omit<Payment, "id" | "receiptId" | "recordedAt" | "recordedBy" | "allocations" | "unappliedMinor">, applied: Record<string, number>, unapplied: number, journalLines: JournalLine[]): { payment: Payment; receipt: Receipt } {
    const balanceBefore = this.unitBalance(p.unit);
    const allocations = Object.entries(applied).filter(([, v]) => v > 0).map(([chargeId, amountMinor]) => ({ chargeId, amountMinor }));
    const appliedTotal = sum(allocations.map((a) => a.amountMinor));
    const paymentId = this.nextId("P");
    const receiptId = this.nextId("R", 5);
    this.commitJournals([{ eventKey: `payment:${paymentId}`, memo: `Payment ${paymentId} ${p.reference}`, source: { type: "payment", id: paymentId }, lines: journalLines }]);
    const payment: Payment = deepFreeze({ ...p, id: paymentId, receiptId, recordedAt: this.now(), recordedBy: userId, allocations, unappliedMinor: unapplied });
    const balanceAfter = balanceBefore - appliedTotal;
    const receipt: Receipt = deepFreeze({
      id: receiptId, paymentId, unit: p.unit, date: p.date, amountMinor: p.amountMinor, method: p.method, reference: p.reference,
      allocations: allocations.map((a) => ({ chargeId: a.chargeId, amountMinor: a.amountMinor, label: (this.s.charges.find((c) => c.id === a.chargeId) as Charge).label })),
      unappliedMinor: unapplied, balanceAfterMinor: balanceAfter,
      settlement: appliedTotal === 0 ? "credit" : balanceAfter === 0 ? "full" : "partial", issuedAt: this.now(), issuedBy: userId,
    });
    this.s.payments.push(payment);
    this.s.receipts.push(receipt);
    return { payment, receipt };
  }
  recordPayment(userId: string, input: { unit: string; amountMinor: number; date: IsoDate; method: "bank" | "cash" | "provider"; reference: string; targetChargeIds?: string[]; providerTxId?: string; key: string }): { payment: Payment; receipt: Receipt } {
    this.need(userId, "payment:record", input.unit);
    return this.idem("pay", input.key, { ...input, key: undefined }, () => {
      this.requireUnit(input.unit);
      assertMinor(input.amountMinor, "payment", 1);
      assertIsoDate(input.date, "payment date");
      if (input.date > this.today()) throw new DomainError("FUTURE_DATE", "payment date cannot be in the future");
      if (!input.reference.trim()) throw new DomainError("REFERENCE_REQUIRED", "a payment reference or evidence note is required");
      if (input.method !== "bank" && input.method !== "cash" && input.method !== "provider") throw new DomainError("INVALID_METHOD", "unknown payment method");
      if (input.method === "provider" && !input.providerTxId) throw new DomainError("PROVIDER_TX_REQUIRED", "provider payments need a provider transaction id");
      this.requireOpenDate(input.date);
      const open = this.openCharges(input.unit);
      const { applied, unapplied } = paymentAllocate(input.amountMinor, open, input.targetChargeIds ?? null);
      const appliedTotal = sum(Object.values(applied));
      const lines: JournalLine[] = [{ account: input.method === "provider" ? "provider:clearing" : input.method, debit: input.amountMinor, credit: 0 }];
      if (appliedTotal > 0) lines.push({ account: `ar:${input.unit}`, debit: 0, credit: appliedTotal });
      if (unapplied > 0) lines.push({ account: `credit:${input.unit}`, debit: 0, credit: unapplied });
      const r = this.issue(userId, { unit: input.unit, amountMinor: input.amountMinor, date: input.date, method: input.method, reference: input.reference, ...(input.providerTxId ? { providerTxId: input.providerTxId } : {}) }, applied, unapplied, lines);
      this.log(userId, "payment.record", "ok", r.payment.id, { amountMinor: input.amountMinor });
      this.changed();
      return r;
    });
  }
  /** Advance credit stays unallocated until an authorized person applies it. */
  applyCredit(userId: string, unit: string, key: string): { payment: Payment; receipt: Receipt } {
    this.need(userId, "credit:apply", unit);
    return this.idem("applycredit", key, { unit }, () => {
      this.requireUnit(unit);
      const credit = this.balanceOf(`credit:${unit}`, "credit");
      const open = this.openCharges(unit);
      const amount = Math.min(credit, sum(open.map((c) => c.remaining)));
      if (amount <= 0) throw new DomainError("NOTHING_TO_APPLY", "no credit or nothing outstanding");
      const { applied } = paymentAllocate(amount, open, null);
      const r = this.issue(userId, { unit, amountMinor: amount, date: this.today(), method: "credit", reference: "credit-application" }, applied, 0, [{ account: `credit:${unit}`, debit: amount, credit: 0 }, { account: `ar:${unit}`, debit: 0, credit: amount }]);
      this.log(userId, "credit.apply", "ok", r.payment.id, { amountMinor: amount });
      this.changed();
      return r;
    });
  }
  reversePayment(userId: string, paymentId: string, reason: string, key: string): string {
    this.need(userId, "payment:reverse", paymentId);
    return this.idem("revpay", key, { paymentId, reason }, () => {
      const p = this.s.payments.find((x) => x.id === paymentId);
      if (!p) throw new DomainError("NOT_FOUND", "payment not found");
      if (!reason.trim()) throw new DomainError("REASON_REQUIRED", "a reason is required");
      if (this.reversedPayments().has(paymentId)) throw new DomainError("ALREADY_REVERSED", "payment already reversed");
      if (p.unappliedMinor > 0 && this.balanceOf(`credit:${p.unit}`, "credit") < p.unappliedMinor) throw new DomainError("CREDIT_ALREADY_USED", "the credit from this payment was already applied");
      const orig = this.journalByKey(`payment:${p.id}`);
      const [jid] = this.commitJournals([{ eventKey: `reverse:payment:${p.id}`, memo: `Reversal of payment ${p.id}: ${reason}`, source: { type: "reversal", id: p.id }, reverses: orig.id, lines: orig.lines.map((l) => ({ account: l.account, debit: l.credit, credit: l.debit })) }]);
      const r: Reversal = deepFreeze({ id: this.nextId("X"), kind: "payment", targetId: p.id, reason, by: userId, at: this.now(), journalIds: [jid as string] });
      this.s.reversals.push(r);
      this.log(userId, "payment.reverse", "ok", p.id);
      this.changed();
      return r.id;
    });
  }

  /* ---------------- read models ---------------- */
  statement(userId: string, unit: string, month: Month): Statement {
    this.needRead(userId, "statement", unit);
    this.requireUnit(unit);
    assertMonth(month);
    const paid = this.paidMap();
    const rev = this.reversedCharges();
    const period = this.s.periods.find((p) => p.month === month);
    const lines: StatementLine[] = [];
    for (const c of this.s.charges.filter((x) => x.unit === unit && x.periodMonth === month)) {
      const pd = paid.get(c.id) ?? 0;
      lines.push({ chargeId: c.id, ...(c.expenseId ? { expenseId: c.expenseId } : {}), label: c.label, amountMinor: c.amountMinor, paidMinor: pd, outstandingMinor: this.outstandingOf(c, paid, rev), status: this.statusOf(c, paid, rev), ...(c.roundingAdjustmentMinor ? { roundingAdjustmentMinor: c.roundingAdjustmentMinor } : {}) });
    }
    for (const ex of period?.exemptions.filter((e) => e.unit === unit) ?? []) {
      const e = this.s.expenses.find((x) => x.id === ex.expenseId);
      const svc = this.s.services.find((s) => s.id === e?.serviceId);
      lines.push({ expenseId: ex.expenseId, label: svc?.labels ?? { el: "", en: "" }, amountMinor: 0, paidMinor: 0, outstandingMinor: 0, status: "exempt", exempt: { code: ex.code, reason: ex.reason } });
    }
    const start = monthStart(month);
    const previous = sum(this.s.charges.filter((c) => c.unit === unit && c.dueDate < start).map((c) => this.outstandingOf(c, paid, rev)));
    const pTotal = sum(lines.map((l) => (l.status === "reversed" ? 0 : l.amountMinor)));
    const pPaid = sum(lines.map((l) => l.paidMinor));
    const pOut = sum(lines.map((l) => l.outstandingMinor));
    return clone({ unit, month, dueDate: period?.dueDate ?? `${month}-15`, lines, periodTotalMinor: pTotal, periodPaidMinor: pPaid, periodOutstandingMinor: pOut, previousBalanceMinor: previous, totalDueMinor: previous + pOut, creditMinor: this.balanceOf(`credit:${unit}`, "credit") });
  }
  unitBalanceFor(userId: string, unit: string): { outstandingMinor: number; creditMinor: number } {
    this.needRead(userId, "statement", unit);
    return { outstandingMinor: this.unitBalance(unit), creditMinor: this.balanceOf(`credit:${unit}`, "credit") };
  }
  charges(userId: string, unit: string): (Charge & { status: ChargeStatus; outstandingMinor: number })[] {
    this.needRead(userId, "statement", unit);
    const paid = this.paidMap();
    const rev = this.reversedCharges();
    return clone(this.s.charges.filter((c) => c.unit === unit).map((c) => ({ ...c, status: this.statusOf(c, paid, rev), outstandingMinor: this.outstandingOf(c, paid, rev) })));
  }
  receipts(userId: string, unit: string): (Receipt & { voided: boolean })[] {
    this.needRead(userId, "receipt", unit);
    const rev = this.reversedPayments();
    return clone(this.s.receipts.filter((r) => r.unit === unit).map((r) => ({ ...r, voided: rev.has(r.paymentId) })));
  }
  payments(userId: string, unit: string): (Payment & { reversed: boolean })[] {
    this.needRead(userId, "receipt", unit);
    const rev = this.reversedPayments();
    return clone(this.s.payments.filter((p) => p.unit === unit).map((p) => ({ ...p, reversed: rev.has(p.id) })));
  }
  periods(userId: string): Period[] {
    this.needAny(userId, ["period:preview", "ledger:read", "statement:read:any", "summary:read"]);
    return clone(this.s.periods);
  }
  /** Aggregates only: never per-unit debt (safe for committee members). */
  summary(userId: string) {
    this.need(userId, "summary:read", "summary");
    const paid = this.paidMap();
    const rev = this.reversedCharges();
    const live = this.s.charges.filter((c) => !rev.has(c.id));
    const revP = this.reversedPayments();
    return {
      unitCount: this.activeUnitCodes().length,
      publishedPeriods: this.s.periods.length,
      billedMinor: sum(live.map((c) => c.amountMinor)),
      collectedMinor: sum(this.s.payments.filter((p) => !revP.has(p.id) && p.method !== "credit").map((p) => p.amountMinor)),
      outstandingMinor: sum(this.s.charges.map((c) => this.outstandingOf(c, paid, rev))),
      creditMinor: sum(this.s.units.map((u) => this.balanceOf(`credit:${u.code}`, "credit"))),
    };
  }
  /** Per-unit outstanding for managers, treasurers and auditors. */
  unitBalances(userId: string): { unit: string; outstandingMinor: number; creditMinor: number }[] {
    this.need(userId, "statement:read:any", "balances");
    return this.s.units.map((u) => ({ unit: u.code, outstandingMinor: this.unitBalance(u.code), creditMinor: this.balanceOf(`credit:${u.code}`, "credit") }));
  }
  journals(userId: string): readonly Journal[] {
    this.need(userId, "ledger:read", "ledger");
    return this.s.journals;
  }
  auditLog(userId: string): readonly AuditEntry[] {
    this.need(userId, "audit:read", "audit");
    return this.s.audit;
  }
  trialBalance(userId: string): { accounts: { account: string; debit: number; credit: number }[]; balanced: boolean } {
    this.need(userId, "ledger:read", "ledger");
    const m = new Map<string, { debit: number; credit: number }>();
    for (const j of this.s.journals) for (const l of j.lines) { const a = m.get(l.account) ?? { debit: 0, credit: 0 }; a.debit += l.debit; a.credit += l.credit; m.set(l.account, a); }
    const accounts = [...m.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([account, v]) => ({ account, ...v }));
    return { accounts, balanced: sum(accounts.map((a) => a.debit)) === sum(accounts.map((a) => a.credit)) };
  }
  /** Independent re-derivation: ledger balances must equal what charges and payments imply. */
  reconcile(userId: string): { ok: boolean; problems: string[] } {
    this.need(userId, "ledger:read", "reconcile");
    const problems = this.integrityProblems();
    const paid = this.paidMap();
    const rev = this.reversedCharges();
    const revP = this.reversedPayments();
    for (const u of this.s.units) {
      const ar = this.balanceOf(`ar:${u.code}`, "debit");
      const derived = sum(this.s.charges.filter((c) => c.unit === u.code).map((c) => this.outstandingOf(c, paid, rev)));
      if (ar !== derived) problems.push(`AR mismatch ${u.code}: ledger ${ar} vs derived ${derived}`);
      const credit = this.balanceOf(`credit:${u.code}`, "credit");
      const live = this.s.payments.filter((p) => p.unit === u.code && !revP.has(p.id));
      const dCredit = sum(live.filter((p) => p.method !== "credit").map((p) => p.unappliedMinor)) - sum(live.filter((p) => p.method === "credit").map((p) => p.amountMinor)) - sum(this.s.refunds.filter((r) => r.unit === u.code).map((r) => r.amountMinor));
      if (credit !== dCredit) problems.push(`credit mismatch ${u.code}: ledger ${credit} vs derived ${dCredit}`);
    }
    const clearing = this.balanceOf("provider:clearing", "debit");
    const dClearing = sum(this.s.payments.filter((p) => p.method === "provider" && !revP.has(p.id)).map((p) => p.amountMinor)) - sum(this.s.settlements.map((x) => x.amountMinor));
    if (clearing !== dClearing) problems.push(`provider clearing mismatch: ledger ${clearing} vs derived ${dClearing}`);
    for (const acc of ["bank", "cash"] as const) {
      const l = this.balanceOf(acc, "debit");
      const d = sum(this.s.payments.filter((p) => p.method === acc && !revP.has(p.id)).map((p) => p.amountMinor)) - sum(this.s.refunds.filter((r) => r.method === acc).map((r) => r.amountMinor)) + (acc === "bank" ? sum(this.s.settlements.map((x) => x.amountMinor)) : 0) - sum(this.dis().filter((x) => x.source === acc).map((x) => x.amountMinor));
      if (l !== d) problems.push(`${acc} mismatch: ledger ${l} vs payments ${d}`);
    }
    return { ok: problems.length === 0, problems };
  }
  private integrityProblems(): string[] {
    const out: string[] = [];
    const keys = new Set<string>();
    this.s.journals.forEach((j, i) => {
      if (j.seq !== i + 1) out.push(`journal sequence gap at ${j.id}`);
      if (!journalBalanced(j.lines)) out.push(`journal ${j.id} unbalanced`);
      if (keys.has(j.eventKey)) out.push(`duplicate event ${j.eventKey}`);
      keys.add(j.eventKey);
    });
    this.s.audit.forEach((a, i) => { if (a.seq !== i + 1) out.push(`audit sequence gap at ${a.seq}`); });
    return out;
  }
}
