import { describe, expect, it } from "vitest";
import { Automation, type AutoRule } from "./automation";
import { Community } from "./community";
import { makeBook } from "./fixtures";
import { Funds } from "./funds";
import { Maintenance } from "./maintenance";
import { Procurement } from "./procurement";

const D = "2027-02-10";
const setup = () => { const { book } = makeBook(); return { book, a: new Automation(book) }; };
const monthly = (day: number): AutoRule["trigger"] => ({ kind: "monthly", day });

describe("automation rules", () => {
  it("events come from the real records: urgent incident, contract notice, fund below target", () => {
    const { book, a } = setup();
    const com = new Community(book), m = new Maintenance(book), f = new Funds(book);
    a.add("mgr", { name: "Urgent", trigger: { kind: "event", event: "incident.urgent" }, action: "create-work-order" });
    a.add("mgr", { name: "Contract", trigger: { kind: "event", event: "contract.notice" }, action: "notify-manager" });
    a.add("mgr", { name: "Fund", trigger: { kind: "event", event: "fund.below-target" }, action: "notify-manager" });
    expect(a.preview("mgr", D)).toEqual([]);
    const i = com.reportIncident("own1", { kind: "safety", title: "Gas smell", body: "x", priority: "urgent" });
    const k = m.addContract("mgr", { vendor: "V", subject: "Lift service", starts: "2026-03-01", ends: "2027-03-20", noticeDays: 30, amountMinor: 100, autoRenew: true });
    const fund = f.create("mgr", { labels: { el: "Τ", en: "Roof" }, purpose: "general", targetMinor: 1000, deadline: "2027-04", startMonth: "2027-01", contingencyBp: 0, inflationBpPerYear: 0, weighting: { kind: "equal" }, exemptions: [], autoStopAtTarget: true, evidence: "Assembly" });
    expect(a.preview("mgr", D).map((x) => x.ref)).toEqual([i.id, k.id, fund.id]);
    const got: string[] = [];
    expect(a.run("mgr", D, { "create-work-order": (d) => { got.push(d.reason); return "ok"; } })).toHaveLength(3);
    expect(got).toEqual(["Gas smell"]);
    expect(a.run("mgr", "2027-02-11", { "create-work-order": () => "again" })).toEqual([]); // each record once
  });
  it("a preview changes nothing", () => {
    const { book, a } = setup();
    a.add("mgr", { name: "Drafts", trigger: monthly(1), action: "generate-recurring-drafts" });
    // Modules that nobody used yet get an empty container in memory; every record, the audit and the rules must stay the same.
    const state = () => { const x = book.snapshot() as unknown as { ext: Record<string, unknown> }; return JSON.stringify({ ...x, ext: x.ext["automation"] }); };
    const before = state();
    expect(a.preview("mgr", D)).toMatchObject([{ name: "Drafts", action: "generate-recurring-drafts", waits: false }]);
    expect(state()).toBe(before);
    expect(a.preview("mgr", "2027-02-01")).toHaveLength(1);
  });
  it("a role condition: the rule runs only for a person with that role", () => {
    const { book, a } = setup();
    a.add("mgr", { name: "Money", trigger: monthly(1), action: "notify-manager", onlyRoles: ["treasurer"] });
    expect(a.run("mgr", D, {})).toEqual([]);
    book.grantMembership("org", { userId: "treas", role: "manager", validFrom: "2026-01-01" }); // manager and treasurer
    expect(a.run("treas", D, {})).toHaveLength(1);
    expect(() => a.add("mgr", { name: "x", trigger: monthly(1), action: "notify-manager", onlyRoles: ["king" as never] })).toThrow(/role/);
  });
  it("an approval gate: nothing happens before a person agrees, and one decision is final", () => {
    const { a } = setup();
    a.add("mgr", { name: "Gate", trigger: monthly(1), action: "generate-recurring-drafts", needsApproval: true });
    let n = 0; const h = { "generate-recurring-drafts": () => { n++; return "3 drafts"; } };
    const [w] = a.run("mgr", D, h);
    expect(w?.status).toBe("waiting"); expect(n).toBe(0);
    expect(a.run("mgr", D, h)).toEqual([]);
    expect(() => a.decide("own1", w!.id, true, h)).toThrow();
    expect(a.decide("mgr", w!.id, true, h)).toMatchObject({ status: "done", result: "3 drafts", decidedBy: "mgr" });
    expect(n).toBe(1);
    expect(() => a.decide("mgr", w!.id, true, h)).toThrow(/decided/);
    const r2 = a.run("mgr", "2027-03-02", h)[0]!;
    expect(a.decide("mgr", r2.id, false, h).status).toBe("refused"); expect(n).toBe(1);
  });
  it("a step that fails is recorded and tried again; the other rules still run", () => {
    const { a } = setup();
    a.add("mgr", { name: "Bad", trigger: monthly(1), action: "send-reminders" });
    a.add("mgr", { name: "Good", trigger: monthly(1), action: "notify-manager" });
    const r = a.run("mgr", D, { "send-reminders": () => { throw new Error("no permission"); } });
    expect(r.map((x) => x.status)).toEqual(["failed", "done"]);
    expect(a.run("mgr", D, { "send-reminders": () => "sent" })).toMatchObject([{ status: "done", result: "sent" }]);
  });
  it("finds conflicts: the same work twice", () => {
    const { a } = setup();
    const x = a.add("mgr", { name: "A", trigger: monthly(1), action: "send-reminders" });
    const y = a.add("mgr", { name: "B", trigger: monthly(1), action: "send-reminders" });
    const z = a.add("mgr", { name: "C", trigger: monthly(15), action: "send-reminders" });
    a.add("mgr", { name: "D", trigger: { kind: "event", event: "incident.urgent" }, action: "notify-manager" });
    expect(a.conflicts("mgr")).toEqual([{ a: x.id, b: y.id, kind: "same" }, { a: x.id, b: z.id, kind: "twice" }, { a: y.id, b: z.id, kind: "twice" }]);
    a.setEnabled("mgr", y.id, false);
    a.update("mgr", z.id, { onlyRoles: ["org_admin"] }); a.update("mgr", x.id, { onlyRoles: ["manager"] });
    expect(a.conflicts("mgr")).toEqual([]);
  });
  it("keeps old versions and restores one as a new version", () => {
    const { a } = setup();
    const x = a.add("mgr", { name: "First", trigger: monthly(1), action: "send-reminders" });
    a.update("mgr", x.id, { name: "Second", trigger: monthly(9) });
    expect(() => a.update("mgr", x.id, { trigger: monthly(31) })).toThrow(/day/);
    expect(a.rules("mgr")[0]).toMatchObject({ name: "Second", trigger: { day: 9 }, version: 2 }); // the refused change left nothing
    expect(a.versions("mgr", x.id).map((v) => [v.version, v.name])).toEqual([[1, "First"]]);
    a.restore("mgr", x.id, 1);
    expect(a.rules("mgr")[0]).toMatchObject({ name: "First", trigger: { day: 1 }, version: 3 });
    expect(a.versions("mgr", x.id).map((v) => v.version)).toEqual([1, 2]);
    expect(() => a.restore("mgr", x.id, 7)).toThrow(/version/);
  });
  it("reads rules that an older app saved", () => {
    const { book, a } = setup();
    a.add("mgr", { name: "Old", trigger: monthly(1), action: "notify-manager" });
    const st = book.ext<{ rules: Record<string, unknown>[] }>("automation", () => ({ rules: [] }));
    delete st.rules[0]!["version"]; delete st.rules[0]!["history"];
    expect(a.versions("mgr", a.rules("mgr")[0]!.id)).toEqual([]);
    a.update("mgr", a.rules("mgr")[0]!.id, { name: "New" });
    expect(a.rules("mgr")[0]?.version).toBe(2);
  });
});

