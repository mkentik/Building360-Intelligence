import { describe, expect, it } from "vitest";
import { createDemoBook, DEMO_NOW } from "./seed";
import { createDemoStore } from "./store";

describe("demo seed", () => {
  it("is internally consistent and reconciles", () => {
    const b = createDemoBook();
    expect(b.reconcile("mgr")).toEqual({ ok: true, problems: [] });
    expect(b.trialBalance("mgr").balanced).toBe(true);
  });
  it("January: U1 exempt, 6 x 8.57 and one 8.58 manager fee, U5 partly paid", () => {
    const b = createDemoBook();
    const fee = (u: string) => b.statement("mgr", u, "2027-01").lines.find((l) => l.label.en === "Manager fee");
    expect(fee("U1")?.status).toBe("exempt");
    expect(fee("U1")?.amountMinor).toBe(0);
    expect(fee("U2")?.amountMinor).toBe(858);
    for (const u of ["U3", "U4", "U5", "U6", "U7", "U8"]) expect(fee(u)?.amountMinor).toBe(857);
    expect(b.statement("mgr", "U5", "2027-01").periodPaidMinor).toBe(1000);
    expect(b.statement("mgr", "U5", "2027-01").totalDueMinor).toBe(2357);
  });
  it("February is a draft with a recurring fee and an exceptional roof expense", () => {
    const b = createDemoBook();
    expect(b.expenses("mgr", "2027-02").map((e) => e.status)).toEqual(["draft", "draft"]);
    expect(b.periods("mgr").map((p) => p.month)).toEqual(["2027-01"]);
  });
  it("uses the fixed demo clock", () => {
    expect(createDemoBook().currentDate).toBe(DEMO_NOW.slice(0, 10));
  });
});

function memory(): Pick<Storage, "getItem" | "setItem" | "removeItem"> & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) };
}
describe("demo store persistence (local only)", () => {
  it("persists changes and restores them in a new store", () => {
    const m = memory();
    const s1 = createDemoStore(m);
    s1.book().recordPayment("treas", { unit: "U3", amountMinor: 500, date: "2027-02-09", method: "cash", reference: "x", key: "persist-1" });
    const s2 = createDemoStore(m);
    expect(s2.book().payments("mgr", "U3")).toHaveLength(1);
  });
  it("fails closed on tampered stored history and falls back to the seed", () => {
    const m = memory();
    createDemoStore(m).book().generateRecurring("mgr", "2027-03");
    const snap = JSON.parse([...m.data.values()][0] as string);
    snap.journals[0].lines[0].debit += 1;
    m.data.set([...m.data.keys()][0] as string, JSON.stringify(snap));
    expect(createDemoStore(m).book().reconcile("mgr").ok).toBe(true);
  });
  it("ignores corrupt JSON and supports reset", () => {
    const m = memory();
    m.data.set("b360-demo-book-v1", "{not json");
    const s = createDemoStore(m);
    s.book().recordPayment("treas", { unit: "U3", amountMinor: 500, date: "2027-02-09", method: "cash", reference: "x", key: "k" });
    const v = s.version();
    s.reset();
    expect(s.version()).toBeGreaterThan(v);
    expect(s.book().payments("mgr", "U3")).toHaveLength(0);
  });
});
