/**
 * Equipment and maintenance (M23-M27): asset register with QR payloads, service plans by calendar,
 * runtime or meter, work orders with contractor assignment, evidence and costs, contracts,
 * compliance deadlines, spare parts, bookings and parking.
 */
import type { Book } from "./book";
import { DomainError } from "./errors";
import { Module, clone, req, text } from "./module";
import { addMonths, daysBetween, type IsoDate } from "./dates";

export interface Asset { id: string; type: string; name: string; facilityId?: string; manufacturer?: string; model?: string; serial?: string; installed?: string; warrantyUntil?: string; location: string; status: "active" | "out_of_service" | "retired"; runtimeHours: number; meter: number; lifecycleYears?: number; retired?: { at: string; by: string; reason: string } }
export interface Plan { id: string; assetId: string; task: string; trigger: { kind: "calendar"; everyMonths: number } | { kind: "runtime"; everyHours: number } | { kind: "meter"; everyUnits: number }; lastDone?: string; lastRuntime?: number; lastMeter?: number; compliance: boolean }
export interface WorkOrder { id: string; title: string; assetId?: string; planId?: string; incidentId?: string; status: "open" | "assigned" | "in_progress" | "done" | "verified" | "cancelled"; contractor?: string; due?: string; costMinor: number; evidence: string[]; log: { at: string; by: string; note: string }[]; priority: "low" | "normal" | "high" | "urgent" }
export interface Contract {
  id: string; vendor: string; subject: string; starts: string; ends: string; noticeDays: number; amountMinor: number; autoRenew: boolean;
  /** M34-05: yearly price rise written in the contract, in basis points, with the clause that allows it. */
  escalator?: { bpPerYear: number; clause: string };
  /** M34-06: what the supplier must do, ticked off with a date and a person. */
  scope?: { item: string; doneAt?: string; doneBy?: string }[];
  /** M34-07 */
  warranty?: { until: string; terms: string };
  /** M34-08: a contract ends with evidence; the record stays. */
  termination?: { at: string; by: string; reason: string; evidence: string };
}
export interface Part { id: string; name: string; assetType: string; qty: number; minQty: number }
export interface Booking { id: string; facilityId: string; unit: string; by: string; from: string; to: string; status: "confirmed" | "cancelled" }
export interface ParkingSpot { id: string; label: string; unit?: string }
interface MState { readings?: { assetId: string; at: string; by: string; runtimeHours: number; addedHours: number; meter: number }[]; assets: Asset[]; plans: Plan[]; workOrders: WorkOrder[]; contracts: Contract[]; parts: Part[]; bookings: Booking[]; spots: ParkingSpot[]; bookingRules: Record<string, { maxHours: number; maxPerUnitPerWeek: number; openHour: number; closeHour: number }> }

