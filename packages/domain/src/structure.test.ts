import { describe, expect, it } from "vitest";
import { makeBook, equalRule, sharesRule } from "./fixtures";
import { PropertyStructure, parseCoordinate } from "./structure";
import { Rotation } from "./rotation";
import { Governance } from "./governance";
import { PermissionDenied } from "./errors";
const ADDR = { street: "Test St", number: "1", postalCode: "10000", city: "Athens", country: "GR" };

/** A published January 2027 on the fixture book, then structure changes that start on 2027-03-01. */
function live() {
  const { book, clock } = makeBook();
  book.defineService("mgr", { id: "fee", labels: { el: "Αμοιβή", en: "Fee" }, category: "management", payer: "owner", payableTo: "manager", rule: sharesRule({ denominator: { kind: "eligible" }, effectiveFrom: "2027-01-01" }) });
  book.addRecurring("mgr", { serviceId: "fee", amountMinor: 10_000, description: "Fee", startsMonth: "2027-01" });
  const st = new PropertyStructure(book);
  const b = st.addNode("mgr", { kind: "building", address: ADDR, name: "Block A" });
  const f = st.addNode("mgr", { kind: "floor", parentId: b.id, name: "Floor 1", level: 1 });
  return { book, clock, st, b, f };
}
const publishJan = (book: ReturnType<typeof makeBook>["book"]) => {
  book.generateRecurring("mgr", "2027-01");
  const pv = book.previewPeriod("mgr", "2027-01");
  book.publishPeriod("mgr", "2027-01", pv.token, "pub-jan");
};

describe("hierarchy", () => {
  it("creates nodes with immutable unique ids, an address, coordinates and photo references", () => {
    const { st, b } = live();
    const c = st.addNode("mgr", { kind: "complex", name: "Complex" });
    const b2 = st.addNode("mgr", { kind: "building", parentId: c.id, name: "Block B", address: { street: "Test St", number: "1", postalCode: "10000", city: "Athens", country: "GR" }, latMicro: parseCoordinate("37.975", 90), lonMicro: parseCoordinate("23.7348", 180) });
    expect(new Set([b.id, c.id, b2.id]).size).toBe(3);
    expect(b2.latMicro).toBe(37_975_000);
    st.updateNode("mgr", b2.id, { name: "Block B (renamed)", photos: [{ sha256: "a".repeat(64), caption: "front", mime: "image/jpeg" }] });
    const after = st.view("mgr").nodes.find((n) => n.id === b2.id);
    expect(after?.id).toBe(b2.id);
    expect(after?.name).toBe("Block B (renamed)");
    expect(after?.photos).toHaveLength(1);
  });
  it("refuses wrong parents, bad coordinates and unknown ids", () => {
    const { st, f } = live();
    expect(() => st.addNode("mgr", { kind: "building", address: ADDR, parentId: f.id, name: "x" })).toThrow();
    expect(() => parseCoordinate("91", 90)).toThrow(/within 90/);
    expect(() => parseCoordinate("abc", 180)).toThrow();
    expect(parseCoordinate("-23.5", 180)).toBe(-23_500_000);
  });
  it("never reuses a unit code and never deletes a unit", () => {
    const { st, f } = live();
    st.propose("mgr", { kind: "addUnits", from: "2027-03-01", units: [{ code: "U9", type: "apartment", nodeId: f.id, ownerLabel: "Owner 9", weights: { mil: 100, m2: 90 } }] }, "new flat");
    expect(() => st.propose("mgr", { kind: "addUnits", from: "2027-03-01", units: [{ code: "U9", type: "apartment", nodeId: f.id, ownerLabel: "x", weights: { mil: 1, m2: 1 } }] }, "dup")).toThrow();
    expect(st.search("mgr", "2027-03-01", { query: "U9" })).toHaveLength(1);
  });
});

