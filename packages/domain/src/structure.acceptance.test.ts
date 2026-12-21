/**
 * Acceptance scenarios for the structure feature:
 *  A. a residential complex with several buildings that each have a different unit mix,
 *  B. a mixed-use complex (shops, offices, parking, storage, EV),
 *  C. a management company with three properties of different structure.
 * Everything here is synthetic.
 */
import { describe, expect, it } from "vitest";
import { Book } from "./book";
import { Portfolio } from "./platform";
import { Occupancy } from "./occupancy";
import { PropertyStructure, type NewUnit } from "./structure";
import { equalRule, mem } from "./fixtures";
import { parseDelimited, planImport } from "./structureImport";
import type { UnitType } from "./config";
const ADDR = { street: "Test St", number: "1", postalCode: "10000", city: "Athens", country: "GR" };

const W = (mil: number, m2: number) => ({ mil, m2 });
function empty(orgId: string, buildingId: string, name: string, clock = { now: "2027-01-05T09:00:00Z" }, extra: ReturnType<typeof mem>[] = []) {
  const book = Book.create({
    orgId, buildingId, name, units: [], allowEmpty: true,
    memberships: [mem(`${buildingId}-mgr`, "manager"), mem(`${buildingId}-org`, "org_admin"), mem(`${buildingId}-treas`, "treasurer"), mem(`${buildingId}-aud`, "auditor"), ...extra],
  }, () => clock.now);
  return { book, clock, st: new PropertyStructure(book), mgr: `${buildingId}-mgr`, org: `${buildingId}-org` };
}
const units = (prefix: string, n: number, type: UnitType, nodeId: string, mil: number, m2: number): NewUnit[] =>
  Array.from({ length: n }, (_v, i) => ({ code: `${prefix}${i + 1}`, type, nodeId, ownerLabel: `${prefix}${i + 1} owner`, weights: W(mil, m2) }));

