/**
 * Building setup after the units exist: owners, opening balances, services, manager, bank account, reserve, go-live.
 * The state of every stage is read from the real records, so setup resumes on any device and nothing is written twice.
 */
import { Book } from "./book";
import type { Month, IsoDate } from "./dates";
import { DomainError } from "./errors";
import { Module, clone, req, text } from "./module";
import { sum } from "./money";
import { Occupancy } from "./occupancy";

export const SETUP_STAGES = ["units", "owners", "opening", "services", "manager", "account", "reserve"] as const;
export type SetupStage = (typeof SETUP_STAGES)[number];
/** Stages that may be passed with a written reason, for example "no reserve fund yet". */
export const SKIPPABLE: readonly SetupStage[] = ["owners", "opening", "manager", "account", "reserve"];
export interface StageStatus { id: SetupStage; state: "done" | "open" | "skipped"; count: number; total: number; reason?: string }
export interface BankAccount { iban: string; holder: string; requestedBy: string; from: string; approvedBy?: string }
interface PendingAccount { iban: string; holder: string; requestedBy: string; at: string }
interface OnboardingState { skipped: Partial<Record<SetupStage, { by: string; at: string; reason: string }>>; accounts: BankAccount[]; pending: PendingAccount | null; activated: { by: string; at: string } | null }

/** Checks the format and the ISO 13616 check digits. A valid checksum does not show who owns the account. */
export function normalizeIban(raw: string): string {
  const s = raw.replace(/\s+/g, "").toUpperCase();
  req(/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s) && (!s.startsWith("GR") || s.length === 27), "INVALID_IBAN", "the IBAN has a wrong length or characters");
  const digits = (s.slice(4) + s.slice(0, 4)).replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  req(BigInt(digits) % 97n === 1n, "INVALID_IBAN", "the IBAN check digits are wrong");
  return s;
}

/** Splits a total into equal instalments of whole cents. The last ones carry the remainder: 100 over 3 is 33, 33, 34. */
export function installmentPlan(totalMinor: number, n: number): number[] {
  req(Number.isSafeInteger(totalMinor) && totalMinor > 0, "INVALID_TARGET", "the total must be positive cents");
  req(Number.isSafeInteger(n) && n >= 1 && n <= 240, "INVALID_COUNT", "1 to 240 instalments");
  const a = BigInt(totalMinor), k = BigInt(n);
  return Array.from({ length: n }, (_, i) => Number((a * BigInt(i + 1)) / k - (a * BigInt(i)) / k));
}

export class Onboarding extends Module<OnboardingState> {
  constructor(book: Book) { super(book, "onboarding", () => ({ skipped: {}, accounts: [], pending: null, activated: null })); }

