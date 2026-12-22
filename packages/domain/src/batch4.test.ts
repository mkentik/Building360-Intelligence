import { describe, expect, it } from "vitest";
import { Community } from "./community";
import { Maintenance } from "./maintenance";
import { equalRule, makeBook } from "./fixtures";

function withServices() {
  const x = makeBook();
  x.book.defineService("mgr", { id: "clean", labels: { el: "Καθαριότητα", en: "Cleaning" }, category: "operations", payer: "owner", payableTo: "supplier", rule: equalRule() });
  x.book.defineService("mgr", { id: "lift", labels: { el: "Ανελκυστήρας", en: "Lift" }, category: "operations", payer: "owner", payableTo: "supplier", rule: equalRule() });
  return x;
}

describe("M07-04 split invoice", () => {
  it("drafts every part under one invoice group, and the parts must add up", () => {
    const { book } = withServices();
    const parts = book.draftSplitExpense("mgr", { month: "2027-02", totalMinor: 30000, date: "2027-02-01", description: "Combined invoice", evidence: "SYN-INV-9", parts: [{ serviceId: "clean", amountMinor: 20000 }, { serviceId: "lift", amountMinor: 10000 }] });
    expect(parts).toHaveLength(2);
    expect(new Set(parts.map((p) => p.invoiceGroup)).size).toBe(1);
    expect(() => book.draftSplitExpense("mgr", { month: "2027-02", totalMinor: 30000, date: "2027-02-01", description: "x", evidence: "y", parts: [{ serviceId: "clean", amountMinor: 20000 }, { serviceId: "lift", amountMinor: 9999 }] })).toThrowError(expect.objectContaining({ code: "SPLIT_SUM_MISMATCH" }));
  });
  it("is all or nothing: an unknown service leaves no half-drafted invoice", () => {
    const { book } = withServices();
    const before = book.snapshot().expenses.length;
    expect(() => book.draftSplitExpense("mgr", { month: "2027-02", totalMinor: 300, date: "2027-02-01", description: "x", evidence: "y", parts: [{ serviceId: "clean", amountMinor: 100 }, { serviceId: "nope", amountMinor: 200 }] })).toThrow();
    expect(book.snapshot().expenses.length).toBe(before);
  });
});

describe("M07-06 approval thresholds", () => {
  it("blocks publishing until a second person approves; the drafter cannot approve", () => {
    const { book } = withServices();
    book.setApprovalThreshold("mgr", 50000, "Assembly 2027-01");
    book.draftExpense("treas", { serviceId: "clean", month: "2027-02", amountMinor: 60000, description: "Big job", evidence: "SYN-1", date: "2027-02-02" });
    book.draftExpense("treas", { serviceId: "lift", month: "2027-02", amountMinor: 1000, description: "Small", evidence: "SYN-2", date: "2027-02-02" });
    const id = book.pendingApprovals("mgr", "2027-02");
    expect(id).toHaveLength(1);
    const pv = book.previewPeriod("mgr", "2027-02");
    expect(() => book.publishPeriod("mgr", "2027-02", pv.token, "k1")).toThrowError(expect.objectContaining({ code: "APPROVAL_REQUIRED" }));
    expect(() => book.approveExpense("treas", id[0]!.id, "ok")).toThrowError(expect.objectContaining({ code: "SEPARATION_OF_DUTIES" }));
    expect(() => book.approveExpense("own1", id[0]!.id, "ok")).toThrow();
    book.approveExpense("mgr", id[0]!.id, "Checked against the quote");
    expect(() => book.approveExpense("mgr", id[0]!.id, "again")).toThrowError(expect.objectContaining({ code: "ALREADY_APPROVED" }));
    const pv2 = book.previewPeriod("mgr", "2027-02");
    expect(book.publishPeriod("mgr", "2027-02", pv2.token, "k2").chargeIds.length).toBeGreaterThan(0);
  });
  it("without a threshold nothing changes", () => {
    const { book } = withServices();
    book.draftExpense("mgr", { serviceId: "clean", month: "2027-02", amountMinor: 999999, description: "x", evidence: "SYN-1", date: "2027-02-02" });
    const pv = book.previewPeriod("mgr", "2027-02");
    expect(() => book.publishPeriod("mgr", "2027-02", pv.token, "k")).not.toThrow();
  });
});