describe("A. residential complex with different buildings", () => {
  it("builds three buildings with different unit counts and mixes and allocates per scope", () => {
    const { book, st, mgr } = empty("org-A", "cx-1", "Synthetic Complex");
    const cx = st.addNode(mgr, { kind: "complex", name: "Synthetic Complex" });
    const b1 = st.addNode(mgr, { kind: "building", address: ADDR, parentId: cx.id, name: "Building 1" });
    const b2 = st.addNode(mgr, { kind: "building", address: ADDR, parentId: cx.id, name: "Building 2" });
    const b3 = st.addNode(mgr, { kind: "building", address: ADDR, parentId: cx.id, name: "Building 3" });
    const e1 = st.addNode(mgr, { kind: "entrance", parentId: b1.id, name: "Entrance A" });
    const f2 = st.addNode(mgr, { kind: "floor", parentId: b2.id, name: "Ground", level: 0 });
    st.propose(mgr, { kind: "addUnits", from: "2027-02-01", units: [
      ...units("A", 6, "apartment", e1.id, 100, 80),
      ...units("B", 14, "apartment", f2.id, 70, 60),
      ...units("H", 3, "house", b3.id, 200, 150),
    ] }, "initial structure");
    expect(book.activeUnitCodes("2027-02-01")).toHaveLength(23);
    expect(st.scopeUnits({ kind: "node", id: b1.id }, "2027-02-01")).toHaveLength(6);
    expect(st.scopeUnits({ kind: "node", id: b2.id }, "2027-02-01")).toHaveLength(14);
    expect(st.scopeUnits({ kind: "node", id: b3.id }, "2027-02-01")).toHaveLength(3);
    expect(st.scopeUnits({ kind: "node", id: cx.id }, "2027-02-01")).toHaveLength(23);
    // a service for building 2 only and one for the whole complex
    book.defineService(mgr, { id: "lift-b2", labels: { el: "Ανελκυστήρας Β2", en: "Lift B2" }, category: "operations", payer: "owner", payableTo: "supplier", rule: equalRule({ effectiveFrom: "2027-02-01" }) });
    book.defineService(mgr, { id: "garden", labels: { el: "Κήπος", en: "Garden" }, category: "operations", payer: "owner", payableTo: "supplier", rule: equalRule({ effectiveFrom: "2027-02-01" }) });
    st.propose(mgr, { kind: "bindScope", from: "2027-02-01", serviceId: "lift-b2", scope: { kind: "node", id: b2.id } }, "lift serves building 2");
    st.propose(mgr, { kind: "bindScope", from: "2027-02-01", serviceId: "garden", scope: { kind: "node", id: cx.id } }, "garden serves the complex");
    book.draftExpense(mgr, { serviceId: "lift-b2", month: "2027-02", amountMinor: 14_000, description: "Lift service", evidence: "INV-L1", date: "2027-02-10" });
    book.draftExpense(mgr, { serviceId: "garden", month: "2027-02", amountMinor: 23_000, description: "Garden", evidence: "INV-G1", date: "2027-02-10" });
    const pv = book.previewPeriod(mgr, "2027-02");
    expect(Object.keys(pv.totalsByUnit).filter((u) => (pv.totalsByUnit[u] ?? 0) > 0)).toHaveLength(23);
    expect(pv.totalsByUnit["B1"]).toBe(1000 + 1000); // 14,000/14 plus 23,000/23
    expect(pv.totalsByUnit["A1"]).toBe(1000);
    expect(pv.totalsByUnit["H1"]).toBe(1000);
    expect(Object.values(pv.totalsByUnit).reduce((a, x) => a + x, 0)).toBe(37_000);
    expect(book.reconcile(mgr).ok).toBe(true);
  });
  it("different buildings keep their own manager and the order of operations is deterministic", () => {
    const { st, mgr, book } = empty("org-A", "cx-2", "Complex 2");
    const b1 = st.addNode(mgr, { kind: "building", address: ADDR, name: "B1" });
    const b2 = st.addNode(mgr, { kind: "building", address: ADDR, name: "B2" });
    book.grantMembership(`cx-2-org`, { userId: "mgr-b2", role: "manager", validFrom: "2026-01-01" });
    st.updateNode(`cx-2-org`, b1.id, { managerUserIds: [mgr] });
    st.updateNode(`cx-2-org`, b2.id, { managerUserIds: ["mgr-b2"] });
    const mk = (u: string, node: string, code: string) => st.propose(u, { kind: "addUnits", from: "2027-02-01", units: [{ code, type: "apartment", nodeId: node, ownerLabel: code, weights: W(1, 1) }] }, "x");
    expect(() => mk(mgr, b2.id, "Z1")).toThrow();
    expect(mk("mgr-b2", b2.id, "Z1").status).toBe("applied");
    expect(mk(mgr, b1.id, "Y1").status).toBe("applied");
  });
});