describe("approval flow after go-live", () => {
  it("applies directly and audits before the first period is published", () => {
    const { st, f, book } = live();
    const c = st.propose("mgr", { kind: "addUnits", from: "2027-03-01", units: [{ code: "U9", type: "shop", nodeId: f.id, ownerLabel: "Shop", weights: { mil: 100, m2: 50 } }] }, "ground floor shop");
    expect(c.status).toBe("applied");
    expect(c.mode).toBe("direct");
    expect(book.activeUnitCodes("2027-03-01")).toContain("U9");
    expect(book.auditLog("mgr").some((a) => a.action === "structure.apply")).toBe(true);
  });
  it("makes a significant change pending, refuses self approval, and applies it after a second person approves", () => {
    const { st, f, book } = live();
    publishJan(book);
    const c = st.propose("mgr", { kind: "addUnits", from: "2027-03-01", units: [{ code: "U9", type: "apartment", nodeId: f.id, ownerLabel: "Owner 9", weights: { mil: 100, m2: 90 } }] }, "new flat");
    expect(c.status).toBe("pending");
    expect(book.activeUnitCodes("2027-03-01")).not.toContain("U9");
    expect(() => st.approve("mgr", c.id)).toThrowError(expect.objectContaining({ code: "SELF_APPROVAL" }));
    expect(book.auditLog("mgr").some((a) => a.action === "structure.approve.self-denied")).toBe(true);
    const done = st.approve("org", c.id, "ok");
    expect(done.status).toBe("applied");
    expect(done.mode).toBe("approved");
    expect(book.activeUnitCodes("2027-03-01")).toContain("U9");
    expect(book.activeUnitCodes("2027-02-01")).not.toContain("U9");
  });
  it("rejection and withdrawal leave the structure unchanged", () => {
    const { st, f, book } = live();
    publishJan(book);
    const c1 = st.propose("mgr", { kind: "archiveUnit", from: "2027-03-01", unit: "U8", reason: "demolished" }, "r");
    st.reject("org", c1.id, "not agreed");
    const c2 = st.propose("mgr", { kind: "addUnits", from: "2027-03-01", units: [{ code: "U9", type: "apartment", nodeId: f.id, ownerLabel: "x", weights: { mil: 1, m2: 1 } }] }, "r");
    st.withdraw("mgr", c2.id);
    expect(book.activeUnitCodes("2027-03-01")).toHaveLength(8);
    expect(() => st.approve("org", c2.id)).toThrow(/not waiting/);
  });
  it("refuses retroactive and mid-month financial changes", () => {
    const { st, book } = live();
    publishJan(book);
    expect(() => st.propose("mgr", { kind: "archiveUnit", from: "2027-01-01", unit: "U8", reason: "x" }, "r")).toThrow();
    expect(() => st.propose("mgr", { kind: "archiveUnit", from: "2027-03-15", unit: "U8", reason: "x" }, "r")).toThrow();
  });
});

describe("history is preserved", () => {
  it("keeps January statements, balances and journals identical after every kind of change", () => {
    const { st, f, book } = live();
    publishJan(book);
    const snap = () => JSON.stringify({ s: ["U1", "U3", "U8"].map((u) => book.statement("mgr", u, "2027-01")), b: book.unitBalances("mgr").filter((x) => /^U[1-8]$/.test(x.unit)), j: book.journals("mgr") });
    const before = snap();
    const go = (input: Parameters<typeof st.propose>[1]) => { const c = st.propose("mgr", input, "test"); if (c.status === "pending") st.approve("org", c.id); };
    go({ kind: "split", from: "2027-03-01", source: "U8", into: [
      { code: "U8A", type: "apartment", nodeId: f.id, ownerLabel: "Owner 8A", weights: { mil: 60, m2: 60 } },
      { code: "U8B", type: "apartment", nodeId: f.id, ownerLabel: "Owner 8B", weights: { mil: 40, m2: 55 } },
    ] });
    go({ kind: "merge", from: "2027-04-01", sources: ["U1", "U2"], into: { code: "U12", type: "apartment", nodeId: f.id, ownerLabel: "Owner 12" } });
    go({ kind: "archiveUnit", from: "2027-05-01", unit: "U7", reason: "store room removed" });
    go({ kind: "activateUnit", from: "2027-07-01", unit: "U7" });
    go({ kind: "setWeights", from: "2027-08-01", unit: "U3", weights: { mil: 130, m2: 95 } });
    const afterSnap = snap();
    expect(afterSnap).toBe(before);
    expect(book.reconcile("mgr").ok).toBe(true);
  });
  it("conserves weight totals in a split and a merge and refuses other totals", () => {
    const { st, f, book } = live();
    expect(() => st.propose("mgr", { kind: "split", from: "2027-03-01", source: "U8", into: [
      { code: "A", type: "apartment", nodeId: f.id, ownerLabel: "a", weights: { mil: 60, m2: 60 } },
      { code: "B", type: "apartment", nodeId: f.id, ownerLabel: "b", weights: { mil: 41, m2: 55 } },
    ] }, "r")).toThrowError(expect.objectContaining({ code: "WEIGHT_NOT_CONSERVED" }));
    const imp = st.preview("mgr", { kind: "merge", from: "2027-03-01", sources: ["U7", "U8"], into: { code: "U78", type: "apartment", nodeId: f.id, ownerLabel: "o" } });
    expect(imp.weightTotalsAfter).toEqual(imp.weightTotalsBefore);
    expect(imp.activeAfter).toBe(imp.activeBefore - 1);
    expect(book.activeUnitCodes("2027-03-01")).toHaveLength(8); // a preview changes nothing
  });
  it("keeps the balance of an archived unit visible and collectible", () => {
    const { st, book } = live();
    publishJan(book);
    const owed = book.unitBalanceFor("mgr", "U8").outstandingMinor;
    expect(owed).toBeGreaterThan(0);
    const c = st.propose("mgr", { kind: "archiveUnit", from: "2027-03-01", unit: "U8", reason: "removed" }, "r");
    st.approve("org", c.id);
    expect(book.unitBalanceFor("mgr", "U8").outstandingMinor).toBe(owed);
    book.recordPayment("treas", { unit: "U8", amountMinor: owed, date: "2027-02-10", method: "cash", reference: "late", key: "pay-u8" });
    expect(book.unitBalanceFor("mgr", "U8").outstandingMinor).toBe(0);
  });
  it("uses the new structure for future allocation only", () => {
    const { st, book } = live();
    publishJan(book);
    const c = st.propose("mgr", { kind: "archiveUnit", from: "2027-03-01", unit: "U8", reason: "removed" }, "r");
    st.approve("org", c.id);
    book.generateRecurring("mgr", "2027-03");
    const pv = book.previewPeriod("mgr", "2027-03");
    expect(pv.totalsByUnit["U8"] ?? 0).toBe(0);
    expect(Object.values(pv.totalsByUnit).reduce((a, x) => a + x, 0)).toBe(10_000);
  });
});

