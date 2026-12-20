import { describe, expect, it } from "vitest";
import { BuildingConfig } from "./config";
import { Occupancy } from "./occupancy";
import { PermissionDenied } from "./errors";
import { makeBook } from "./fixtures";

describe("building configuration adapts navigation", () => {
  it("8-house complex without elevator or heating hides those modules", () => {
    const { book } = makeBook();
    const c = new BuildingConfig(book);
    c.setPropertyType("mgr", "house_complex");
    c.addFacility("mgr", { kind: "garden", name: "Shared garden", active: true, optional: false, bookable: false });
    c.addFacility("mgr", { kind: "common_lighting", name: "Outdoor lighting", active: true, optional: false, bookable: false });
    const pool = c.addFacility("mgr", { kind: "pool", name: "Pool", active: false, optional: true, bookable: true });
    let m = c.enabledModules();
    expect(m).not.toContain("elevator");
    expect(m).not.toContain("heating");
    expect(m).not.toContain("pool");
    expect(m).toContain("garden");
    expect(m).toContain("energy");
    c.setFacilityActive("mgr", pool.id, true);
    m = c.enabledModules();
    expect(m).toContain("pool");
    expect(m).toContain("bookings");
    expect(c.maintenanceTemplates().some((t) => /Elevator/.test(t.task))).toBe(false);
    expect(c.maintenanceTemplates().some((t) => /Pool/.test(t.task))).toBe(true);
  });
  it("multi-building complex needs two structures and scopes obligations by building", () => {
    const { book } = makeBook();
    const c = new BuildingConfig(book);
    expect(() => c.setPropertyType("mgr", "multi_building_complex")).toThrow(/two/);
    c.setPropertyType("mgr", "multi_building_complex", [{ id: "A", name: "Block A" }, { id: "B", name: "Block B" }]);
    for (const u of ["U1", "U2", "U3", "U4"]) c.setUnitProfile("mgr", u, { type: "apartment", structureId: "A" });
    for (const u of ["U5", "U6", "U7", "U8"]) c.setUnitProfile("mgr", u, { type: "apartment", structureId: "B" });
    expect(c.unitsFor({ kind: "structure", id: "B" })).toEqual(["U5", "U6", "U7", "U8"]);
    expect(c.unitsFor({ kind: "complex" })).toHaveLength(8);
    const g = c.defineGroup("mgr", "Pool users", ["U1", "U5"]);
    expect(c.unitsFor({ kind: "group", id: g.id })).toEqual(["U1", "U5"]);
    expect(c.enabledModules()).toContain("portfolio");
  });
  it("regional packs and permissions", () => {
    const { book } = makeBook();
    const c = new BuildingConfig(book);
    c.applyRegion("mgr", "GB");
    expect(c.view().regional.currency).toBe("GBP");
    expect(() => c.addFacility("own5", { kind: "gym", name: "Gym", active: true, optional: true, bookable: true })).toThrow(PermissionDenied);
    expect(() => c.setModuleDisabled("mgr", "finance", true)).toThrow();
    c.setModuleDisabled("mgr", "procurement", true);
    expect(c.enabledModules()).not.toContain("procurement");
  });
});

describe("ownership and occupancy", () => {
  it("records shared ownership, refuses over 100% and transfers atomically", () => {
    const { book } = makeBook();
    const o = new Occupancy(book, () => "CODE1234");
    o.addOwnership("mgr", { unit: "U1", holder: "Owner A", num: 1, den: 2, from: "2020-01-01", evidence: "Deed 1" });
    o.addOwnership("mgr", { unit: "U1", holder: "Owner B", num: 1, den: 2, from: "2020-01-01", evidence: "Deed 1" });
    expect(() => o.addOwnership("mgr", { unit: "U1", holder: "C", num: 1, den: 3, from: "2021-01-01", evidence: "x" })).toThrow(/100%/);
    expect(() => o.transfer("mgr", "U1", "2027-01-01", [{ holder: "C", num: 2, den: 3 }], "Deed 2")).toThrow(/100%/);
    o.transfer("mgr", "U1", "2027-01-01", [{ holder: "Owner C", num: 1, den: 1 }], "Deed 2");
    expect(o.ownersAt("mgr", "U1", "2026-06-01").map((x) => x.holder)).toEqual(["Owner A", "Owner B"]);
    expect(o.ownersAt("mgr", "U1", "2027-02-01").map((x) => x.holder)).toEqual(["Owner C"]);
    expect(o.coverageGaps("mgr", "2027-02-01")).not.toContain("U1");
    expect(o.coverageGaps("mgr", "2027-02-01")).toContain("U2");
  });
  it("tenants: no overlap, responsibility per service, own-unit privacy", () => {
    const { book } = makeBook();
    const o = new Occupancy(book, () => "X");
    o.addTenancy("mgr", { unit: "U2", tenant: "Tenant T", from: "2026-01-01", paysServices: ["water"] });
    expect(() => o.addTenancy("mgr", { unit: "U2", tenant: "Other", from: "2026-06-01", paysServices: [] })).toThrow(/overlap|covers/);
    expect(o.responsibleParty("U2", "water", "2027-02-01")).toBe("tenant");
    expect(o.responsibleParty("U2", "roof", "2027-02-01")).toBe("owner");
    expect(o.history("own2", "U2").tenancies).toHaveLength(1);
    expect(() => o.history("own5", "U2")).toThrow(PermissionDenied);
  });
  it("invitations: hashed, single use, expire", () => {
    const { book, clock } = makeBook();
    const o = new Occupancy(book, () => "SECRET-CODE-1");
    const { code } = o.invite("mgr", { unit: "U6", role: "tenant", days: 7 });
    expect(JSON.stringify(book.snapshot())).not.toContain("SECRET-CODE-1");
    o.accept("new.tenant", code);
    expect(book.can("new.tenant", "statement:read:own", "U6")).toBe(true);
    expect(book.can("new.tenant", "statement:read:own", "U5")).toBe(false);
    expect(() => o.accept("other.user", code)).toThrow(/invalid/);
    const second = new Occupancy(book, () => "SECRET-2").invite("mgr", { role: "owner", unit: "U7", days: 1 });
    clock.now = "2027-02-12T09:00:00Z";
    expect(() => o.accept("late.user", second.code)).toThrow(/expired/);
    expect(() => o.invite("mgr", { role: "org_admin", days: 1 })).toThrow();
  });
});
