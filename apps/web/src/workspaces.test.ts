import { describe, expect, it } from "vitest";
import { WORKSPACES, modsFor, seedWorkspace } from "./workspaces";

describe("demo workspaces", () => {
  for (const id of WORKSPACES) {
    it(`${id} seeds, reconciles and balances`, () => {
      const ws = seedWorkspace(id);
      for (const b of ws.books) {
        const admin = id === "houses" ? "aud" : id === "apartment" ? "aaud" : "coaud";
        expect(b.reconcile(admin)).toEqual({ ok: true, problems: [] });
        expect(b.trialBalance(admin).balanced).toBe(true);
      }
    });
  }
  it("houses: no elevator or heating; garden, lighting; pool optional and off", () => {
    const b = seedWorkspace("houses").books[0]!;
    const mods = modsFor(b).config.enabledModules();
    expect(mods).not.toContain("elevator");
    expect(mods).not.toContain("heating");
    expect(mods).not.toContain("pool");
    expect(mods).toContain("garden");
    expect(mods).toContain("energy");
  });
  it("houses: U4 refused, skip approved, U5 proposed and appointed, handover partly signed", () => {
    const b = seedWorkspace("houses").books[0]!;
    const v = modsFor(b).rotation.view("mgr");
    expect(v.candidacies.map((c) => `${c.unit}:${c.status}`)).toEqual(["U4:skipped", "U5:appointed"]);
    expect(b.can("own5", "period:publish")).toBe(false); // no authority before handover and start date
  });
  it("apartment: elevator and heating are enabled; heating split by measured consumption", () => {
    const b = seedWorkspace("apartment").books[0]!;
    const mods = modsFor(b).config.enabledModules();
    expect(mods).toEqual(expect.arrayContaining(["elevator", "heating", "parking"]));
    const a1 = b.statement("amgr", "A1", "2027-01").lines.find((l) => l.label.en === "Heating")!.amountMinor;
    const a10 = b.statement("amgr", "A10", "2027-01").lines.find((l) => l.label.en === "Heating")!.amountMinor;
    expect(a10).toBeGreaterThan(a1);
    expect(b.statement("amgr", "A1", "2027-01").lines.find((l) => l.label.en === "Elevator")).toBeUndefined();
  });
});
