import type { IsoDate, Month } from "./dates";
import type { Denominator, ExemptInfo, ManagerTerm, MidPeriodPolicy, Split, UnitSnapshot } from "./allocation";
import type { Action, Role } from "./permissions";

export type Labels = { el: string; en: string };

export interface Unit extends UnitSnapshot {
  ownerLabel: string;
}
export interface Membership {
  id: string;
  userId: string;
  orgId: string;
  buildingId: string;
  role: Role;
  unit?: string;
  validFrom: IsoDate;
  /** Exclusive end. Undefined = open ended. */
  validTo?: IsoDate;
  delegated?: Action[];
}
export interface RuleVersion {
  id: string;
  effectiveFrom: IsoDate;
  split: Split;
  denominator: Denominator;
  participants?: string[];
  exclusions: { unit: string; reason: string }[];
  excludeManagerUnits: boolean;
  midPeriod: MidPeriodPolicy;
  rotateRemainder: boolean;
  approvedBy: string;
  approvedAt: string;
  evidence: string;
}
export interface Service {
  id: string;
  labels: Labels;
  category: string;
  /** Informational: who the owner/tenant policy says should bear it. Not inferred, confirmed by the manager. */
  payer: "owner" | "tenant";
  payableTo: "supplier" | "manager";
  enabled: boolean;
  rules: RuleVersion[];
}
export interface RecurringExpense {
  id: string;
  serviceId: string;
  amountMinor: number;
  description: string;
  startsMonth: Month;
  endsMonth?: Month;
}
export interface Expense {
  id: string;
  serviceId: string;
  period: Month;
  kind: "recurring" | "exceptional" | "seasonal";
  amountMinor: number;
  description: string;
  evidence: string;
  date: IsoDate;
  recurringId?: string;
  status: "draft" | "published";
  key: string;
  /** Measured weight vectors for this expense only, e.g. { consumption: { U1: 120, ... } }. */
  measured?: Record<string, Record<string, number>>;
  /** Per-unit amounts for an explicit split. */
  explicitAmounts?: Record<string, number>;
  /** Supplier invoice metadata (M07-03). */
  supplier?: string;
  invoiceRef?: string;
  /** This expense is the building's share of a complex-level shared expense. The server fixes the amount and lets a share be posted once. */
  sharedRef?: { sharedId: string };
  /** Who entered the expense. An approver must be someone else. */
  draftedBy?: string;
  /** Approval by a second person, needed at or above the building's approval threshold. */
  approval?: { by: string; at: string; note: string };
  /** Parts of one invoice that was split across several services share this id (M07-04). */
  invoiceGroup?: string;
}
export interface ExemptionRecord {
  expenseId: string;
  unit: string;
  code: ExemptInfo["code"];
  reason: string;
}
export interface Period {
  month: Month;
  publishedAt: string;
  publishedBy: string;
  previewToken: string;
  dueDate: IsoDate;
  expenseIds: string[];
  chargeIds: string[];
  exemptions: ExemptionRecord[];
}
export interface Charge {
  id: string;
  kind: "expense" | "opening" | "adjustment" | "fund";
  fundId?: string;
  /** Who is responsible for paying (owner or tenant), from the service. */
  payer?: "owner" | "tenant";
  periodMonth?: Month;
  expenseId?: string;
  serviceId?: string;
  unit: string;
  amountMinor: number;
  dueDate: IsoDate;
  label: Labels;
  ruleVersionId?: string;
  roundingAdjustmentMinor?: number;
  reference?: string;
  createdAt: string;
}
export interface PaymentAllocation {
  chargeId: string;
  amountMinor: number;
}
export interface Payment {
  id: string;
  unit: string;
  amountMinor: number;
  date: IsoDate;
  method: "bank" | "cash" | "credit" | "provider";
  /** Payment provider transaction id (sandbox/mock only). */
  providerTxId?: string;
  reference: string;
  recordedBy: string;
  recordedAt: string;
  allocations: PaymentAllocation[];
  unappliedMinor: number;
  receiptId: string;
}
export interface Receipt {
  id: string;
  paymentId: string;
  unit: string;
  date: IsoDate;
  amountMinor: number;
  method: Payment["method"];
  reference: string;
  allocations: { chargeId: string; label: Labels; amountMinor: number }[];
  unappliedMinor: number;
  balanceAfterMinor: number;
  /** full only when the unit owes nothing after this payment. Never labels a partial payment as settled. */
  settlement: "full" | "partial" | "credit";
  issuedAt: string;
  issuedBy: string;
}
export interface Reversal {
  id: string;
  kind: "payment" | "charge";
  targetId: string;
  reason: string;
  by: string;
  at: string;
  journalIds: string[];
}
export interface JournalLine {
  account: string;
  debit: number;
  credit: number;
}
export interface Journal {
  id: string;
  seq: number;
  eventKey: string;
  at: string;
  memo: string;
  lines: JournalLine[];
  source: { type: string; id: string };
  reverses?: string;
}
export interface AuditEntry {
  seq: number;
  at: string;
  userId: string;
  action: string;
  outcome: "ok" | "denied";
  entity?: string;
  detail?: Record<string, string | number>;
}
export interface BookState {
  version: 1;
  orgId: string;
  buildingId: string;
  name: string;
  timezone: string;
  currency: "EUR";
  units: Unit[];
  memberships: Membership[];
  managerTerms: ManagerTerm[];
  services: Service[];
  recurring: RecurringExpense[];
  expenses: Expense[];
  periods: Period[];
  charges: Charge[];
  payments: Payment[];
  receipts: Receipt[];
  reversals: Reversal[];
  journals: Journal[];
  audit: AuditEntry[];
  idem: Record<string, { request: string; response: string }>;
  counters: Record<string, number>;
  /** Last month closed for postings. Nothing dated in or before it may be posted. */
  closedThrough?: Month;
  refunds: Refund[];
  settlements: Settlement[];
  /** Money paid out to suppliers, and manager reimbursements. Cash and bank change only here, never when an invoice is entered. */
  disbursements?: Disbursement[];
  /** State of feature modules (funds, rotation, community, ...). Plain JSON, owned by each module. */
  ext: Record<string, unknown>;
}
export interface Refund { id: string; unit: string; amountMinor: number; method: "bank" | "cash"; date: IsoDate; reason: string; by: string; journalId: string }
export interface Disbursement { id: string; kind: "supplier" | "reimbursement"; amountMinor: number; source: "bank" | "cash" | "manager"; date: IsoDate; reference: string; supplier?: string; by: string; journalId: string }
export interface Settlement { id: string; amountMinor: number; date: IsoDate; reference: string; journalId: string }

/* ---- read models ---- */
export type ChargeStatus = "open" | "partial" | "paid" | "reversed";
export interface StatementLine {
  chargeId?: string;
  expenseId?: string;
  label: Labels;
  amountMinor: number;
  paidMinor: number;
  outstandingMinor: number;
  status: ChargeStatus | "exempt";
  exempt?: ExemptInfo;
  roundingAdjustmentMinor?: number;
}
export interface Statement {
  unit: string;
  month: Month;
  dueDate: IsoDate;
  lines: StatementLine[];
  periodTotalMinor: number;
  periodPaidMinor: number;
  periodOutstandingMinor: number;
  previousBalanceMinor: number;
  totalDueMinor: number;
  creditMinor: number;
}