describe("maintenance records", () => {
  it("keeps every reading of an asset and gives the hours between them", () => {
    const { book } = setup(); const m = new Maintenance(book);
    const p = m.addAsset("mgr", { type: "pump", name: "Pump", location: "x" });
    m.recordReading("mgr", p.id, 100, 0); m.recordReading("mgr", p.id, 160, 5);
    expect(m.readings("mgr", p.id).map((r) => [r.runtimeHours, r.addedHours])).toEqual([[100, 100], [160, 60]]);
    expect(() => m.recordReading("mgr", p.id, 90, 5)).toThrow(/backwards/);
    expect(m.readings("mgr", p.id)).toHaveLength(2);
    m.retireAsset("mgr", p.id, "Broken");
    expect(() => m.recordReading("mgr", p.id, 200, 5)).toThrow(/retired/);
  });
  it("a cancelled booking frees the slot; only the unit or management cancels, once, and not for a past day", () => {
    const { book, clock } = makeBook(); const m = new Maintenance(book);
    m.setBookingRule("mgr", "F", { openHour: 9, closeHour: 21, maxHours: 2, maxPerUnitPerWeek: 3 });
    const at = ["2027-02-14T10:00:00Z", "2027-02-14T11:00:00Z"] as const;
    const b = m.reserve("own1", "F", "U1", ...at);
    expect(() => m.reserve("own2", "F", "U2", ...at)).toThrow(/taken/);
    expect(() => m.cancelBooking("own2", b.id)).toThrow(/not your/);
    m.cancelBooking("own1", b.id);
    expect(() => m.cancelBooking("own1", b.id)).toThrow(/already/);
    const c = m.reserve("own2", "F", "U2", ...at);
    clock.now = "2027-02-16T09:00:00Z";
    expect(() => m.cancelBooking("mgr", c.id)).toThrow(/past/);
  });
  it("disputes: listed for staff, and the person who opened one does not decide it", () => {
    const { book } = setup(); const p = new Procurement(book);
    expect(p.disputes("mgr")).toEqual([]);
    expect(() => p.disputes("own1")).toThrow();
  });
});
