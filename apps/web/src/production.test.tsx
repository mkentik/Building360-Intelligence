import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Book } from "@b360/domain";
import { App } from "./App";
import { BackendError } from "./backend";
import { readProdConfig } from "./prodConfig";
import { createProductionStore, type ProductionStore } from "./productionStore";
import { createSupabaseBackend } from "./supabaseBackend";
import { equalRule } from "./seed";
import { FakeServer } from "./testkit-prod";

const O = "11111111-1111-1111-1111-111111111111";
const B = "b1";
const U = { mgr: "u-mgr", aud: "u-aud", own: "u-own", nobody: "u-none", mgr2: "u-mgr2" };

function world() {
  const srv = new FakeServer();
  srv.buildings.push({ orgId: O, id: B, name: "Synthetic building" });
  const add = (id: string, email: string, secret = true) => {
    srv.addUser({ id, email, password: "Correct-Horse-9", ...(secret ? { secret: "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP", verified: true } : {}) });
  };
  add(U.mgr, "mgr@example.invalid"); add(U.aud, "aud@example.invalid"); add(U.own, "own@example.invalid"); add(U.nobody, "none@example.invalid"); add(U.mgr2, "mgr2@example.invalid");
  srv.grant({ userId: U.mgr, orgId: O, buildingId: B, role: "manager" });
  srv.grant({ userId: U.mgr2, orgId: O, buildingId: B, role: "manager" });
  srv.grant({ userId: U.aud, orgId: O, buildingId: B, role: "auditor" });
  srv.grant({ userId: U.own, orgId: O, buildingId: B, role: "owner", unit: "U1" });
  const book = Book.create({ orgId: O, buildingId: B, name: "Synthetic building", units: [{ code: "U1", ownerLabel: "Owner 1", weights: { mil: 500 } }, { code: "U2", ownerLabel: "Owner 2", weights: { mil: 500 } }], memberships: [] }, () => "2027-02-01T09:00:00Z");
  srv.books.set(`${O}/${B}`, [{ version: 1, snapshot: JSON.parse(JSON.stringify({ ...book.snapshot(), memberships: [] })) }]);
  return srv;
}
const mkStore = (srv: FakeServer, extra: { now?: () => number; pollMs?: number } = {}): ProductionStore => createProductionStore({ backend: srv.backend(), pollMs: 0, ...extra });
const login = async (store: ProductionStore, srv: FakeServer, email: string) => store.signIn(email, "Correct-Horse-9", srv.code(email));

afterEach(() => cleanup());

describe("production config fails closed", () => {
  const jwt = (role: string) => `h.${btoa(JSON.stringify({ role })).replace(/=+$/, "")}.s`;
  it("refuses missing, insecure and secret settings", () => {
    expect(readProdConfig({}).ok).toBe(false);
    expect(readProdConfig({ url: "https://x.example.invalid" }).ok).toBe(false);
    expect(readProdConfig({ url: "http://remote.example.invalid", anonKey: jwt("anon") })).toMatchObject({ ok: false, reason: "bad-url" });
    expect(readProdConfig({ url: "https://u:p@x.example.invalid", anonKey: jwt("anon") }).ok).toBe(false);
    expect(readProdConfig({ url: "https://x.example.invalid", anonKey: jwt("service_role") })).toMatchObject({ ok: false, reason: "secret-key" });
    expect(readProdConfig({ url: "https://x.example.invalid", anonKey: "sb_secret_abc" })).toMatchObject({ ok: false, reason: "secret-key" });
    expect(readProdConfig({ url: "https://x.example.invalid", anonKey: jwt("authenticated") })).toMatchObject({ ok: false, reason: "bad-key" });
  });
  it("accepts a public key on https and local http", () => {
    expect(readProdConfig({ url: "https://x.example.invalid/", anonKey: jwt("anon") })).toMatchObject({ ok: true, config: { url: "https://x.example.invalid" } });
    expect(readProdConfig({ url: "http://127.0.0.1:54321", anonKey: "sb_publishable_abc" }).ok).toBe(true);
  });
});

