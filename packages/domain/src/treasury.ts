/**
 * Treasury and reporting (M34-M40): budgets and scenarios, aging, financial reports, bank CSV
 * reconciliation, debt arrangements, a sandbox payment provider with signed webhooks, and reminders.
 * The provider is a simulation: no real money moves and its receipts are not fiscal documents.
 */
import { runAsSystem, type Book } from "./book";
import { DomainError } from "./errors";
import { Module, clone, req, text } from "./module";
import { fundingSchedule } from "./money";
import { hmacSha256Hex, isValidRf, rfReference, safeEqual, sha256Hex } from "./crypto";
import { addMonths, assertIsoDate, daysBetween, type IsoDate } from "./dates";

export interface Budget { year: number; lines: Record<string, number>; approvedBy: string; evidence: string }
export interface BankLine { id: string; date: IsoDate; amountMinor: number; reference: string; hash: string; status: "unmatched" | "matched" | "ignored"; paymentId?: string; suggestion?: { unit: string; reason: string } }
export interface Arrangement { id: string; unit: string; totalMinor: number; installments: { due: IsoDate; amountMinor: number }[]; status: "active" | "completed" | "defaulted" | "cancelled" | "replaced"; startedAt: IsoDate; evidence: string; paidAtStartMinor: number;
  /** How the plan ended before it was paid. The debt itself stays in the ledger. */
  ended?: { at: string; by: string; reason: string; evidence: string; remainingMinor: number; replacedBy?: string } }
export interface Intent { id: string; unit: string; amountMinor: number; rf: string; status: "created" | "succeeded" | "failed"; createdAt: string; providerTxId?: string }
interface TState { budgets: Budget[]; bank: BankLine[]; arrangements: Arrangement[]; intents: Intent[]; webhookEvents: string[]; reminders: { id: string; unit: string; at: string; text: string; channel: "in-app" }[]; optOut: string[] }

/** Strict CSV parsing for untrusted bank exports: date;amount;reference (comma or semicolon). */
export function parseBankCsv(csv: string): { date: IsoDate; amountMinor: number; reference: string }[] {
  req(csv.length <= 2_000_000, "TOO_LARGE", "file too large");
  const lines = csv.replace(/\r/g, "").split("\n").filter((l) => l.trim());
  const out: { date: IsoDate; amountMinor: number; reference: string }[] = [];
  lines.forEach((line, i) => {
    const sep = line.includes(";") ? ";" : ",";
    const [d, a, ...rest] = line.split(sep).map((x) => x.trim().replace(/^"|"$/g, ""));
    if (i === 0 && d && !/^\d/.test(d)) return; // header
    req(d && /^\d{4}-\d{2}-\d{2}$/.test(d), "CSV_DATE", `line ${i + 1}: date must be YYYY-MM-DD`);
    const m = /^(-)?(\d{1,9})(?:[.,](\d{2}))?$/.exec(a ?? "");
    req(m, "CSV_AMOUNT", `line ${i + 1}: amount like 123.45`);
    const cents = Number(m![2]) * 100 + Number(m![3] ?? 0);
    out.push({ date: d as string, amountMinor: m![1] ? -cents : cents, reference: (rest.join(sep) || "").slice(0, 140) });
  });
  return out;
}