describe("services, scopes and automatic recalculation", () => {
  it("binds a service to one building so future units join it automatically", () => {
    const { st, book, b, f } = live();
    st.addNode("mgr", { kind: "building", address: ADDR, name: "Block B" });
    book.defineService("mgr", { id: "lift-a", labels: { el: "Ανελκυστήρας Α", en: "Lift A" }, category: "operations", payer: "owner", payableTo: "supplier", rule: equalRule({ effectiveFrom: "2027-01-01" }) });
    const e = st.propose("mgr", { kind: "addUnits", from: "2027-03-01", units: [
      { code: "A1", type: "apartment", nodeId: f.id, ownerLabel: "A1", weights: { mil: 100, m2: 80 } },
      { code: "A2", type: "apartment", nodeId: f.id, ownerLabel: "A2", weights: { mil: 100, m2: 80 } },
    ] }, "block A units");
    expect(e.status).toBe("applied");
    st.propose("mgr", { kind: "bindScope", from: "2027-03-01", serviceId: "lift-a", scope: { kind: "node", id: b.id } }, "lift serves block A only");
    expect(st.scopeUnits({ kind: "node", id: b.id }, "2027-03-01").sort()).toEqual(["A1", "A2"]);
    const svc = book.viewConfig("mgr").services.find((s) => s.id === "lift-a");
    expect(svc?.rules.at(-1)?.participants?.slice().sort()).toEqual(["A1", "A2"]);
    st.propose("mgr", { kind: "addUnits", from: "2027-04-01", units: [{ code: "A3", type: "apartment", nodeId: f.id, ownerLabel: "A3", weights: { mil: 90, m2: 70 } }] }, "one more");
    const svc2 = book.viewConfig("mgr").services.find((s) => s.id === "lift-a");
    expect(svc2?.rules.at(-1)?.participants?.slice().sort()).toEqual(["A1", "A2", "A3"]);
  });
  it("lets a custom participation group define a scope", () => {
    const { st } = live();
    const g = st.defineGroup("mgr", "Ground floor", ["U1", "U2"]);
    expect(st.scopeUnits({ kind: "group", id: g.id }, "2027-03-01")).toEqual(["U1", "U2"]);
  });
  it("freezes assembly vote weights when the assembly is convened", () => {
    const { st, book, f } = live();
    const gov = new Governance(book);
    const a = gov.create("mgr", { title: "GA", date: "2027-02-20", quorumBp: 5000, items: [{ title: "Budget", majorityBp: 5001, basis: "shares" }] });
    gov.convene("mgr", a.id);
    const before = JSON.stringify(gov.quorum(a.id));
    expect(before).toContain("1000");
    st.propose("mgr", { kind: "addUnits", from: "2027-03-01", units: [{ code: "U9", type: "apartment", nodeId: f.id, ownerLabel: "x", weights: { mil: 500, m2: 1 } }] }, "r");
    expect(JSON.stringify(gov.quorum(a.id))).toBe(before);
  });
  it("keeps the manager rotation sequence in step", () => {
    const { st, book, f } = live();
    const r = new Rotation(book);
    r.setPolicy("mgr", { mode: "rotation", termMonths: 12, sequence: ["U1", "U2", "U3", "U4", "U5", "U6", "U7", "U8"], approvalsRequired: 1, monthlyFeeMinor: 6000, managerUnitExempt: true });
    st.onApplied((c) => { r.reconcileSequence("mgr", c.input.from); });
    st.propose("mgr", { kind: "archiveUnit", from: "2027-03-01", unit: "U8", reason: "x" }, "r");
    st.propose("mgr", { kind: "addUnits", from: "2027-03-01", units: [{ code: "U9", type: "apartment", nodeId: f.id, ownerLabel: "x", weights: { mil: 1, m2: 1 } }] }, "r");
    const seq = r.view("mgr").policy?.sequence ?? [];
    expect(seq).not.toContain("U8");
    expect(seq).toContain("U9");
  });
  it("refuses a change that exceeds the plan capacity", () => {
    const { st, f, book } = live();
    st.setCapacityGuard((n) => { if (n > 8) throw new Error("PLAN_LIMIT"); });
    expect(() => st.propose("mgr", { kind: "addUnits", from: "2027-03-01", units: [{ code: "U9", type: "apartment", nodeId: f.id, ownerLabel: "x", weights: { mil: 1, m2: 1 } }] }, "r")).toThrow(/PLAN_LIMIT/);
    expect(book.activeUnitCodes("2027-03-01")).toHaveLength(8);
  });
});

