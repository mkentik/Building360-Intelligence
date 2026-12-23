import { describe, expect, it } from "vitest";
import { Book } from "./book";
import { DomainError, PermissionDenied } from "./errors";
import { equalRule, makeBook } from "./fixtures";

function withService() {
  const { book, clock } = makeBook();
  book.defineService("mgr", { id: "water", labels: { el: "Νερό", en: "Water" }, category: "utilities", payer: "tenant", payableTo: "supplier", rule: equalRule({ split: { kind: "single", method: { kind: "weighted", weight: "measured:consumption" } } }) });
  book.defineService("mgr", { id: "lights", labels: { el: "Φωτισμός", en: "Lighting" }, category: "utilities", payer: "owner", payableTo: "supplier", rule: equalRule({ split: { kind: "fixedPlusRemainder", fixedPerUnitMinor: 200, remainder: { kind: "equal" } } }) });
  book.defineService("mgr", { id: "repair", labels: { el: "Επισκευή", en: "Repair" }, category: "maintenance", payer: "owner", payableTo: "supplier", rule: equalRule({ split: { kind: "explicit" } }) });
  return { book, clock };
}

describe("allocation methods: consumption, fixed plus remainder, explicit", () => {
  it("splits a water bill by measured consumption exactly", () => {
    const { book } = withService();
    book.draftExpense("mgr", { serviceId: "water", month: "2027-02", amountMinor: 10001, description: "Water Feb", evidence: "INV-W-1", date: "2027-02-05", measured: { consumption: { U1: 10, U2: 20, U3: 30, U4: 40, U5: 0, U6: 0, U7: 0, U8: 0 } } });
    const pv = book.previewPeriod("mgr", "2027-02");
    expect(pv.totalsByUnit).toEqual({ U1: 1000, U2: 2000, U3: 3000, U4: 4001, U5: 0, U6: 0, U7: 0, U8: 0 });
  });
  it("fixed charge per unit plus an equal remainder", () => {
    const { book } = withService();
    book.draftExpense("mgr", { serviceId: "lights", month: "2027-02", amountMinor: 2003, description: "Lighting", evidence: "INV-L-1", date: "2027-02-05" });
    const pv = book.previewPeriod("mgr", "2027-02");
    expect(Object.values(pv.totalsByUnit).reduce((a, b) => a + b, 0)).toBe(2003);
    // 2003 - 8 x 200 = 403 = 8 x 50 + 3; ties go by unit order, so U1-U3 get the extra cent.
    expect(pv.totalsByUnit["U1"]).toBe(251);
    expect(pv.totalsByUnit["U8"]).toBe(250);
    expect(Object.values(pv.totalsByUnit).filter((v) => v === 251)).toHaveLength(3);
  });
  it("rejects a fixed charge larger than the bill", () => {
    const { book } = withService();
    book.draftExpense("mgr", { serviceId: "lights", month: "2027-02", amountMinor: 1000, description: "Lighting", evidence: "INV-L-2", date: "2027-02-05" });
    expect(() => book.previewPeriod("mgr", "2027-02")).toThrow(/fixed/i);
  });
  it("explicit per-unit amounts must add up and are used as given", () => {
    const { book } = withService();
    expect(() => book.draftExpense("mgr", { serviceId: "repair", month: "2027-02", amountMinor: 500, description: "Door", evidence: "INV-R", date: "2027-02-05", explicitAmounts: { U1: 100 } })).toThrow(DomainError);
    book.draftExpense("mgr", { serviceId: "repair", month: "2027-02", amountMinor: 500, description: "Door U1/U2", evidence: "INV-R", date: "2027-02-05", explicitAmounts: { U1: 300, U2: 200 } });
    const pv = book.previewPeriod("mgr", "2027-02");
    expect(pv.totalsByUnit["U1"]).toBe(300);
    expect(pv.totalsByUnit["U2"]).toBe(200);
    expect(pv.totalsByUnit["U3"] ?? 0).toBe(0);
  });
});

