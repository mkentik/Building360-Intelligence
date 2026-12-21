/** Ownership and occupancy are recorded in the same step as a unit is added, merged or split. Synthetic data only. */
import { describe, expect, it } from "vitest";
import { Book } from "./book";
import { Occupancy } from "./occupancy";
import { PropertyStructure } from "./structure";
import { equalRule, mem } from "./fixtures";

const ADDR = { street: "Test St", number: "1", postalCode: "10000", city: "Athens", country: "GR" };
const own = (holder: string, num = 1, den = 1) => ({ holder, num, den, evidence: "Deed 2027/1 (synthetic)" });
function setup() {
  const clock = { now: "2027-01-05T09:00:00Z" };
  const book = Book.create({ orgId: "org-o", buildingId: "bo-1", name: "Onboarding", units: [], allowEmpty: true, memberships: [mem("mgr", "manager"), mem("org", "org_admin")] }, () => clock.now);
  const st = new PropertyStructure(book);
  const occ = new Occupancy(book);
  const b = st.addNode("mgr", { kind: "building", name: "B", address: ADDR });
  return { book, clock, st, occ, b };
}
const unit = (code: string, nodeId: string, mil: number, onboarding?: Parameters<PropertyStructure["propose"]>[1] extends infer T ? T extends { kind: "addUnits"; units: (infer U)[] } ? U extends { onboarding?: infer O } ? O : never : never : never) =>
  ({ code, type: "apartment" as const, nodeId, ownerLabel: `${code} owner`, weights: { mil }, ...(onboarding ? { onboarding } : {}) });

describe("onboarding when units are added", () => {
  it("records owners and a tenant with the new units, from the change date", () => {
    const { st, occ, b } = setup();
    st.propose("mgr", { kind: "addUnits", from: "2027-02-01", units: [
      unit("A1", b.id, 100, { owners: [own("Owner A1 (synthetic)")], tenant: { tenant: "Tenant A1 (synthetic)", paysServices: ["cleaning"] } }),
      unit("A2", b.id, 100, { owners: [own("Co-owner 1", 1, 2), own("Co-owner 2", 1, 2)] }),
      unit("A3", b.id, 100),
    ] }, "initial");
    expect(occ.ownersAt("mgr", "A1", "2027-02-01").map((o) => o.holder)).toEqual(["Owner A1 (synthetic)"]);
    expect(occ.history("mgr", "A1").tenancies[0]).toMatchObject({ tenant: "Tenant A1 (synthetic)", from: "2027-02-01" });
    expect(occ.ownersAt("mgr", "A2", "2027-02-01")).toHaveLength(2);
    expect(occ.ownersAt("mgr", "A1", "2027-01-15")).toEqual([]);
    // A3 was added without owners: it is reported, not hidden
    expect(st.onboardingGaps("mgr", "2027-02-01")).toEqual(["A3"]);
  });
  it("refuses shares that do not add up to 100% and records nothing", () => {
    const { st, book, occ, b } = setup();
    expect(() => st.propose("mgr", { kind: "addUnits", from: "2027-02-01", units: [unit("A1", b.id, 100, { owners: [own("Half", 1, 2)] })] }, "bad")).toThrow(/100%/);
    expect(book.unitRegistry()).toEqual([]);
    expect(st.changes("mgr")).toEqual([]);
    expect(() => occ.history("mgr", "A1")).not.toThrow();
  });
});

describe("onboarding when units are merged or split", () => {
  function owned() {
    const s = setup();
    s.st.propose("mgr", { kind: "addUnits", from: "2027-02-01", units: [
      unit("A1", s.b.id, 100, { owners: [own("Old owner 1")] }), unit("A2", s.b.id, 150, { owners: [own("Old owner 2")], tenant: { tenant: "Old tenant" } }),
    ] }, "initial");
    return s;
  }
  it("a merge needs the new owner when the merged units had owners", () => {
    const { st, book } = owned();
    expect(() => st.propose("mgr", { kind: "merge", from: "2027-03-01", sources: ["A1", "A2"], into: { code: "A12", type: "apartment", nodeId: st.findNodes("mgr", "")[0]!.id, ownerLabel: "Merged" } }, "merge")).toThrow(/say who owns/);
    expect(book.activeUnitCodes("2027-03-01")).toEqual(["A1", "A2"]);
  });
  it("a merge ends the old records, keeps them as history and starts the new owner", () => {
    const { st, occ, b } = owned();
    st.propose("mgr", { kind: "merge", from: "2027-03-01", sources: ["A1", "A2"], into: { code: "A12", type: "apartment", nodeId: b.id, ownerLabel: "Merged", onboarding: { owners: [own("New joint owner")] } } }, "merge");
    expect(occ.ownersAt("mgr", "A1", "2027-02-15").map((o) => o.holder)).toEqual(["Old owner 1"]);
    expect(occ.ownersAt("mgr", "A1", "2027-03-01")).toEqual([]);
    expect(occ.history("mgr", "A2").ownerships[0]).toMatchObject({ to: "2027-03-01" });
    expect(occ.history("mgr", "A2").tenancies[0]).toMatchObject({ to: "2027-03-01" });
    expect(occ.ownersAt("mgr", "A12", "2027-03-01").map((o) => o.holder)).toEqual(["New joint owner"]);
    expect(st.onboardingGaps("mgr", "2027-03-01")).toEqual([]);
  });
  it("a split gives each part its own owner and tenant", () => {
    const { st, occ, b } = owned();
    st.propose("mgr", { kind: "split", from: "2027-03-01", source: "A2", into: [
      unit("A2a", b.id, 100, { owners: [own("New owner a")] }), unit("A2b", b.id, 50, { owners: [own("New owner b")], tenant: { tenant: "New tenant b" } }),
    ] }, "split");
    expect(occ.ownersAt("mgr", "A2a", "2027-03-01")[0]?.holder).toBe("New owner a");
    expect(occ.history("mgr", "A2b").tenancies[0]?.tenant).toBe("New tenant b");
    expect(occ.history("mgr", "A2").ownerships[0]?.to).toBe("2027-03-01");
    expect(() => st.propose("mgr", { kind: "split", from: "2027-04-01", source: "A1", into: [unit("A1a", b.id, 60), unit("A1b", b.id, 40)] }, "split")).toThrow(/say who owns/);
  });
  it("after go-live the onboarding is applied only when the second person approves", () => {
    const { st, book, occ, clock, b } = owned();
    book.defineService("mgr", { id: "cleaning", labels: { el: "Κ", en: "C" }, category: "ops", payer: "owner", payableTo: "supplier", rule: equalRule({ effectiveFrom: "2027-02-01" }) });
    book.draftExpense("mgr", { serviceId: "cleaning", month: "2027-02", amountMinor: 3_000, description: "c", evidence: "e", date: "2027-02-05" });
    clock.now = "2027-02-10T09:00:00Z";
    const pv = book.previewPeriod("mgr", "2027-02");
    book.publishPeriod("mgr", "2027-02", pv.token, "pub-1");
    const c = st.propose("mgr", { kind: "addUnits", from: "2027-04-01", units: [unit("A3", b.id, 90, { owners: [own("Later owner")] })] }, "grow");
    expect(c.status).toBe("pending");
    expect(book.unitRegistry().map((u) => u.code)).toEqual(["A1", "A2"]);
    st.approve("org", c.id);
    expect(occ.ownersAt("mgr", "A3", "2027-04-01").map((o) => o.holder)).toEqual(["Later owner"]);
  });
});
