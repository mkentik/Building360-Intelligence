import { describe, expect, it } from "vitest";
import { Reports } from "./reports";
import { Treasury } from "./treasury";
import { Funds } from "./funds";
import { equalRule, makeBook } from "./fixtures";
import { PermissionDenied } from "./errors";
import { Book } from "./book";

const bill = (book: Book, clock: { now: string }, month: string, amountMinor: number, id = "cleaning") => {
  clock.now = `${month}-05T09:00:00Z`;
  book.draftExpense("mgr", { serviceId: id, month, amountMinor, description: `${id} ${month}`, evidence: `INV-${id}-${month}`, date: `${month}-03` });
  const pv = book.previewPeriod("mgr", month);
  book.publishPeriod("mgr", month, pv.token, `pub-${month}`, `${month}-15`);
};
const world = () => {
  const { book, clock } = makeBook({ now: "2026-12-05T09:00:00Z" });
  for (const id of ["cleaning", "garden"]) book.defineService("mgr", { id, labels: { el: id, en: id }, category: "operations", payer: "owner", payableTo: "supplier", rule: equalRule({ effectiveFrom: "2026-12-01" }) });
  const t = new Treasury(book), f = new Funds(book);
  return { book, clock, t, r: new Reports(book, (u) => f.position(u), (u, y) => t.budgetVsActual(u, y)) };
};
const pay = (book: Book, clock: { now: string }, date: string, amountMinor: number, key: string) => { clock.now = `${date}T10:00:00Z`; return book.recordPayment("treas", { unit: "U5", amountMinor, date, method: "cash", reference: key, key }); };

describe("annual account statement", () => {
  it("opening, movements and closing add up, over the end of a year, with credit and a reversed payment", () => {
    const { book, clock, r } = world();
    bill(book, clock, "2026-12", 8000); // 10.00 for each of 8 units
    pay(book, clock, "2026-12-20", 400, "p1");
    bill(book, clock, "2027-01", 8000);
    const wrong = pay(book, clock, "2027-01-20", 300, "p2");
    clock.now = "2027-01-21T10:00:00Z"; book.reversePayment("treas", wrong.payment.id, "typing error", "rev");
    pay(book, clock, "2027-02-01", 2000, "p3"); // 4.00 more than the debt
    const s = r.annualStatement("own5", "U5", 2027);
    expect(s).toMatchObject({ openingMinor: 600, chargedMinor: 1000, paidMinor: 2300, correctedMinor: 300, closingMinor: -400, through: "2027-02-01" });
    expect(s.movements.map((m) => [m.kind, m.amountMinor, m.balanceMinor])).toEqual([["charge", 1000, 1600], ["payment", -300, 1300], ["reversal", 300, 1600], ["payment", -2000, -400]]);
    expect(s.openingMinor + s.chargedMinor - s.paidMinor + s.correctedMinor).toBe(s.closingMinor);
    expect(r.annualStatement("own5", "U5", 2026)).toMatchObject({ openingMinor: 0, closingMinor: 600, through: "2026-12-31" });
    expect(r.annualStatement("treas", "U5", 2028)).toMatchObject({ openingMinor: -400, closingMinor: -400, movements: [] });
  });
  it("a credit that pays a charge changes nothing in total", () => {
    const { book, clock, r } = world();
    pay(book, clock, "2027-01-02", 1500, "early");
    bill(book, clock, "2027-01", 8000);
    book.applyCredit("treas", "U5", "use");
    expect(r.annualStatement("own5", "U5", 2027)).toMatchObject({ openingMinor: 0, chargedMinor: 1000, paidMinor: 1500, closingMinor: -500 });
  });
  it("refuses another unit, a committee member and a wrong year", () => {
    const { r } = world();
    expect(() => r.annualStatement("own5", "U2", 2027)).toThrow(PermissionDenied);
    expect(() => r.annualStatement("vot", "U5", 2027)).toThrow(PermissionDenied);
    expect(() => r.annualStatement("own5", "U5", 1999.5)).toThrow(/year/);
  });
});

