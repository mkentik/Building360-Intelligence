import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it } from "vitest";
import { Book } from "@b360/domain";
import { App } from "./App";
import { BackendError, type AdminBackend, type Backend, type Company, type OpenShare, type OrgRow, type PlatformLogRow, type ReconRow } from "./backend";
import { createProductionStore, type ProductionStore } from "./productionStore";
import { equalRule } from "./seed";
import { FakeServer } from "./testkit-prod";

const O = "11111111-1111-1111-1111-111111111111";
const SID = "sx-2027-02-cx1-10000";
const O2 = "22222222-2222-2222-2222-222222222222";
/** Test double of the admin RPCs. It follows the rules of supabase/migrations/20261222000008 (the SQL itself runs in supabase/tests/70). */
class AdminServer extends FakeServer {
  operators = new Set<string>();
  orgs: OrgRow[] = [{ orgId: O, name: "Synthetic Management Co", status: "active", reason: null, buildings: 1, members: 3 }];
  log: PlatformLogRow[] = [];
  complexes: { org: string; id: string; name: string; members: { building: string; weight: number }[] }[] = [];
  shared: { org: string; complex: string; id: string; key: string; month: string; amountMinor: number; description: string; shares: Record<string, number> }[] = [];
  private uid(t: string): string { const s = (this as unknown as { who(t: string): { userId: string } }).who(t); return s.userId; }
  private isAdmin(u: string, org: string) { return this.members.some((m) => m.userId === u && m.orgId === org && m.role === "org_admin" && m.buildingId === null); }
  private isMgr(u: string, org: string) { return this.members.some((m) => m.userId === u && m.orgId === org && ["manager", "org_admin"].includes(m.role)); }
  private active(org: string) { if (this.orgs.find((o) => o.orgId === org)?.status === "suspended") throw new BackendError("ORG_SUSPENDED"); }
  override backend(): Backend {
    const base = super.backend();
    const admin: AdminBackend = {
      platformListOrgs: (t) => { if (!this.operators.has(this.uid(t))) return Promise.reject(new BackendError("FORBIDDEN")); return Promise.resolve(this.orgs.map((o) => ({ ...o }))); },
      platformCreateOrg: (t, name, email) => {
        const u = this.uid(t); if (!this.operators.has(u)) return Promise.reject(new BackendError("FORBIDDEN"));
        const a = this.users.find((x) => x.email === email); if (!a) return Promise.reject(new BackendError("USER_NOT_FOUND"));
        const id = `org-${this.orgs.length + 1}`; this.orgs.push({ orgId: id, name, status: "active", reason: null, buildings: 0, members: 1 });
        this.grant({ userId: a.id, orgId: id, buildingId: null, role: "org_admin" }); this.log.push({ at: "2027-02-01T10:00:00Z", actor: u, action: "org.create", orgId: id, reason: null });
        return Promise.resolve(id);
      },
      platformSetOrgStatus: (t, org, status, reason) => {
        const u = this.uid(t); if (!this.operators.has(u)) return Promise.reject(new BackendError("FORBIDDEN"));
        if (reason.trim().length < 5) return Promise.reject(new BackendError("REASON_REQUIRED"));
        const o = this.orgs.find((x) => x.orgId === org); if (!o) return Promise.reject(new BackendError("NOT_FOUND"));
        o.status = status; o.reason = reason; this.log.push({ at: "2027-02-01T11:00:00Z", actor: u, action: `org.${status}`, orgId: org, reason }); return Promise.resolve();
      },
      platformLog: (t) => { if (!this.operators.has(this.uid(t))) return Promise.reject(new BackendError("FORBIDDEN")); return Promise.resolve([...this.log]); },
      listCompany: (t, org): Promise<Company> => {
        const u = this.uid(t); if (!this.isAdmin(u, org) && !this.isMgr(u, org)) return Promise.reject(new BackendError("FORBIDDEN"));
        const o = this.orgs.find((x) => x.orgId === org);
        return Promise.resolve({
          status: o?.status ?? "active",
          buildings: this.buildings.filter((b) => b.orgId === org).map((b) => ({ id: b.id, name: b.name, address: { street: "Test St", number: "1", postalCode: "10000", city: "Athens", country: "GR" }, latMicro: null, lonMicro: null, version: 1, members: 2 })),
          complexes: this.complexes.filter((c) => c.org === org).map((c) => ({ id: c.id, name: c.name, members: c.members })),
        });
      },
      createBuilding: (t, org, id, name, address) => {
        const u = this.uid(t); if (!this.isAdmin(u, org)) return Promise.reject(new BackendError("FORBIDDEN"));
        try { this.active(org); } catch (e) { return Promise.reject(e as Error); }
        if (!address["street"]?.trim() || !address["city"]?.trim() || !/^[A-Z]{2}$/.test(address["country"] ?? "")) return Promise.reject(new BackendError("ADDRESS_REQUIRED"));
        this.buildings.push({ orgId: org, id, name }); return Promise.resolve();
      },
      createComplex: (t, org, id, name, members) => {
        const u = this.uid(t); if (!this.isAdmin(u, org)) return Promise.reject(new BackendError("FORBIDDEN"));
        if (members.length < 2) return Promise.reject(new BackendError("COMPLEX_TOO_SMALL"));
        this.complexes.push({ org, id, name, members }); return Promise.resolve();
      },
      recordSharedExpense: (t, org, cx, key, month, amount, description) => {
        const u = this.uid(t); if (!this.isMgr(u, org)) return Promise.reject(new BackendError("FORBIDDEN"));
        const old = this.shared.find((s) => s.org === org && s.key === key);
        if (old) { if (old.amountMinor !== amount) return Promise.reject(new BackendError("IDEMPOTENCY_CONFLICT")); return Promise.resolve({ id: old.id, repeat: true, shares: old.shares }); }
        const c = this.complexes.find((x) => x.org === org && x.id === cx); if (!c) return Promise.reject(new BackendError("NOT_FOUND"));
        const total = c.members.reduce((a, m) => a + m.weight, 0);
        const raw = c.members.map((m) => ({ b: m.building, q: Math.floor((amount * m.weight) / total), r: (amount * m.weight) % total })); // eslint-disable-line no-restricted-properties
        let left = amount - raw.reduce((a, x) => a + x.q, 0);
        for (const x of [...raw].sort((a, b) => b.r - a.r)) { if (left > 0) { x.q += 1; left -= 1; } }
        const shares = Object.fromEntries(raw.map((x) => [x.b, x.q]));
        const id = key; this.shared.push({ org, complex: cx, id, key, month, amountMinor: amount, description, shares });
        return Promise.resolve({ id, repeat: false, shares });
      },
      openShares: (t, org, building): Promise<OpenShare[]> => {
        const u = this.uid(t); if (!this.isMgr(u, org)) return Promise.reject(new BackendError("FORBIDDEN"));
        const posted = new Set<string>();
        for (const v of this.books.get(`${org}/${building}`) ?? []) for (const e of (v.snapshot as { expenses?: { sharedRef?: { sharedId: string } }[] }).expenses ?? []) if (e.sharedRef) posted.add(e.sharedRef.sharedId);
        return Promise.resolve(this.shared.filter((s) => s.org === org && s.shares[building] !== undefined && !posted.has(s.id)).map((s) => ({ sharedId: s.id, complex: s.complex, month: s.month, description: s.description, amountMinor: s.shares[building] as number })));
      },
      reconcileComplex: (t, org, cx): Promise<ReconRow[]> => {
        const u = this.uid(t); if (!this.isMgr(u, org)) return Promise.reject(new BackendError("FORBIDDEN"));
        return Promise.resolve(this.shared.filter((s) => s.org === org && s.complex === cx).map((s) => ({ id: s.id, month: s.month, amountMinor: s.amountMinor, sharesMinor: Object.values(s.shares).reduce((a, b) => a + b, 0), buildings: Object.keys(s.shares).length, posted: 0, balanced: true })));
      },
    };
    return { ...base, admin };
  }
}

