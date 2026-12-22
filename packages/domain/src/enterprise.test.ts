/**
 * Enterprise scenarios: platform operator creates a management company, the company creates buildings with mandatory identity,
 * groups them in a complex, records shared costs once, and keeps each building's ledger and reserve funds apart.
 * Everything here is synthetic.
 */
import { describe, expect, it } from "vitest";
import { Portfolio } from "./platform";
import { PlatformAdmin } from "./platformAdmin";
import { Funds } from "./funds";
import { equalRule, sharesRule } from "./fixtures";
import type { Book } from "./book";

const ADDR = { street: "Test St", number: "1", postalCode: "10000", city: "Athens", country: "GR" };
const U = (prefix: string, n: number, mil: number) => Array.from({ length: n }, (_v, i) => ({ code: `${prefix}${i + 1}`, ownerLabel: `${prefix}${i + 1} owner`, weights: { mil } }));

function company() {
  const clock = { now: "2027-01-05T09:00:00Z" };
  const plat = new PlatformAdmin(PlatformAdmin.initial(["ops1"]), () => clock.now);
  const org = plat.createOrg("ops1", { orgId: "org-ent", name: "Synthetic Management Co", firstAdmin: "boss" });
  const pf = new Portfolio(org, () => clock.now);
  plat.attach(pf);
  return { clock, plat, pf };
}
const mk = (pf: Portfolio, clock: { now: string }, id: string, n: number, mil: number, over: Record<string, unknown> = {}) =>
  pf.createBuilding("boss", { buildingId: id, name: `Building ${id}`, address: ADDR, units: U(id.toUpperCase(), n, mil), ...over }, () => clock.now);

describe("platform administration", () => {
  it("only an operator creates, suspends and reactivates companies, with a reason, and never sees financial data", () => {
    const { plat, pf, clock } = company();
    expect(() => plat.createOrg("boss", { orgId: "org-x", name: "X", firstAdmin: "adm-x" })).toThrow(/platform operator/);
    expect(() => plat.createOrg("ops1", { orgId: "org-ent", name: "Dup", firstAdmin: "adm-y" })).toThrow(/ids are never reused/);
    mk(pf, clock, "b-a", 4, 100);
    expect(plat.overview("ops1")).toEqual([expect.objectContaining({ orgId: "org-ent", status: "active", buildings: 1, complexes: 0 })]);
    expect(JSON.stringify(plat.overview("ops1"))).not.toMatch(/outstanding|balance|owner/i);
    expect(() => plat.suspendOrg("ops1", "org-ent", "")).toThrow();
    expect(plat.overview("ops1")[0]?.status).toBe("active"); // a refused action changes nothing
    plat.suspendOrg("ops1", "org-ent", "contract ended (synthetic)");
    expect(() => mk(pf, clock, "b-b", 3, 100)).toThrow(/suspended/);
    plat.reactivateOrg("ops1", "org-ent", "renewed (synthetic)");
    expect(() => mk(pf, clock, "b-b", 3, 100)).not.toThrow();
    expect(plat.auditTrail("ops1").map((a) => a.action)).toEqual(["org.create", "denied", "org.suspend", "org.reactivate"]);
    expect(() => plat.auditTrail("boss")).toThrow();
  });
});

describe("mandatory building identity", () => {
  it("refuses a building without a full postal address and keeps ids unique", () => {
    const { pf, clock } = company();
    expect(() => mk(pf, clock, "b-a", 2, 100, { address: undefined })).toThrow(/full postal address/);
    expect(() => mk(pf, clock, "b-a", 2, 100, { address: { ...ADDR, postalCode: "" } })).toThrow();
    expect(() => mk(pf, clock, "b-a", 2, 100, { address: { ...ADDR, country: "Greece" } })).toThrow(/country/);
    expect(() => mk(pf, clock, "b-a", 2, 100, { latMicro: 37_975_000 })).toThrow(/together/);
    mk(pf, clock, "b-a", 2, 100, { latMicro: 37_975_000, lonMicro: 23_734_800 });
    expect(() => mk(pf, clock, "b-a", 2, 100)).toThrow(/never reused/);
    expect(pf.identities("boss")[0]).toMatchObject({ buildingId: "b-a", address: ADDR, latMicro: 37_975_000 });
    expect(pf.identityGaps("boss")).toEqual([]);
  });
  it("lets name and address be corrected but never the id, and records every edit", () => {
    const { pf, clock } = company();
    mk(pf, clock, "b-a", 2, 100);
    pf.updateIdentity("boss", "b-a", { address: { ...ADDR, number: "2" } });
    expect(pf.identities("boss")[0]).toMatchObject({ buildingId: "b-a", address: { number: "2" }, edits: [{ by: "boss", fields: ["address"] }] });
    expect(() => pf.updateIdentity("boss", "b-a", { address: { ...ADDR, city: "" } })).toThrow();
    expect(() => pf.updateIdentity("boss", "b-a", { name: "Changed", address: { ...ADDR, city: "" } })).toThrow();
    expect(pf.identities("boss")[0]).toMatchObject({ address: { number: "2" }, edits: [{ fields: ["address"] }] });
    expect(pf.identities("boss")[0]?.name).not.toBe("Changed"); // all fields or none
  });
  it("reports existing buildings that lack an identity record", () => {
    const { pf, clock } = company();
    const b = mk(pf, clock, "b-a", 2, 100);
    const loose = pf as unknown as { s: { buildings?: unknown[] } };
    loose.s.buildings = [];
    expect(pf.identityGaps("boss")).toEqual([{ buildingId: "b-a", name: "Building b-a", problem: "NO_IDENTITY_RECORD" }]);
    pf.registerIdentity("boss", "b-a", { address: ADDR });
    expect(pf.identityGaps("boss")).toEqual([]);
    expect(b.info().buildingId).toBe("b-a");
  });
});

