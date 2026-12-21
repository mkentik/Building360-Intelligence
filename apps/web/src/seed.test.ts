import { describe, expect, it } from "vitest";
import { createDemoBook, DEMO_NOW } from "./seed";
import { fastStore, openSessions } from "./testkit";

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
const mk = async (m: ReturnType<typeof memory>) => { const s = fastStore(m); await openSessions(s); return s; };
describe("demo store persistence (local only)", () => {
  it("persists changes and restores them in a new store", async () => {
    const m = memory();
    const s1 = (await mk(m));
    s1.book().recordPayment("treas", { unit: "U3", amountMinor: 500, date: "2027-02-09", method: "cash", reference: "x", key: "persist-1" });
    const s2 = (await mk(m));
    expect(s2.book().payments("mgr", "U3")).toHaveLength(1);
    // After a reload the restored book must still accept postings (regression: restored lists were frozen).
    s2.book().recordPayment("treas", { unit: "U3", amountMinor: 300, date: "2027-02-09", method: "cash", reference: "y", key: "persist-2" });
    s2.mods().treasury.createIntent("treas", "U2", 700);
    expect((await mk(m)).book().payments("mgr", "U3")).toHaveLength(2);
  });
  it("saves module changes made inside a transaction after the transaction, not halfway", async () => {
    const m = memory();
    const s1 = (await mk(m));
    const t = s1.mods().treasury;
    const i = t.createIntent("treas", "U2", 700);
    const nowS = Date.parse("2027-02-10T09:00:00Z") / 1000;
    const body = JSON.stringify({ id: "evt_x", type: "payment.succeeded", intentId: i.id, providerTxId: "sandbox_x", amountMinor: 700 });
    t.handleWebhook(body, t.signWebhook(body, nowS), nowS);
    const s2 = (await mk(m));
    expect(s2.mods().treasury.intents("treas").find((x) => x.id === i.id)?.status).toBe("succeeded");
    expect(s2.book().payments("mgr", "U2").some((p) => p.amountMinor === 700)).toBe(true);
  });
  it("fails closed on tampered stored history and falls back to the seed", async () => {
    const m = memory();
    (await mk(m)).book().generateRecurring("mgr", "2027-03");
    const saved = JSON.parse(m.data.get("b360-rc1-houses") as string);
    saved.books[0].journals[0].lines[0].debit += 1;
    m.data.set("b360-rc1-houses", JSON.stringify(saved));
    expect((await mk(m)).book().reconcile("mgr").ok).toBe(true);
  });
  it("ignores corrupt JSON and supports reset", async () => {
    const m = memory();
    m.data.set("b360-rc1-houses", "{not json");
    const s = (await mk(m));
    s.book().recordPayment("treas", { unit: "U3", amountMinor: 500, date: "2027-02-09", method: "cash", reference: "x", key: "k" });
    const v = s.version();
    s.reset(); await openSessions(s);
    expect(s.version()).toBeGreaterThan(v);
    expect(s.book().payments("mgr", "U3")).toHaveLength(0);
  });
  it("keeps each workspace separately and remembers the last one", async () => {
    const m = memory();
    const s = (await mk(m));
    s.setWorkspace("apartment"); await openSessions(s);
    expect(s.book().info().buildingId).toBe("demo-apartment");
    s.book().recordPayment("atreas", { unit: "A5", amountMinor: 700, date: "2027-02-09", method: "cash", reference: "x", key: "ws-1" });
    const s2 = await mk(m);
    expect(s2.workspace()).toBe("apartment");
    expect(s2.book().payments("amgr", "A5")).toHaveLength(1);
    s2.setWorkspace("company"); await openSessions(s2);
    expect(s2.books()).toHaveLength(3);
    expect(s2.portfolio()?.consolidated("coadmin").buildings).toBe(3);
    s2.setBuilding(2);
    expect(s2.book().info().buildingId).toBe("co-east");
    s2.setWorkspace("houses"); await openSessions(s2);
    expect(s2.book().payments("mgr", "U3")).toHaveLength(0);
  });
});