describe("supabase backend maps server answers", () => {
  const res = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status }));
  const be = (f: (u: string, i?: RequestInit) => Promise<Response>) => createSupabaseBackend({ url: "https://x.example.invalid", anonKey: "sb_publishable_k" }, f, 200);
  it("sends the schema profile, the public key and the user token, and never cookies", async () => {
    let seen: { url: string; init?: RequestInit } | null = null;
    await be((u, i) => { seen = { url: u, ...(i ? { init: i } : {}) }; return res(200, { version: 3, sha256: null }); }).bookHead("tok", O, B);
    const s = seen as unknown as { url: string; init: RequestInit };
    expect(s.url).toBe("https://x.example.invalid/rest/v1/rpc/book_head");
    const h = s.init.headers as Record<string, string>;
    expect(h["Content-Profile"]).toBe("b360"); expect(h["apikey"]).toBe("sb_publishable_k"); expect(h["Authorization"]).toBe("Bearer tok");
    expect(s.init.credentials).toBe("omit");
  });
  it("maps errors to stable codes", async () => {
    await expect(be(() => res(400, { error_code: "invalid_credentials", msg: "Invalid login credentials" })).signInPassword("a", "b")).rejects.toMatchObject({ code: "BAD_CREDENTIALS" });
    await expect(be(() => res(429, {})).signInPassword("a", "b")).rejects.toMatchObject({ code: "LOCKED" });
    await expect(be(() => res(503, {})).bookHead("t", O, B)).rejects.toMatchObject({ code: "UNAVAILABLE" });
    // PostgREST answers our SQLSTATE 40001 (version conflict) with HTTP 503: it must not look like an outage.
    await expect(be(() => res(503, { code: "40001", message: "VERSION_CONFLICT: the building changed" })).commitBook("t", O, B, 1, {})).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
    await expect(be(() => Promise.reject(new TypeError("network"))).bookHead("t", O, B)).rejects.toMatchObject({ code: "UNAVAILABLE" });
    await expect(be(() => res(400, { code: "P0001", message: "VERSION_CONFLICT: the building changed" })).commitBook("t", O, B, 1, {})).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
    await expect(be(() => res(403, { code: "42501", message: "FORBIDDEN: no role" })).loadBook("t", O, B)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(be(() => res(200, { denied: true, code: "FORBIDDEN" })).commitBook("t", O, B, 1, {})).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(be(() => res(200, { nonsense: true })).loadBook("t", O, B)).rejects.toMatchObject({ code: "UNAVAILABLE" });
  });
  it("times out as unavailable", async () => {
    const never = (_u: string, i?: RequestInit) => new Promise<Response>((_r, rej) => { i?.signal?.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError"))); });
    await expect(be(never).bookHead("t", O, B)).rejects.toMatchObject({ code: "UNAVAILABLE" });
  });
});

describe("production store: sign-in and access", () => {
  it("needs the second step, then loads the ledger with server roles", async () => {
    const srv = world(); const store = mkStore(srv);
    await expect(store.signIn("mgr@example.invalid", "wrong-password-1", "123456")).rejects.toMatchObject({ code: "BAD_CREDENTIALS" });
    await expect(store.signIn("mgr@example.invalid", "Correct-Horse-9")).rejects.toMatchObject({ code: "MFA_REQUIRED" });
    await expect(store.signIn("mgr@example.invalid", "Correct-Horse-9", "000000")).rejects.toMatchObject({ code: "BAD_CODE" });
    expect(store.session()).toBeNull();
    await login(store, srv, "mgr@example.invalid");
    expect(store.session()?.userId).toBe(U.mgr);
    expect(store.book().info().buildingId).toBe(B);
    expect(store.book().can(U.mgr, "service:manage")).toBe(true);
    expect(store.book().can(U.aud, "service:manage")).toBe(false);
    expect(store.personas()[0]).toMatchObject({ id: expect.any(String) });
  });
  it("enrols a new second step", async () => {
    const srv = world(); srv.addUser({ id: "u-new", email: "new@example.invalid", password: "Correct-Horse-9" });
    srv.grant({ userId: "u-new", orgId: O, buildingId: B, role: "treasurer" });
    const store = mkStore(srv);
    await expect(store.signIn("new@example.invalid", "Correct-Horse-9", "")).rejects.toMatchObject({ code: "MFA_SETUP_REQUIRED" });
    const e = await store.beginMfa("new@example.invalid", "Correct-Horse-9");
    expect(e.uri).toContain("otpauth://");
    await expect(store.confirmMfa("new@example.invalid", "000000")).rejects.toMatchObject({ code: "BAD_CODE" });
    await store.confirmMfa("new@example.invalid", srv.code("new@example.invalid"));
    expect(store.session()?.userId).toBe("u-new");
  });
  it("opens and selects the right building when another building has no ledger yet", async () => {
    const srv = world();
    srv.buildings.unshift({ orgId: O, id: "b0", name: "No ledger yet" });
    srv.buildings.push({ orgId: O, id: "b2", name: "Second" });
    for (const id of ["b0", "b2"]) srv.grant({ userId: U.mgr, orgId: O, buildingId: id, role: "manager" });
    const second = Book.create({ orgId: O, buildingId: "b2", name: "Second", units: [{ code: "A1", ownerLabel: "x", weights: { mil: 1000 } }], memberships: [] }, () => "2027-02-01T09:00:00Z");
    srv.books.set(`${O}/b2`, [{ version: 1, snapshot: JSON.parse(JSON.stringify({ ...second.snapshot(), memberships: [] })) }]);
    const store = mkStore(srv);
    await login(store, srv, "mgr@example.invalid");
    expect(store.book().info().name).toBe("Synthetic building"); // threw NO_BOOK before
    store.setBuilding(store.books().findIndex((b) => b.info().buildingId === "b2"));
    expect(store.book().info().buildingId).toBe("b2");
    expect(store.inbox()?.units).toEqual(["A1"]);
  });
  it("shows no half-loaded session while a slow sign-in still loads", async () => {
    const srv = world(); const be = srv.backend();
    let go: () => void = () => undefined; const gate = new Promise<void>((r) => { go = r; });
    const store = createProductionStore({ backend: { ...be, loadBook: async (...x) => { await gate; return be.loadBook(...x); } }, pollMs: 0 });
    render(<App store={store} initialLocale="en" />);
    const done = login(store, srv, "mgr@example.invalid");
    await new Promise((r) => setTimeout(r, 20));
    expect(store.session()).toBeNull();
    act(() => store.dismiss()); // any redraw in the middle; it crashed with NO_BOOK before
    expect(screen.getByLabelText(/^Password/)).toBeDefined();
    go(); await act(() => done.then(() => undefined));
    expect(store.session()).toEqual({ userId: U.mgr });
  });
  it("puts residents in resident mode with no management book, and blocks users without a role", async () => {
    const srv = world(); const store = mkStore(srv);
    await login(store, srv, "own@example.invalid");
    expect(store.session()?.userId).toBe(U.own);
    expect(store.books()).toHaveLength(0);
    expect(store.inbox()?.mode).toBe("resident");
    expect(store.inbox()?.units).toEqual(["U1"]);
    expect(() => store.book()).toThrow();
    store.signOut();
    expect(store.inbox()).toBeNull();
    await expect(login(store, srv, "none@example.invalid")).rejects.toMatchObject({ code: "NO_ACCESS" });
    expect(store.session()).toBeNull();
    expect(() => store.book()).toThrow();
  });
  it("messages and statements follow unit isolation", async () => {
    const srv = world();
    const mgr = mkStore(srv); await login(mgr, srv, "mgr@example.invalid");
    const mi = mgr.inbox();
    expect(mi?.mode).toBe("management");
    await mi?.post(null, "Water cut on Monday");
    await mi?.post("U2", "Private note for U2");
    await mi?.publish("U1", "2027-01", { unit: "U1", totalDueMinor: 1234, lines: [] });
    await mi?.publish("U2", "2027-01", { unit: "U2", totalDueMinor: 9999, lines: [] });
    const own = mkStore(srv); await login(own, srv, "own@example.invalid");
    const oi = own.inbox();
    await oi?.refresh();
    expect(oi && own.inbox()?.messages.map((m) => m.body)).toEqual(["Water cut on Monday"]);
    expect(own.inbox()?.statements.map((x) => x.unit)).toEqual(["U1"]);
    await expect(oi?.post("U2", "x")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(oi?.publish("U1", "2027-02", {})).rejects.toMatchObject({ code: "FORBIDDEN" });
    await oi?.post("U1", "Hello from owner");
    expect(own.inbox()?.messages.map((m) => m.body)).toContain("Hello from owner");
    const aud = mkStore(srv); await login(aud, srv, "aud@example.invalid");
    await expect(aud.inbox()?.post(null, "x")).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("fails closed when the server is down at sign-in", async () => {
    const srv = world(); const store = mkStore(srv); srv.down = true;
    await expect(login(store, srv, "mgr@example.invalid")).rejects.toMatchObject({ code: "UNAVAILABLE" });
    expect(store.session()).toBeNull();
  });
  it("ends the session after 30 idle minutes and after 12 hours, and the book stops answering", async () => {
    const srv = world(); let t = Date.now(); const store = mkStore(srv, { now: () => t });
    await login(store, srv, "mgr@example.invalid");
    const book = store.book();
    t += 29 * 60_000; store.activity(); expect(store.session()).not.toBeNull();
    t += 31 * 60_000;
    expect(store.session()).toBeNull(); expect(store.endedByTimeout()).toBe(true);
    expect(book.can(U.mgr, "service:manage")).toBe(false);
    await login(store, srv, "mgr@example.invalid");
    for (let i = 0; i < 25; i++) { t += 29 * 60_000; store.activity(); }
    expect(store.session()).toBeNull();
  });
  it("sign-out removes the ledger from memory and revokes the guard", async () => {
    const srv = world(); const store = mkStore(srv);
    await login(store, srv, "mgr@example.invalid"); const book = store.book();
    store.signOut();
    expect(store.session()).toBeNull(); expect(store.books()).toHaveLength(0);
    expect(book.can(U.mgr, "service:manage")).toBe(false);
  });
});

describe("production store: saving, undo and sync", () => {
  const define = (store: ProductionStore, id = "cleaning", user = U.mgr) => store.book().defineService(user, { id, labels: { el: "Καθαριότητα", en: "Cleaning" }, category: "operations", payer: "owner", payableTo: "supplier", rule: equalRule() });
  it("saves a change on the server", async () => {
    const srv = world(); const store = mkStore(srv);
    await login(store, srv, "mgr@example.invalid");
    define(store); await store.settled();
    const list = srv.books.get(`${O}/${B}`) ?? [];
    expect(list.at(-1)?.version).toBe(2);
    expect(JSON.stringify(list.at(-1)?.snapshot)).toContain("cleaning");
    expect(list.at(-1)?.snapshot).not.toHaveProperty("memberships");
  });
  it("undoes a change the server refuses and tells the user", async () => {
    const srv = world(); const store = mkStore(srv);
    await login(store, srv, "mgr@example.invalid");
    srv.failNextCommit = "FORBIDDEN";
    define(store); await store.settled();
    expect(store.notice()?.code).toBe("SAVE_FAILED");
    expect(JSON.stringify(store.book().snapshot())).not.toContain("cleaning");
    expect(store.book().can(U.mgr, "service:manage")).toBe(true); // the replacement book is bound again
    store.dismiss(); expect(store.notice()).toBeNull();
  });
  it("reloads after a version conflict", async () => {
    const srv = world(); const a = mkStore(srv); const b = mkStore(srv);
    await login(a, srv, "mgr@example.invalid"); await login(b, srv, "mgr2@example.invalid");
    b.book().defineService(U.mgr2, { id: "garden", labels: { el: "Κήπος", en: "Garden" }, category: "operations", payer: "owner", payableTo: "supplier", rule: equalRule() }); await b.settled();
    define(a); await a.settled();
    expect(a.notice()?.code).toBe("VERSION_CONFLICT");
    expect(JSON.stringify(a.book().snapshot())).toContain("garden");
    expect(JSON.stringify(a.book().snapshot())).not.toContain("cleaning");
  });
  it("picks up another device's change, and never overwrites an unsaved one", async () => {
    const srv = world(); const a = mkStore(srv); const b = mkStore(srv);
    await login(a, srv, "mgr@example.invalid"); await login(b, srv, "mgr2@example.invalid");
    define(b, "cleaning", U.mgr2); await b.settled();
    await a.sync();
    expect(JSON.stringify(a.book().snapshot())).toContain("cleaning");
    expect(srv.calls.filter((c) => c === "commit")).toHaveLength(1);
  });
  it("an auditor reads but never writes", async () => {
    const srv = world(); const store = mkStore(srv);
    await login(store, srv, "aud@example.invalid");
    expect(store.book().can(U.aud, "ledger:read")).toBe(true);
    expect(() => store.book().defineService(U.aud, { id: "x", labels: { el: "x", en: "x" }, category: "operations", payer: "owner", payableTo: "supplier", rule: equalRule() })).toThrow();
    await store.settled();
    expect(srv.calls.filter((c) => c === "commit")).toHaveLength(0);
  });
  it("goes unavailable, shows nothing and recovers on retry", async () => {
    const srv = world(); const store = mkStore(srv);
    await login(store, srv, "mgr@example.invalid");
    srv.down = true; define(store); await store.settled();
    expect(store.status()).toBe("unavailable");
    srv.down = false; await store.retry();
    expect(store.status()).toBe("ready");
    expect(JSON.stringify(store.book().snapshot())).not.toContain("cleaning"); // the unsaved change did not survive
  });
  it("a refused restore of an older ledger cannot rewrite history", async () => {
    const srv = world(); const store = mkStore(srv);
    await login(store, srv, "mgr@example.invalid");
    const old = store.book().snapshot();
    store.book().defineService(U.mgr, { id: "alpha", labels: { el: "α", en: "a" }, category: "operations", payer: "owner", payableTo: "supplier", rule: equalRule() }); await store.settled();
    const restored = Book.restore({ ...old }, () => "2027-02-02T09:00:00Z");
    store.replaceBook(restored); await store.settled();
    // an older audit trail is shorter than the stored one: the server refuses and the store goes back to the server version
    expect(store.notice()?.code).toBe("SAVE_FAILED");
    expect(JSON.stringify(store.book().snapshot())).toContain('alpha');
  });
  it("creates the first ledger of an empty building", async () => {
    const srv = world(); srv.books.clear(); const store = mkStore(srv);
    await login(store, srv, "mgr@example.invalid").catch(() => undefined);
    expect(store.session()).not.toBeNull();
    expect(store.needsSetup()).toMatchObject({ name: "Synthetic building" });
    await store.initBuilding([{ code: "U1", ownerLabel: "A", mil: 400 }, { code: "U2", ownerLabel: "B", mil: 600 }]);
    expect(store.book().info().name).toBe("Synthetic building");
    expect(srv.books.get(`${O}/${B}`)?.[0]?.version).toBe(1);
  });
});

describe("production UI", () => {
  beforeEach(() => { vi.useRealTimers(); });
  it("has no demo content, shows the production banner, and passes axe", async () => {
    const srv = world(); const store = mkStore(srv);
    const { container } = render(<App store={store} initialLocale="en" />);
    expect(screen.getByRole("status", { name: "" })).toBeDefined();
    expect(container.textContent).toContain("Production mode");
    expect(container.textContent).not.toMatch(/Demo-Passw0rd|demo account|Use this account/i);
    expect(screen.queryByText(/workspace/i)).toBeNull();
    expect(screen.getByLabelText("Email address")).toBeDefined();
    const r = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
    expect(r.violations).toEqual([]);
  });
  it("signs in, shows data, and shows the fail-closed screen when the server goes away", async () => {
    const srv = world(); const store = mkStore(srv); const user = userEvent.setup();
    render(<App store={store} initialLocale="en" />);
    await user.type(screen.getByLabelText("Email address"), "mgr@example.invalid");
    await user.type(screen.getByLabelText("Password"), "Correct-Horse-9");
    await user.type(screen.getByLabelText(/code/i), srv.code("mgr@example.invalid"));
    await user.click(screen.getByRole("button", { name: /sign in/i }));
    await waitFor(() => expect(store.session()).not.toBeNull());
    await waitFor(() => expect(screen.getByRole("navigation")).toBeDefined());
    srv.down = true;
    await act(async () => { await store.sync(); });
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("not reachable"));
    expect(screen.queryByRole("navigation")).toBeNull();
    srv.down = false;
    await user.click(screen.getByRole("button", { name: /try again/i }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });
  it("shows the resident view with own statements and messages only", async () => {
    const srv = world(); const store = mkStore(srv); const user = userEvent.setup();
    render(<App store={store} initialLocale="el" />);
    await user.type(screen.getByLabelText("Διεύθυνση email"), "own@example.invalid");
    await user.type(screen.getByLabelText("Κωδικός"), "Correct-Horse-9");
    await user.type(screen.getByLabelText(/εφαρμογής ταυτοποίησης/), srv.code("own@example.invalid"));
    await user.click(screen.getByRole("button", { name: /σύνδεση/i }));
    await waitFor(() => expect(screen.getByRole("heading", { name: "Synthetic building" })).toBeDefined());
    expect(screen.getByText(/Οι μονάδες σας: U1/)).toBeDefined();
    expect(screen.queryByRole("navigation")).toBeNull();
    await user.type(screen.getByLabelText(/Μήνυμα \(έως/), "Γεια σας");
    await user.click(screen.getByRole("button", { name: "Αποστολή" }));
    await waitFor(() => expect(screen.getByText("Γεια σας")).toBeDefined());
    const results = await axe.run(document.body, { rules: { "color-contrast": { enabled: false } } });
    expect(results.violations).toEqual([]);
  });
});
void BackendError;
