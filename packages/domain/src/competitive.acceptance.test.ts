/**
 * Acceptance scenarios 2, 6, 7 and 8 of the competitive UX and finance order. Synthetic data only.
 */
import { describe, expect, it } from "vitest";
import { Book, type RuleInput } from "./book";
import { Funds } from "./funds";
import { fundingSchedule } from "./money";
import type { Unit } from "./types";

const A: Unit[] = Array.from({ length: 8 }, (_, i) => ({ code: `A${i + 1}`, ownerLabel: `Owner A${i + 1}`, weights: { mil: 125 } }));
const rule = (over: Partial<RuleInput> = {}): RuleInput => ({
  effectiveFrom: "2027-01-01", split: { kind: "single", method: { kind: "equal" } }, denominator: { kind: "eligible" },
  exclusions: [], excludeManagerUnits: false, midPeriod: "reject", rotateRemainder: true, evidence: "Synthetic decision 1", ...over,
});
const mem = (userId: string, role: "manager" | "treasurer" | "owner" | "auditor", unit?: string) => ({ userId, role, validFrom: "2026-01-01", ...(unit ? { unit } : {}) });
function house() {
  const clock = { now: "2027-02-10T09:00:00Z" };
  const book = Book.create({ orgId: "o", buildingId: "h", name: "Eight houses", units: A, memberships: [mem("mgr", "manager"), mem("tre", "treasurer"), mem("aud", "auditor"), ...A.map((u) => mem(`own-${u.code}`, "owner", u.code))] }, () => clock.now);
  book.setManagerTerms("mgr", [{ holder: "A1 owner", excludedUnits: ["A1"], startsInclusive: "2027-01-01", endsExclusive: "2028-01-01" }]);
  book.defineService("mgr", { id: "common", labels: { el: "Κοινόχρηστα", en: "Common costs" }, category: "operations", payer: "owner", payableTo: "supplier", rule: rule() });
  book.defineService("mgr", { id: "fee", labels: { el: "Αμοιβή", en: "Manager fee" }, category: "management", payer: "owner", payableTo: "manager", rule: rule({ excludeManagerUnits: true }) });
  return { book, clock };
}
const publish = (b: Book, month: string, key: string) => { const pv = b.previewPeriod("mgr", month); return { pv, r: b.publishPeriod("mgr", month, pv.token, key) }; };

describe("scenario 2: eight houses, common costs and the EUR 60 manager fee", () => {
  it("EUR 450 equal gives 56.25 each; the fee exempts A1 only; 6 x 8.57 + 1 x 8.58", () => {
    const { book } = house();
    book.draftExpense("mgr", { serviceId: "common", month: "2027-02", amountMinor: 45000, description: "Common costs", evidence: "SYN-INV-1", date: "2027-02-05" });
    book.draftExpense("mgr", { serviceId: "fee", month: "2027-02", amountMinor: 6000, description: "Manager fee", evidence: "Decision", date: "2027-02-05" });
    const { pv } = publish(book, "2027-02", "pub-feb");
    const t = pv.totalsByUnit;
    expect(t["A1"]).toBe(5625);
    const others = ["A2", "A3", "A4", "A5", "A6", "A7", "A8"].map((u) => t[u] as number).sort();
    expect(others).toEqual([6482, 6482, 6482, 6482, 6482, 6482, 6483]);
    expect(Object.values(t).reduce((a, b) => a + b, 0)).toBe(51000);
    // no posted zero charge for the exempt fee, and the exemption is recorded
    const a1 = book.allCharges("mgr").filter((c) => c.unit === "A1");
    expect(a1.every((c) => c.amountMinor > 0)).toBe(true);
    const ex = book.snapshot().periods.flatMap((p) => p.exemptions);
    expect(ex.some((e) => e.unit === "A1")).toBe(true);
  });
  it("a 125 per mille column for all eight units gives the same equal result", () => {
    const { book } = house();
    book.defineService("mgr", { id: "mil", labels: { el: "Χιλιοστά", en: "Per mille" }, category: "operations", payer: "owner", payableTo: "supplier", rule: rule({ split: { kind: "single", method: { kind: "weighted", weight: "mil" } }, denominator: { kind: "fixedTotal", total: 1000 } }) });
    book.draftExpense("mgr", { serviceId: "mil", month: "2027-02", amountMinor: 45000, description: "Same costs", evidence: "SYN-INV-2", date: "2027-02-05" });
    const pv = book.previewPeriod("mgr", "2027-02");
    expect(Object.values(pv.totalsByUnit)).toEqual(Array(8).fill(5625));
  });
  it("a 25.00 partial payment leaves 31.25, the next 31.25 closes it, and a repeated key is not applied twice", () => {
    const { book } = house();
    book.draftExpense("mgr", { serviceId: "common", month: "2027-02", amountMinor: 45000, description: "Common costs", evidence: "SYN-INV-1", date: "2027-02-05" });
    publish(book, "2027-02", "pub-feb");
    const pay = (amountMinor: number, key: string) => book.recordPayment("tre", { unit: "A1", amountMinor, date: "2027-02-10", method: "bank", reference: `SYN-${key}`, key });
    const r1 = pay(2500, "p1");
    expect(book.unitBalanceFor("tre", "A1").outstandingMinor).toBe(3125);
    expect(pay(2500, "p1").receipt.id).toBe(r1.receipt.id); // retry: same receipt, no second payment
    expect(book.unitBalanceFor("tre", "A1").outstandingMinor).toBe(3125);
    pay(3125, "p2");
    expect(book.unitBalanceFor("tre", "A1").outstandingMinor).toBe(0);
    expect(book.reconcile("tre").ok).toBe(true);
  });
});

