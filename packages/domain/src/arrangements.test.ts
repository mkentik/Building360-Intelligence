import { describe, expect, it } from "vitest";
import { makeBook } from "./fixtures";
import { Treasury } from "./treasury";
import { Rotation } from "./rotation";

const setup = (debt = 10000) => {
  const m = makeBook();
  m.book.postAdjustment("mgr", { unit: "U1", amountMinor: debt, reason: "Synthetic debt", dueDate: "2027-01-31", key: "debt" });
  const t = new Treasury(m.book);
  const pay = (amountMinor: number, key: string) => m.book.recordPayment("mgr", { unit: "U1", amountMinor, date: "2027-02-10", method: "bank", reference: key, key });
  return { ...m, t, pay };
};

describe("debt plans", () => {
  it("due dates stay real dates when a plan starts on the 31st", () => {
    const { t } = setup();
    expect(t.arrange("mgr", "U1", 4, "2027-01-31", "Agreement 1").installments.map((i) => i.due)).toEqual(["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30"]);
    expect(() => setup().t.arrange("mgr", "U1", 3, "2027-02-31", "Agreement 1")).toThrow();
  });
  it("M28-07: cancelling keeps the plan as a record, states what remains, and leaves the debt in the ledger", () => {
    const { t, book, pay } = setup();
    const a = t.arrange("mgr", "U1", 4, "2027-03-01", "Agreement 1");
    pay(3000, "p1");
    const c = t.cancelArrangement("mgr", a.id, "Two missed instalments", "Letter 7");
    expect(c).toMatchObject({ status: "cancelled", ended: { by: "mgr", reason: "Two missed instalments", evidence: "Letter 7", remainingMinor: 7000 } });
    expect(book.unitBalanceFor("mgr", "U1").outstandingMinor).toBe(7000);
    pay(1000, "p2");
    expect(t.arrangementStatus("mgr", a.id, "2027-12-01")).toMatchObject({ status: "cancelled", paidMinor: 3000, behindMinor: 0 });
    expect(() => t.cancelArrangement("mgr", a.id, "Again", "x")).toThrow(/not active/);
    expect(t.arrange("mgr", "U1", 2, "2027-05-01", "Agreement 2").totalMinor).toBe(6000);
  });
  it("M28-05: a new agreement spreads what remains, and the old plan points to it", () => {
    const { t, pay } = setup();
    const a = t.arrange("mgr", "U1", 4, "2027-03-01", "Agreement 1");
    pay(2500, "p1");
    const n = t.reallocate("mgr", a.id, 7, "2027-04-01", "Agreement 2");
    expect(n.totalMinor).toBe(7500);
    expect(n.installments.map((i) => i.amountMinor).reduce((x, y) => x + y, 0)).toBe(7500);
    expect(n.installments).toHaveLength(7);
    expect(t.arrangements("mgr").map((x) => [x.id, x.status, x.ended?.replacedBy])).toEqual([[a.id, "replaced", n.id], [n.id, "active", undefined]]);
    pay(500, "p2");
    expect(t.arrangementStatus("mgr", n.id, "2027-04-02").paidMinor).toBe(500);
  });
  it("M28-05: a refused new agreement changes nothing", () => {
    const { t, book } = setup();
    const a = t.arrange("mgr", "U1", 4, "2027-03-01", "Agreement 1");
    const before = JSON.stringify(book.snapshot().ext);
    for (const f of [() => t.reallocate("mgr", a.id, 1, "2027-04-01", "x"), () => t.reallocate("mgr", a.id, 3, "2027-04-01", " "), () => t.reallocate("mgr", a.id, 3, "2027-04-31", "x")]) expect(f).toThrow();
    expect(JSON.stringify(book.snapshot().ext)).toBe(before);
  });
  it("M28-08: plans never post to the ledger, so a debt is not counted twice", () => {
    const { t, book } = setup();
    const n = book.journals("mgr").length;
    const a = t.arrange("mgr", "U1", 4, "2027-03-01", "Agreement 1");
    const b = t.reallocate("mgr", a.id, 2, "2027-04-01", "Agreement 2");
    t.cancelArrangement("mgr", b.id, "Ended", "Letter");
    expect(book.journals("mgr")).toHaveLength(n);
    expect(book.unitBalanceFor("mgr", "U1").outstandingMinor).toBe(10000);
    expect(book.reconcile("mgr").ok).toBe(true);
  });
  it("a paid plan cannot be cancelled, and residents cannot end a plan", () => {
    const { t, pay } = setup();
    const a = t.arrange("mgr", "U1", 2, "2027-03-01", "Agreement 1");
    expect(() => t.cancelArrangement("own1", a.id, "x", "y")).toThrow();
    expect(() => t.reallocate("own1", a.id, 3, "2027-04-01", "y")).toThrow();
    pay(10000, "p1");
    expect(() => t.cancelArrangement("mgr", a.id, "x", "y")).toThrow(/not active/);
  });
});

describe("manager terms", () => {
  const term = () => { const { book } = makeBook(); const r = new Rotation(book); r.recordCurrentTerm("mgr", { userId: "own1", unit: "U1", holder: "Owner of U1", from: "2026-03-01", kind: "rotation" }); return r; };
  it("M15-07: an extension moves the end of the term, with evidence, and only the management can do it", () => {
    const r = term();
    expect(r.reminders("2027-02-10").some((x) => x.kind === "term-ending")).toBe(true);
    expect(() => r.extend("own1", 6, "x")).toThrow();
    expect(() => r.extend("mgr", 6, " ")).toThrow();
    expect(r.current()?.extendedMonths).toBe(0);
    r.extend("mgr", 6, "Assembly 3");
    expect(r.reminders("2027-02-10").some((x) => x.kind === "term-ending")).toBe(false);
    expect(r.current()?.extendedMonths).toBe(6);
    expect(r.endsOn()).toBe("2027-09-01");
  });
  it("M15-08: the register of terms is readable by owners and not by a contractor", () => {
    const r = term();
    expect(r.history("own2")).toMatchObject([{ unit: "U1", from: "2026-03-01" }]);
    expect(() => r.history("con")).toThrow();
  });
});