describe("B. mixed-use complex", () => {
  it("handles shops, offices, parking, storage and EV charging with groups", () => {
    const { book, st, mgr } = empty("org-B", "mx-1", "Mixed Use");
    const cx = st.addNode(mgr, { kind: "complex", name: "Mixed Use" });
    const tower = st.addNode(mgr, { kind: "building", address: ADDR, parentId: cx.id, name: "Tower" });
    const garage = st.addNode(mgr, { kind: "building", address: ADDR, parentId: cx.id, name: "Garage" });
    const gf = st.addNode(mgr, { kind: "floor", parentId: tower.id, name: "Ground", level: 0 });
    const o3 = st.addNode(mgr, { kind: "floor", parentId: tower.id, name: "Floor 3", level: 3 });
    const bs = st.addNode(mgr, { kind: "floor", parentId: garage.id, name: "Basement", level: -1 });
    st.propose(mgr, { kind: "addUnits", from: "2027-02-01", units: [
      ...units("S", 4, "shop", gf.id, 120, 70),
      ...units("O", 6, "office", o3.id, 90, 60),
      ...Array.from({ length: 20 }, (_v, i): NewUnit => ({ code: `P${i + 1}`, type: "parking", nodeId: bs.id, ownerLabel: `P${i + 1}`, weights: W(5, 12), ...(i < 4 ? { features: ["ev"] } : {}) })),
      ...units("T", 5, "storage", bs.id, 8, 6),
    ] }, "mixed-use structure");
    expect(st.search(mgr, "2027-02-01", { type: "parking", active: true })).toHaveLength(20);
    expect(st.search(mgr, "2027-02-01", { feature: "ev" })).toHaveLength(4);
    expect(st.search(mgr, "2027-02-01", { nodeId: garage.id })).toHaveLength(25);
    const sum = st.summaryByNode(mgr, "2027-02-01");
    expect(sum.find((n) => n.id === tower.id)?.byType).toEqual({ shop: 4, office: 6 });
    // EV charging is a custom participation group
    const ev = st.defineGroup(mgr, "EV users", ["P1", "P2", "P3", "P4"]);
    book.defineService(mgr, { id: "ev-energy", labels: { el: "Φόρτιση EV", en: "EV charging" }, category: "energy", payer: "owner", payableTo: "supplier", rule: equalRule({ effectiveFrom: "2027-02-01" }) });
    st.propose(mgr, { kind: "bindScope", from: "2027-02-01", serviceId: "ev-energy", scope: { kind: "group", id: ev.id } }, "EV chargers");
    book.draftExpense(mgr, { serviceId: "ev-energy", month: "2027-02", amountMinor: 4_000, description: "EV energy", evidence: "INV-EV1", date: "2027-02-10" });
    const pv = book.previewPeriod(mgr, "2027-02");
    expect(pv.totalsByUnit["P1"]).toBe(1000);
    expect(pv.totalsByUnit["P5"] ?? 0).toBe(0);
    expect(pv.totalsByUnit["S1"] ?? 0).toBe(0);
    // a shop is split in two after the first period is published
    book.publishPeriod(mgr, "2027-02", pv.token, "pub-feb");
    const c = st.propose(mgr, { kind: "split", from: "2027-04-01", source: "S1", into: [
      { code: "S1A", type: "shop", nodeId: gf.id, ownerLabel: "S1A", weights: W(70, 40) },
      { code: "S1B", type: "shop", nodeId: gf.id, ownerLabel: "S1B", weights: W(50, 30) },
    ] }, "shop divided");
    expect(c.status).toBe("pending");
    expect(c.impact.weightTotalsAfter).toEqual(c.impact.weightTotalsBefore);
    st.approve(`mx-1-org`, c.id);
    expect(book.activeUnitCodes("2027-04-01")).toContain("S1A");
    expect(book.activeUnitCodes("2027-04-01")).not.toContain("S1");
    expect(book.statement(mgr, "S1", "2027-02").unit).toBe("S1");
    expect(book.reconcile(mgr).ok).toBe(true);
  });
});