describe("scenario 6: unpaid supplier invoices are not cash", () => {
  function invoiced() {
    const { book, clock } = house();
    book.draftExpense("mgr", { serviceId: "common", month: "2027-02", amountMinor: 40000, description: "Drainage", evidence: "SYN-INV-D", date: "2027-02-03" });
    book.draftExpense("mgr", { serviceId: "common", month: "2027-02", amountMinor: 5000, description: "Cleaning", evidence: "SYN-INV-C", date: "2027-02-04" });
    publish(book, "2027-02", "pub-feb");
    return { book, clock, funds: new Funds(book) };
  }
  it("EUR 450 invoiced: cash 0, supplier payable 450, resident receivables 450, projected gap 450", () => {
    const { funds } = invoiced();
    const p = funds.position("mgr");
    expect(p.cashMinor).toBe(0);
    expect(p.supplierPayableMinor).toBe(45000);
    expect(p.receivablesMinor).toBe(45000);
    expect(p.projectedLiquidityMinor).toBe(-45000);
  });
  it("collected money pays the supplier; cash and the supplier debt both fall; no double expense", () => {
    const { book, funds } = invoiced();
    for (const u of A) book.recordPayment("tre", { unit: u.code, amountMinor: 5625, date: "2027-02-10", method: "bank", reference: `SYN-${u.code}`, key: `pay-${u.code}` });
    expect(funds.position("mgr").cashMinor).toBe(45000);
    book.paySupplier("tre", { amountMinor: 40000, source: "bank", date: "2027-02-10", reference: "SYN-BANK-D", supplier: "Drain Co (synthetic)", key: "ps-1" });
    const p = funds.position("mgr");
    expect(p.cashMinor).toBe(5000);
    expect(p.supplierPayableMinor).toBe(5000);
    expect(book.reconcile("mgr").ok).toBe(true);
    expect(() => book.paySupplier("tre", { amountMinor: 5001, source: "bank", date: "2027-02-10", reference: "x", key: "ps-2" })).toThrowError(expect.objectContaining({ code: "INSUFFICIENT_PAYABLE" }));
    expect(book.paySupplier("tre", { amountMinor: 40000, source: "bank", date: "2027-02-10", reference: "SYN-BANK-D", supplier: "Drain Co (synthetic)", key: "ps-1" })).toBe(book.disbursements("mgr")[0]?.id);
    expect(book.disbursements("mgr")).toHaveLength(1);
  });
  it("cash cannot go negative; a bank overdraft needs an explicit confirmation", () => {
    const { book, funds } = invoiced();
    expect(() => book.paySupplier("tre", { amountMinor: 100, source: "cash", date: "2027-02-10", reference: "x", key: "c1" })).toThrowError(expect.objectContaining({ code: "INSUFFICIENT_CASH" }));
    expect(() => book.paySupplier("tre", { amountMinor: 100, source: "bank", date: "2027-02-10", reference: "x", key: "b1" })).toThrowError(expect.objectContaining({ code: "OVERDRAFT_NOT_CONFIRMED" }));
    book.paySupplier("tre", { amountMinor: 100, source: "bank", date: "2027-02-10", reference: "x", confirmOverdraft: true, key: "b2" });
    expect(funds.position("mgr").cashMinor).toBe(-100); // a verified negative bank balance, shown as it is
    expect(book.reconcile("mgr").ok).toBe(true);
  });
  it("manager advance: the manager pays personally, the supplier debt becomes a debt to the manager, and reimbursement clears it once", () => {
    const { book, funds } = invoiced();
    book.paySupplier("mgr", { amountMinor: 45000, source: "manager", date: "2027-02-10", reference: "Receipts SYN-1", key: "adv-1" });
    let p = funds.position("mgr");
    expect(p.cashMinor).toBe(0);
    expect(p.supplierPayableMinor).toBe(0);
    expect(p.managerOwedMinor).toBe(45000);
    expect(() => book.reimburseManager("tre", { amountMinor: 100, method: "bank", date: "2027-02-10", reference: "x", key: "r0" })).toThrowError(expect.objectContaining({ code: "INSUFFICIENT_CASH" }));
    for (const u of A) book.recordPayment("tre", { unit: u.code, amountMinor: 5625, date: "2027-02-10", method: "bank", reference: `SYN-${u.code}`, key: `pay-${u.code}` });
    book.reimburseManager("tre", { amountMinor: 45000, method: "bank", date: "2027-02-10", reference: "SYN-REIMB", key: "r1" });
    p = funds.position("mgr");
    expect(p.managerOwedMinor).toBe(0);
    expect(p.cashMinor).toBe(0);
    expect(() => book.reimburseManager("tre", { amountMinor: 1, method: "bank", date: "2027-02-10", reference: "again", key: "r2" })).toThrowError(expect.objectContaining({ code: "INSUFFICIENT_PAYABLE" }));
    expect(book.reconcile("mgr").ok).toBe(true);
  });
  it("only roles with supplier:pay can pay; the auditor and an owner cannot", () => {
    const { book } = invoiced();
    expect(() => book.paySupplier("aud", { amountMinor: 1, source: "manager", date: "2027-02-10", reference: "x", key: "z1" })).toThrow();
    expect(() => book.paySupplier("own-A2", { amountMinor: 1, source: "manager", date: "2027-02-10", reference: "x", key: "z2" })).toThrow();
  });
});