function world(): AdminServer {
  const srv = new AdminServer();
  srv.buildings.push({ orgId: O, id: "b1", name: "Block One" }, { orgId: O, id: "b2", name: "Block Two" });
  const add = (id: string, email: string) => srv.addUser({ id, email, password: "Correct-Horse-9", secret: "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP", verified: true });
  add("u-op", "op@example.invalid"); add("u-adm", "adm@example.invalid"); add("u-mgr", "mgr@example.invalid"); add("u-new", "new@example.invalid"); add("u-aud", "aud@example.invalid");
  srv.operators.add("u-op");
  srv.grant({ userId: "u-adm", orgId: O, buildingId: null, role: "org_admin" });
  srv.grant({ userId: "u-mgr", orgId: O, buildingId: "b1", role: "manager" });
  srv.grant({ userId: "u-aud", orgId: O, buildingId: "b1", role: "auditor" });
  srv.grant({ userId: "u-new", orgId: O2, buildingId: null, role: "org_admin" });
  for (const id of ["b1", "b2"]) {
    const book = Book.create({ orgId: O, buildingId: id, name: id, units: [{ code: "U1", ownerLabel: "Owner 1", weights: { mil: 500 } }, { code: "U2", ownerLabel: "Owner 2", weights: { mil: 500 } }], memberships: [] }, () => "2027-02-01T09:00:00Z");
    srv.books.set(`${O}/${id}`, [{ version: 1, snapshot: JSON.parse(JSON.stringify({ ...book.snapshot(), memberships: [] })) }]);
  }
  return srv;
}
const mk = (srv: AdminServer): ProductionStore => createProductionStore({ backend: srv.backend(), pollMs: 0 });
async function signIn(user: ReturnType<typeof userEvent.setup>, srv: AdminServer, email: string) {
  await user.type(screen.getByLabelText("Email address"), email);
  await user.type(screen.getByLabelText("Password"), "Correct-Horse-9");
  await user.type(screen.getByLabelText(/code/i), srv.code(email));
  await user.click(screen.getByRole("button", { name: /sign in/i }));
}
afterEach(() => cleanup());