describe("C. management company with different property structures", () => {
  function company() {
    const clock = { now: "2027-03-10T09:00:00Z" };
    const p = new Portfolio(Portfolio.initial("org-C", "Synthetic Management Co"), () => clock.now, (n) => new Uint8Array(n).map((_v, i) => i));
    const a = empty("org-C", "prop-a", "Residence A", clock, [mem("boss", "org_admin"), mem("shared-mgr", "manager")]);
    const b = empty("org-C", "prop-b", "Court B", clock, [mem("boss", "org_admin"), mem("shared-mgr", "manager")]);
    const c = empty("org-C", "prop-c", "Plaza C", clock, [mem("boss", "org_admin")]);
    for (const x of [a, b, c]) p.attach(x.book);
    a.st.addNode("boss", { kind: "building", address: ADDR, name: "Residence A" });
    const na = a.st.findNodes("boss", "Residence")[0]!;
    a.st.propose("boss", { kind: "addUnits", from: "2027-04-01", units: units("A", 12, "apartment", na.id, 80, 70) }, "init");
    const nb = b.st.addNode("boss", { kind: "building", name: "Court B", address: { street: "Test Rd", number: "7", postalCode: "11111", city: "Patras", country: "GR" } });
    b.st.propose("boss", { kind: "addUnits", from: "2027-04-01", units: [...units("H", 5, "house", nb.id, 150, 120), ...units("G", 5, "parking", nb.id, 10, 12)] }, "init");
    const nc = c.st.addNode("boss", { kind: "building", address: ADDR, name: "Plaza C" });
    c.st.propose("boss", { kind: "addUnits", from: "2027-04-01", units: [...units("S", 8, "shop", nc.id, 100, 50), ...units("O", 3, "office", nc.id, 100, 80)] }, "init");
    return { p, a, b, c, clock };
  }
  it("shows consolidated and per-property figures from each property's own permissions", () => {
    const { p } = company();
    expect(p.dashboard("boss").map((r) => [r.buildingId, r.units]).sort()).toEqual([["prop-a", 0], ["prop-b", 0], ["prop-c", 0]]);
    expect(p.compare("boss")).toHaveLength(3);
    expect(p.dashboard("shared-mgr")).toHaveLength(2);
    expect(p.dashboard("stranger")).toHaveLength(0);
  });
  it("searches across properties and keeps tenants separate", () => {
    const { p } = company();
    expect(p.search("boss", "court").some((r) => r.kind === "building" && r.buildingId === "prop-b")).toBe(true);
    expect(p.search("boss", "Patras").some((r) => r.kind === "node" && r.buildingId === "prop-b")).toBe(true);
    expect(p.search("boss", "", { type: "shop", active: false }).every((r) => r.buildingId === "prop-c")).toBe(true);
    expect(p.search("shared-mgr", "").every((r) => r.buildingId !== "prop-c")).toBe(true);
    expect(p.search("stranger", "A1")).toEqual([]);
  });
  it("lets an organisation admin group properties; others cannot", () => {
    const { p } = company();
    const g = p.createPortfolio("boss", "Residential", ["prop-a", "prop-b"]);
    expect(p.compare("boss", g.id).map((r) => r.buildingId).sort()).toEqual(["prop-a", "prop-b"]);
    expect(() => p.createPortfolio("shared-mgr", "x", ["prop-a"])).toThrow();
  });
  it("keeps each property's structure, audit trail and approvals separate", () => {
    const { a, b } = company();
    expect(b.book.activeUnitCodes("2027-04-01")).toHaveLength(10);
    expect(a.book.activeUnitCodes("2027-04-01")).toHaveLength(12);
    expect(a.book.auditLog("boss").every((e) => !JSON.stringify(e).includes("prop-b"))).toBe(true);
    expect(() => a.st.propose("stranger", { kind: "archiveUnit", from: "2027-05-01", unit: "A1", reason: "x" }, "r")).toThrow();
  });
});