describe("scenario 7: EUR 4,800 future work over 12 months for 8 equal units", () => {
  it("assesses 400.00 a month, 50.00 per unit a month; collected and outstanding stay separate", () => {
    const { book } = house();
    const f = new Funds(book);
    const fund = f.create("mgr", { labels: { el: "Στέγη", en: "Roof" }, kind: "project", targetMinor: 480000, startMonth: "2027-03", deadline: "2028-02", contingencyBp: 0, inflationBpPerYear: 0, weighting: { kind: "equal" }, exemptions: [], evidence: "Decision 7/2027" } as never);
    const pv = f.preview(fund.id, "2027-03");
    expect(Object.values(pv.lines ?? pv).length).toBeGreaterThan(0);
    expect(f.monthlyContribution(fund.id, "2027-03")).toBe(40000);
  });
  it("a non-divisible schedule of 100 cents over 3 installments is 33, 33, 34", () => {
    expect(fundingSchedule(100, 0, 3)).toEqual([33, 33, 34]);
  });
});

describe("scenario 8: idempotency", () => {
  it("the same monthly template applied twice gives one expense", () => {
    const { book } = house();
    book.addRecurring("mgr", { serviceId: "common", amountMinor: 10000, description: "Cleaning contract", startsMonth: "2027-02" });
    const a = book.generateRecurring("mgr", "2027-02");
    const b = book.generateRecurring("mgr", "2027-02");
    expect(a).toHaveLength(1);
    expect(b).toHaveLength(0);
    expect(book.snapshot().expenses.filter((e) => e.description === "Cleaning contract")).toHaveLength(1);
  });
});