describe("restricted funds", () => {
  it("posts contributions to the fund, not to operating revenue, and reverses to the fund", () => {
    const { book } = makeBook();
    const ids = book.postFundCharges("mgr", { fundId: "reserve", label: { el: "Αποθεματικό", en: "Reserve" }, dueDate: "2027-02-28", lines: [{ unit: "U1", amountMinor: 1000 }, { unit: "U2", amountMinor: 0 }, { unit: "U3", amountMinor: 1000 }], key: "fc-1" });
    expect(ids).toHaveLength(2);
    expect(book.fundBalance("reserve")).toBe(2000);
    expect(book.accountBalance("revenue:contributions", "credit")).toBe(0);
    book.reverseCharge("mgr", ids[0] as string, "entered twice", "rev-fc-1");
    expect(book.fundBalance("reserve")).toBe(1000);
    expect(book.reconcile("aud").ok).toBe(true);
  });
  it("transfers between funds only with enough balance, and spends with evidence", () => {
    const { book } = makeBook();
    book.postFundCharges("mgr", { fundId: "reserve", label: { el: "Α", en: "A" }, dueDate: "2027-02-28", lines: [{ unit: "U1", amountMinor: 5000 }], key: "fc" });
    expect(() => book.postFundTransfer("mgr", { from: "reserve", to: "roof", amountMinor: 6000, reason: "roof", key: "x1" })).toThrow(/INSUFFICIENT|too low/);
    book.postFundTransfer("mgr", { from: "reserve", to: "roof", amountMinor: 3000, reason: "roof", key: "x2" });
    expect(book.fundBalance("roof")).toBe(3000);
    expect(() => book.postFundSpend("mgr", { fundId: "roof", amountMinor: 100, purpose: "x", evidence: " ", key: "s0" })).toThrow(/evidence/);
    book.postFundSpend("mgr", { fundId: "roof", amountMinor: 1000, purpose: "deposit", evidence: "INV-9", key: "s1" });
    expect(book.fundBalance("roof")).toBe(2000);
    expect(book.trialBalance("mgr").balanced).toBe(true);
  });
  it("a tenant cannot post fund charges", () => {
    const { book } = makeBook();
    expect(() => book.postFundCharges("ten2", { fundId: "r", label: { el: "Α", en: "A" }, dueDate: "2027-02-28", lines: [{ unit: "U1", amountMinor: 1 }], key: "k" })).toThrow(PermissionDenied);
  });
});

describe("refunds, provider payments and settlement", () => {
  it("refunds credit only up to the credit balance", () => {
    const { book } = makeBook();
    book.recordPayment("treas", { unit: "U5", amountMinor: 1500, date: "2027-02-09", method: "bank", reference: "TRX", key: "p1" });
    expect(() => book.refundCredit("treas", { unit: "U5", amountMinor: 1501, method: "bank", reason: "overpaid", key: "r0" })).toThrow(/credit/);
    book.refundCredit("treas", { unit: "U5", amountMinor: 500, method: "bank", reason: "overpaid", key: "r1" });
    expect(book.unitBalanceFor("treas", "U5").creditMinor).toBe(1000);
    expect(book.reconcile("aud").ok).toBe(true);
  });
  it("provider payments go to a clearing account until settled", () => {
    const { book } = makeBook();
    expect(() => book.recordPayment("treas", { unit: "U5", amountMinor: 700, date: "2027-02-09", method: "provider", reference: "MOCK", key: "pp0" })).toThrow(/provider/);
    book.recordPayment("treas", { unit: "U5", amountMinor: 700, date: "2027-02-09", method: "provider", reference: "MOCK", providerTxId: "mock_tx_1", key: "pp1" });
    expect(book.accountBalance("provider:clearing", "debit")).toBe(700);
    expect(() => book.postSettlement("treas", { amountMinor: 800, date: "2027-02-10", reference: "S1", key: "s0" })).toThrow(/settlement/);
    book.postSettlement("treas", { amountMinor: 700, date: "2027-02-10", reference: "S1", key: "s1" });
    expect(book.accountBalance("provider:clearing", "debit")).toBe(0);
    expect(book.accountBalance("bank", "debit")).toBe(700);
    expect(book.reconcile("aud").ok).toBe(true);
  });
});

