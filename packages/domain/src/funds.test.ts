import { describe, expect, it } from "vitest";
import { Funds } from "./funds";
import { makeBook } from "./fixtures";
import { PermissionDenied } from "./errors";

const base = { labels: { el: "Αποθεματικό", en: "Reserve" }, purpose: "general" as const, contingencyBp: 0, inflationBpPerYear: 0, weighting: { kind: "equal" as const }, exemptions: [], autoStopAtTarget: true, evidence: "GA 2026-12" };

describe("reserve funds", () => {
  it("true-up: 100.00 over three months is 33.33/33.33/33.34 at fund level", () => {
    const { book, clock } = makeBook();
    const f = new Funds(book);
    const fund = f.create("mgr", { ...base, targetMinor: 10000, startMonth: "2027-02", deadline: "2027-04" });
    const got: number[] = [];
    for (const [m, d] of [["2027-02", "2027-02-10"], ["2027-03", "2027-03-10"], ["2027-04", "2027-04-10"]] as const) {
      clock.now = `${d}T09:00:00Z`;
      got.push(f.issue("mgr", fund.id, m, `${m}-28`, `f-${m}`).amountMinor);
    }
    expect(got).toEqual([3333, 3333, 3334]);
    expect(book.fundBalance(fund.id)).toBe(10000);
    expect(f.list("mgr")[0]?.status).toBe("reached");
    expect(f.monthlyContribution(fund.id, "2027-05")).toBe(0);
  });
  it("weighted contributions with an exemption record and no zero charge", () => {
    const { book } = makeBook();
    const f = new Funds(book);
    const fund = f.create("mgr", { ...base, targetMinor: 87500, startMonth: "2027-02", deadline: "2027-02", weighting: { kind: "weighted", weight: "mil" }, exemptions: [{ unit: "U1", reason: "Manager term" }] });
    const r = f.issue("mgr", fund.id, "2027-02", "2027-02-28", "k1");
    expect(r.chargeIds).toHaveLength(7);
    const pv = f.preview(fund.id, "2027-02");
    expect(pv.lines["U1"]).toBeUndefined();
    expect(book.auditLog("mgr").some((a) => a.action === "fund.exempt")).toBe(true);
    expect(() => f.issue("mgr", fund.id, "2027-02", "2027-02-28", "k2")).toThrow(/already/);
  });
  it("contingency and inflation raise the target; forecast reports an estimate", () => {
    const { book } = makeBook();
    const f = new Funds(book);
    const fund = f.create("mgr", { ...base, targetMinor: 100000, contingencyBp: 1000, inflationBpPerYear: 300, startMonth: "2027-02", deadline: "2029-02" });
    expect(f.adjustedTarget(fund)).toBe(116699); // 110000 * 1.03 * 1.03 = 116699 (rounded up)
    const fc = f.forecast("mgr", fund.id, 30, { collectionBp: 9000 });
    expect(fc.label).toMatch(/Estimate/);
    expect(fc.shortfallAtDeadlineMinor).toBeGreaterThan(0);
    const full = f.forecast("mgr", fund.id, 30);
    expect(full.reachesTarget).toBe("2029-02");
  });
  it("interfund transfer needs a different approver and executes once", () => {
    const { book } = makeBook();
    const f = new Funds(book);
    const a = f.create("mgr", { ...base, targetMinor: 8000, startMonth: "2027-02", deadline: "2027-02" });
    const b = f.create("mgr", { ...base, purpose: "project", targetMinor: 5000, startMonth: "2027-02", deadline: "2028-02" });
    f.issue("mgr", a.id, "2027-02", "2027-02-28", "i1");
    const t = f.requestTransfer("mgr", { from: a.id, to: b.id, amountMinor: 3000, reason: "Roof project" });
    expect(() => f.approveTransfer("mgr", t.id)).toThrow(PermissionDenied);
    const done = f.approveTransfer("vot", t.id);
    expect(done.status).toBe("executed");
    expect(book.fundBalance(b.id)).toBe(3000);
    expect(() => f.approveTransfer("vot", t.id)).toThrow(/pending/);
  });
  it("project milestones: budget must match; progress payments spend from the fund", () => {
    const { book } = makeBook();
    const f = new Funds(book);
    const fund = f.create("mgr", { ...base, purpose: "project", targetMinor: 400000, startMonth: "2027-02", deadline: "2027-02" });
    f.issue("mgr", fund.id, "2027-02", "2027-02-28", "i");
    expect(() => f.createProject("mgr", { name: "Roof", fundId: fund.id, budgetMinor: 1, contractor: "Contractor A (synthetic)", milestones: [{ name: "Deposit", amountMinor: 2, due: "2027-03-01" }] })).toThrow(/budget/);
    const p = f.createProject("mgr", { name: "Roof", fundId: fund.id, budgetMinor: 300000, contractor: "Contractor A (synthetic)", milestones: [{ name: "Deposit", amountMinor: 100000, due: "2027-03-01" }, { name: "Completion", amountMinor: 200000, due: "2027-05-01" }] });
    const after = f.payMilestone("mgr", p.id, p.milestones[0]!.id, "INV-R-1");
    expect(after.status).toBe("in_progress");
    expect(book.fundBalance(fund.id)).toBe(300000);
    expect(() => f.payMilestone("mgr", p.id, p.milestones[0]!.id, "INV-R-1")).toThrow(/paid/);
    const pos = f.position("mgr");
    expect(pos.receivablesMinor).toBe(400000);
    expect(pos.supplierPayableMinor).toBe(100000);
    expect(book.reconcile("aud").ok).toBe(true);
  });
});