describe("complex with independent buildings and shared expenses", () => {
  function complex() {
    const { pf, clock, plat } = company();
    const a = mk(pf, clock, "b-a", 6, 100, { managers: ["mgr"] });
    const b = mk(pf, clock, "b-b", 3, 100, { managers: ["mgr"] });
    const c = mk(pf, clock, "b-c", 4, 150, { managers: ["mgr"] });
    const cx = pf.createComplex("boss", { name: "Synthetic Complex", address: ADDR, buildingIds: ["b-a", "b-b", "b-c"] });
    // each building has its own service for its own cost and the shared one
    for (const k of [a, b, c]) k.defineService("mgr", { id: "cleaning", labels: { el: "Καθαριότητα", en: "Cleaning" }, category: "ops", payer: "owner", payableTo: "supplier", rule: equalRule({ effectiveFrom: "2027-01-01" }) });
    pf.defineSharedService("mgr", cx.id, { id: "garage", labels: { el: "Γκαράζ", en: "Garage" }, category: "ops", payer: "owner", rule: equalRule({ effectiveFrom: "2027-01-01" }) });
    return { pf, clock, plat, a, b, c, cx };
  }
  const shared = (pf: Portfolio, cx: string, over: Record<string, unknown> = {}) =>
    pf.recordSharedExpense("mgr", cx, { serviceId: "garage", month: "2027-02", amountMinor: 130_001, description: "Garage door", evidence: "INV-G-1", date: "2027-02-03", basis: { kind: "weight", weight: "mil" }, key: "sx-key-0001", ...over } as Parameters<Portfolio["recordSharedExpense"]>[2]);

  it("an organisation administrator alone cannot book costs: separation of duties", () => {
    const { pf, cx } = complex();
    expect(() => pf.recordSharedExpense("boss", cx.id, { serviceId: "garage", month: "2027-02", amountMinor: 100, description: "x", evidence: "y", date: "2027-02-03", basis: { kind: "equal" }, key: "sx-key-9999" })).toThrow(/Not permitted/);
    expect(pf.complexes("boss")[0]?.shared).toEqual([]);
  });
  it("a building belongs to one complex only", () => {
    const { pf } = complex();
    expect(() => pf.createComplex("boss", { name: "Other", address: ADDR, buildingIds: ["b-a"] })).toThrow(/one complex only/);
    expect(() => pf.createComplex("boss", { name: "NoAddr", address: { ...ADDR, street: "" }, buildingIds: [] })).toThrow();
  });
  it("splits a shared cost exactly by building weight, records it once and posts one draft per building", () => {
    const { pf, a, b, c, cx } = complex();
    const sx = shared(pf, cx.id);
    // weights A 600, B 300, C 600 of 1500. Exact parts 52000.4, 26000.2, 52000.4: the spare cent goes to the first building on a tie
    expect(sx.allocations.map((x) => x.amountMinor)).toEqual([52_001, 26_000, 52_000]);
    expect(sx.allocations.reduce((n, x) => n + x.amountMinor, 0)).toBe(130_001);
    for (const [bk, amt] of [[a, 52_001], [b, 26_000], [c, 52_000]] as [Book, number][]) expect(bk.expenses("mgr", "2027-02").map((e) => e.amountMinor)).toEqual([amt]);
    expect(pf.reconcileComplex("mgr", cx.id)).toMatchObject({ ok: true, sharedTotalMinor: 130_001, allocatedMinor: 130_001 });
  });
  it("does not count the shared cost twice in the complex report", () => {
    const { pf, a, cx } = complex();
    shared(pf, cx.id);
    a.draftExpense("mgr", { serviceId: "cleaning", month: "2027-02", amountMinor: 9_000, description: "Cleaning A", evidence: "INV-C-A", date: "2027-02-04" });
    const r = pf.complexReport("mgr", cx.id, "2027-02");
    expect(r.sharedMinor).toBe(130_001);
    expect(r.directMinor).toBe(9_000);
    expect(r.expensesMinor).toBe(139_001);
    // the sum of what the three buildings booked is the same number, not 139,001 plus 130,001
    const booked = ["b-a", "b-b", "b-c"].reduce((n, id) => n + (pf as unknown as { books: Map<string, Book> }).books.get(id)!.expenses("mgr", "2027-02").reduce((x, e) => x + e.amountMinor, 0), 0);
    expect(booked).toBe(139_001);
  });
  it("is idempotent: the same key returns the same record, other data with that key is refused", () => {
    const { pf, a, cx } = complex();
    const one = shared(pf, cx.id);
    const two = shared(pf, cx.id);
    expect(two.id).toBe(one.id);
    expect(pf.complexes("mgr")[0]?.shared).toHaveLength(1);
    expect(a.expenses("mgr", "2027-02")).toHaveLength(1);
    expect(() => shared(pf, cx.id, { amountMinor: 1 })).toThrow(/different data/);
  });
  it("supports equal and fixed shares and conserves the total", () => {
    const { pf, cx } = complex();
    const eq = shared(pf, cx.id, { key: "sx-key-0002", amountMinor: 100, basis: { kind: "equal" } });
    expect(eq.allocations.map((x) => x.amountMinor)).toEqual([34, 33, 33]);
    const fx = shared(pf, cx.id, { key: "sx-key-0003", amountMinor: 1_000, basis: { kind: "fixed", shares: { "b-a": 1, "b-b": 1, "b-c": 2 } } });
    expect(fx.allocations.map((x) => x.amountMinor)).toEqual([250, 250, 500]);
    expect(() => shared(pf, cx.id, { key: "sx-key-0004", basis: { kind: "fixed", shares: { "b-a": 1 } } })).toThrow(/share is required/);
  });
  it("rolls back every building if one building cannot take the expense", () => {
    const { pf, a, b, c, cx } = complex();
    // building C has no service "heat"; the other two get it
    for (const k of [a, b]) k.defineService("mgr", { id: "heat", labels: { el: "Θέρμανση", en: "Heat" }, category: "ops", payer: "owner", payableTo: "supplier", rule: sharesRule({ effectiveFrom: "2027-01-01" }) });
    expect(() => shared(pf, cx.id, { serviceId: "heat", key: "sx-key-0005" })).toThrow();
    for (const k of [a, b, c]) expect(k.expenses("mgr", "2027-02")).toEqual([]);
    expect(pf.complexes("mgr")[0]?.shared).toEqual([]);
  });
  it("each building bills its own units from its own part", () => {
    const { pf, a, b, c, cx } = complex();
    shared(pf, cx.id);
    const pa = a.previewPeriod("mgr", "2027-02");
    expect(Object.values(pa.totalsByUnit).reduce((n, x) => n + x, 0)).toBe(52_001);
    expect(Object.keys(pa.totalsByUnit).every((u) => u.startsWith("B-A"))).toBe(true);
    expect(Object.keys(pa.totalsByUnit)).toHaveLength(6);
    a.publishPeriod("mgr", "2027-02", pa.token, "pub-a");
    expect(a.summary("mgr").billedMinor).toBe(52_001);
    expect(b.summary("mgr").billedMinor).toBe(0);
    expect(c.summary("mgr").billedMinor).toBe(0);
  });
  it("keeps reserve funds and accounts of each building apart", () => {
    const { pf, a, b, cx } = complex();
    void cx;
    const fa = new Funds(a).create("mgr", { labels: { el: "Αποθεματικό Α", en: "Reserve A" }, purpose: "general", targetMinor: 600_000, contingencyBp: 0, inflationBpPerYear: 0, startMonth: "2027-02", deadline: "2027-07", weighting: { kind: "equal" }, exemptions: [], autoStopAtTarget: true, evidence: "Assembly A" });
    new Funds(b).create("mgr", { labels: { el: "Αποθεματικό Β", en: "Reserve B" }, purpose: "general", targetMinor: 90_000, contingencyBp: 0, inflationBpPerYear: 0, startMonth: "2027-02", deadline: "2027-04", weighting: { kind: "equal" }, exemptions: [], autoStopAtTarget: true, evidence: "Assembly B" });
    new Funds(a).issue("mgr", fa.id, "2027-02", "2027-02-20", "issue-a-1");
    const by = pf.fundsByBuilding("mgr");
    expect(by.map((x) => [x.buildingId, x.funds.map((f) => f.name)])).toEqual([["b-a", ["Reserve A"]], ["b-b", ["Reserve B"]], ["b-c", []]]);
    expect(a.fundBalance(fa.id)).toBeGreaterThan(0);
    // nothing moved in B: its own fund and ledger are untouched by A's contribution
    expect(by[1]?.funds[0]?.balanceMinor).toBe(0);
    expect(b.summary("mgr").billedMinor).toBe(0);
    expect(a.reconcile("mgr").ok && b.reconcile("mgr").ok).toBe(true);
  });
});