export class Treasury extends Module<TState> {
  constructor(book: Book, private readonly webhookSecret = "sandbox-secret-not-for-production") {
    super(book, "treasury", () => ({ budgets: [], bank: [], arrangements: [], intents: [], webhookEvents: [], reminders: [], optOut: [] }));
  }
  setBudget(userId: string, year: number, lines: Record<string, number>, evidence: string) {
    this.need(userId, "budget:manage");
    req(Object.values(lines).every((v) => Number.isSafeInteger(v) && v >= 0), "INVALID_BUDGET", "budget lines are cents");
    const next = { year, lines: clone(lines), approvedBy: userId, evidence: text(evidence, "evidence") };
    this.st.budgets = [...this.st.budgets.filter((b) => b.year !== year), next];
    this.done(userId, "budget.set", String(year));
  }
  /** Budget vs actual per service, from published expenses. */
  budgetVsActual(userId: string, year: number, scenarioBp = 0) {
    this.need(userId, "report:read");
    const b = this.st.budgets.find((x) => x.year === year);
    const exp = runAsSystem(this.book, () => this.book.expenses("system")).filter((e) => e.status === "published" && e.period.startsWith(String(year)));
    const actual: Record<string, number> = {};
    for (const e of exp) actual[e.serviceId] = (actual[e.serviceId] ?? 0) + e.amountMinor;
    const keys = [...new Set([...Object.keys(b?.lines ?? {}), ...Object.keys(actual)])].sort();
    return keys.map((k) => {
      const budget = Number((BigInt(b?.lines[k] ?? 0) * BigInt(10000 + scenarioBp)) / 10000n);
      return { serviceId: k, budgetMinor: budget, actualMinor: actual[k] ?? 0, varianceMinor: (actual[k] ?? 0) - budget };
    });
  }
  /** Aging buckets per unit (staff only: residents never see other units' debt). */
  aging(userId: string, on: IsoDate) {
    this.need(userId, "statement:read:any");
    const ch = runAsSystem(this.book, () => this.book.allCharges("system")).filter((c) => c.outstandingMinor > 0);
    const rows: Record<string, { unit: string; current: number; d30: number; d60: number; d90: number; over90: number; total: number }> = {};
    for (const c of ch) {
      const r = (rows[c.unit] ??= { unit: c.unit, current: 0, d30: 0, d60: 0, d90: 0, over90: 0, total: 0 });
      const late = daysBetween(c.dueDate, on);
      const k = late <= 0 ? "current" : late <= 30 ? "d30" : late <= 60 ? "d60" : late <= 90 ? "d90" : "over90";
      r[k] += c.outstandingMinor; r.total += c.outstandingMinor;
    }
    return Object.values(rows).sort((a, b) => a.unit.localeCompare(b.unit));
  }
  /** Income and balance statements derived from the ledger. */
  statements(userId: string) {
    this.need(userId, "report:read");
    const tb = runAsSystem(this.book, () => this.book.trialBalance("system"));
    const by = (pre: string) => tb.accounts.filter((r) => r.account.startsWith(pre)).reduce((s, r) => s + r.credit - r.debit, 0);
    const assets = tb.accounts.filter((r) => /^(bank|cash|provider:clearing|ar:)/.test(r.account)).reduce((s, r) => s + r.debit - r.credit, 0);
    return {
      income: { contributionsMinor: by("revenue:contributions"), fundContributionsMinor: by("fund:"), openingMinor: by("equity:opening") },
      balance: { assetsMinor: assets, unitCreditsMinor: by("credit:"), fundsMinor: by("fund:"), supplierPayableMinor: by("payable:supplier") },
      balanced: tb.balanced,
    };
  }
  /** Import untrusted bank lines; duplicates (same content hash) are ignored. Suggestions only. */
  importBank(userId: string, csv: string) {
    this.need(userId, "bank:reconcile");
    const rows = parseBankCsv(csv);
    let added = 0, dup = 0;
    const units = this.book.unitCodes();
    for (const r of rows) {
      const hash = sha256Hex(`${r.date}|${r.amountMinor}|${r.reference}`);
      if (this.st.bank.some((b) => b.hash === hash)) { dup++; continue; }
      const rf = /RF\d{2}[A-Z0-9]{1,21}/i.exec(r.reference.replace(/\s/g, ""))?.[0];
      const fromRf = rf && isValidRf(rf) ? this.st.intents.find((i) => i.rf === rf.toUpperCase())?.unit : undefined;
      const fromText = units.find((u) => new RegExp(`\\b${u}\\b`, "i").test(r.reference));
      const unit = fromRf ?? fromText;
      this.st.bank.push({ id: this.id("BNK"), ...r, hash, status: r.amountMinor > 0 ? "unmatched" : "ignored", ...(unit && r.amountMinor > 0 ? { suggestion: { unit, reason: fromRf ? "RF reference" : "unit code in reference" } } : {}) });
      added++;
    }
    this.done(userId, "bank.import", "csv", { added, duplicates: dup });
    return { added, duplicates: dup };
  }
  arrangements(userId: string) { this.need(userId, "arrangement:manage"); return clone(this.st.arrangements); }
  /** Payment requests: staff see all, residents only their own unit. */
  intents(userId: string) { return clone(this.st.intents.filter((i) => this.book.can(userId, "statement:read:any") || this.book.can(userId, "statement:read:own", i.unit))); }
  bankLines(userId: string) { this.need(userId, "bank:reconcile"); return clone(this.st.bank); }
  /** A person confirms each match; it then becomes a payment (idempotent by the bank line). */
  confirmMatch(userId: string, lineId: string, unit: string) {
    this.need(userId, "bank:reconcile", lineId);
    const l = this.st.bank.find((x) => x.id === lineId);
    if (!l) throw new DomainError("NOT_FOUND", "bank line not found");
    req(l.status === "unmatched", "ALREADY_MATCHED", "line already handled");
    return this.book.transaction(() => {
      const r = runAsSystem(this.book, () => this.book.recordPayment(userId, { unit, amountMinor: l.amountMinor, date: l.date, method: "bank", reference: `Bank ${l.reference}`.slice(0, 140), key: `bank:${l.hash}` }));
      l.status = "matched"; l.paymentId = r.payment.id;
      this.done(userId, "bank.match", lineId, { unit });
      return r;
    });
  }
  /** Installment plan with the approved true-up (remainder in the last installment). */
  arrange(userId: string, unit: string, installments: number, firstDue: IsoDate, evidence: string): Arrangement {
    this.need(userId, "arrangement:manage", unit);
    req(!this.st.arrangements.some((a) => a.unit === unit && a.status === "active"), "PLAN_EXISTS", "an active arrangement exists");
    return this.addPlan(userId, unit, this.owed(unit), installments, firstDue, evidence);
  }
  private owed(unit: string) { return runAsSystem(this.book, () => this.book.unitBalanceFor("system", unit)).outstandingMinor; }
  private addPlan(userId: string, unit: string, totalMinor: number, installments: number, firstDue: IsoDate, evidence: string): Arrangement {
    req(Number.isSafeInteger(installments) && installments >= 2 && installments <= 36, "INVALID_PLAN", "2-36 installments");
    assertIsoDate(firstDue, "first due date");
    req(totalMinor > 0, "NO_DEBT", "no outstanding balance");
    const why = text(evidence, "agreement reference");
    const a: Arrangement = { id: this.id("ARR"), unit, totalMinor, status: "active", startedAt: this.today(), evidence: why, paidAtStartMinor: this.paidTotal(unit),
      installments: fundingSchedule(totalMinor, 0, installments).map((amountMinor, i) => ({ due: addMonths(firstDue, i), amountMinor })) };
    this.st.arrangements.push(a);
    this.done(userId, "arrangement.create", a.id, { totalMinor, installments });
    return clone(a);
  }
  /** An active plan with what is still to pay on it. */
  private activePlan(userId: string, id: string): { a: Arrangement; remainingMinor: number } {
    const a = this.st.arrangements.find((x) => x.id === id);
    this.need(userId, "arrangement:manage", id, a?.unit);
    if (!a) throw new DomainError("NOT_FOUND", "arrangement not found");
    const remainingMinor = a.totalMinor - this.paidOn(a);
    req(a.status === "active" && remainingMinor > 0, "NOT_ACTIVE", "this arrangement is not active");
    return { a, remainingMinor };
  }
  /** Ends a plan. The plan stays as a record and the debt stays in the ledger. */
  cancelArrangement(userId: string, id: string, reason: string, evidence: string): Arrangement {
    const { a, remainingMinor } = this.activePlan(userId, id);
    a.ended = { at: this.now(), by: userId, reason: text(reason, "reason", 500), evidence: text(evidence, "evidence", 500), remainingMinor };
    a.status = "cancelled";
    this.done(userId, "arrangement.cancel", id, { remainingMinor });
    return clone(a);
  }
  /** A new agreement for what is still to pay. All or nothing: the old plan ends only when the new one is valid. */
  reallocate(userId: string, id: string, installments: number, firstDue: IsoDate, evidence: string): Arrangement {
    const { a, remainingMinor } = this.activePlan(userId, id);
    // A charge can have been reversed since the plan started, so the new plan never asks for more than the ledger does.
    const n = this.addPlan(userId, a.unit, Math.min(remainingMinor, this.owed(a.unit)), installments, firstDue, evidence);
    a.ended = { at: this.now(), by: userId, reason: "new agreement", evidence: n.evidence, remainingMinor, replacedBy: n.id };
    a.status = "replaced";
    this.done(userId, "arrangement.replace", id, { by: n.id });
    return n;
  }
  private paidOn(a: Arrangement) { return a.ended ? a.totalMinor - a.ended.remainingMinor : Math.max(0, this.paidTotal(a.unit) - a.paidAtStartMinor); }
  private paidTotal(unit: string) {
    return runAsSystem(this.book, () => this.book.allPayments("system")).filter((p) => p.unit === unit && !p.reversed && p.method !== "credit").reduce((s, p) => s + p.amountMinor, 0);
  }
  /** Progress: paid since the plan started vs installments due so far. */
  arrangementStatus(userId: string, id: string, on: IsoDate) {
    const a = this.st.arrangements.find((x) => x.id === id);
    if (!a) throw new DomainError("NOT_FOUND", "arrangement not found");
    if (!this.book.can(userId, "arrangement:manage")) this.need(userId, "statement:read:own", id, a.unit);
    const paid = this.paidOn(a);
    const dueSoFar = a.installments.filter((i) => i.due <= on).reduce((s, i) => s + i.amountMinor, 0);
    if (a.status === "active" && paid >= a.totalMinor) a.status = "completed";
    return { ...clone(a), paidMinor: paid, dueSoFarMinor: dueSoFar, behindMinor: a.ended ? 0 : Math.max(0, dueSoFar - paid) };
  }
  /** Sandbox provider: create a payment intent with an RF reference. */
  createIntent(userId: string, unit: string, amountMinor: number): Intent {
    // A resident may request payment of their own unit; staff who record payments may issue one for any unit.
    if (!this.book.can(userId, "payment:record")) this.need(userId, "statement:read:own", unit, unit);
    req(Number.isSafeInteger(amountMinor) && amountMinor > 0, "INVALID_AMOUNT", "positive cents");
    const id = this.id("PI");
    const i: Intent = { id, unit, amountMinor, rf: rfReference(`${this.book.info().buildingId}${id}`.replace(/[^A-Z0-9]/gi, "").slice(-21)), status: "created", createdAt: this.now() };
    this.st.intents.push(i);
    this.done(userId, "provider.intent", id, { amountMinor });
    return clone(i);
  }
  /** Signs a simulated webhook (used by the sandbox simulator and tests). */
  signWebhook(body: string, ts: number): string {
    return `t=${ts},v1=${hmacSha256Hex(this.webhookSecret, `${ts}.${body}`)}`;
  }
  /** Verifies signature, timestamp window (5 min) and replay before recording a provider payment. */
  handleWebhook(body: string, signature: string, nowSeconds: number) {
    const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(signature);
    if (!m) throw new DomainError("BAD_SIGNATURE", "malformed signature");
    const ts = Number(m[1]);
    req(Math.abs(nowSeconds - ts) <= 300, "STALE_WEBHOOK", "timestamp outside tolerance");
    req(safeEqual(hmacSha256Hex(this.webhookSecret, `${ts}.${body}`), m[2] as string), "BAD_SIGNATURE", "signature mismatch");
    let ev: { id?: unknown; type?: unknown; intentId?: unknown; providerTxId?: unknown; amountMinor?: unknown };
    try { ev = JSON.parse(body) as typeof ev; } catch { throw new DomainError("BAD_PAYLOAD", "invalid JSON"); }
    req(typeof ev.id === "string" && typeof ev.intentId === "string" && typeof ev.providerTxId === "string" && typeof ev.amountMinor === "number", "BAD_PAYLOAD", "missing fields");
    if (this.st.webhookEvents.includes(ev.id as string)) return { duplicate: true as const };
    const intent = this.st.intents.find((i) => i.id === ev.intentId);
    if (!intent) throw new DomainError("NOT_FOUND", "unknown intent");
    req(ev.amountMinor === intent.amountMinor, "AMOUNT_MISMATCH", "amount differs from the intent");
    return this.book.transaction(() => {
      this.st.webhookEvents.push(ev.id as string);
      if (ev.type === "payment.succeeded") {
        req(intent.status === "created", "INTENT_DONE", "intent already completed");
        const r = runAsSystem(this.book, () => this.book.recordPayment("provider-webhook", { unit: intent.unit, amountMinor: intent.amountMinor, date: this.today(), method: "provider", reference: intent.rf, providerTxId: ev.providerTxId as string, key: `wh:${ev.providerTxId as string}` }));
        intent.status = "succeeded"; intent.providerTxId = ev.providerTxId as string;
        this.book.audit("provider-webhook", "provider.webhook.ok", intent.id);
        return { duplicate: false as const, receiptId: r.receipt.id, note: "Simulated payment acknowledgment. Not a fiscal receipt." };
      }
      intent.status = "failed";
      this.book.audit("provider-webhook", "provider.webhook.failed", intent.id);
      return { duplicate: false as const };
    });
  }
  setReminderOptOut(userId: string, unit: string, off: boolean) {
    this.need(userId, "reminder:send", unit);
    this.st.optOut = off ? [...new Set([...this.st.optOut, unit])] : this.st.optOut.filter((u) => u !== unit);
    this.done(userId, "reminder.optout", unit);
  }
  /** In-app reminders only (no email/SMS in RC1), at most one per unit per 7 days. Personal to each unit. */
  sendReminders(userId: string, on: IsoDate, minDaysLate = 15) {
    this.need(userId, "reminder:send");
    const rows = this.aging(userId, on).filter((r) => r.total > r.current);
    const sent: string[] = [];
    for (const r of rows) {
      if (this.st.optOut.includes(r.unit)) continue;
      const last = this.st.reminders.filter((x) => x.unit === r.unit).at(-1);
      if (last && daysBetween(this.book.dayOf(last.at), on) < 7) continue;
      const late = runAsSystem(this.book, () => this.book.allCharges("system")).some((c) => c.unit === r.unit && c.outstandingMinor > 0 && daysBetween(c.dueDate, on) >= minDaysLate);
      if (!late) continue;
      this.st.reminders.push({ id: this.id("RMD"), unit: r.unit, at: this.now(), text: `Unit ${r.unit}: outstanding balance ${r.total - r.current} cents is overdue.`, channel: "in-app" });
      sent.push(r.unit);
    }
    this.done(userId, "reminder.batch", on, { count: sent.length });
    return sent;
  }
  myReminders(userId: string, unit: string) {
    this.need(userId, "statement:read:own", unit, unit);
    return clone(this.st.reminders.filter((r) => r.unit === unit));
  }
}
