import { describe, expect, it } from "vitest";
import { Rotation } from "./rotation";
import { makeBook } from "./fixtures";
import { PermissionDenied } from "./errors";

function setup() {
  const { book, clock } = makeBook({ now: "2027-01-01T09:00:00Z" });
  // own1 is the current manager (owner of U1).
  book.grantMembership("org", { userId: "own1", role: "manager", validFrom: "2026-01-01" });
  book.setManagerTerms("mgr", [{ holder: "Owner of U1", excludedUnits: ["U1"], startsInclusive: "2026-01-01", endsExclusive: "2027-01-01" }]);
  const r = new Rotation(book);
  r.setPolicy("mgr", { mode: "rotation", termMonths: 12, sequence: ["U1", "U2", "U3", "U4", "U5", "U6", "U7", "U8"], approvalsRequired: 1, monthlyFeeMinor: 6000, managerUnitExempt: true });
  r.recordCurrentTerm("mgr", { unit: "U1", userId: "own1", holder: "Owner of U1", from: "2026-01-01", kind: "rotation" });
  return { book, clock, r };
}

describe("manager rotation", () => {
  it("refusal + approved skip proposes the next eligible candidate automatically", () => {
    const { r } = setup();
    r.setExemption("mgr", "U3", "Lives abroad", true);
    const c1 = r.propose("mgr", "2027-02-01");
    expect(c1.unit).toBe("U2");
    expect(() => r.respond("own5", c1.id, false, "no")).toThrow(/owner of the proposed unit/);
    r.respond("own2", c1.id, false, "Health reasons");
    const c2 = r.approveSkip("mgr", c1.id, "Committee decision 2027-01");
    expect(c2.unit).toBe("U4"); // U3 is permanently exempt
    expect(r.reminders("2027-01-15").some((x) => x.kind === "candidate-answer")).toBe(true);
  });
  it("authority never transfers because a date arrived; needs approval and signed handover", () => {
    const { book, clock, r } = setup();
    const c = r.propose("mgr", "2027-02-01");
    r.respond("own2", c.id, true);
    clock.now = "2027-02-05T09:00:00Z";
    expect(() => r.completeTransfer("mgr", c.id, "2027-02-05")).toThrow(/approval/);
    expect(book.can("own2", "period:publish")).toBe(false);
    expect(() => r.approveAppointment("own2", c.id, "GA")).toThrow(PermissionDenied);
    r.approveAppointment("mgr", c.id, "General assembly 2027-01-20");
    expect(() => r.completeTransfer("mgr", c.id, "2027-02-05")).toThrow(/signatures/);
    for (const item of r.handover(c.id)!.items) { r.sign("own1", c.id, item.key); r.sign("own2", c.id, item.key); }
    expect(() => r.sign("own5", c.id, "keys")).toThrow();
    expect(book.can("own2", "period:publish")).toBe(false);
    const term = r.completeTransfer("mgr", c.id, "2027-02-05");
    expect(term.unit).toBe("U2");
    expect(book.can("own2", "period:publish")).toBe(true);
    expect(book.can("own1", "period:publish")).toBe(false);
    // The previous generic manager persona also lost manager authority at the transfer.
    expect(book.can("mgr", "period:publish")).toBe(false);
    expect(r.history("org")).toHaveLength(2);
    expect(r.history("org")[0]?.to).toBe("2027-02-05");
    expect(book.managerTermsView().at(-1)?.excludedUnits).toEqual(["U2"]);
    expect(r.handover(c.id)?.items.find((i) => i.key === "finance")?.data?.["reconciled"]).toBe(true);
  });
  it("a failed step rolls the whole transfer back", () => {
    const { book, clock, r } = setup();
    const c = r.propose("mgr", "2027-02-01");
    r.respond("own2", c.id, true);
    r.approveAppointment("mgr", c.id, "GA");
    for (const item of r.handover(c.id)!.items) { r.sign("own1", c.id, item.key); r.sign("own2", c.id, item.key); }
    clock.now = "2027-02-05T09:00:00Z";
    expect(() => r.completeTransfer("mgr", c.id, "2027-03-01")).toThrow(/future/);
    expect(book.can("own1", "period:publish")).toBe(true);
    expect(r.current()?.unit).toBe("U1");
  });
  it("schedule skips exempt and postponed units; swaps and delegation", () => {
    const { r, book } = setup();
    r.postpone("mgr", "U2", "2028-06-01", "Newborn");
    r.setExemption("mgr", "U4", "Elderly owner", true);
    expect(r.schedule("2027-02-01", 3).map((x) => x.unit)).toEqual(["U3", "U5", "U6"]);
    r.swap("mgr", "U5", "U6", "Owners agreed");
    expect(r.schedule("2027-02-01", 3).map((x) => x.unit)).toEqual(["U3", "U6", "U5"]);
    const d = r.delegate("mgr", "helper.user", ["payment:record"], "2027-03-01");
    expect(book.can("helper.user", "payment:record")).toBe(true);
    expect(book.can("helper.user", "period:publish")).toBe(false);
    expect(d.actions).toEqual(["payment:record"]);
    expect(() => r.delegate("mgr", "helper2", ["rule:approve"], "2027-03-01")).toThrow(/delegable/);
  });
  it("resignation proposes a successor but keeps authority until handover", () => {
    const { r, book } = setup();
    const c = r.resign("own1", "2027-03-01", "Moving");
    expect(c?.unit).toBe("U2");
    expect(book.can("own1", "period:publish")).toBe(true);
  });
});
