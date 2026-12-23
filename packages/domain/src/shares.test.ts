import { describe, expect, it } from "vitest";
import { Book, type RuleInput } from "./book";
import { equalRule, makeBook, mem } from "./fixtures";
import { Occupancy } from "./occupancy";

/** Four homes and two parking places, each with several kinds of share. Synthetic. */
const W: Record<string, Record<string, number>> = {
  A1: { mil: 300, area: 90, residents: 4, floor: 100, percent: 40, parking: 1 },
  A2: { mil: 300, area: 70, residents: 1, floor: 110, percent: 30, parking: 0 },
  A3: { mil: 200, area: 60, residents: 3, floor: 120, percent: 20, parking: 1 },
  A4: { mil: 200, area: 40, residents: 2, floor: 130, percent: 10, parking: 0 },
};
const setup = () => Book.create({ orgId: "o", buildingId: "b", name: "Shares", units: Object.entries(W).map(([code, weights]) => ({ code, ownerLabel: code, weights })), memberships: [mem("mgr", "manager"), mem("own", "owner", "A1"), mem("own", "owner", "A3"), mem("other", "owner", "A2")] }, () => "2027-02-10T09:00:00Z");
const by = (weight: string, over: Partial<RuleInput> = {}) => equalRule({ split: { kind: "single", method: { kind: "weighted", weight } }, ...over });
/** Splits one expense and returns what each unit pays. */
const split = (rule: RuleInput, amountMinor: number) => {
  const book = setup();
  book.defineService("mgr", { id: "svc", labels: { el: "Υπηρεσία", en: "Service" }, category: "operations", payer: "owner", payableTo: "supplier", rule });
  book.draftExpense("mgr", { serviceId: "svc", month: "2027-02", amountMinor, description: "Synthetic", evidence: "INV-1", date: "2027-02-05" });
  return book.previewPeriod("mgr", "2027-02").totalsByUnit;
};

describe("shares by category", () => {
  it("M04-03: two services in one building use two different share tables", () => {
    const book = setup();
    const svc = (id: string, rule: RuleInput) => { book.defineService("mgr", { id, labels: { el: id, en: id }, category: "operations", payer: "owner", payableTo: "supplier", rule }); book.draftExpense("mgr", { serviceId: id, month: "2027-02", amountMinor: 46000, description: id, evidence: "INV", date: "2027-02-05" }); };
    svc("elevator", by("floor")); svc("insurance", by("mil"));
    const p = book.previewPeriod("mgr", "2027-02");
    const line = (id: string) => Object.fromEntries((p.expenses.find((e) => e.serviceId === id)?.lines ?? []).map((l) => [l.unit, l.amountMinor]));
    expect(line("elevator")).toEqual({ A1: 10000, A2: 11000, A3: 12000, A4: 13000 });
    expect(line("insurance")).toEqual({ A1: 13800, A2: 13800, A3: 9200, A4: 9200 });
  });
  it("M04-04: by area", () => { expect(split(by("area"), 26000)).toEqual({ A1: 9000, A2: 7000, A3: 6000, A4: 4000 }); });
  it("M05-01: by number of residents", () => { expect(split(by("residents"), 10000)).toEqual({ A1: 4000, A2: 1000, A3: 3000, A4: 2000 }); });
  it("M05-04: by floor factor", () => { expect(split(by("floor"), 46000)).toEqual({ A1: 10000, A2: 11000, A3: 12000, A4: 13000 }); });
  it("M05-05: only units with a parking place pay for the parking", () => { expect(split(equalRule({ participants: ["A1", "A3"] }), 5001)).toEqual({ A1: 2501, A3: 2500 }); });
  it("M06-02: percentages must add up to exactly 100", () => {
    expect(split(by("percent", { denominator: { kind: "fixedTotal", total: 100 } }), 9999)).toEqual({ A1: 3999, A2: 3000, A3: 2000, A4: 1000 });
    expect(() => split(by("percent", { denominator: { kind: "fixedTotal", total: 100 }, participants: ["A1", "A2"] }), 9999)).toThrow(/sum to 70/);
  });
  it("M06-03: a charge for the exclusive use of one unit", () => { expect(split(equalRule({ participants: ["A2"] }), 1234)).toEqual({ A2: 1234 }); });
});

describe("people and units", () => {
  it("M02-05: one owner of two units reads both statements and no other", () => {
    const book = setup();
    expect(book.unitsOf("own").sort()).toEqual(["A1", "A3"]);
    for (const u of ["A1", "A3"]) expect(book.statement("own", u, "2027-02").unit).toBe(u);
    expect(() => book.statement("own", "A2", "2027-02")).toThrow();
  });
  it("M02-07: while a unit is vacant, its owner pays the services that a tenant would pay", () => {
    const { book } = makeBook();
    const occ = new Occupancy(book);
    const t = occ.addTenancy("mgr", { unit: "U2", tenant: "Tenant (synthetic)", from: "2027-01-01", paysServices: ["heating"] });
    occ.endTenancy("mgr", t.id, "2027-02-01");
    expect(occ.responsibleParty("U2", "heating", "2027-01-31")).toBe("tenant");
    expect(occ.responsibleParty("U2", "heating", "2027-02-01")).toBe("owner");
    expect(occ.responsibleParty("U2", "roof", "2027-01-31")).toBe("owner");
  });
});

describe("payment for a chosen charge", () => {
  it("M10-04: pays the newer charge and leaves the older one open; an extra amount becomes credit", () => {
    const book = setup();
    for (const [i, amountMinor] of [1000, 2000].entries()) book.postAdjustment("mgr", { unit: "A1", amountMinor, reason: `Charge ${i + 1}`, dueDate: `2027-0${i + 1}-28`, key: `adj-${i}` });
    const [older, newer] = book.charges("mgr", "A1");
    const r = book.recordPayment("mgr", { unit: "A1", amountMinor: 2500, date: "2027-02-10", method: "bank", reference: "B1", targetChargeIds: [newer!.id], key: "p1" });
    const after = Object.fromEntries(book.charges("mgr", "A1").map((c) => [c.id, c.outstandingMinor]));
    expect(after[older!.id]).toBe(1000);
    expect(after[newer!.id]).toBe(0);
    expect(r.receipt.unappliedMinor).toBe(500);
    expect(() => book.recordPayment("mgr", { unit: "A2", amountMinor: 100, date: "2027-02-10", method: "bank", reference: "B2", targetChargeIds: [older!.id], key: "p2" })).toThrow();
    expect(book.reconcile("mgr").ok).toBe(true);
  });
});
