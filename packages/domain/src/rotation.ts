/**
 * Manager rotation and handover (M11/M12). Authority changes only after (1) the candidate accepted,
 * (2) the configured number of appointment approvals, and (3) a fully signed handover with a
 * clean ledger reconciliation. A date passing never grants authority.
 */
import { runAsSystem, type Book } from "./book";
import { DomainError } from "./errors";
import { Module, clone, req, text } from "./module";
import { DELEGABLE, type Action } from "./permissions";
import { addMonths, assertIsoDate, monthFromIndex, monthIndex, type IsoDate } from "./dates";

export type ManagerMode = "rotation" | "permanent" | "external" | "elected";
export interface RotationPolicy { mode: ManagerMode; termMonths: number; sequence: string[]; approvalsRequired: number; monthlyFeeMinor: number; managerUnitExempt: boolean }
export interface Term { id: string; unit?: string; userId: string; holder: string; from: IsoDate; to?: IsoDate; kind: ManagerMode; endedBy?: "rotation" | "resignation" | "removal"; extendedMonths: number }
export interface Candidacy {
  id: string; unit: string; userId?: string; proposedFrom: IsoDate; status: "proposed" | "accepted" | "refused" | "skipped" | "appointed" | "transferred" | "cancelled";
  reason?: string; approvals: string[]; skipApprovedBy?: string; evidence?: string;
}
export interface HandoverItem { key: string; label: string; outgoing?: string; incoming?: string; data?: Record<string, number | string | boolean> }
export interface Handover { id: string; candidacyId: string; items: HandoverItem[]; completedAt?: string }
interface RotState {
  policy: RotationPolicy; terms: Term[]; candidacies: Candidacy[]; handovers: Handover[];
  exemptions: { unit: string; reason: string; permanent: boolean; until?: IsoDate }[]; postponed: { unit: string; until: IsoDate; reason: string }[];
  delegations: { id: string; from: string; to: string; actions: Action[]; until: IsoDate; membershipId: string }[];
}
const HANDOVER_ITEMS: [string, string][] = [
  ["documents", "Building documents and archive"], ["keys", "Keys and access cards"], ["bank", "Bank account signatory change (outside the app)"],
  ["suppliers", "Open supplier contracts and warranties"], ["workorders", "Open work orders and incidents"], ["finance", "Financial reconciliation and balances"],
];