describe("permissions", () => {
  it("denies treasurer, auditor, deputy, contractor and owners; allows manager and org admin", () => {
    const { st } = live();
    for (const u of ["treas", "aud", "dep", "con", "own1", "ten2", "vot"]) {
      expect(() => st.addNode(u, { kind: "building", address: ADDR, name: "x" }), u).toThrow(PermissionDenied);
      expect(() => st.propose(u, { kind: "archiveUnit", from: "2027-03-01", unit: "U8", reason: "x" }, "r"), u).toThrow(PermissionDenied);
    }
    expect(() => st.addNode("org", { kind: "building", address: ADDR, name: "ok" })).not.toThrow();
  });
  it("limits a manager to the buildings assigned to them", () => {
    const { st, book, b, f } = live();
    const b2 = st.addNode("mgr", { kind: "building", address: ADDR, name: "Block B" });
    const f2 = st.addNode("mgr", { kind: "floor", parentId: b2.id, name: "Floor 1", level: 1 });
    book.grantMembership("org", { userId: "mgr2", role: "manager", validFrom: "2026-01-01" });
    st.updateNode("org", b.id, { managerUserIds: ["mgr2"] });
    st.updateNode("org", b2.id, { managerUserIds: ["mgr"] });
    const add = (user: string, node: string, code: string) => st.propose(user, { kind: "addUnits", from: "2027-03-01", units: [{ code, type: "apartment", nodeId: node, ownerLabel: code, weights: { mil: 1, m2: 1 } }] }, "r");
    expect(() => add("mgr2", f2.id, "X1")).toThrowError(expect.objectContaining({ code: "PERMISSION_DENIED" }));
    expect(() => add("mgr", f.id, "X2")).toThrowError(expect.objectContaining({ code: "PERMISSION_DENIED" }));
    expect(add("mgr2", f.id, "X3").status).toBe("applied");
    expect(add("mgr", f2.id, "X4").status).toBe("applied");
  });
});

describe("search", () => {
  it("filters by type, node, feature and active state", () => {
    const { st, f } = live();
    st.propose("mgr", { kind: "addUnits", from: "2027-03-01", units: [
      { code: "P1", type: "parking", nodeId: f.id, ownerLabel: "Parking 1", weights: { mil: 5, m2: 12 }, features: ["ev"] },
      { code: "P2", type: "parking", nodeId: f.id, ownerLabel: "Parking 2", weights: { mil: 5, m2: 12 } },
    ] }, "parking");
    expect(st.search("mgr", "2027-03-01", { type: "parking", active: true })).toHaveLength(2);
    expect(st.search("mgr", "2027-03-01", { feature: "ev" }).map((u) => u.code)).toEqual(["P1"]);
    expect(st.search("mgr", "2027-03-01", { nodeId: f.id })).toHaveLength(2);
    expect(st.search("mgr", "2027-02-01", { type: "parking", active: true })).toHaveLength(0);
  });
});
