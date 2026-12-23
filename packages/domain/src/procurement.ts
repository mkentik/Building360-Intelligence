/**
 * Procurement (M28-M33): supplier registry, RFQs with sealed quotes, structured comparison,
 * approval of awards, verified savings, reviews and disputes, collective purchasing and marketplace.
 * The app never invents suppliers, prices, certifications or reviews, never contacts suppliers
 * and never awards automatically.
 */
import type { Book } from "./book";
import { DomainError } from "./errors";
import { Module, clone, req, text } from "./module";

export interface Qualification { kind: string; ref: string; validUntil: string; verifiedBy?: string; verifiedAt?: string }
export interface Vendor { id: string; name: string; categories: string[]; status: "candidate" | "approved" | "suspended"; source: "manual" | "invited" | "self-registered"; userIds: string[]; qualifications: Qualification[]; marketplace: boolean; addedBy: string }
export interface RfqItem { id: string; description: string; qty: number; unit: string }
export interface QuoteLine { itemId: string; priceMinor: number }
export interface Quote { id: string; rfqId: string; vendorId: string; submittedBy: string; at: string; lines: QuoteLine[]; annualMaintenanceMinor: number; warrantyMonths: number; contractMonths: number; startDays: number; notes: string; sourceDoc?: string }
export interface Rfq { id: string; title: string; category: string; items: RfqItem[]; invited: string[]; deadline: string; status: "draft" | "open" | "closed" | "award_pending" | "awarded" | "cancelled"; createdBy: string; baselineMinor?: number; baselineEvidence?: string; award?: { quoteId: string; requestedBy: string; justification: string; approvals: string[]; approvedAt?: string } }
export interface Review { id: string; vendorId: string; rfqId: string; by: string; rating: number; text: string; at: string; response?: string }
export interface Dispute { id: string; vendorId: string; rfqId: string; by: string; reason: string; status: "open" | "resolved" | "rejected"; resolution?: string }
interface PState { vendors: Vendor[]; rfqs: Rfq[]; quotes: Quote[]; reviews: Review[]; disputes: Dispute[]; collective: { id: string; item: string; units: number; buildingId: string; until: string }[]; approvalsRequired: number }

