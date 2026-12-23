import { describe, expect, it } from "vitest";
import { Maintenance } from "./maintenance";
import { Documents, scanUpload } from "./documents";
import { makeBook } from "./fixtures";
import { PermissionDenied } from "./errors";

const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]);
const h = "b".repeat(64);

describe("document vault", () => {
  it("rejects disguised or active files and blocks opening them", () => {
    expect(scanUpload("application/pdf", new Uint8Array([0x4d, 0x5a, 0, 0])).ok).toBe(false);
    expect(scanUpload("application/pdf", new TextEncoder().encode("%PDF-1.7 /JavaScript (app.alert)")).ok).toBe(false);
    expect(scanUpload("image/png", PDF).ok).toBe(false);
    const { book } = makeBook();
    const d = new Documents(book);
    const bad = d.upload("mgr", { title: "Fake", category: "invoice", access: "staff", mime: "application/pdf", bytes: 10, head: new Uint8Array([0x4d, 0x5a]), sha256: h });
    expect(bad.versions[0]?.status).toBe("rejected");
    expect(() => d.open("mgr", bad.id)).toThrow(/safety/);
  });
  it("access levels, versions, retention and manifest", () => {
    const { book, clock } = makeBook();
    const d = new Documents(book);
    const inv = d.upload("mgr", { title: "Elevator-free garden invoice", category: "invoice", access: "staff", mime: "application/pdf", bytes: 1000, head: PDF, sha256: h, retainUntil: "2037-01-01" });
    const rules = d.upload("mgr", { title: "House rules", category: "other", access: "residents", mime: "application/pdf", bytes: 1000, head: PDF, sha256: h });
    const u5 = d.upload("mgr", { title: "U5 statement", category: "statement", access: "unit", unit: "U5", mime: "application/pdf", bytes: 1000, head: PDF, sha256: h });
    expect(d.list("own5").map((x) => x.id).sort()).toEqual([rules.id, u5.id].sort());
    expect(d.list("own2").map((x) => x.id)).toEqual([rules.id]);
    expect(() => d.open("own2", u5.id)).toThrow(/not found/);
    expect(() => d.open("own2", inv.id)).toThrow();
    expect(d.list("aud").length).toBe(3);
    d.addVersion("mgr", rules.id, { mime: "application/pdf", bytes: 1200, head: PDF, sha256: "c".repeat(64) });
    expect(d.open("ten2", rules.id).latest.n).toBe(2);
    expect(() => d.remove("mgr", inv.id, "cleanup")).toThrow(/kept until/);
    clock.now = "2037-02-01T00:00:00Z";
    d.remove("mgr", inv.id, "retention ended");
    expect(d.manifest("aud").lines).toHaveLength(4);
    expect(d.manifest("aud").sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(() => d.upload("own5", { title: "x", category: "other", access: "staff", mime: "application/pdf", bytes: 1, head: PDF, sha256: h })).toThrow(PermissionDenied);
  });
});

describe("equipment and maintenance", () => {
  it("assets, QR payload, calendar/runtime plans and verified completion", () => {
    const { book, clock } = makeBook();
    const m = new Maintenance(book);
    const pump = m.addAsset("mgr", { type: "pool pump", name: "Pool pump", location: "Pool room", installed: "2026-03-01", warrantyUntil: "2027-03-20", manufacturer: "Synthetic Pumps", serial: "SP-001", lifecycleYears: 10 });
    expect(m.qrPayload(pump.id)).toBe(`b360://asset/b-1/${pump.id}`);
    const light = m.addAsset("mgr", { type: "lighting", name: "Garden lights", location: "Garden", installed: "2026-01-15" });
    const p1 = m.addPlan("mgr", { assetId: pump.id, task: "Pump service", trigger: { kind: "runtime", everyHours: 500 }, compliance: false });
    m.addPlan("mgr", { assetId: light.id, task: "Lighting inspection", trigger: { kind: "calendar", everyMonths: 12 }, compliance: true });
    expect(m.due("2027-02-10").map((d) => d.plan.task)).toEqual(["Lighting inspection"]);
    m.recordReading("mgr", pump.id, 460, 0);
    expect(() => m.recordReading("mgr", pump.id, 100, 0)).toThrow(/backwards/);
    expect(m.due("2027-02-10").some((d) => d.plan.id === p1.id && !d.overdue)).toBe(true);
    const wo = m.createWorkOrder("mgr", { title: "Service pump", assetId: pump.id, planId: p1.id });
    expect(() => m.assign("mgr", wo.id, "own5")).toThrow(/contractor/);
    m.assign("mgr", wo.id, "con");
    expect(m.myWorkOrders("con")).toHaveLength(1);
    expect(() => m.progress("con", wo.id, "done", "finished")).toThrow(/evidence/);
    m.progress("con", wo.id, "done", "finished", ["DOC-0001"], 12000);
    expect(() => m.verify("con", wo.id)).toThrow(PermissionDenied);
    m.verify("mgr", wo.id);
    expect(m.due("2027-02-10").some((d) => d.plan.id === p1.id)).toBe(false);
    expect(m.assetHistory("mgr", pump.id).totalCostMinor).toBe(12000);
    clock.now = "2027-02-10T00:00:00Z";
    expect(m.alerts("2027-02-10").map((a) => a.kind)).toEqual(expect.arrayContaining(["warranty", "compliance"]));
    expect(m.lifecycle("2027-02-10")[0]).toMatchObject({ expectedReplacementYear: 2036, label: "Estimate" });
  });
  it("contracts, spare parts and pool bookings with limits and privacy", () => {
    const { book } = makeBook();
    const m = new Maintenance(book);
    m.addContract("mgr", { vendor: "Garden Co (synthetic)", subject: "Gardening", starts: "2026-03-01", ends: "2027-03-01", noticeDays: 30, amountMinor: 120000, autoRenew: true });
    const part = m.addPart("mgr", { name: "Pool filter", assetType: "pool pump", qty: 2, minQty: 1 });
    m.useParts("mgr", part.id, 1);
    // Read views are permission-checked: staff see contracts and parts, residents and contractors do not.
    expect(m.contracts("mgr")).toHaveLength(1);
    expect(m.parts("dep")[0]).toMatchObject({ name: "Pool filter", qty: 1 });
    expect(() => m.contracts("own5")).toThrow(PermissionDenied);
    expect(() => m.parts("con")).toThrow(PermissionDenied);
    expect(m.alerts("2027-02-10").map((a) => a.kind)).toEqual(expect.arrayContaining(["auto-renewal", "spare-part"]));
    m.setBookingRule("mgr", "FAC-POOL", { maxHours: 2, maxPerUnitPerWeek: 1, openHour: 9, closeHour: 21 });
    m.reserve("own5", "FAC-POOL", "U5", "2027-06-01T10:00:00Z", "2027-06-01T12:00:00Z");
    expect(() => m.reserve("own2", "FAC-POOL", "U2", "2027-06-01T11:00:00Z", "2027-06-01T12:00:00Z")).toThrow(/taken/);
    expect(() => m.reserve("own5", "FAC-POOL", "U5", "2027-06-03T10:00:00Z", "2027-06-03T11:00:00Z")).toThrow(/limit/);
    expect(() => m.reserve("own5", "FAC-POOL", "U5", "2027-05-30T10:00:00Z", "2027-05-30T11:00:00Z")).toThrow(/limit/); // also backwards in time
    expect(() => m.reserve("own2", "FAC-POOL", "U2", "2027-06-02T06:00:00Z", "2027-06-02T07:00:00Z")).toThrow(/hours/);
    expect(() => m.reserve("own2", "FAC-POOL", "U5", "2027-06-02T10:00:00Z", "2027-06-02T11:00:00Z")).toThrow(/own unit/);
    expect(m.bookings("own2", "FAC-POOL")[0]?.unit).toBe("");
    expect(m.bookings("own5", "FAC-POOL")[0]?.unit).toBe("U5");
  });
});

describe("asset retirement", () => {
  it("M31-08: retiring needs a reason, closed work orders, and removes the asset from due lists and lifecycle", () => {
    const { book } = makeBook();
    const m = new Maintenance(book);
    const pump = m.addAsset("mgr", { type: "pool pump", name: "Pool pump", location: "Pool room", installed: "2026-03-01", lifecycleYears: 10 });
    m.addPlan("mgr", { assetId: pump.id, task: "Service", trigger: { kind: "calendar", everyMonths: 6 }, compliance: false });
    const wo = m.createWorkOrder("mgr", { title: "Fix", assetId: pump.id });
    expect(() => m.retireAsset("mgr", pump.id, "Replaced")).toThrow(/open work orders/);
    m.cancelWorkOrder("mgr", wo.id, "no longer needed");
    expect(() => m.retireAsset("mgr", pump.id, "  ")).toThrow();
    expect(() => m.retireAsset("own1", pump.id, "Replaced")).toThrow(PermissionDenied);
    const r = m.retireAsset("mgr", pump.id, "Replaced by a new pump");
    expect(r.status).toBe("retired");
    expect(r.retired?.reason).toBe("Replaced by a new pump");
    expect(m.due("2030-01-01")).toHaveLength(0);
    expect(m.lifecycle("2030-01-01")).toHaveLength(0);
    expect(m.assets("mgr").some((a) => a.id === pump.id)).toBe(true); // the record stays
    expect(() => m.retireAsset("mgr", pump.id, "again")).toThrow(/already retired/);
  });
});