describe("month close", () => {
  it("blocks payments and publishing inside a closed month until reopened with a reason", () => {
    const { book } = makeBook();
    book.closeThrough("mgr", "2027-01", "January reviewed");
    expect(() => book.recordPayment("treas", { unit: "U1", amountMinor: 100, date: "2027-01-30", method: "cash", reference: "late", key: "c1" })).toThrow(/closed/);
    book.recordPayment("treas", { unit: "U1", amountMinor: 100, date: "2027-02-01", method: "cash", reference: "ok", key: "c2" });
    expect(() => book.closeThrough("treas", "2027-02", "x")).toThrow(PermissionDenied);
    expect(() => book.reopenTo("mgr", null, " ")).toThrow(/reason/);
    book.reopenTo("mgr", null, "late bank statement");
    expect(book.closedThrough).toBeUndefined();
    expect(book.auditLog("mgr").some((a) => a.action === "period.reopen")).toBe(true);
  });
});

describe("kernel API for modules", () => {
  it("transaction rolls back every change on error", () => {
    const { book } = makeBook();
    const before = JSON.stringify(book.snapshot());
    expect(() => book.transaction(() => {
      book.recordPayment("treas", { unit: "U1", amountMinor: 100, date: "2027-02-01", method: "cash", reference: "t", key: "t1" });
      book.ext<{ n: number }>("demo", () => ({ n: 0 })).n = 5;
      throw new DomainError("TEST", "boom");
    })).toThrow("boom");
    expect(JSON.stringify(book.snapshot())).toBe(before);
    expect(book.payments("treas", "U1")).toHaveLength(0);
  });
  it("listeners (the saving store) see only committed state: once after the whole transaction, never after a rollback", () => {
    const { book } = makeBook();
    const seen: string[] = [];
    book.subscribe(() => { seen.push(book.ext<{ status: string }>("demo", () => ({ status: "new" })).status); });
    book.transaction(() => {
      book.recordPayment("treas", { unit: "U1", amountMinor: 100, date: "2027-02-01", method: "cash", reference: "t", key: "t1" });
      book.ext<{ status: string }>("demo", () => ({ status: "new" })).status = "done"; // changed after the payment notified
    });
    expect(seen).toEqual(["done"]);
    expect(() => book.transaction(() => {
      book.recordPayment("treas", { unit: "U1", amountMinor: 100, date: "2027-02-01", method: "cash", reference: "t", key: "t2" });
      throw new DomainError("TEST", "boom");
    })).toThrow("boom");
    expect(seen).toEqual(["done"]);
    book.recordPayment("treas", { unit: "U1", amountMinor: 100, date: "2027-02-01", method: "cash", reference: "t", key: "t3" });
    expect(seen).toHaveLength(2);
  });
  it("a restored book (after a page reload) still accepts new postings; stored records stay frozen", () => {
    const { book, clock } = makeBook();
    book.recordPayment("treas", { unit: "U1", amountMinor: 100, date: "2027-02-01", method: "cash", reference: "a", key: "r1" });
    const r = Book.restore(book.snapshot(), () => clock.now);
    r.recordPayment("treas", { unit: "U2", amountMinor: 200, date: "2027-02-01", method: "cash", reference: "b", key: "r2" });
    expect(r.payments("treas", "U2")).toHaveLength(1);
    expect(Object.isFrozen(r.snapshot().payments)).toBe(false);
    expect(() => { (r as unknown as { s: { payments: { amountMinor: number }[] } }).s.payments[0]!.amountMinor = 1; }).toThrow(TypeError);
    expect(r.reconcile("aud").ok).toBe(true);
  });
  it("module state is part of snapshot and restore", () => {
    const { book, clock } = makeBook();
    book.ext<{ items: string[] }>("notes", () => ({ items: [] })).items.push("a");
    const r = Book.restore(book.snapshot(), () => clock.now);
    expect(r.ext<{ items: string[] }>("notes", () => ({ items: [] })).items).toEqual(["a"]);
  });
  it("authorize audits denials", () => {
    const { book } = makeBook();
    expect(() => book.authorize("ten2", "fund:manage")).toThrow(PermissionDenied);
    expect(book.auditLog("mgr").some((a) => a.outcome === "denied" && a.userId === "ten2")).toBe(true);
  });
});
