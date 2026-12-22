import { describe, expect, it } from "vitest";
import { Community } from "./community";
import { equalRule, makeBook } from "./fixtures";
import { Funds } from "./funds";
import { Maintenance } from "./maintenance";
import { PlatformAdmin } from "./platformAdmin";
import { Portfolio } from "./platform";
import { Reports } from "./reports";
import { Rotation } from "./rotation";
import { PropertyStructure } from "./structure";
import { Treasury } from "./treasury";
import type { Book } from "./book";

/** Each case prepares a state and returns one action that must be refused because a reason, note or evidence is empty. */
const cases: Record<string, (book: Book) => () => unknown> = {
  "budget": (b) => { const t = new Treasury(b); t.setBudget("mgr", 2027, { cleaning: 100 }, "Assembly 1"); return () => t.setBudget("mgr", 2027, { cleaning: 999 }, " "); },
  "term extension": (b) => { const r = new Rotation(b); r.recordCurrentTerm("mgr", { userId: "own1", unit: "U1", holder: "x", from: "2026-03-01", kind: "rotation" }); return () => r.extend("mgr", 6, " "); },
  "swap of two units": (b) => { const r = new Rotation(b); r.view("mgr"); return () => r.swap("mgr", "U1", "U2", " "); },
  "rotation exemption": (b) => { const r = new Rotation(b); r.setExemption("mgr", "U3", "Health", true); return () => r.setExemption("mgr", "U3", " ", true); },
  "refusal by a candidate": (b) => { const r = new Rotation(b); const c = r.propose("mgr", "2027-03-01"); return () => r.respond("own1", c.id, false, " "); },
  "appointment approval": (b) => { const r = new Rotation(b); const c = r.propose("mgr", "2027-03-01"); r.respond("own1", c.id, true); return () => r.approveAppointment("mgr", c.id, " "); },
  "incident update": (b) => { const m = new Community(b); const i = m.reportIncident("own1", { kind: "noise", title: "x", body: "y" }); return () => m.updateIncident("mgr", i.id, "resolved", " ", "WO-1"); },
  "incident confirmation": (b) => { const m = new Community(b); const i = m.reportIncident("own1", { kind: "noise", title: "x", body: "y" }); m.updateIncident("mgr", i.id, "resolved", "done"); return () => m.confirmResolved("own1", i.id, true, " "); },
  "moderation": (b) => { const m = new Community(b); const c = m.createChannel("mgr", { kind: "building", name: "All", members: [] }); const s = m.send("own1", c.id, "text"); const r = m.report("own2", s.id, "rude"); return () => m.moderate("mgr", r.id, true, " "); },
  "work order progress": (b) => { const m = new Maintenance(b); const w = m.createWorkOrder("mgr", { title: "Pump" }); return () => m.progress("mgr", w.id, "done", " ", ["DOC-1"], 500); },
  "fund transfer refusal": (b) => {
    const f = new Funds(b);
    const mk = (n: string) => f.create("mgr", { labels: { el: n, en: n }, purpose: "general", targetMinor: 1000, deadline: "2027-12", startMonth: "2027-01", contingencyBp: 0, inflationBpPerYear: 0, weighting: { kind: "equal" }, exemptions: [], autoStopAtTarget: true, evidence: "x" }).id;
    const t = f.requestTransfer("mgr", { from: mk("a"), to: mk("b"), amountMinor: 1, reason: "x" });
    return () => f.rejectTransfer("treas", t.id, " ");
  },
  "closing a place": (b) => { const s = new PropertyStructure(b); const n = s.addNode("mgr", { kind: "building", name: "B", address: { street: "Test St", number: "1", postalCode: "10000", city: "Athens", country: "GR" } }); return () => s.archiveNode("mgr", n.id, "2027-03-01", " "); },
  "editing a place, second field wrong": (b) => { const s = new PropertyStructure(b); const n = s.addNode("mgr", { kind: "building", name: "B", address: { street: "Test St", number: "1", postalCode: "10000", city: "Athens", country: "GR" } }); return () => s.updateNode("mgr", n.id, { name: "Changed", level: 3 }); },
};

describe("a refused action changes nothing", () => {
  it.each(Object.keys(cases))("%s", (name) => {
    const { book } = makeBook();
    book.defineService("mgr", { id: "cleaning", labels: { el: "Κ", en: "C" }, category: "operations", payer: "owner", payableTo: "supplier", rule: equalRule() });
    const act = cases[name]!(book);
    const before = JSON.stringify(book.snapshot().ext);
    expect(act).toThrow();
    expect(JSON.stringify(book.snapshot().ext)).toBe(before);
  });
});

describe("the date of today follows the time zone of the building", () => {
  it("just after midnight in Athens it is already the new day, in winter and in summer", () => {
    const { book, clock } = makeBook();
    clock.now = "2027-02-11T21:59:00Z"; expect(book.todayIso()).toBe("2027-02-11");
    clock.now = "2027-02-11T22:01:00Z"; expect(book.todayIso()).toBe("2027-02-12");
    clock.now = "2027-07-11T20:59:00Z"; expect(book.todayIso()).toBe("2027-07-11");
    clock.now = "2027-07-11T21:01:00Z"; expect(book.todayIso()).toBe("2027-07-12");
  });
  it("a payment received just after midnight can be recorded with that day's date", () => {
    const { book, clock } = makeBook();
    clock.now = "2027-02-11T22:30:00Z";
    expect(book.recordPayment("mgr", { unit: "U1", amountMinor: 100, date: "2027-02-12", method: "cash", reference: "R", key: "k" }).payment.date).toBe("2027-02-12");
  });
  it("a charge posted just after midnight on 1 January belongs to the new year", () => {
    const { book, clock } = makeBook();
    clock.now = "2027-12-31T22:30:00Z"; // 00:30 in Athens on 1 January 2028
    book.postAdjustment("mgr", { unit: "U1", amountMinor: 700, reason: "Test", dueDate: "2028-01-10", key: "ny" });
    const r = new Reports(book, () => ({ operatingCashMinor: 0, supplierPayableMinor: 0 }), () => []);
    expect(r.annualStatement("mgr", "U1", 2027).movements.some((m) => m.amountMinor === 700)).toBe(false);
    expect(r.annualStatement("mgr", "U1", 2028).movements.find((m) => m.amountMinor === 700)?.date).toBe("2028-01-01");
  });
  it("the person who creates a building west of Greenwich can use it in the evening", () => {
    const now = () => "2027-02-12T02:00:00Z"; // still 11 February in New York
    const pf = new Portfolio(new PlatformAdmin(PlatformAdmin.initial(["ops1"]), now).createOrg("ops1", { orgId: "org-t", name: "T", firstAdmin: "boss" }), now);
    const b = pf.createBuilding("boss", { buildingId: "b-ny", name: "NY", timezone: "America/New_York", address: { street: "Test St", number: "1", postalCode: "10000", city: "New York", country: "US" }, units: [{ code: "U1", ownerLabel: "Synthetic", weights: { mil: 1000 } }] });
    expect(b.todayIso()).toBe("2027-02-11");
    expect(b.rolesOf("boss")).toContain("org_admin");
  });
});