describe("import plan to applied structure", () => {
  const csv = [
    "complex;building;entrance;floor;code;type;owner;w_mil;w_m2;features;street;number;postal_code;city;country;lat;lon",
    "Cx;Block 1;A;0;A1;shop;Shop One;120;70;;Test St;1;10000;Athens;gr;37.975;23.7348",
    "Cx;Block 1;A;1;A2;apartment;Flat 2;100;80;ev;;;;;;;",
    "Cx;Block 2;;-1;P1;parking;Parking 1;5;12;ev;Test St;3;10000;Athens;GR;;",
  ].join("\n");
  it("parses semicolon CSV with quotes and a BOM and builds a plan", () => {
    const t = parseDelimited(`\uFEFF${csv}`);
    expect(t).toHaveLength(4);
    const plan = planImport(t, { from: "2027-02-01", existingCodes: [] });
    expect(plan.errors).toEqual([]);
    expect(plan.units.map((u) => u.code)).toEqual(["A1", "A2", "P1"]);
    expect(plan.weightKeys).toEqual(["mil", "m2"]);
    expect(plan.nodes.filter((n) => n.kind === "building")).toHaveLength(2);
    expect(plan.nodes.find((n) => n.kind === "building" && n.path.at(-1) === "Block 1")?.address?.country).toBe("GR");
  });
  it("reports every bad row and refuses formulas, duplicates, reused codes and unknown types", () => {
    const bad = [
      "building,code,type,w_mil,street,number,postal_code,city,country",
      "B,X1,apartment,100,Test St,1,10000,Athens,GR",
      "B,X1,apartment,100,,,,,",
      "B,X2,castle,100,,,,,",
      "B,X3,shop,-5,,,,,",
      "B,X4,shop,1.5,,,,,",
      "B,=cmd|' /C calc'!A0,shop,10,,,,,",
      "B,OLD,shop,10,,,,,",
      ",X5,shop,10,,,,,",
    ].join("\n");
    const plan = planImport(parseDelimited(bad), { from: "2027-02-01", existingCodes: ["OLD"] });
    expect(plan.units.map((u) => u.code)).toEqual(["X1"]);
    expect(plan.errors.map((e) => e.row)).toEqual([3, 4, 5, 6, 7, 8, 9]);
  });
  it("refuses a building without a full postal address, even when units are valid", () => {
    const rows = parseDelimited("building,code,type,w_mil,street,number,postal_code,city,country\nB,X1,shop,10,Test St,1,,Athens,GR");
    expect(planImport(rows, { from: "2027-02-01", existingCodes: [] }).errors[0]?.message).toMatch(/street, number, postal_code, city and country together/);
    const none = parseDelimited("building,code,type,w_mil\nB,X1,shop,10");
    expect(planImport(none, { from: "2027-02-01", existingCodes: [] }).errors[0]?.message).toMatch(/no postal address/);
  });
  it("requires the needed columns and limits the size", () => {
    expect(planImport(parseDelimited("code,type\nA,shop"), { from: "2027-02-01", existingCodes: [] }).errors.length).toBeGreaterThan(0);
    expect(() => parseDelimited("x".repeat(2_000_001))).toThrow(/FILE_TOO_LARGE/);
  });
  it("applies a clean plan as one approved change", () => {
    const { book, st, mgr } = empty("org-I", "imp-1", "Imported");
    const plan = planImport(parseDelimited(csv), { from: "2027-02-01", existingCodes: [] });
    const ids = new Map<string, string>();
    for (const n of plan.nodes) {
      const key = n.path.join("/");
      const parent = n.path.length > 1 ? ids.get(n.path.slice(0, -1).join("/")) : undefined;
      const made = st.addNode(mgr, { kind: n.kind, ...(parent ? { parentId: parent } : {}), name: n.path.at(-1) as string, ...(n.level !== undefined ? { level: n.level } : {}), ...(n.address ? { address: n.address } : {}), ...(n.latMicro !== undefined ? { latMicro: n.latMicro, lonMicro: n.lonMicro as number } : {}) });
      ids.set(key, made.id);
    }
    const c = st.propose(mgr, { kind: "addUnits", from: plan.from, units: plan.units.map((u) => ({ code: u.code, type: u.type, nodeId: ids.get(u.nodePath.join("/")) as string, ownerLabel: u.ownerLabel, weights: u.weights, features: u.features, ...(u.onboarding ? { onboarding: u.onboarding } : {}) })) }, "import");
    expect(c.status).toBe("applied");
    expect(book.activeUnitCodes("2027-02-01")).toEqual(["A1", "A2", "P1"]);
    expect(st.search(mgr, "2027-02-01", { feature: "ev" }).map((u) => u.code)).toEqual(["A2", "P1"]);
    // the owner column became an ownership record, marked as not yet verified against a deed
    const oh = new Occupancy(book).ownersAt(mgr, "A1", "2027-02-01");
    expect(oh).toEqual([expect.objectContaining({ holder: "Shop One", evidence: expect.stringMatching(/not yet verified/) })]);
  });
});