describe("M34 contracts", () => {
  const base = { vendor: "Lift Co (synthetic)", subject: "Lift service", starts: "2026-03-01", ends: "2029-03-01", noticeDays: 60, amountMinor: 100000, autoRenew: true };
  it("escalator needs a clause and raises the price once per full year", () => {
    const { book } = makeBook(); const m = new Maintenance(book);
    const c = m.addContract("mgr", base);
    expect(m.priceOn(c.id, "2028-03-01")).toBe(100000);
    m.setEscalator("mgr", c.id, 300, "Clause 7.2");
    expect(m.priceOn(c.id, "2027-02-28")).toBe(100000);
    expect(m.priceOn(c.id, "2027-03-01")).toBe(103000);
    expect(m.priceOn(c.id, "2028-03-01")).toBe(106090);
    expect(() => m.setEscalator("mgr", c.id, 300, "  ")).toThrow();
  });
  it("scope items are ticked once; warranty and termination keep the record", () => {
    const { book } = makeBook(); const m = new Maintenance(book);
    const c = m.addContract("mgr", base);
    m.setScope("mgr", c.id, ["Monthly visit", "Yearly inspection"]);
    m.tickScope("mgr", c.id, "Monthly visit");
    expect(() => m.tickScope("mgr", c.id, "Monthly visit")).toThrowError(expect.objectContaining({ code: "ALREADY_DONE" }));
    expect(m.scopeProgress(c.id)).toEqual({ done: 1, total: 2, open: ["Yearly inspection"] });
    m.setWarranty("mgr", c.id, "2028-03-01", "Parts 24 months");
    expect(() => m.terminateContract("mgr", c.id, "Poor service", " ")).toThrow();
    const t = m.terminateContract("mgr", c.id, "Poor service", "Registered letter SYN-77");
    expect(t.termination?.evidence).toContain("SYN-77");
    expect(t.autoRenew).toBe(false);
    expect(() => m.setEscalator("mgr", c.id, 100, "x")).toThrowError(expect.objectContaining({ code: "CONTRACT_TERMINATED" }));
    expect(m.contracts("mgr")).toHaveLength(1);
    expect(() => m.addContract("own1", base)).toThrow();
  });
});

describe("M33 incidents", () => {
  function inc() {
    const x = makeBook(); const c = new Community(x.book);
    return { ...x, c };
  }
  it("SLA: urgent needs an answer within 2 hours", () => {
    const { c, clock } = inc();
    const i = c.reportIncident("own1", { kind: "safety", title: "Gas smell", body: "Stairwell", priority: "urgent" });
    expect(c.slaStatus("mgr", i.id, new Date(Date.parse(clock.now) + 3600000).toISOString()).respond).toBe("ok");
    expect(c.slaStatus("mgr", i.id, new Date(Date.parse(clock.now) + 3 * 3600000).toISOString()).respond).toBe("breached");
    expect(() => c.slaStatus("own1", i.id, clock.now)).toThrow();
  });
  it("only the reporter confirms; 'no' reopens, 'yes' closes", () => {
    const { c } = inc();
    const i = c.reportIncident("own1", { kind: "maintenance", title: "Lamp", body: "Dark" });
    expect(() => c.confirmResolved("own1", i.id, true, "ok")).toThrowError(expect.objectContaining({ code: "NOT_RESOLVED" }));
    c.updateIncident("mgr", i.id, "resolved", "Bulb changed");
    expect(() => c.confirmResolved("own2", i.id, true, "ok")).toThrow();
    c.confirmResolved("own1", i.id, false, "Still dark");
    expect(c.incidents("mgr")[0]?.status).toBe("open");
    c.updateIncident("mgr", i.id, "resolved", "Wiring fixed");
    c.confirmResolved("own1", i.id, true, "Works");
    expect(c.incidents("mgr")[0]?.status).toBe("closed");
  });
  it("recurring issues are suggested, then linked both ways by staff", () => {
    const { c } = inc();
    const a = c.reportIncident("own1", { kind: "noise", title: "Noise", body: "Night", unit: "U1" });
    const b = c.reportIncident("own1", { kind: "noise", title: "Noise again", body: "Night", unit: "U1" });
    expect(c.recurrenceCandidates("mgr", b.id).map((x) => x.id)).toEqual([a.id]);
    c.linkRecurring("mgr", b.id, a.id);
    const all = c.incidents("mgr");
    expect(all.find((x) => x.id === a.id)?.relatedTo).toEqual([b.id]);
    expect(c.recurrenceCandidates("mgr", b.id)).toEqual([]);
    expect(() => c.linkRecurring("own1", b.id, a.id)).toThrow();
  });
});