export class Procurement extends Module<PState> {
  constructor(book: Book) { super(book, "procurement", () => ({ vendors: [], rfqs: [], quotes: [], reviews: [], disputes: [], collective: [], approvalsRequired: 1 })); }
  addVendor(userId: string, v: { name: string; categories: string[]; source: Vendor["source"]; userIds?: string[]; marketplace?: boolean }): Vendor {
    this.need(userId, "vendor:manage");
    req(v.categories.length > 0, "CATEGORY_REQUIRED", "at least one category");
    const x: Vendor = { id: this.id("VEN"), name: text(v.name, "vendor name", 120), categories: v.categories.map((c) => text(c, "category", 60)), status: "candidate", source: v.source, userIds: v.userIds ?? [], qualifications: [], marketplace: !!v.marketplace, addedBy: userId };
    this.st.vendors.push(x);
    this.done(userId, "vendor.add", x.id);
    return clone(x);
  }
  /** A qualification counts only after a staff member checked the document. */
  addQualification(userId: string, vendorId: string, q: { kind: string; ref: string; validUntil: string }, verified: boolean) {
    this.need(userId, "vendor:manage", vendorId);
    const v = this.vendor(vendorId);
    v.qualifications.push({ kind: text(q.kind, "kind", 60), ref: text(q.ref, "reference", 120), validUntil: q.validUntil, ...(verified ? { verifiedBy: userId, verifiedAt: this.now() } : {}) });
    this.done(userId, "vendor.qualification", vendorId, { verified: verified ? 1 : 0 });
  }
  setVendorStatus(userId: string, vendorId: string, status: Vendor["status"]) {
    this.need(userId, "vendor:manage", vendorId);
    const v = this.vendor(vendorId);
    req(status !== "approved" || v.qualifications.some((q) => q.verifiedBy && q.validUntil >= this.today()), "UNVERIFIED", "approve only with at least one verified, valid qualification");
    v.status = status;
    this.done(userId, "vendor.status", vendorId, { status });
  }
  vendors(userId: string) { this.need(userId, "quote:read"); return clone(this.st.vendors); }
  /** RFQs without quote contents (quotes stay sealed until the deadline; read them with quotes()). */
  rfqs(userId: string) { this.need(userId, "quote:read"); return clone(this.st.rfqs); }
  private vendor(id: string) { const v = this.st.vendors.find((x) => x.id === id); if (!v) throw new DomainError("NOT_FOUND", "vendor not found"); return v; }
  createRfq(userId: string, input: { title: string; category: string; items: { description: string; qty: number; unit: string }[]; deadline: string; baselineMinor?: number; baselineEvidence?: string }): Rfq {
    this.need(userId, "rfq:manage");
    req(input.items.length > 0 && input.items.every((i) => Number.isSafeInteger(i.qty) && i.qty > 0), "INVALID_ITEMS", "items need positive integer quantities");
    req(input.baselineMinor === undefined || !!input.baselineEvidence?.trim(), "BASELINE_EVIDENCE", "a baseline price needs evidence (previous contract or invoice)");
    const r: Rfq = { id: this.id("RFQ"), title: text(input.title, "title", 200), category: text(input.category, "category", 60), deadline: input.deadline, invited: [], status: "draft", createdBy: userId,
      items: input.items.map((i) => ({ id: this.id("ITM"), description: text(i.description, "item", 300), qty: i.qty, unit: text(i.unit, "unit", 20) })),
      ...(input.baselineMinor !== undefined ? { baselineMinor: input.baselineMinor, baselineEvidence: input.baselineEvidence as string } : {}) };
    this.st.rfqs.push(r);
    this.done(userId, "rfq.create", r.id);
    return clone(r);
  }
  private rfq(id: string) { const r = this.st.rfqs.find((x) => x.id === id); if (!r) throw new DomainError("NOT_FOUND", "RFQ not found"); return r; }
  /** Invitations are recorded; sending them is a manual step outside the app (no automatic contact). */
  invite(userId: string, rfqId: string, vendorIds: string[]) {
    this.need(userId, "rfq:manage", rfqId);
    const r = this.rfq(rfqId);
    req(r.status === "draft" || r.status === "open", "INVALID_STATE", "RFQ is closed");
    for (const v of vendorIds) { const vend = this.vendor(v); req(vend.status !== "suspended", "SUSPENDED", "vendor suspended"); if (!r.invited.includes(v)) r.invited.push(v); }
    r.status = "open";
    this.done(userId, "rfq.invite", rfqId, { vendors: r.invited.length, delivery: "manual" });
    return { rfq: clone(r), note: "Invitations are not sent automatically. Share the RFQ with each supplier yourself." };
  }
  /** Quote by the vendor's own user, or entered by staff from a received document. Sealed until the deadline. */
  submitQuote(userId: string, rfqId: string, q: Omit<Quote, "id" | "rfqId" | "submittedBy" | "at">): Quote {
    const r = this.rfq(rfqId);
    const v = this.vendor(q.vendorId);
    const staff = this.book.can(userId, "rfq:manage");
    if (staff) req(!!q.sourceDoc?.trim(), "SOURCE_REQUIRED", "staff-entered quotes need the received document reference");
    else { this.need(userId, "quote:submit", rfqId); req(v.userIds.includes(userId), "NOT_VENDOR_USER", "you do not represent this vendor"); }
    req(r.status === "open" && this.now() < r.deadline, "CLOSED", "the RFQ is not accepting quotes");
    req(r.invited.includes(v.id), "NOT_INVITED", "vendor not invited");
    req(!this.st.quotes.some((x) => x.rfqId === rfqId && x.vendorId === v.id), "DUPLICATE_QUOTE", "one quote per vendor; withdraw to resubmit");
    for (const l of q.lines) req(r.items.some((i) => i.id === l.itemId) && Number.isSafeInteger(l.priceMinor) && l.priceMinor >= 0, "INVALID_LINE", "invalid quote line");
    for (const n of [q.annualMaintenanceMinor, q.warrantyMonths, q.contractMonths, q.startDays]) req(Number.isSafeInteger(n) && n >= 0, "INVALID_TERMS", "terms are non-negative integers");
    const quote: Quote = { ...clone(q), notes: q.notes ? text(q.notes, "notes", 2000) : "", id: this.id("QUO"), rfqId, submittedBy: userId, at: this.now() };
    this.st.quotes.push(quote);
    this.done(userId, "quote.submit", quote.id, { rfq: rfqId });
    return clone(quote);
  }
  /** Before the deadline staff see only how many quotes arrived (sealed bids). */
  quotes(userId: string, rfqId: string) {
    const r = this.rfq(rfqId);
    if (!this.book.can(userId, "quote:read")) { this.need(userId, "quote:submit", rfqId); return clone(this.st.quotes.filter((q) => q.rfqId === rfqId && q.submittedBy === userId)); }
    const list = this.st.quotes.filter((q) => q.rfqId === rfqId);
    if (this.now() < r.deadline) return { sealed: true as const, count: list.length };
    return clone(list);
  }
  close(userId: string, rfqId: string) {
    this.need(userId, "rfq:manage", rfqId);
    const r = this.rfq(rfqId);
    req(r.status === "open", "INVALID_STATE", "RFQ not open");
    req(this.now() >= r.deadline, "BEFORE_DEADLINE", "quotes stay sealed until the deadline");
    r.status = "closed";
    this.done(userId, "rfq.close", rfqId);
  }
  /** Structured comparison; ranking by total cost over the contract period among complete quotes. */
  compare(userId: string, rfqId: string, years = 5) {
    this.need(userId, "quote:read", rfqId);
    const r = this.rfq(rfqId);
    req(["closed", "award_pending", "awarded"].includes(r.status), "INVALID_STATE", "compare after closing");
    const rows = this.st.quotes.filter((q) => q.rfqId === rfqId).map((q) => {
      const v = this.vendor(q.vendorId);
      const price = r.items.reduce((s, i) => s + (q.lines.find((l) => l.itemId === i.id)?.priceMinor ?? 0) * i.qty, 0);
      const missing = r.items.filter((i) => !q.lines.some((l) => l.itemId === i.id)).map((i) => i.description);
      const validQ = v.qualifications.filter((x) => x.verifiedBy && x.validUntil >= this.today());
      const flags = [...(missing.length ? [`missing: ${missing.join(", ")}`] : []), ...(validQ.length ? [] : ["no verified qualification"]), ...(v.status !== "approved" ? [`vendor ${v.status}`] : [])];
      return { quoteId: q.id, vendor: v.name, priceMinor: price, totalCostMinor: price + q.annualMaintenanceMinor * years, warrantyMonths: q.warrantyMonths, contractMonths: q.contractMonths, startDays: q.startDays, complete: missing.length === 0, flags, rank: 0 };
    });
    const ranked = rows.filter((x) => x.complete).sort((a, b) => a.totalCostMinor - b.totalCostMinor || b.warrantyMonths - a.warrantyMonths);
    ranked.forEach((x, i) => (x.rank = i + 1));
    return { rows, years, note: "Comparison only. The lowest cost is not an automatic award." };
  }
  requestAward(userId: string, rfqId: string, quoteId: string, justification: string) {
    this.need(userId, "rfq:manage", rfqId);
    const r = this.rfq(rfqId);
    req(r.status === "closed", "INVALID_STATE", "close the RFQ first");
    req(this.st.quotes.some((q) => q.id === quoteId && q.rfqId === rfqId), "NOT_FOUND", "quote not found");
    r.award = { quoteId, requestedBy: userId, justification: text(justification, "justification"), approvals: [] };
    r.status = "award_pending";
    this.done(userId, "award.request", rfqId);
  }
  approveAward(userId: string, rfqId: string) {
    this.need(userId, "award:approve", rfqId);
    const r = this.rfq(rfqId);
    req(r.status === "award_pending" && r.award, "INVALID_STATE", "no award pending");
    req(r.award!.requestedBy !== userId && !r.award!.approvals.includes(userId), "SELF_APPROVAL", "a different person must approve");
    r.award!.approvals.push(userId);
    if (r.award!.approvals.length >= this.st.approvalsRequired) { r.status = "awarded"; r.award!.approvedAt = this.now(); }
    this.done(userId, "award.approve", rfqId);
    return clone(r);
  }
  /** Savings count as verified only with an evidenced baseline. */
  savings(userId: string, rfqId: string) {
    this.need(userId, "quote:read", rfqId);
    const r = this.rfq(rfqId);
    req(r.status === "awarded" && r.award, "INVALID_STATE", "not awarded");
    const q = this.st.quotes.find((x) => x.id === r.award!.quoteId) as Quote;
    const price = r.items.reduce((s, i) => s + (q.lines.find((l) => l.itemId === i.id)?.priceMinor ?? 0) * i.qty, 0);
    if (r.baselineMinor === undefined) return { verified: false as const, awardedMinor: price, note: "No evidenced baseline: savings not claimed" };
    return { verified: true as const, awardedMinor: price, baselineMinor: r.baselineMinor, savingsMinor: r.baselineMinor - price, evidence: r.baselineEvidence };
  }
  /** Reviews only from members of a building that awarded work to the vendor. */
  review(userId: string, rfqId: string, rating: number, body: string): Review {
    this.need(userId, "review:write", rfqId);
    const r = this.rfq(rfqId);
    req(r.status === "awarded" && r.award, "NOT_AWARDED", "reviews only for awarded work");
    req(Number.isSafeInteger(rating) && rating >= 1 && rating <= 5, "INVALID_RATING", "rating 1-5");
    const vendorId = (this.st.quotes.find((q) => q.id === r.award!.quoteId) as Quote).vendorId;
    req(!this.st.reviews.some((x) => x.by === userId && x.rfqId === rfqId), "DUPLICATE_REVIEW", "one review per job");
    const rv: Review = { id: this.id("REV"), vendorId, rfqId, by: userId, rating, text: text(body, "review", 2000), at: this.now() };
    this.st.reviews.push(rv);
    this.done(userId, "review.write", rv.id);
    return clone(rv);
  }
  respond(userId: string, reviewId: string, response: string) {
    const rv = this.st.reviews.find((x) => x.id === reviewId);
    if (!rv) throw new DomainError("NOT_FOUND", "review not found");
    req(this.vendor(rv.vendorId).userIds.includes(userId), "NOT_VENDOR_USER", "only the vendor responds");
    rv.response = text(response, "response", 2000);
    this.done(userId, "review.respond", reviewId);
  }
  openDispute(userId: string, rfqId: string, reason: string) {
    this.need(userId, "rfq:manage", rfqId);
    const r = this.rfq(rfqId);
    req(r.award, "NOT_AWARDED", "no awarded vendor");
    req(!this.st.disputes.some((x) => x.rfqId === rfqId && x.status === "open"), "DISPUTE_OPEN", "a dispute is already open for this request");
    const d: Dispute = { id: this.id("DSP"), vendorId: (this.st.quotes.find((q) => q.id === r.award!.quoteId) as Quote).vendorId, rfqId, by: userId, reason: text(reason, "reason"), status: "open" };
    this.st.disputes.push(d);
    this.done(userId, "dispute.open", d.id);
    return clone(d);
  }
  disputes(userId: string): Dispute[] { this.need(userId, "quote:read"); return clone(this.st.disputes); }
  resolveDispute(userId: string, id: string, accept: boolean, resolution: string) {
    this.need(userId, "award:approve", id);
    const d = this.st.disputes.find((x) => x.id === id);
    if (!d || d.status !== "open") throw new DomainError("NOT_OPEN", "dispute not open");
    req(d.by !== userId, "SEGREGATION", "another person decides a dispute than the one who opened it");
    d.resolution = text(resolution, "resolution"); d.status = accept ? "resolved" : "rejected";
    this.done(userId, "dispute.close", id);
  }
  /** Interest in a collective purchase (aggregated across buildings by the platform, anonymised). */
  collectiveInterest(userId: string, item: string, units: number, until: string) {
    this.need(userId, "rfq:manage");
    req(Number.isSafeInteger(units) && units > 0, "INVALID_UNITS", "positive units");
    const c = { id: this.id("COL"), item: text(item, "item", 200), units, buildingId: this.book.info().buildingId, until };
    this.st.collective.push(c);
    this.done(userId, "collective.interest", c.id);
    return clone(c);
  }
  collective() { return clone(this.st.collective); }
  /** Marketplace shows approved vendors with real reviews only; averages need at least 3 reviews. */
  marketplace(category?: string) {
    return this.st.vendors.filter((v) => v.marketplace && v.status === "approved" && (!category || v.categories.includes(category))).map((v) => {
      const rs = this.st.reviews.filter((r) => r.vendorId === v.id);
      const verifiedQ = v.qualifications.filter((q) => q.verifiedBy && q.validUntil >= this.today()).map((q) => q.kind);
      return { id: v.id, name: v.name, categories: [...v.categories], verifiedQualifications: verifiedQ, reviewCount: rs.length, averageRatingX100: rs.length >= 3 ? Number((BigInt(rs.reduce((s, r) => s + r.rating, 0)) * 100n) / BigInt(rs.length)) : null };
    });
  }
}