  stages(userId: string): StageStatus[] {
    this.need(userId, "building:configure");
    const s = this.book.snapshot();
    const units = this.book.unitCodes();
    const occ = new Occupancy(this.book);
    const owned = units.filter((u) => occ.hasOwners(u, this.today())).length;
    const opening = s.charges.filter((c) => c.kind === "opening").length;
    const services = s.services.filter((x) => x.enabled).length;
    const term = s.managerTerms.filter((t) => t.endsExclusive > this.today()).length;
    const funds = (s.ext["funds"] as { funds?: unknown[] } | undefined)?.funds?.length ?? 0;
    const facts: Record<SetupStage, [boolean, number, number]> = {
      units: [units.length > 0, units.length, units.length], owners: [units.length > 0 && owned === units.length, owned, units.length],
      opening: [opening > 0, opening, units.length], services: [services > 0, services, services], manager: [term > 0, term, 1],
      account: [this.st.accounts.length > 0, this.st.accounts.length, 1], reserve: [funds > 0, funds, funds],
    };
    return SETUP_STAGES.map((id) => {
      const [done, count, total] = facts[id];
      const sk = this.st.skipped[id];
      return { id, state: done ? "done" : sk ? "skipped" : "open", count, total, ...(sk && !done ? { reason: sk.reason } : {}) };
    });
  }
  skip(userId: string, stage: SetupStage, reason: string) {
    this.need(userId, "building:configure", stage);
    req(SKIPPABLE.includes(stage), "NOT_SKIPPABLE", "this stage is required");
    this.st.skipped[stage] = { by: userId, at: this.now(), reason: text(reason, "reason", 300) };
    this.done(userId, "setup.skip", stage);
  }
  /** One owner with 100% for each unit that has none yet. Units that already have owners are refused, so a retry adds nothing. */
  addOwners(userId: string, rows: { unit: string; holder: string }[], from: IsoDate, evidence: string): number {
    this.need(userId, "occupancy:manage");
    req(rows.length > 0, "NO_UNITS", "enter at least one owner");
    const occ = new Occupancy(this.book);
    this.book.transaction(() => { for (const r of rows) occ.onboardUnit(userId, r.unit, from, { owners: [{ holder: r.holder, num: 1, den: 1, evidence }] }); });
    return rows.length;
  }
  /** Calculates a first month on a copy of the book. Nothing in the real book changes. */
  dryRun(userId: string, month: Month, lines: { serviceId: string; amountMinor: number }[]) {
    this.need(userId, "period:preview", month);
    req(lines.length > 0, "NO_LINES", "enter at least one amount");
    const s = this.book.snapshot();
    const copy = Book.restore({ ...s, expenses: s.expenses.filter((e) => e.status !== "draft") }, () => this.now());
    for (const l of lines) copy.draftExpense(userId, { serviceId: l.serviceId, month, amountMinor: l.amountMinor, description: "Dry run", evidence: "Dry run", date: `${month}-01` });
    const pv = copy.previewPeriod(userId, month);
    const totalMinor = sum(lines.map((l) => l.amountMinor));
    return { byUnit: pv.totalsByUnit, totalMinor, conserved: sum(Object.values(pv.totalsByUnit)) === totalMinor, exemptions: pv.exemptions.map((e) => ({ unit: e.unit, reason: e.reason })) };
  }

  /* ---- bank account shown on bills. No bank password and no card number is ever asked for or stored. ---- */
  /** The first account is recorded at once. A later change waits for a second person. */
  setAccount(userId: string, iban: string, holder: string): "recorded" | "pending" {
    this.need(userId, "building:configure", "account");
    const v = { iban: normalizeIban(iban), holder: text(holder, "account holder", 120), requestedBy: userId };
    const cur = this.st.accounts.at(-1);
    req(cur?.iban !== v.iban, "SAME_ACCOUNT", "this account is already in use");
    if (!cur) this.st.accounts.push({ ...v, from: this.now() });
    else this.st.pending = { ...v, at: this.now() };
    this.done(userId, cur ? "account.request" : "account.set", "account", { last4: v.iban.slice(-4) });
    return cur ? "pending" : "recorded";
  }
  decideAccount(userId: string, approve: boolean) {
    this.need(userId, "expense:approve", "account");
    const p = this.st.pending;
    if (!p) throw new DomainError("NOT_FOUND", "no account change is waiting");
    req(!approve || p.requestedBy !== userId, "SEPARATION_OF_DUTIES", "another person must approve the new account");
    if (approve) this.st.accounts.push({ iban: p.iban, holder: p.holder, requestedBy: p.requestedBy, from: this.now(), approvedBy: userId });
    this.st.pending = null;
    this.done(userId, approve ? "account.approve" : "account.reject", "account", { last4: p.iban.slice(-4) });
  }
  accounts(userId: string) { this.need(userId, "ledger:read", "account"); return clone({ current: this.st.accounts.at(-1) ?? null, pending: this.st.pending, history: this.st.accounts }); }
  /** The account for a month's bill: the one in use when the month was published. A later change never alters an old bill. */
  accountForBill(month: Month): { iban: string; holder: string } | null {
    const at = this.book.snapshot().periods.find((p) => p.month === month)?.publishedAt;
    const a = at === undefined ? undefined : this.st.accounts.filter((x) => x.from <= at).at(-1);
    return a ? { iban: a.iban, holder: a.holder } : null;
  }

  /* ---- go-live ---- */
  activation() { return clone(this.st.activated); }
  activate(userId: string) {
    this.need(userId, "building:configure", "activate");
    req(!this.st.activated, "ALREADY_ACTIVE", "setup is already finished");
    const open = this.stages(userId).filter((s) => s.state === "open").map((s) => s.id);
    req(open.length === 0, "SETUP_INCOMPLETE", `still open: ${open.join(", ")}`);
    this.st.activated = { by: userId, at: this.now() };
    this.done(userId, "setup.activate");
  }
}
