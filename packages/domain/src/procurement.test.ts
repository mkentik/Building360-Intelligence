import { describe, expect, it } from "vitest";
import { Procurement } from "./procurement";
import { makeBook } from "./fixtures";
import { PermissionDenied } from "./errors";

function setup() {
  const ctx = makeBook({ now: "2027-02-10T09:00:00Z" });
  const p = new Procurement(ctx.book);
  const a = p.addVendor("mgr", { name: "Garden Co A (synthetic)", categories: ["garden"], source: "manual", userIds: ["con"], marketplace: true });
  const b = p.addVendor("mgr", { name: "Garden Co B (synthetic)", categories: ["garden"], source: "manual" });
  p.addQualification("mgr", a.id, { kind: "Insurance", ref: "POL-1", validUntil: "2028-01-01" }, true);
  p.setVendorStatus("mgr", a.id, "approved");
  const r = p.createRfq("mgr", { title: "Garden care 2027", category: "garden", deadline: "2027-02-20T00:00:00Z", baselineMinor: 150000, baselineEvidence: "Contract 2026",
    items: [{ description: "Monthly visit", qty: 12, unit: "visit" }, { description: "Tree pruning", qty: 1, unit: "job" }] });
  p.invite("mgr", r.id, [a.id, b.id]);
  return { ...ctx, p, a, b, r };
}

describe("procurement", () => {
  it("lists requests for quotes only to roles that may read quotes", () => {
    const { p, r } = setup();
    expect(p.rfqs("vot").map((x) => x.id)).toEqual([r.id]);
    expect(() => p.rfqs("own5")).toThrow(PermissionDenied);
    expect(() => p.rfqs("con")).toThrow(PermissionDenied);
  });
  it("vendor approval needs a verified qualification; invitations are manual", () => {
    const { p, b } = setup();
    expect(() => p.setVendorStatus("mgr", b.id, "approved")).toThrow(/verified/);
    expect(() => p.addVendor("own5", { name: "x", categories: ["y"], source: "manual" })).toThrow(PermissionDenied);
  });
  it("sealed quotes, comparison by total cost, approved award and verified savings", () => {
    const { book, p, a, b, r, clock } = setup();
    const items = r.items;
    p.submitQuote("con", r.id, { vendorId: a.id, lines: [{ itemId: items[0]!.id, priceMinor: 9000 }, { itemId: items[1]!.id, priceMinor: 20000 }], annualMaintenanceMinor: 0, warrantyMonths: 12, contractMonths: 12, startDays: 7, notes: "" });
    expect(() => p.submitQuote("con", r.id, { vendorId: b.id, lines: [], annualMaintenanceMinor: 0, warrantyMonths: 0, contractMonths: 0, startDays: 0, notes: "" })).toThrow(/represent/);
    expect(() => p.submitQuote("mgr", r.id, { vendorId: b.id, lines: [{ itemId: items[0]!.id, priceMinor: 8000 }], annualMaintenanceMinor: 0, warrantyMonths: 6, contractMonths: 12, startDays: 3, notes: "" })).toThrow(/document/);
    p.submitQuote("mgr", r.id, { vendorId: b.id, lines: [{ itemId: items[0]!.id, priceMinor: 8000 }], annualMaintenanceMinor: 0, warrantyMonths: 6, contractMonths: 12, startDays: 3, notes: "", sourceDoc: "Email PDF 2027-02-12" });
    expect(p.quotes("mgr", r.id)).toEqual({ sealed: true, count: 2 });
    expect(() => p.close("mgr", r.id)).toThrow(/sealed/);
    clock.now = "2027-02-21T09:00:00Z";
    p.close("mgr", r.id);
    const cmp = p.compare("mgr", r.id);
    const rowA = cmp.rows.find((x) => x.vendor.includes(" A "))!;
    const rowB = cmp.rows.find((x) => x.vendor.includes(" B "))!;
    expect(rowA.priceMinor).toBe(128000);
    expect(rowA.rank).toBe(1);
    expect(rowB.complete).toBe(false);
    expect(rowB.flags.join(" ")).toMatch(/missing: Tree pruning/);
    expect(cmp.note).toMatch(/not an automatic award/);
    p.requestAward("mgr", r.id, rowA.quoteId, "Lowest complete quote with insurance");
    expect(() => p.approveAward("mgr", r.id)).toThrow(PermissionDenied);
    p.approveAward("vot", r.id);
    expect(p.savings("mgr", r.id)).toMatchObject({ verified: true, savingsMinor: 22000 });
    const rv = p.review("own5", r.id, 4, "Punctual");
    expect(() => p.review("own5", r.id, 5, "again")).toThrow(/one review/);
    p.respond("con", rv.id, "Thank you");
    expect(p.marketplace("garden")[0]?.averageRatingX100).toBeNull(); // fewer than 3 reviews
    const d = p.openDispute("mgr", r.id, "Missed visit in March");
    const disputes = () => (book.snapshot().ext as unknown as { procurement: { disputes: { status: string; resolution?: string }[] } }).procurement.disputes;
    expect(() => p.resolveDispute("vot", d.id, true, " ")).toThrow(/resolution/);
    expect(disputes()).toMatchObject([{ status: "open" }]); // a refused decision leaves the dispute open
    book.grantMembership("org", { userId: "mgr", role: "committee_voter", validFrom: "2026-01-01" });
    expect(() => p.resolveDispute("mgr", d.id, true, "My own side")).toThrow(/another person/); // opened by mgr
    expect(p.disputes("vot")).toMatchObject([{ id: d.id, reason: "Missed visit in March", status: "open" }]);
    expect(() => p.openDispute("mgr", r.id, "Second one")).toThrow(/already open/);
    p.resolveDispute("vot", d.id, true, "Extra visit agreed");
    expect(disputes()).toMatchObject([{ status: "resolved", resolution: "Extra visit agreed" }]);
    expect(() => p.resolveDispute("vot", d.id, false, "Again")).toThrow(/not open/);
  });
});