describe("period comparison", () => {
  it("compares per service and in total, and says when the ranges have different lengths", () => {
    const { book, clock, r } = world();
    bill(book, clock, "2026-12", 8000); bill(book, clock, "2027-01", 10000); bill(book, clock, "2027-02", 3000, "garden");
    const c = r.comparePeriods("mgr", { from: "2026-12", to: "2026-12" }, { from: "2027-01", to: "2027-02" });
    expect(c.sameLength).toBe(false);
    expect(r.serviceNames("vot")).toMatchObject({ garden: { en: "garden" } });
    expect(() => r.serviceNames("own5")).toThrow(PermissionDenied);
    expect(c.rows).toEqual([{ serviceId: "cleaning", aMinor: 8000, bMinor: 10000, changeMinor: 2000, changeBp: 2500 }, { serviceId: "garden", aMinor: 0, bMinor: 3000, changeMinor: 3000, changeBp: null }]);
    expect(c.total).toEqual({ aMinor: 8000, bMinor: 13000, changeMinor: 5000, changeBp: 6250 });
    expect(() => r.comparePeriods("mgr", { from: "2027-02", to: "2027-01" }, { from: "2027-01", to: "2027-01" })).toThrow(/first month/);
    expect(() => r.comparePeriods("own5", { from: "2027-01", to: "2027-01" }, { from: "2027-02", to: "2027-02" })).toThrow(PermissionDenied);
  });
});

describe("alerts", () => {
  it("budget: silent below the level, near exactly at it, over above 100%, and expenses without a budget", () => {
    const { book, clock, t, r } = world();
    bill(book, clock, "2027-01", 8999); t.setBudget("mgr", 2027, { cleaning: 10000 }, "assembly");
    const budget = () => r.alerts("aud", 2027).filter((a) => "serviceId" in a);
    expect(budget()).toEqual([]);
    bill(book, clock, "2027-02", 1);
    expect(budget()).toEqual([{ kind: "budget-near", serviceId: "cleaning", budgetMinor: 10000, actualMinor: 9000, usedBp: 9000 }]);
    bill(book, clock, "2027-03", 1001); bill(book, clock, "2027-04", 500, "garden");
    expect(budget().map((a) => a.kind)).toEqual(["budget-over", "unbudgeted"]);
  });
  it("cash: below the limit and below the unpaid invoices; only the management sets limits; they survive a backup", () => {
    const { book, clock, r } = world();
    expect(r.alerts("mgr", 2027)).toEqual([]);
    bill(book, clock, "2027-01", 8000); pay(book, clock, "2027-01-10", 1000, "p");
    r.setLimits("mgr", { warnBp: 8000, minCashMinor: 5000 });
    expect(r.alerts("treas", 2027).filter((a) => a.kind.startsWith("cash"))).toEqual([{ kind: "cash-low", cashMinor: 1000, limitMinor: 5000 }, { kind: "cash-below-payables", cashMinor: 1000, payableMinor: 8000 }]);
    expect(() => r.setLimits("aud", { warnBp: 8000, minCashMinor: 0 })).toThrow(PermissionDenied);
    expect(() => r.alerts("own5", 2027)).toThrow(PermissionDenied);
    for (const bad of [{ warnBp: 0, minCashMinor: 0 }, { warnBp: 10001, minCashMinor: 0 }, { warnBp: 9000, minCashMinor: -1 }, { warnBp: 9000, minCashMinor: 0.5 }]) expect(() => r.setLimits("mgr", bad)).toThrow();
    const again = Book.restore(book.snapshot(), () => clock.now);
    const t2 = new Treasury(again), f2 = new Funds(again);
    expect(new Reports(again, (u) => f2.position(u), (u, y) => t2.budgetVsActual(u, y)).limits("mgr")).toEqual({ warnBp: 8000, minCashMinor: 5000 });
  });
});