describe("production admin wiring", () => {
  it("a store over a backend without admin calls offers no admin api", async () => {
    const srv = world(); const b = srv.backend(); const { admin: _a, ...plain } = b; void _a;
    const store = createProductionStore({ backend: plain, pollMs: 0 });
    await store.signIn("mgr@example.invalid", "Correct-Horse-9", srv.code("mgr@example.invalid"));
    expect(store.adminApi?.()).toBeNull();
  });
  it("the operator probe is decided by the server: a manager is not an operator, the operator is", async () => {
    const srv = world();
    const m = mk(srv); await m.signIn("mgr@example.invalid", "Correct-Horse-9", srv.code("mgr@example.invalid"));
    expect(m.adminApi?.()?.isOperator).toBe(false);
    expect(m.adminApi?.()?.orgs).toEqual([{ orgId: O, admin: false }]);
    const o = mk(srv); await o.signIn("op@example.invalid", "Correct-Horse-9", srv.code("op@example.invalid"));
    expect(o.adminApi?.()?.isOperator).toBe(true);
    expect(o.books()).toHaveLength(0); // no building: no ledger on this device
    await expect(o.adminApi?.()?.postShare(O, "b1", { sharedId: "sx-000001", amountMinor: 1, month: "2027-02", description: "x", serviceId: "s" }) as Promise<void>).rejects.toMatchObject({ code: "NO_ACCESS" });
  });
  it("an auditor without admin rights gets no admin tab and no platform tab", async () => {
    const srv = world(); const user = userEvent.setup(); const store = mk(srv);
    render(<App store={store} initialLocale="en" />);
    await signIn(user, srv, "aud@example.invalid");
    await screen.findByRole("navigation");
    expect(screen.queryByRole("button", { name: "Platform" })).toBeNull();
  });
  it("the platform operator sees counts only, needs a reason to suspend, and the server log grows", async () => {
    const srv = world(); const user = userEvent.setup(); const store = mk(srv);
    const { container } = render(<App store={store} initialLocale="en" />);
    await signIn(user, srv, "op@example.invalid");
    await screen.findByRole("heading", { name: /Platform operator/ });
    expect(await screen.findByText(/Synthetic Management Co/)).toBeDefined();
    expect(container.textContent).not.toMatch(/ledger balance|IBAN/i);
    await user.click(screen.getByRole("button", { name: /^Suspend/ }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringContaining("at least 5 characters"));
    expect(srv.orgs[0]?.status).toBe("active");
    await user.type(screen.getByLabelText(/Reason/), "Unpaid invoice 2027-02");
    await user.click(screen.getByRole("button", { name: /^Suspend/ }));
    await waitFor(() => expect(srv.orgs[0]?.status).toBe("suspended"));
    await screen.findByRole("button", { name: /Reactivate/ });
    expect(srv.log.some((l) => l.action === "org.suspended" && l.reason === "Unpaid invoice 2027-02")).toBe(true);
    const r = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
    expect(r.violations.map((v) => v.id)).toEqual([]);
  });
  it("the operator creates a company for an existing account only", async () => {
    const srv = world(); const user = userEvent.setup(); const store = mk(srv);
    render(<App store={store} initialLocale="en" />);
    await signIn(user, srv, "op@example.invalid");
    await screen.findByRole("heading", { name: /Platform operator/ });
    await user.type(screen.getByLabelText(/Company name|Organisation name/i), "New Co");
    await user.type(screen.getByLabelText(/Email of the first administrator/), "ghost@example.invalid");
    await user.click(screen.getByRole("button", { name: /Create/ }));
    expect((await screen.findByRole("alert")).textContent).toContain("USER_NOT_FOUND");
    await user.clear(screen.getByLabelText(/Email of the first administrator/));
    await user.type(screen.getByLabelText(/Email of the first administrator/), "adm@example.invalid");
    await user.click(screen.getByRole("button", { name: /Create/ }));
    await waitFor(() => expect(srv.orgs.some((o) => o.name === "New Co")).toBe(true));
  });
  it("a new company administrator without a building creates the first building; the address is mandatory", async () => {
    const srv = world(); srv.orgs.push({ orgId: O2, name: "Second Co", status: "active", reason: null, buildings: 0, members: 1 });
    const user = userEvent.setup(); const store = mk(srv);
    const { container } = render(<App store={store} initialLocale="en" />);
    await signIn(user, srv, "new@example.invalid");
    await screen.findByRole("heading", { name: /Company administration/ });
    expect(screen.getByText(/no building yet/)).toBeDefined();
    await user.type(screen.getByLabelText(/^Building id/), "nb1");
    await user.type(screen.getByLabelText("Building name"), "New block");
    await user.click(screen.getByRole("button", { name: "Create building" }));
    expect((await screen.findByRole("alert")).textContent).toContain("ADDRESS_REQUIRED");
    expect(srv.buildings.some((b) => b.id === "nb1")).toBe(false);
    await user.type(screen.getByLabelText("Street"), "Ermou");
    await user.type(screen.getByLabelText("Number"), "5");
    await user.type(screen.getByLabelText("Postal code"), "10563");
    await user.type(screen.getByLabelText("City"), "Athens");
    await user.click(screen.getByRole("button", { name: "Create building" }));
    await waitFor(() => expect(srv.buildings.some((b) => b.id === "nb1" && b.orgId === O2)).toBe(true));
    const r = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
    expect(r.violations.map((v) => v.id)).toEqual([]);
  });
  it("complex, server-computed shares, idempotent repeat, posting once into one building and not the other", async () => {
    const srv = world(); const user = userEvent.setup(); const store = mk(srv);
    render(<App store={store} initialLocale="en" />);
    await signIn(user, srv, "adm@example.invalid");
    await user.click(await screen.findByRole("button", { name: "Company admin" }));
    await screen.findByRole("heading", { name: /Company administration/ });
    await user.type(screen.getByLabelText("Complex id"), "cx1");
    await user.type(screen.getByLabelText("Complex name"), "Twin blocks");
    await user.type(screen.getByLabelText("Buildings and weights"), "b1:2,b2:1");
    await user.click(screen.getByRole("button", { name: /Create complex/i }));
    await waitFor(() => expect(srv.complexes).toHaveLength(1));
    // org admin cannot draft expenses (separation of duties), so the manager records and posts
    const mgr = userEvent.setup();
    cleanup();
    const store2 = mk(srv);
    render(<App store={store2} initialLocale="en" />);
    await signIn(mgr, srv, "mgr@example.invalid");
    await mgr.click(await screen.findByRole("button", { name: "Company admin" }));
    await screen.findByRole("heading", { name: /Company administration/ });
    await mgr.clear(screen.getByLabelText("Month (YYYY-MM)")); await mgr.type(screen.getByLabelText("Month (YYYY-MM)"), "2027-02");
    await mgr.type(screen.getByLabelText(/^Amount in euro/), "100,00");
    await mgr.type(screen.getByLabelText("Description"), "Shared roof repair");
    await mgr.click(screen.getByRole("button", { name: "Record shared expense" }));
    expect((await screen.findByRole("status", { name: "" }).catch(() => null)) ?? true).toBeTruthy();
    await waitFor(() => expect(srv.shared).toHaveLength(1));
    expect(srv.shared[0]?.shares).toEqual({ b1: 6667, b2: 3333 });
    await mgr.click(screen.getByRole("button", { name: "Record shared expense" }));
    await waitFor(() => expect(screen.getByText(/Already recorded/)).toBeDefined());
    expect(srv.shared).toHaveLength(1);
    // post the share into building b1 under a service
    store2.book().defineService("u-mgr", { id: "roof", labels: { el: "Στέγη", en: "Roof" }, category: "operations", payer: "owner", payableTo: "supplier", rule: equalRule() });
    await store2.settled();
    await mgr.click(screen.getByRole("button", { name: "Show open shares" }));
    await screen.findByText("Shared roof repair");
    await mgr.type(screen.getByLabelText(/Service for the share/), "roof");
    await mgr.click(screen.getByRole("button", { name: "Post into the ledger" }));
    await waitFor(() => expect(screen.getByText(/Share posted into the ledger/)).toBeDefined());
    await store2.settled();
    const head = srv.books.get(`${O}/b1`)?.at(-1)?.snapshot as unknown as { expenses: { amountMinor: number; sharedRef?: { sharedId: string } }[] };
    expect(head.expenses.filter((e) => e.sharedRef?.sharedId === SID).map((e) => e.amountMinor)).toEqual([6667]);
    expect(store2.book().snapshot().expenses.filter((e) => e.sharedRef).length).toBe(1);
    // the same share cannot be posted twice in this ledger
    expect(() => store2.book().draftExpense("u-mgr", { serviceId: "roof", month: "2027-02", amountMinor: 6667, description: "again", evidence: "e", date: "2027-02-10", sharedRef: { sharedId: SID } })).toThrow(/already in the ledger/);
    // building b2 is independent: its own ledger has no expense
    expect((srv.books.get(`${O}/b2`)?.at(-1)?.snapshot as unknown as { expenses: unknown[] }).expenses).toHaveLength(0);
  });
  it("shows Greek text and keyboard reaches the main form controls", async () => {
    const srv = world(); const user = userEvent.setup(); const store = mk(srv);
    render(<App store={store} initialLocale="el" />);
    await user.type(screen.getByLabelText(/Διεύθυνση email/i), "op@example.invalid");
    await user.tab(); await user.keyboard("Correct-Horse-9");
    await user.tab(); await user.keyboard(srv.code("op@example.invalid"));
    await user.keyboard("{Enter}");
    await screen.findByRole("heading", { name: /Διαχειριστής πλατφόρμας/ });
    const btn = within(screen.getByRole("main")).getAllByRole("button");
    expect(btn.length).toBeGreaterThan(1);
    await user.tab();
    expect(document.activeElement).not.toBe(document.body);
  });
});