export class Maintenance extends Module<MState> {
  constructor(book: Book) { super(book, "maintenance", () => ({ assets: [], plans: [], workOrders: [], contracts: [], parts: [], bookings: [], spots: [], bookingRules: {} })); }
  addAsset(userId: string, a: Omit<Asset, "id" | "status" | "runtimeHours" | "meter">): Asset {
    this.need(userId, "asset:manage");
    const asset: Asset = { ...clone(a), type: text(a.type, "type", 60), name: text(a.name, "name", 120), location: text(a.location, "location", 120), id: this.id("AST"), status: "active", runtimeHours: 0, meter: 0 };
    this.st.assets.push(asset);
    this.done(userId, "asset.add", asset.id);
    return clone(asset);
  }
  /** Retire an asset with a reason. It leaves due lists and the lifecycle estimate; the record and its history stay. Open work orders must be closed first. */
  retireAsset(userId: string, assetId: string, reason: string): Asset {
    this.need(userId, "asset:manage", assetId);
    const a = this.asset(assetId);
    if (a.status === "retired") throw new DomainError("ALREADY_RETIRED", "the asset is already retired");
    if (this.st.workOrders.some((w) => w.assetId === assetId && !["done", "verified", "cancelled"].includes(w.status))) throw new DomainError("OPEN_WORK_ORDERS", "close or cancel the open work orders of this asset first");
    const why = text(reason, "reason", 500); // validate before any change
    a.status = "retired";
    a.retired = { at: this.now(), by: userId, reason: why };
    this.done(userId, "asset.retire", assetId);
    return clone(a);
  }
  assets(userId: string) { this.need(userId, "asset:read"); return clone(this.st.assets); }
  /** QR payload: building and asset id only (no personal data). The scanner resolves it after login. */
  qrPayload(assetId: string): string {
    const a = this.asset(assetId);
    return `b360://asset/${encodeURIComponent(this.book.info().buildingId)}/${a.id}`;
  }
  private asset(id: string) { const a = this.st.assets.find((x) => x.id === id); if (!a) throw new DomainError("NOT_FOUND", "asset not found"); return a; }
  recordReading(userId: string, assetId: string, runtimeHours: number, meter: number) {
    this.need(userId, "asset:manage", assetId);
    const a = this.asset(assetId);
    req(Number.isSafeInteger(runtimeHours) && runtimeHours >= a.runtimeHours && Number.isSafeInteger(meter) && meter >= a.meter, "READING_BACKWARDS", "readings cannot go backwards");
    req(a.status !== "retired", "ASSET_RETIRED", "the asset is retired");
    (this.st.readings ??= []).push({ assetId, at: this.now(), by: userId, runtimeHours, addedHours: runtimeHours - a.runtimeHours, meter });
    a.runtimeHours = runtimeHours; a.meter = meter;
    this.done(userId, "asset.reading", assetId, { runtimeHours, meter });
  }
  /** M51-01: every reading, oldest first, with the hours since the one before. */
  readings(userId: string, assetId: string) { this.need(userId, "asset:read"); return clone((this.st.readings ?? []).filter((r) => r.assetId === assetId)); }
  addPlan(userId: string, p: Omit<Plan, "id">): Plan {
    this.need(userId, "asset:manage");
    this.asset(p.assetId);
    const every = p.trigger.kind === "calendar" ? p.trigger.everyMonths : p.trigger.kind === "runtime" ? p.trigger.everyHours : p.trigger.everyUnits;
    req(Number.isSafeInteger(every) && every > 0, "INVALID_INTERVAL", "interval must be a positive integer");
    const plan: Plan = { ...clone(p), task: text(p.task, "task", 200), id: this.id("PLAN") };
    this.st.plans.push(plan);
    this.done(userId, "plan.add", plan.id);
    return clone(plan);
  }
  /** Plans that are due on `on`, with the reason. Verified: based on recorded dates and readings. */
  due(on: string) {
    const out: { plan: Plan; reason: string; overdue: boolean; compliance: boolean }[] = [];
    for (const p of this.st.plans) {
      const a = this.asset(p.assetId);
      if (a.status === "retired") continue;
      if (p.trigger.kind === "calendar") {
        const next = p.lastDone ? addMonths(p.lastDone, p.trigger.everyMonths) : a.installed ? addMonths(a.installed, p.trigger.everyMonths) : on;
        if (next <= addMonths(on, 1)) out.push({ plan: clone(p), reason: `due ${next}`, overdue: next < on, compliance: p.compliance });
      } else if (p.trigger.kind === "runtime") {
        const since = a.runtimeHours - (p.lastRuntime ?? 0);
        if (since * 10 >= p.trigger.everyHours * 9) out.push({ plan: clone(p), reason: `${since} h since last service`, overdue: since >= p.trigger.everyHours, compliance: p.compliance });
      } else {
        const since = a.meter - (p.lastMeter ?? 0);
        if (since * 10 >= p.trigger.everyUnits * 9) out.push({ plan: clone(p), reason: `${since} units since last service`, overdue: since >= p.trigger.everyUnits, compliance: p.compliance });
      }
    }
    return out;
  }
  createWorkOrder(userId: string, w: { title: string; assetId?: string; planId?: string; incidentId?: string; due?: string; priority?: WorkOrder["priority"] }): WorkOrder {
    this.need(userId, "workorder:manage");
    if (w.assetId) this.asset(w.assetId);
    const wo: WorkOrder = { id: this.id("WO"), title: text(w.title, "title", 200), status: "open", costMinor: 0, evidence: [], log: [{ at: this.now(), by: userId, note: "created" }], priority: w.priority ?? "normal",
      ...(w.assetId ? { assetId: w.assetId } : {}), ...(w.planId ? { planId: w.planId } : {}), ...(w.incidentId ? { incidentId: w.incidentId } : {}), ...(w.due ? { due: w.due } : {}) };
    this.st.workOrders.push(wo);
    this.done(userId, "workorder.create", wo.id);
    return clone(wo);
  }
  private wo(id: string) { const w = this.st.workOrders.find((x) => x.id === id); if (!w) throw new DomainError("NOT_FOUND", "work order not found"); return w; }
  assign(userId: string, id: string, contractorUserId: string) {
    this.need(userId, "workorder:manage", id);
    req(this.book.rolesOf(contractorUserId).includes("contractor"), "NOT_CONTRACTOR", "assignee must be a contractor member");
    const w = this.wo(id);
    w.contractor = contractorUserId; w.status = "assigned";
    w.log.push({ at: this.now(), by: userId, note: `assigned to ${contractorUserId}` });
    this.done(userId, "workorder.assign", id);
  }
  /** Contractors see only their own assignments. */
  /** Cancel a work order that is not finished. The log keeps who cancelled it and why. */
  cancelWorkOrder(userId: string, id: string, reason: string) {
    this.need(userId, "workorder:manage");
    const w = this.st.workOrders.find((x) => x.id === id);
    if (!w) throw new DomainError("NOT_FOUND", "work order not found");
    if (["done", "verified", "cancelled"].includes(w.status)) throw new DomainError("INVALID_STATE", "this work order is already finished");
    const why = text(reason, "reason", 500); // validate before any change
    w.status = "cancelled";
    w.log.push({ at: this.now(), by: userId, note: `cancelled: ${why}` });
    this.done(userId, "workorder.cancel", id);
    return clone(w);
  }
  myWorkOrders(userId: string) {
    if (this.book.can(userId, "workorder:manage")) return clone(this.st.workOrders);
    this.need(userId, "workorder:read:assigned");
    return clone(this.st.workOrders.filter((w) => w.contractor === userId));
  }
  progress(userId: string, id: string, status: "in_progress" | "done", note: string, evidenceDocIds: string[] = [], costMinor?: number) {
    const w = this.wo(id);
    const staff = this.book.can(userId, "workorder:manage");
    if (!staff) { this.need(userId, "workorder:update:assigned", id); req(w.contractor === userId, "NOT_ASSIGNED", "not your work order"); }
    req(["assigned", "in_progress", "open"].includes(w.status), "INVALID_STATE", "work order is closed");
    req(status !== "done" || evidenceDocIds.length > 0 || staff, "EVIDENCE_REQUIRED", "completion needs evidence (photo or report)");
    const why = text(note, "note", 1000);
    if (costMinor !== undefined) { req(Number.isSafeInteger(costMinor) && costMinor >= 0, "INVALID_COST", "cost in cents"); w.costMinor = costMinor; }
    w.status = status; w.evidence.push(...evidenceDocIds);
    w.log.push({ at: this.now(), by: userId, note: why });
    this.done(userId, "workorder.progress", id, { status });
  }
  /** Staff verify completed work; plan counters reset from verified completion only. */
  verify(userId: string, id: string) {
    this.need(userId, "workorder:manage", id);
    const w = this.wo(id);
    req(w.status === "done", "NOT_DONE", "only completed work can be verified");
    w.status = "verified";
    if (w.planId) { const p = this.st.plans.find((x) => x.id === w.planId); const a = p ? this.asset(p.assetId) : undefined; if (p && a) { p.lastDone = this.today(); p.lastRuntime = a.runtimeHours; p.lastMeter = a.meter; } }
    w.log.push({ at: this.now(), by: userId, note: "verified" });
    this.done(userId, "workorder.verify", id, { costMinor: w.costMinor });
  }
  assetHistory(userId: string, assetId: string) {
    this.need(userId, "asset:read");
    const wos = this.st.workOrders.filter((w) => w.assetId === assetId);
    return { asset: clone(this.asset(assetId)), workOrders: clone(wos), totalCostMinor: wos.reduce((s, w) => s + w.costMinor, 0) };
  }
  addContract(userId: string, c: Omit<Contract, "id">) {
    this.need(userId, "asset:manage");
    req(c.ends > c.starts, "INVALID_RANGE", "end after start");
    const x = { ...clone(c), vendor: text(c.vendor, "vendor", 120), subject: text(c.subject, "subject", 200), id: this.id("CTR") };
    this.st.contracts.push(x);
    this.done(userId, "contract.add", x.id);
    return clone(x);
  }
  private contract(id: string): Contract { const c = this.st.contracts.find((x) => x.id === id); if (!c) throw new DomainError("NOT_FOUND", "contract not found"); return c; }
  private openContract(id: string): Contract { const c = this.contract(id); req(!c.termination, "CONTRACT_TERMINATED", "this contract is terminated"); return c; }
  setEscalator(userId: string, contractId: string, bpPerYear: number, clause: string): Contract {
    this.need(userId, "asset:manage");
    const c = this.openContract(contractId);
    req(Number.isSafeInteger(bpPerYear) && bpPerYear >= 0 && bpPerYear <= 5000, "INVALID_RATE", "the yearly rise is 0 to 5000 basis points");
    c.escalator = { bpPerYear, clause: text(clause, "contract clause", 500) };
    this.done(userId, "contract.escalator", contractId, { bpPerYear });
    return clone(c);
  }
  /** Price on a date: the base amount raised once for each full contract year, rounded down to the cent at each step. No clause, no rise. */
  priceOn(contractId: string, on: string): number {
    const c = this.contract(contractId);
    if (!c.escalator || on < c.starts) return c.amountMinor;
    const years = Math.max(0, Number(on.slice(0, 4)) - Number(c.starts.slice(0, 4)) - (on.slice(5) < c.starts.slice(5) ? 1 : 0));
    let a = BigInt(c.amountMinor);
    for (let i = 0; i < years; i++) a = (a * BigInt(10000 + c.escalator.bpPerYear)) / 10000n;
    return Number(a);
  }
  setScope(userId: string, contractId: string, items: string[]): Contract {
    this.need(userId, "asset:manage");
    const c = this.openContract(contractId);
    req(items.length > 0 && items.length <= 50 && new Set(items).size === items.length, "INVALID_SCOPE", "1 to 50 different scope items");
    c.scope = items.map((i) => ({ item: text(i, "scope item", 200) }));
    this.done(userId, "contract.scope", contractId, { items: items.length });
    return clone(c);
  }
  tickScope(userId: string, contractId: string, item: string): Contract {
    this.need(userId, "asset:manage");
    const c = this.openContract(contractId);
    const s = c.scope?.find((x) => x.item === item);
    if (!s) throw new DomainError("NOT_FOUND", "scope item not found");
    req(!s.doneAt, "ALREADY_DONE", "this item is already ticked off");
    s.doneAt = this.today(); s.doneBy = userId;
    this.done(userId, "contract.scope.done", contractId);
    return clone(c);
  }
  scopeProgress(contractId: string) { const s = this.contract(contractId).scope ?? []; return { done: s.filter((x) => x.doneAt).length, total: s.length, open: s.filter((x) => !x.doneAt).map((x) => x.item) }; }
  setWarranty(userId: string, contractId: string, until: string, terms: string): Contract {
    this.need(userId, "asset:manage");
    const c = this.openContract(contractId);
    req(/^\d{4}-\d{2}-\d{2}$/.test(until) && until > c.starts, "INVALID_RANGE", "the warranty ends after the contract starts");
    c.warranty = { until, terms: text(terms, "warranty terms", 1000) };
    this.done(userId, "contract.warranty", contractId);
    return clone(c);
  }
  terminateContract(userId: string, contractId: string, reason: string, evidence: string): Contract {
    this.need(userId, "asset:manage");
    const c = this.openContract(contractId);
    const r = text(reason, "reason", 500); const e = text(evidence, "termination evidence (notice, agreement or court decision)", 500);
    c.termination = { at: this.now(), by: userId, reason: r, evidence: e };
    c.autoRenew = false;
    this.done(userId, "contract.terminate", contractId);
    return clone(c);
  }
  /** Contract expiry, warranty and notice-period alerts. */
  alerts(on: string) {
    const r: { kind: string; ref: string; date: string; text: string }[] = [];
    const t = Date.parse(on);
    const days = (d: string) => (Date.parse(d) - t) / 86400000;
    for (const c of this.st.contracts.filter((x) => !x.termination)) {
      const notice = new Date(Date.parse(c.ends) - c.noticeDays * 86400000).toISOString().slice(0, 10);
      if (days(notice) <= 30 && days(c.ends) >= 0) r.push({ kind: c.autoRenew ? "auto-renewal" : "contract-expiry", ref: c.id, date: notice, text: `${c.subject}: decide by ${notice}` });
    }
    for (const a of this.st.assets) if (a.warrantyUntil && days(a.warrantyUntil) >= 0 && days(a.warrantyUntil) <= 60) r.push({ kind: "warranty", ref: a.id, date: a.warrantyUntil, text: `${a.name} warranty ends` });
    for (const p of this.st.parts) if (p.qty <= p.minQty) r.push({ kind: "spare-part", ref: p.id, date: on, text: `${p.name}: ${p.qty} left` });
    for (const d of this.due(on)) if (d.compliance) r.push({ kind: "compliance", ref: d.plan.id, date: on, text: `${d.plan.task}: ${d.reason}` });
    return r;
  }
  contracts(userId: string) { this.need(userId, "workorder:manage"); return clone(this.st.contracts); }
  parts(userId: string) { this.need(userId, "workorder:manage"); return clone(this.st.parts); }
  addPart(userId: string, p: Omit<Part, "id">) {
    this.need(userId, "asset:manage");
    req(Number.isSafeInteger(p.qty) && p.qty >= 0 && Number.isSafeInteger(p.minQty) && p.minQty >= 0, "INVALID_QTY", "quantities are integers");
    const x = { ...clone(p), name: text(p.name, "name", 120), id: this.id("PART") };
    this.st.parts.push(x);
    this.done(userId, "part.add", x.id);
    return clone(x);
  }
  useParts(userId: string, id: string, qty: number) {
    this.need(userId, "workorder:manage");
    const p = this.st.parts.find((x) => x.id === id);
    if (!p) throw new DomainError("NOT_FOUND", "part not found");
    req(Number.isSafeInteger(qty) && qty > 0 && qty <= p.qty, "INSUFFICIENT_STOCK", "not enough stock");
    p.qty -= qty;
    this.done(userId, "part.use", id, { qty });
  }
  /** Lifecycle: assets near the end of their expected life (estimate based on install date). */
  lifecycle(on: string) {
    return this.st.assets.filter((a) => a.status !== "retired" && a.installed && a.lifecycleYears).map((a) => {
      const endYear = Number((a.installed as string).slice(0, 4)) + (a.lifecycleYears as number);
      return { assetId: a.id, name: a.name, expectedReplacementYear: endYear, yearsLeft: endYear - Number(on.slice(0, 4)), label: "Estimate" };
    });
  }
  setBookingRule(userId: string, facilityId: string, rule: MState["bookingRules"][string]) {
    this.need(userId, "booking:manage");
    req(rule.openHour >= 0 && rule.closeHour <= 24 && rule.openHour < rule.closeHour && rule.maxHours >= 1, "INVALID_RULE", "invalid booking rule");
    this.st.bookingRules[facilityId] = clone(rule);
    this.done(userId, "booking.rule", facilityId);
  }
  reserve(userId: string, facilityId: string, unit: string, from: string, to: string): Booking {
    this.need(userId, "booking:create");
    req(this.book.can(userId, "booking:manage") || this.book.unitsOf(userId).includes(unit), "NOT_YOUR_UNIT", "book for your own unit");
    const rule = this.st.bookingRules[facilityId];
    if (!rule) throw new DomainError("NOT_BOOKABLE", "this facility has no booking rules");
    const f = Date.parse(from), t = Date.parse(to);
    req(Number.isFinite(f) && Number.isFinite(t) && t > f, "INVALID_RANGE", "invalid time range");
    const hours = (t - f) / 3600000;
    req(hours <= rule.maxHours, "TOO_LONG", `at most ${rule.maxHours} hours`);
    const h1 = new Date(f).getUTCHours(), h2 = new Date(t).getUTCHours() || 24;
    req(h1 >= rule.openHour && h2 <= rule.closeHour, "CLOSED_HOURS", "outside opening hours");
    req(!this.st.bookings.some((b) => b.facilityId === facilityId && b.status === "confirmed" && Date.parse(b.from) < t && f < Date.parse(b.to)), "SLOT_TAKEN", "this slot is taken");
    // No seven days in a row may hold more than the limit, whichever booking was made first. The server applies the same rule.
    const own = this.st.bookings.filter((b) => b.facilityId === facilityId && b.unit === unit && b.status === "confirmed").map((b) => daysBetween(from.slice(0, 10) as IsoDate, b.from.slice(0, 10) as IsoDate));
    const count = Math.max(...[0, 1, 2, 3, 4, 5, 6].map((g) => own.filter((x) => x >= -g && x <= 6 - g).length));
    req(count < rule.maxPerUnitPerWeek, "LIMIT", "weekly booking limit reached");
    const b: Booking = { id: this.id("BKG"), facilityId, unit, by: userId, from, to, status: "confirmed" };
    this.st.bookings.push(b);
    this.done(userId, "booking.create", b.id);
    return clone(b);
  }
  cancelBooking(userId: string, id: string) {
    const b = this.st.bookings.find((x) => x.id === id);
    if (!b) throw new DomainError("NOT_FOUND", "booking not found");
    req(b.by === userId || this.book.can(userId, "booking:manage"), "NOT_YOURS", "not your booking");
    req(b.status !== "cancelled", "ALREADY_CANCELLED", "the booking is already cancelled");
    req(b.from.slice(0, 10) >= this.today(), "PAST_BOOKING", "a booking of a past day stays");
    b.status = "cancelled";
    this.done(userId, "booking.cancel", id);
  }
  /** Residents see slots as busy/free, not who booked (privacy). */
  bookings(userId: string, facilityId: string) {
    const staff = this.book.can(userId, "booking:manage");
    return this.st.bookings.filter((b) => b.facilityId === facilityId && b.status === "confirmed").map((b) => (staff || this.book.unitsOf(userId).includes(b.unit) ? clone(b) : { id: b.id, facilityId, from: b.from, to: b.to, status: b.status, unit: "", by: "" }));
  }
  addSpot(userId: string, label: string, unit?: string) {
    this.need(userId, "booking:manage");
    const s = { id: this.id("PRK"), label: text(label, "label", 40), ...(unit ? { unit } : {}) };
    this.st.spots.push(s);
    this.done(userId, "parking.add", s.id);
    return clone(s);
  }
  spots(userId: string) { this.need(userId, "asset:read"); return clone(this.st.spots); }
}