export class Rotation extends Module<RotState> {
  constructor(book: Book) {
    super(book, "rotation", () => ({
      policy: { mode: "rotation", termMonths: 12, sequence: book.activeUnitCodes(), approvalsRequired: 1, monthlyFeeMinor: 0, managerUnitExempt: true },
      terms: [], candidacies: [], handovers: [], exemptions: [], postponed: [], delegations: [],
    }));
  }
  private readAccess(userId: string) {
    if (!this.book.can(userId, "rotation:manage")) this.need(userId, "rotation:respond");
  }
  view(userId: string) {
    this.readAccess(userId);
    return clone(this.st);
  }
  setPolicy(userId: string, p: RotationPolicy) {
    this.need(userId, "rotation:manage");
    const units = this.book.unitCodes();
    req(Number.isSafeInteger(p.termMonths) && p.termMonths >= 1 && p.termMonths <= 60, "INVALID_TERM", "term is 1-60 months");
    req(new Set(p.sequence).size === p.sequence.length && p.sequence.every((u) => units.includes(u)), "INVALID_SEQUENCE", "sequence must list known units once");
    req(p.mode !== "rotation" || p.sequence.length >= 2, "INVALID_SEQUENCE", "rotation needs at least two units");
    req(Number.isSafeInteger(p.approvalsRequired) && p.approvalsRequired >= 1 && p.approvalsRequired <= 5, "INVALID_APPROVALS", "1-5 approvals");
    this.st.policy = clone(p);
    this.done(userId, "rotation.policy", p.mode, { termMonths: p.termMonths });
  }
  /**
   * Keeps the sequence in step with the property structure: units that are no longer active leave the sequence,
   * new active units join at the end. Past terms are never changed. Returns what changed.
   */
  reconcileSequence(userId: string, date?: IsoDate): { removed: string[]; added: string[] } {
    this.need(userId, "rotation:manage");
    const active = this.book.activeUnitCodes(date);
    const keep = this.st.policy.sequence.filter((u) => active.includes(u));
    const removed = this.st.policy.sequence.filter((u) => !active.includes(u));
    const added = active.filter((u) => !keep.includes(u));
    if (removed.length || added.length) {
      this.st.policy.sequence = [...keep, ...added];
      this.done(userId, "rotation.reconcile", String(this.st.policy.sequence.length), { removed: removed.length, added: added.length });
    }
    return { removed, added };
  }
  /** Records the term already in force when the building starts using the app. */
  recordCurrentTerm(userId: string, t: Omit<Term, "id" | "extendedMonths">) {
    this.need(userId, "rotation:manage");
    assertIsoDate(t.from);
    req(!this.current(), "TERM_EXISTS", "a current term already exists");
    const term: Term = { ...clone(t), holder: text(t.holder, "holder", 120), id: this.id("TERM"), extendedMonths: 0 };
    this.st.terms.push(term);
    this.done(userId, "rotation.term.record", term.id);
    return clone(term);
  }
  current(): Term | undefined {
    return this.st.terms.find((t) => !t.to);
  }
  history(userId: string) { this.readAccess(userId); return clone(this.st.terms); }
  setExemption(userId: string, unit: string, reason: string, permanent: boolean, until?: IsoDate) {
    this.need(userId, "rotation:manage", unit);
    req(this.book.unitCodes().includes(unit), "NOT_FOUND", "unknown unit");
    req(permanent || !!until, "UNTIL_REQUIRED", "a temporary exemption needs an end date");
    const next = { unit, reason: text(reason, "reason"), permanent, ...(until ? { until } : {}) };
    this.st.exemptions = [...this.st.exemptions.filter((e) => e.unit !== unit), next];
    this.done(userId, "rotation.exempt", unit, { permanent: permanent ? 1 : 0 });
  }
  postpone(userId: string, unit: string, until: IsoDate, reason: string) {
    this.need(userId, "rotation:manage", unit);
    assertIsoDate(until);
    this.st.postponed.push({ unit, until, reason: text(reason, "reason") });
    this.done(userId, "rotation.postpone", unit);
  }
  swap(userId: string, a: string, b: string, evidence: string) {
    this.need(userId, "rotation:manage");
    const s = this.st.policy.sequence;
    const i = s.indexOf(a), j = s.indexOf(b);
    req(i >= 0 && j >= 0 && i !== j, "INVALID_SWAP", "both units must be in the sequence");
    const why = text(evidence, "evidence");
    [s[i], s[j]] = [b, a];
    this.done(userId, "rotation.swap", `${a}<>${b}`, { evidence: why });
  }
  private eligible(unit: string, on: IsoDate, skipped: Set<string>): boolean {
    if (skipped.has(unit)) return false;
    if (this.st.exemptions.some((e) => e.unit === unit && (e.permanent || (e.until !== undefined && on < e.until)))) return false;
    if (this.st.postponed.some((p) => p.unit === unit && on < p.until)) return false;
    return true;
  }
  /** Next eligible unit after `after`, skipping exempt, postponed and already-skipped units in this cycle. */
  nextEligible(after: string | undefined, on: IsoDate, skipped: Set<string> = new Set()): string | null {
    const s = this.st.policy.sequence;
    const i = after ? s.indexOf(after) : -1;
    const order = [...s.slice(i + 1), ...s.slice(0, i + 1)];
    for (const u of order) if (u !== after && this.eligible(u, on, skipped)) return u;
    return null;
  }
  private cycleSkips(): Set<string> {
    const open = this.st.candidacies.filter((c) => c.status === "skipped" && c.proposedFrom === this.pendingStart());
    return new Set(open.map((c) => c.unit));
  }
  private pendingStart(): IsoDate | undefined {
    return this.st.candidacies.find((c) => ["proposed", "accepted", "appointed"].includes(c.status))?.proposedFrom ?? this.st.candidacies.at(-1)?.proposedFrom;
  }
  /** Proposes the next candidate for a term starting on `from`. */
  propose(userId: string, from: IsoDate): Candidacy {
    this.need(userId, "rotation:manage");
    assertIsoDate(from);
    req(!this.st.candidacies.some((c) => ["proposed", "accepted", "appointed"].includes(c.status)), "CANDIDACY_OPEN", "a candidacy is already open");
    return this.proposeNext(userId, from, new Set(this.st.candidacies.filter((c) => c.status === "skipped" && c.proposedFrom === from).map((c) => c.unit)));
  }
  private proposeNext(userId: string, from: IsoDate, skipped: Set<string>): Candidacy {
    const cur = this.current();
    const unit = this.nextEligible(cur?.unit, from, skipped);
    if (!unit) throw new DomainError("NO_ELIGIBLE_CANDIDATE", "no eligible candidate; appoint an external or elected manager");
    const c: Candidacy = { id: this.id("CAND"), unit, proposedFrom: from, status: "proposed", approvals: [] };
    this.st.candidacies.push(c);
    this.done(userId, "rotation.propose", c.id, { unit });
    return clone(c);
  }
  private open(id: string): Candidacy {
    const c = this.st.candidacies.find((x) => x.id === id);
    if (!c) throw new DomainError("NOT_FOUND", "candidacy not found");
    return c;
  }
  /** The candidate (an owner of the unit) accepts or refuses. */
  respond(userId: string, id: string, accept: boolean, reason = "") {
    const c = this.open(id);
    req(c.status === "proposed", "NOT_PROPOSED", "this candidacy is not waiting for an answer");
    req(this.book.unitsOf(userId).includes(c.unit) && this.book.rolesOf(userId).includes("owner"), "NOT_CANDIDATE", "only an owner of the proposed unit can answer");
    this.need(userId, "rotation:respond", id);
    if (accept) { c.status = "accepted"; c.userId = userId; }
    else { c.reason = text(reason, "reason for refusal"); c.status = "refused"; }
    this.done(userId, accept ? "rotation.accept" : "rotation.refuse", id, { unit: c.unit });
    return clone(c);
  }
  /** Approving a refusal (or another skip) marks it skipped and automatically proposes the next eligible unit. */
  approveSkip(userId: string, id: string, evidence: string): Candidacy {
    this.need(userId, "rotation:manage", id);
    const c = this.open(id);
    req(c.status === "refused" || c.status === "proposed", "NOT_SKIPPABLE", "only refused or unanswered candidacies can be skipped");
    return this.book.transaction(() => {
      c.status = "skipped"; c.skipApprovedBy = userId; c.evidence = text(evidence, "evidence");
      this.done(userId, "rotation.skip.approve", id, { unit: c.unit });
      const skipped = new Set(this.st.candidacies.filter((x) => x.status === "skipped" && x.proposedFrom === c.proposedFrom).map((x) => x.unit));
      return this.proposeNext(userId, c.proposedFrom, skipped);
    });
  }
  /** Appointment authorization (e.g. assembly decision reference). */
  approveAppointment(userId: string, id: string, evidence: string) {
    this.need(userId, "rotation:manage", id);
    const c = this.open(id);
    req(c.status === "accepted", "NOT_ACCEPTED", "the candidate has not accepted");
    req(c.userId !== userId, "SELF_APPROVAL", "the candidate cannot approve their own appointment");
    req(!c.approvals.includes(userId), "ALREADY_APPROVED", "already approved");
    c.evidence = text(evidence, "evidence");
    c.approvals.push(userId);
    if (c.approvals.length >= this.st.policy.approvalsRequired) {
      c.status = "appointed";
      this.st.handovers.push({ id: this.id("HO"), candidacyId: c.id, items: HANDOVER_ITEMS.map(([key, label]) => ({ key, label })) });
    }
    this.done(userId, "rotation.appointment.approve", id);
    return clone(c);
  }
  handover(id: string): Handover | undefined {
    return clone(this.st.handovers.find((h) => h.candidacyId === id));
  }
  /** Outgoing manager and incoming candidate both sign every item. The finance item records a reconciliation snapshot. */
  sign(userId: string, candidacyId: string, key: string) {
    this.need(userId, "handover:sign", candidacyId);
    const c = this.open(candidacyId);
    const h = this.st.handovers.find((x) => x.candidacyId === candidacyId);
    const item = h?.items.find((i) => i.key === key);
    if (!h || !item) throw new DomainError("NOT_FOUND", "handover item not found");
    req(c.status === "appointed", "NOT_APPOINTED", "the appointment is not approved yet");
    const cur = this.current();
    const side = userId === c.userId ? "incoming" : cur && userId === cur.userId ? "outgoing" : null;
    if (!side) throw new DomainError("NOT_A_PARTY", "only the outgoing and incoming managers sign the handover");
    if (key === "finance") {
      const r = runAsSystem(this.book, () => this.book.reconcile("system"));
      req(r.ok, "RECONCILIATION_FAILED", "the ledger does not reconcile; fix it before handover");
      const s = runAsSystem(this.book, () => this.book.summary("system"));
      item.data = { reconciled: true, at: this.now(), outstandingMinor: s.outstandingMinor, creditMinor: s.creditMinor, collectedMinor: s.collectedMinor };
    }
    item[side] = this.now();
    this.done(userId, "handover.sign", `${h.id}:${key}`, { side });
    return clone(h);
  }
  /** Atomic authority transfer on or after the approved start date. */
  completeTransfer(userId: string, candidacyId: string, date: IsoDate) {
    this.need(userId, "rotation:manage", candidacyId);
    const c = this.open(candidacyId);
    assertIsoDate(date);
    req(c.status === "appointed", "NOT_APPOINTED", "appointment approvals are missing");
    req(date >= c.proposedFrom, "TOO_EARLY", "the term has not started");
    req(date <= this.today(), "FUTURE_DATE", "transfer cannot be dated in the future");
    const h = this.st.handovers.find((x) => x.candidacyId === candidacyId);
    req(h && h.items.every((i) => i.incoming && (i.outgoing || !this.current())), "HANDOVER_INCOMPLETE", "every handover item needs both signatures");
    return this.book.transaction(() => {
      const cur = this.current();
      if (cur) { cur.to = date; cur.endedBy = "rotation"; }
      const newUser = c.userId as string;
      this.book.transferManagerAuthority(newUser, date, c.evidence ?? c.id);
      const months = this.st.policy.termMonths;
      const end = addMonths(date, months);
      const term: Term = { id: this.id("TERM"), unit: c.unit, userId: newUser, holder: `Owner of ${c.unit}`, from: date, kind: this.st.policy.mode, extendedMonths: 0 };
      this.st.terms.push(term);
      // Fee exemption follows the new term (append-only: earlier terms stay as they are).
      if (this.st.policy.managerUnitExempt) {
        const terms = this.book.managerTermsView().map((t) => (t.endsExclusive > date && t.startsInclusive < date ? { ...t, endsExclusive: date } : t)).filter((t) => t.startsInclusive < date);
        runAsSystem(this.book, () => this.book.setManagerTerms("system", [...terms.map((t) => ({ holder: t.holder, excludedUnits: t.excludedUnits, startsInclusive: t.startsInclusive, endsExclusive: t.endsExclusive })), { holder: term.holder, excludedUnits: [c.unit], startsInclusive: date, endsExclusive: end }]));
      }
      c.status = "transferred";
      if (h) h.completedAt = this.now();
      this.done(userId, "rotation.transfer", c.id, { unit: c.unit, date });
      return clone(term);
    });
  }
  resign(userId: string, date: IsoDate, reason: string) {
    const cur = this.current();
    req(cur && cur.userId === userId, "NOT_CURRENT", "only the current manager can resign");
    this.need(userId, "rotation:respond");
    text(reason, "reason");
    this.done(userId, "rotation.resign", cur!.id, { date });
    // The resignation does not end authority: the manager stays until the successor's handover completes.
    return runAsSystem(this.book, () => (this.st.candidacies.some((c) => ["proposed", "accepted", "appointed"].includes(c.status)) ? null : this.proposeNextFor(userId, date)));
  }
  private proposeNextFor(userId: string, date: IsoDate) {
    return this.proposeNext(userId, date, new Set());
  }
  extend(userId: string, months: number, evidence: string) {
    this.need(userId, "rotation:manage");
    const cur = this.current();
    req(cur, "NO_TERM", "no current term");
    req(Number.isSafeInteger(months) && months >= 1 && months <= 24, "INVALID_EXTENSION", "1-24 months");
    const why = text(evidence, "evidence");
    cur!.extendedMonths += months;
    this.done(userId, "rotation.extend", cur!.id, { months, evidence: why });
  }
  /** The day on which the current term ends, extensions included. */
  endsOn(): IsoDate | null {
    const cur = this.current();
    return cur ? addMonths(cur.from, this.st.policy.termMonths + cur.extendedMonths) : null;
  }
  /** Temporary delegation from the manager to a deputy, scoped and expiring. */
  delegate(userId: string, toUser: string, actions: Action[], until: IsoDate) {
    this.need(userId, "rotation:manage");
    req(actions.length > 0 && actions.every((a) => DELEGABLE.includes(a)), "NOT_DELEGABLE", "only delegable actions");
    const m = this.book.grantMembership(userId, { userId: toUser, role: "deputy", validFrom: this.today(), validTo: until, delegated: actions });
    const d = { id: this.id("DLG"), from: userId, to: toUser, actions, until, membershipId: m.id };
    this.st.delegations.push(d);
    this.done(userId, "rotation.delegate", d.id, { to: toUser });
    return clone(d);
  }
  /** Projected future schedule (estimate; actual terms need acceptance and handover). */
  schedule(from: IsoDate, count: number): { unit: string; from: string }[] {
    const out: { unit: string; from: string }[] = [];
    let after = this.current()?.unit;
    let idx = monthIndex(from.slice(0, 7));
    for (let i = 0; i < count; i++) {
      const d = `${monthFromIndex(idx)}-01`;
      const u = this.nextEligible(after, d);
      if (!u) break;
      out.push({ unit: u, from: d });
      after = u;
      idx += this.st.policy.termMonths;
    }
    return out;
  }
  reminders(on: IsoDate): { kind: string; ref: string; text: string }[] {
    const r: { kind: string; ref: string; text: string }[] = [];
    for (const c of this.st.candidacies) {
      if (c.status === "proposed") r.push({ kind: "candidate-answer", ref: c.id, text: `Owner of ${c.unit} has not answered yet` });
      if (c.status === "refused") r.push({ kind: "skip-approval", ref: c.id, text: `Refusal by ${c.unit} needs approval` });
      if (c.status === "accepted") r.push({ kind: "appointment", ref: c.id, text: `Appointment of ${c.unit} needs approval` });
      if (c.status === "appointed") {
        const h = this.st.handovers.find((x) => x.candidacyId === c.id);
        const missing = h?.items.filter((i) => !i.incoming || !i.outgoing).length ?? 0;
        if (missing) r.push({ kind: "handover", ref: c.id, text: `${missing} handover items need signatures` });
      }
    }
    const cur = this.current();
    if (cur) {
      const end = this.endsOn() as IsoDate;
      const soon = addMonths(on, 1);
      if (end <= soon && !this.st.candidacies.some((c) => ["proposed", "accepted", "appointed"].includes(c.status))) r.push({ kind: "term-ending", ref: cur.id, text: `Current term ends ${end}; propose the next manager` });
    }
    return r;
  }
}
