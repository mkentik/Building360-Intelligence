/**
 * Live multi-user test against a real Supabase project (staging). Synthetic data only.
 * Skipped unless B360_LIVE_URL, B360_LIVE_ANON, B360_LIVE_USERS (json file), B360_LIVE_ORG and B360_LIVE_STATE are set.
 * Eight separate sessions (admin, manager, treasurer/accountant, auditor, two owners, one tenant, one contractor) talk to the
 * real GoTrue and PostgREST. Nothing here uses the service role.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Book, BuildingConfig, Community, Funds, Maintenance, Onboarding, PropertyStructure, Reports, Treasury, base32Decode, totp } from "@b360/domain";
import { BackendError, type AuthResult } from "./backend";
import { createSupabaseBackend } from "./supabaseBackend";
import { equalRule, sharesRule } from "./seed";
const ADDR = { street: "Test St", number: "1", postalCode: "10000", city: "Athens", country: "GR" };

const env = process.env;
const on = Boolean(env["B360_LIVE_URL"] && env["B360_LIVE_ANON"] && env["B360_LIVE_USERS"] && env["B360_LIVE_ORG"] && env["B360_LIVE_STATE"]);
const URL_ = env["B360_LIVE_URL"] ?? "";
const ANON = env["B360_LIVE_ANON"] ?? "";
const ORG = env["B360_LIVE_ORG"] ?? "";
const BID = env["B360_LIVE_BUILDING"] ?? `complex-${Date.now().toString(36)}`;
const be = createSupabaseBackend({ url: URL_, anonKey: ANON });
const nowS = () => { const ms = Date.now(); return (ms - (ms % 1000)) / 1000; };

async function rpc<T = unknown>(token: string, name: string, args: Record<string, unknown>): Promise<{ ok: boolean; status: number; body: T }> {
  const r = await fetch(`${URL_}/rest/v1/rpc/${name}`, { method: "POST", headers: { apikey: ANON, Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Content-Profile": "b360" }, body: JSON.stringify(args) });
  const text = await r.text();
  return { ok: r.ok, status: r.status, body: (text ? JSON.parse(text) : null) as T };
}
const msg = (r: { body: unknown }) => JSON.stringify(r.body);

type U = { id: string; email: string; password: string };
const users: Record<string, U> = on ? JSON.parse(readFileSync(env["B360_LIVE_USERS"] as string, "utf8")) : {};
const stateFile = env["B360_LIVE_STATE"] ?? "";
const secrets: Record<string, { factorId: string; secret: string }> = on && existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : {};
const s1: Record<string, AuthResult> = {}; // aal1
const s2: Record<string, AuthResult> = {}; // aal2

describe.skipIf(!on)("staging: real server, eight sessions", () => {
  it("every user signs in with a password (aal1) and completes TOTP (aal2)", async () => {
    for (const [name, u] of Object.entries(users)) {
      const a1 = await be.signInPassword(u.email, u.password);
      expect(a1.aal).toBe("aal1");
      s1[name] = a1;
      let sec = secrets[name];
      if (!sec) {
        const e = await be.enrollTotp(a1.accessToken);
        sec = { factorId: e.factorId, secret: e.secret };
        secrets[name] = sec;
        writeFileSync(stateFile, JSON.stringify(secrets));
      }
      const a2 = await be.verifyTotp(a1.accessToken, sec.factorId, totp(base32Decode(sec.secret), nowS()));
      expect(a2.aal).toBe("aal2");
      s2[name] = a2;
    }
    expect(Object.keys(s2)).toHaveLength(8);
  }, 120000);

  it("a wrong password and a wrong code are refused", async () => {
    await expect(be.signInPassword(users["manager"]?.email ?? "", "not-the-password-1")).rejects.toMatchObject({ code: "BAD_CREDENTIALS" });
    await expect(be.verifyTotp((s1["owner1"] as AuthResult).accessToken, (secrets["owner1"] as { factorId: string }).factorId, "000000")).rejects.toBeInstanceOf(BackendError);
  });

  it("the administrator creates the building and grants roles; nobody else can", async () => {
    const t = (s2["admin"] as AuthResult).accessToken;
    expect((await rpc(t, "create_building", { p_org: ORG, p_id: BID, p_name: "Staging eight-house complex (synthetic)", p_address: ADDR, p_lat: 37983800, p_lon: 23727500 })).ok).toBe(true);
    const grant = async (user: string, role: string, unit?: string) => {
      const r = await rpc(t, "grant_membership", { p_org: ORG, p_building: BID, p_user: (users[user] as U).id, p_role: role, ...(unit ? { p_unit: unit } : {}) });
      expect(r.ok, msg(r)).toBe(true);
    };
    await grant("manager", "manager"); await grant("treasurer", "treasurer"); await grant("auditor", "auditor");
    await grant("owner1", "owner", "U1"); await grant("owner2", "owner", "U2"); await grant("tenant1", "tenant", "U1"); await grant("contractor", "contractor");
    const denied = await rpc((s2["manager"] as AuthResult).accessToken, "grant_membership", { p_org: ORG, p_building: BID, p_user: (users["owner2"] as U).id, p_role: "manager" });
    expect(denied.ok).toBe(false);
    expect(msg(denied)).toMatch(/FORBIDDEN/);
    const aal1 = await rpc((s1["admin"] as AuthResult).accessToken, "grant_membership", { p_org: ORG, p_building: BID, p_user: (users["owner2"] as U).id, p_role: "manager" });
    expect(aal1.ok).toBe(false);
    expect((await rpc(t, "grant_membership", { p_org: ORG, p_building: BID, p_user: (users["owner2"] as U).id, p_role: "platform_ops" })).ok).toBe(false);
  }, 60000);

  it("each session sees only its own access", async () => {
    const m = await be.myAccess((s2["manager"] as AuthResult).accessToken);
    expect(m.memberships.filter((x) => x.buildingId === BID).map((x) => x.role)).toEqual(["manager"]);
    const o = await be.myAccess((s2["owner2"] as AuthResult).accessToken);
    expect(o.memberships.filter((x) => x.buildingId === BID).map((x) => `${x.role}:${x.unit}`)).toEqual(["owner:U2"]);
    const c = await be.myAccess((s2["contractor"] as AuthResult).accessToken);
    expect(c.memberships.filter((x) => x.buildingId === BID).map((x) => x.role)).toEqual(["contractor"]);
  });

  it("residents and contractors cannot read or write the ledger; aal1 cannot either", async () => {
    for (const who of ["owner1", "owner2", "tenant1", "contractor"]) {
      await expect(be.loadBook((s2[who] as AuthResult).accessToken, ORG, BID)).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(be.commitBook((s2[who] as AuthResult).accessToken, ORG, BID, 0, {})).rejects.toBeInstanceOf(BackendError);
    }
    await expect(be.loadBook((s1["manager"] as AuthResult).accessToken, ORG, BID)).rejects.toMatchObject({ code: "MFA_REQUIRED" });
    const direct = await fetch(`${URL_}/rest/v1/book_versions?select=*`, { headers: { apikey: ANON, Authorization: `Bearer ${(s2["manager"] as AuthResult).accessToken}`, "Accept-Profile": "b360" } });
    expect(direct.ok).toBe(false); // the table is closed to every client
    const anonRpc = await rpc(ANON, "load_book", { p_org: ORG, p_building: BID });
    expect(anonRpc.ok).toBe(false);
  }, 60000);

  const when = () => "2027-02-10T09:00:00Z";
  const mkBook = (members: { id: string; role: string; unit?: string }[]) => {
    const memberships = members.map((m) => ({ id: `m-${m.id}-${m.role}`, userId: m.id, orgId: ORG, buildingId: BID, role: m.role, validFrom: "2026-01-01", ...(m.unit ? { unit: m.unit } : {}) }));
    return memberships as never[];
  };
  const MIL = [150, 150, 125, 125, 125, 125, 100, 100];
  let v1sha = "";

  it("the manager commits the eight-house book; the accountant and auditor read the same bytes", async () => {
    const mgr = users["manager"] as U;
    const empty = await be.loadBook((s2["manager"] as AuthResult).accessToken, ORG, BID);
    expect(empty.version).toBe(0);
    const book = Book.create({ orgId: ORG, buildingId: BID, name: "Staging complex", units: MIL.map((m, i) => ({ code: `U${i + 1}`, ownerLabel: `Owner ${i + 1}`, weights: { mil: m } })), memberships: mkBook([{ id: mgr.id, role: "manager" }]) }, when);
    book.defineService(mgr.id, { id: "lights", labels: { el: "Φωτισμός", en: "Lighting" }, category: "utilities", payer: "owner", payableTo: "supplier", rule: equalRule({ split: { kind: "single", method: { kind: "weighted", weight: "mil" } }, denominator: { kind: "fixedTotal", total: 1000 }, effectiveFrom: "2027-01-01" }) });
    book.draftExpense(mgr.id, { serviceId: "lights", month: "2027-02", amountMinor: 100003, description: "Lighting February", evidence: "SYN-INV-1", date: "2027-02-05" });
    const pv = book.previewPeriod(mgr.id, "2027-02");
    expect(Object.values(pv.totalsByUnit).reduce((a, b) => a + b, 0)).toBe(100003); // exact allocation, no lost cent
    book.publishPeriod(mgr.id, "2027-02", pv.token, "pub-2027-02");
    const r = await be.commitBook((s2["manager"] as AuthResult).accessToken, ORG, BID, 0, { ...book.snapshot(), memberships: [] });
    expect(r.version).toBe(1);
    v1sha = r.sha256;
    for (const who of ["treasurer", "auditor"]) {
      const l = await be.loadBook((s2[who] as AuthResult).accessToken, ORG, BID);
      expect(l.version).toBe(1); expect(l.sha256).toBe(v1sha);
      expect(l.memberships.map((m) => m.role).sort()).toEqual(expect.arrayContaining(["manager", "treasurer", "auditor"]));
      expect(l.memberships.some((m) => m.userId === (users["owner1"] as U).id)).toBe(true);
    }
  }, 60000);

  it("the accountant records partial payments on the server version; conflict and denial paths work", async () => {
    const tr = users["treasurer"] as U;
    const tok = (s2["treasurer"] as AuthResult).accessToken;
    const l = await be.loadBook(tok, ORG, BID);
    const members = l.memberships.map((m) => ({ ...m, orgId: ORG, buildingId: BID }));
    const book = Book.restore({ ...(l.snapshot as never as ReturnType<Book["snapshot"]>), memberships: members as never }, when);
    const before = book.unitBalanceFor(tr.id, "U1").outstandingMinor;
    expect(before).toBeGreaterThan(5000);
    book.recordPayment(tr.id, { unit: "U1", amountMinor: 5000, date: "2027-02-10", method: "bank", reference: "SYN-BANK-1", key: "pay-u1-a" });
    const mid = book.unitBalanceFor(tr.id, "U1");
    expect(mid.outstandingMinor).toBe(before - 5000); // partial payment: the rest stays open
    expect(book.reconcile(tr.id).ok).toBe(true);
    const reports = (b: Book) => { const f = new Funds(b), t = new Treasury(b); return new Reports(b, (u) => f.position(u), (u, y) => t.budgetVsActual(u, y)); };
    reports(book).setLimits(tr.id, { warnBp: 8000, minCashMinor: 12345 });
    const c = await be.commitBook(tok, ORG, BID, 1, { ...book.snapshot(), memberships: [] });
    expect(c.version).toBe(2);
    // alert limits and the annual statement come back from the server as they were
    const again = Book.restore({ ...((await be.loadBook(tok, ORG, BID)).snapshot as never as ReturnType<Book["snapshot"]>), memberships: members as never }, when);
    expect(reports(again).limits(tr.id)).toEqual({ warnBp: 8000, minCashMinor: 12345 });
    expect(reports(again).annualStatement(tr.id, "U1", 2027)).toMatchObject({ openingMinor: 0, chargedMinor: before, paidMinor: 5000, closingMinor: before - 5000 });
    // the manager still holds version 1: a second writer gets a conflict, not a silent overwrite
    await expect(be.commitBook((s2["manager"] as AuthResult).accessToken, ORG, BID, 1, { ...book.snapshot(), memberships: [] })).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
    // the auditor may read but not write
    await expect(be.commitBook((s2["auditor"] as AuthResult).accessToken, ORG, BID, 2, { ...book.snapshot(), memberships: [] })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const head = await be.bookHead((s2["auditor"] as AuthResult).accessToken, ORG, BID);
    expect(head.version).toBe(2);
  }, 60000);

  it("the server refuses a rewritten history and a snapshot of another building", async () => {
    const tok = (s2["treasurer"] as AuthResult).accessToken;
    const l = await be.loadBook(tok, ORG, BID);
    const snap = JSON.parse(JSON.stringify(l.snapshot)) as { journals: { lines: { debit: number }[] }[]; buildingId: string };
    const bad = JSON.parse(JSON.stringify(snap)) as typeof snap;
    (bad.journals[0] as { lines: { debit: number }[] }).lines[0]!.debit += 1; // unbalanced and changed
    await expect(be.commitBook(tok, ORG, BID, 2, bad)).rejects.toBeInstanceOf(BackendError);
    const other = { ...snap, buildingId: "someone-else" };
    await expect(be.commitBook(tok, ORG, BID, 2, other)).rejects.toMatchObject({ code: "TENANT_MISMATCH" });
    const dropped = { ...snap, journals: snap.journals.slice(1) };
    await expect(be.commitBook(tok, ORG, BID, 2, dropped)).rejects.toBeInstanceOf(BackendError);
    const forgedCharge = JSON.parse(JSON.stringify(snap)) as { charges: { amountMinor: number }[] };
    forgedCharge.charges[0]!.amountMinor += 1; // a published charge changed by one cent
    await expect(be.commitBook(tok, ORG, BID, 2, forgedCharge)).rejects.toMatchObject({ code: "HISTORY_REWRITTEN" });
    expect((await be.bookHead(tok, ORG, BID)).version).toBe(2);
  });

  it("structure: the server enforces who may change the structure and who may approve it", async () => {
    const mgr = users["manager"] as U;
    const adm = users["admin"] as U;
    const mt = (s2["manager"] as AuthResult).accessToken;
    const l = await be.loadBook(mt, ORG, BID);
    const members = l.memberships.map((m) => ({ ...m, orgId: ORG, buildingId: BID }));
    const book = Book.restore({ ...(l.snapshot as never as ReturnType<Book["snapshot"]>), memberships: members as never }, when);
    const st = new PropertyStructure(book);
    st.addNode(mgr.id, { kind: "building", address: ADDR, name: "Staging block (synthetic)" });
    const pending = st.propose(mgr.id, { kind: "archiveUnit", from: "2027-03-01", unit: "U8", reason: "synthetic test" }, "live structure test");
    expect(pending.status).toBe("pending"); // February is published: a second person must approve
    const c3 = await be.commitBook(mt, ORG, BID, l.version, { ...book.snapshot(), memberships: [] });
    expect(c3.version).toBe(l.version + 1);
    const snap = JSON.parse(JSON.stringify(book.snapshot())) as { ext: { structure: { nodes: unknown[]; changes: Record<string, unknown>[]; units: Record<string, { periods: { from: string; to?: string }[] }> } } };
    const forge = (fn: (s: typeof snap) => void) => { const x = JSON.parse(JSON.stringify(snap)) as typeof snap; fn(x); return { ...x, memberships: [] } as never; };
    // a treasurer may write the ledger but not the structure
    const tt = (s2["treasurer"] as AuthResult).accessToken;
    await expect(be.commitBook(tt, ORG, BID, c3.version, forge((x) => { x.ext.structure.nodes.push({ id: "N-FORGED", kind: "building", name: "x", address: ADDR, createdAt: "2027-02-10T09:00:00Z", createdBy: "x" }); }))).rejects.toMatchObject({ code: "STRUCTURE_FORBIDDEN" });
    // the proposer cannot approve their own change
    const self = forge((x) => { Object.assign(x.ext.structure.changes[0] as object, { status: "applied", mode: "approved", decidedBy: mgr.id }); x.ext.structure.units["U8"] = { periods: [{ from: "1970-01-01", to: "2027-03-01" }], weightVersions: [{ from: "1970-01-01", weights: { mil: 100 } }] } as never; });
    await expect(be.commitBook(mt, ORG, BID, c3.version, self)).rejects.toMatchObject({ code: "SELF_APPROVAL" });
    // a direct significant change after go-live is refused
    const direct = forge((x) => { x.ext.structure.changes.push({ id: "CHG-FORGED", kind: "archiveUnit", input: { kind: "archiveUnit", from: "2027-04-01", unit: "U7", reason: "x" }, status: "applied", mode: "direct", proposedBy: mgr.id, decidedBy: mgr.id, impact: {} }); });
    await expect(be.commitBook(mt, ORG, BID, c3.version, direct)).rejects.toMatchObject({ code: "STRUCTURE_APPROVAL" });
    // a unit cannot be removed from the register
    const gone = forge((x) => { (x as unknown as { units: unknown[] }).units.pop(); });
    await expect(be.commitBook(mt, ORG, BID, c3.version, gone)).rejects.toMatchObject({ code: "UNITS_REWRITTEN" });
    // the organisation administrator, a different person, approves
    const at = (s2["admin"] as AuthResult).accessToken;
    const ok = forge((x) => { Object.assign(x.ext.structure.changes[0] as object, { status: "applied", mode: "approved", decidedBy: adm.id }); x.ext.structure.units["U8"] = { periods: [{ from: "1970-01-01", to: "2027-03-01" }], weightVersions: [{ from: "1970-01-01", weights: { mil: 100 } }] } as never; });
    const c4 = await be.commitBook(at, ORG, BID, c3.version, ok);
    expect(c4.version).toBe(c3.version + 1);
  }, 90000);

  it("messages: announcements reach residents; private threads stay private; contractors see nothing", async () => {
    const mgr = (s2["manager"] as AuthResult).accessToken;
    expect((await rpc(mgr, "post_message", { p_org: ORG, p_building: BID, p_unit: null, p_body: "Stairwell cleaning on Monday (synthetic)" })).ok).toBe(true);
    expect((await rpc(mgr, "post_message", { p_org: ORG, p_building: BID, p_unit: "U2", p_body: "Private note to U2 (synthetic)" })).ok).toBe(true);
    const o1 = await rpc<{ body: string }[]>((s2["owner1"] as AuthResult).accessToken, "post_message", { p_org: ORG, p_building: BID, p_unit: "U1", p_body: "Question from U1 (synthetic)" });
    expect(o1.ok, msg(o1)).toBe(true);
    const o1bad = await rpc((s2["owner1"] as AuthResult).accessToken, "post_message", { p_org: ORG, p_building: BID, p_unit: "U2", p_body: "x" });
    expect(o1bad.ok).toBe(false);
    const read = async (who: string) => (await rpc<{ body: string }[]>((s2[who] as AuthResult).accessToken, "list_messages", { p_org: ORG, p_building: BID })).body;
    const own1 = await read("owner1"); const ten1 = await read("tenant1"); const own2 = await read("owner2");
    expect(own1.map((m) => m.body).join("|")).toMatch(/Stairwell/); expect(own1.map((m) => m.body).join("|")).not.toMatch(/Private note to U2/);
    expect(ten1.map((m) => m.body).join("|")).toMatch(/Question from U1/); // tenant of U1 shares the thread
    expect(own2.map((m) => m.body).join("|")).toMatch(/Private note to U2/); expect(own2.map((m) => m.body).join("|")).not.toMatch(/Question from U1/);
    expect((await rpc((s2["contractor"] as AuthResult).accessToken, "list_messages", { p_org: ORG, p_building: BID })).ok).toBe(false);
    expect((await rpc((s1["owner1"] as AuthResult).accessToken, "list_messages", { p_org: ORG, p_building: BID })).ok).toBe(false);
  }, 60000);

  it("statements: a resident sees only their unit's published statement", async () => {
    const tr = (s2["treasurer"] as AuthResult).accessToken;
    expect((await rpc(tr, "publish_statement", { p_org: ORG, p_building: BID, p_unit: "U1", p_period: "2027-02", p_payload: { dueMinor: 15000, paidMinor: 5000 } })).ok).toBe(true);
    expect((await rpc(tr, "publish_statement", { p_org: ORG, p_building: BID, p_unit: "U2", p_period: "2027-02", p_payload: { dueMinor: 15000, paidMinor: 0 } })).ok).toBe(true);
    const mine = await rpc<{ unit: string; payload: { paidMinor: number } }[]>((s2["owner1"] as AuthResult).accessToken, "my_statements", { p_org: ORG, p_building: BID });
    expect(mine.body.map((s) => s.unit)).toEqual(["U1"]);
    expect(mine.body[0]?.payload.paidMinor).toBe(5000);
    expect((await rpc((s2["owner1"] as AuthResult).accessToken, "publish_statement", { p_org: ORG, p_building: BID, p_unit: "U1", p_period: "2027-03", p_payload: {} })).ok).toBe(false);
    expect((await rpc((s2["contractor"] as AuthResult).accessToken, "my_statements", { p_org: ORG, p_building: BID })).ok).toBe(false);
  }, 60000);

  it("enterprise: complex, server-computed shared expense, one-time posting, platform operator counts only, suspension", async () => {
    const adm = (s2["admin"] as AuthResult).accessToken;
    const mgrT = (s2["manager"] as AuthResult).accessToken;
    const mgr = users["manager"] as U;
    const ad = be.admin;
    if (!ad) throw new Error("no admin backend");
    const B2 = `${BID}-b`;
    await ad.createBuilding(adm, ORG, B2, "Second block (synthetic)", ADDR, null, null);
    await expect(ad.createBuilding(adm, ORG, `${BID}-c`, "No address", { street: "", number: "", postalCode: "", city: "", country: "GR" }, null, null)).rejects.toBeInstanceOf(BackendError);
    expect((await rpc(adm, "grant_membership", { p_org: ORG, p_building: B2, p_user: mgr.id, p_role: "manager" })).ok).toBe(true);
    const company = await ad.listCompany(adm, ORG);
    expect(company.buildings.map((b) => b.id)).toEqual(expect.arrayContaining([BID, B2]));
    expect(company.buildings.filter((b) => [BID, B2].includes(b.id)).every((b) => b.address !== null)).toBe(true);
    await expect(ad.listCompany(mgrT, ORG)).rejects.toBeInstanceOf(BackendError); // a manager is not a company administrator
    const cx = `cx-${BID}`.slice(0, 40);
    await ad.createComplex(adm, ORG, cx, "Synthetic complex", [{ building: BID, weight: 2 }, { building: B2, weight: 1 }]);
    const key = `sx-2027-03-${cx}-100001`;
    const r1 = await ad.recordSharedExpense(mgrT, ORG, cx, key, "2027-03", 100001, "Shared roof repair (synthetic)");
    expect(r1.repeat).toBe(false);
    expect(r1.shares).toEqual({ [BID]: 66667, [B2]: 33334 });
    expect(Object.values(r1.shares).reduce((a, b) => a + b, 0)).toBe(100001);
    const r2 = await ad.recordSharedExpense(mgrT, ORG, cx, key, "2027-03", 100001, "Shared roof repair (synthetic)");
    expect(r2.repeat).toBe(true);
    await expect(ad.recordSharedExpense(mgrT, ORG, cx, key, "2027-03", 5, "x")).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    await expect(ad.recordSharedExpense(adm, ORG, cx, `${key}-adm`, "2027-03", 100, "x")).rejects.toBeInstanceOf(BackendError); // separation of duties
    await expect(ad.recordSharedExpense((s2["owner1"] as AuthResult).accessToken, ORG, cx, `${key}-own`, "2027-03", 100, "x")).rejects.toBeInstanceOf(BackendError);
    const open = await ad.openShares(mgrT, ORG, BID);
    expect(open.find((o) => o.sharedId === key)?.amountMinor).toBe(66667);
    // post the building's share into its ledger; a wrong amount is refused by the server
    const l = await be.loadBook(mgrT, ORG, BID);
    const members = l.memberships.map((m) => ({ ...m, orgId: ORG, buildingId: BID }));
    const book = Book.restore({ ...(l.snapshot as never as ReturnType<Book["snapshot"]>), memberships: members as never }, when);
    const wrong = Book.restore(JSON.parse(JSON.stringify({ ...book.snapshot(), memberships: members })), when);
    wrong.draftExpense(mgr.id, { serviceId: "lights", month: "2027-03", amountMinor: 66666, description: "Shared roof", evidence: `shared:${key}`, date: "2027-03-10", sharedRef: { sharedId: key } });
    await expect(be.commitBook(mgrT, ORG, BID, l.version, { ...wrong.snapshot(), memberships: [] })).rejects.toBeInstanceOf(BackendError);
    book.draftExpense(mgr.id, { serviceId: "lights", month: "2027-03", amountMinor: 66667, description: "Shared roof", evidence: `shared:${key}`, date: "2027-03-10", sharedRef: { sharedId: key } });
    const c = await be.commitBook(mgrT, ORG, BID, l.version, { ...book.snapshot(), memberships: [] });
    expect(c.version).toBe(l.version + 1);
    expect((await ad.openShares(mgrT, ORG, BID)).some((o) => o.sharedId === key)).toBe(false);
    expect((await ad.openShares(mgrT, ORG, B2)).find((o) => o.sharedId === key)?.amountMinor).toBe(33334); // the other building is independent
    const rec = await ad.reconcileComplex(mgrT, ORG, cx);
    expect(rec.find((x) => x.id === key)).toMatchObject({ amountMinor: 100001, sharesMinor: 100001, posted: 1 });
    // platform operator (a synthetic account with a platform_operators row): counts only
    const op = (s2["contractor"] as AuthResult).accessToken;
    const orgs = await ad.platformListOrgs(op);
    expect(orgs.find((o) => o.orgId === ORG)?.buildings).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(orgs)).not.toMatch(/amountMinor|iban|balance/i);
    await expect(be.loadBook(op, ORG, BID)).rejects.toBeInstanceOf(BackendError);
    await expect(ad.listCompany(op, ORG)).rejects.toBeInstanceOf(BackendError);
    await expect(ad.platformListOrgs(mgrT)).rejects.toBeInstanceOf(BackendError);
    await expect(ad.platformListOrgs((s1["contractor"] as AuthResult).accessToken)).rejects.toBeInstanceOf(BackendError); // aal1
    await expect(ad.platformSetOrgStatus(op, ORG, "suspended", "no")).rejects.toMatchObject({ code: "REASON_REQUIRED" });
    await ad.platformSetOrgStatus(op, ORG, "suspended", "Synthetic suspension test");
    await expect(ad.createBuilding(adm, ORG, `${BID}-d`, "Blocked", ADDR, null, null)).rejects.toMatchObject({ code: "ORG_SUSPENDED" });
    const l2 = await be.loadBook(mgrT, ORG, BID);
    const b3 = Book.restore({ ...(l2.snapshot as never as ReturnType<Book["snapshot"]>), memberships: l2.memberships.map((m) => ({ ...m, orgId: ORG, buildingId: BID })) as never }, when);
    b3.draftExpense(mgr.id, { serviceId: "lights", month: "2027-03", amountMinor: 100, description: "While suspended", evidence: "SYN", date: "2027-03-11" });
    await expect(be.commitBook(mgrT, ORG, BID, l2.version, { ...b3.snapshot(), memberships: [] })).rejects.toMatchObject({ code: "ORG_SUSPENDED" });
    await ad.platformSetOrgStatus(op, ORG, "active", "Synthetic reactivation");
    expect((await ad.platformLog(op)).some((x) => x.action.includes("suspend"))).toBe(true);
    expect((await be.commitBook(mgrT, ORG, BID, l2.version, { ...b3.snapshot(), memberships: [] })).version).toBe(l2.version + 1);
  }, 120000);

  it("treasury: threshold, second-person approval, payments out, account change and reconciliation are enforced by the server", async () => {
    const when = () => "2027-05-10T09:00:00Z";
    type Snap = ReturnType<Book["snapshot"]>;
    const edit = async (who: "manager" | "treasurer", change: (b: Book, id: string) => void, tamper?: (s: Snap) => void) => {
      const tok = (s2[who] as AuthResult).accessToken;
      const l = await be.loadBook(tok, ORG, BID);
      const b = Book.restore({ ...(l.snapshot as never as Snap), memberships: l.memberships.map((m) => ({ ...m, orgId: ORG, buildingId: BID })) as never }, when);
      new PropertyStructure(b); // as the app does: archived units leave the calculation from their date
      change(b, (users[who] as U).id);
      const snap = JSON.parse(JSON.stringify({ ...b.snapshot(), memberships: [] })) as Snap;
      tamper?.(snap);
      return be.commitBook(tok, ORG, BID, l.version, snap);
    };
    const mgr = (users["manager"] as U).id;
    let exp = "";
    await edit("manager", (b, id) => { 
      b.addRuleVersion(id, "lights", sharesRule(900, { effectiveFrom: "2027-05-01" })); // U8 (100) was archived in March
      b.setApprovalThreshold(id, 30000, "Synthetic decision");
    });
    await edit("treasurer", (b, id) => { exp = b.draftExpense(id, { serviceId: "lights", month: "2027-05", amountMinor: 45001, description: "Synthetic big invoice", evidence: "SYN-T1", date: "2027-05-02" }).id; });
    const last = (s: Snap) => s.expenses.find((e) => e.id === exp) as unknown as Record<string, unknown>;
    // the author types the manager's id as the approver
    await expect(edit("treasurer", () => undefined, (s) => { last(s)["approval"] = { by: mgr, at: when(), note: "x" }; })).rejects.toMatchObject({ code: "ACTOR_MISMATCH" });
    await edit("manager", (b, id) => { b.approveExpense(id, exp, "Checked"); });
    await edit("manager", (b, id) => { b.publishPeriod(id, "2027-05", b.previewPeriod(id, "2027-05").token, "t5-pub"); });
    await edit("treasurer", (b, id) => { b.recordPayment(id, { unit: "U1", amountMinor: 30000, date: "2027-05-05", method: "bank", reference: "SYN-IN", key: "t5-in" }); b.paySupplier(id, { amountMinor: 20000, source: "bank", date: "2027-05-06", reference: "SYN-OUT", key: "t5-out" }); });
    await edit("manager", (b, id) => { b.paySupplier(id, { amountMinor: 5000, source: "manager", date: "2027-05-06", reference: "SYN-ADV", key: "t5-adv" }); });
    await edit("treasurer", (b, id) => { b.reimburseManager(id, { amountMinor: 5000, method: "bank", date: "2027-05-07", reference: "SYN-REP", key: "t5-rep" }); });
    await expect(edit("treasurer", () => undefined, (s) => { const d = s.disbursements as unknown as Record<string, unknown>[]; d.push({ ...d[0], id: "DB-X", by: (users["treasurer"] as U).id }); })).rejects.toMatchObject({ code: "DISBURSEMENT_MISMATCH" });
    await edit("manager", (b, id) => { new Onboarding(b).setAccount(id, "GR1601101250000000012300695", "Synthetic"); });
    await edit("manager", (b, id) => { new Onboarding(b).setAccount(id, "DE89370400440532013000", "Synthetic"); });
    await expect(edit("manager", () => undefined, (s) => { const o = s.ext["onboarding"] as { accounts: unknown[]; pending: object | null }; o.accounts.push({ ...o.pending, approvedBy: mgr }); o.pending = null; })).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
    await edit("treasurer", (b, id) => { new Onboarding(b).decideAccount(id, true); });
    const tr = (s2["treasurer"] as AuthResult).accessToken;
    const rec = await be.reconcileBook?.(tr, ORG, BID);
    expect(rec).toMatchObject({ ok: true, differences: [] });
    expect(rec?.version).toBe((await be.bookHead(tr, ORG, BID)).version);
    await expect(be.reconcileBook?.((s2["owner1"] as AuthResult).accessToken, ORG, BID)).rejects.toMatchObject({ code: "FORBIDDEN" });
  }, 120000);

  it("announcements reach the right residents, who confirm; a draft reaches nobody", async () => {
    const mt = (s2["manager"] as AuthResult).accessToken, ot = (s2["owner1"] as AuthResult).accessToken, tt = (s2["tenant1"] as AuthResult).accessToken;
    const l = await be.loadBook(mt, ORG, BID);
    const b = Book.restore({ ...(l.snapshot as never as ReturnType<Book["snapshot"]>), memberships: [{ id: "M1", orgId: ORG, buildingId: BID, userId: (users["manager"] as U).id, role: "manager", validFrom: "2020-01-01" }] as never }, () => new Date().toISOString());
    const id = (users["manager"] as U).id, com = new Community(b);
    const all = com.announce(id, { title: "Water stops on Friday (synthetic)", body: "From 09:00 to 11:00.", requireConfirm: true }).id;
    const own = com.announce(id, { title: "For owners (synthetic)", body: "x", audience: "owners" }).id;
    const draft = com.saveDraft(id, { title: "Draft (synthetic)", body: "x" }).id;
    await be.commitBook(mt, ORG, BID, l.version, { ...b.snapshot(), memberships: [] });
    const mine = async (t: string) => { const r = await rpc<{ id: string; confirmed: boolean }[]>(t, "announcements_mine", { p_org: ORG, p_building: BID }); expect(r.ok).toBe(true); return r.body; };
    const o = (await mine(ot)).map((x) => x.id), t = (await mine(tt)).map((x) => x.id);
    expect(o).toEqual(expect.arrayContaining([all, own])); expect(o).not.toContain(draft);
    expect(t).toContain(all); expect(t).not.toContain(own);
    expect((await rpc(ot, "announcement_confirm", { p_org: ORG, p_building: BID, p_id: all })).ok).toBe(true);
    expect((await mine(ot)).find((x) => x.id === all)?.confirmed).toBe(true);
    expect((await rpc(tt, "announcement_confirm", { p_org: ORG, p_building: BID, p_id: own })).ok).toBe(false);
    const n = await rpc<Record<string, { count: number; of: number }>>(mt, "announcements_confirmed", { p_org: ORG, p_building: BID });
    expect(n.body[all]?.count).toBe(1); expect(n.body[all]?.of).toBeGreaterThan(1);
    expect((await rpc((s2["contractor"] as AuthResult).accessToken, "announcements_mine", { p_org: ORG, p_building: BID })).ok).toBe(false);
    const notes = await rpc<{ kind: string; ref: Record<string, string> }[]>(ot, "connect_notifications", {});
    expect(notes.body.some((x) => x.kind === "announcement" && x.ref["announcement"] === all)).toBe(true);
  }, 60000);

  it("bookings: two people never get the same hour, others see no unit, and a cancellation reaches the person", async () => {
    const tok = (n: string) => (s2[n] as AuthResult).accessToken, place = { p_org: ORG, p_building: BID }, mt = tok("manager"), id = (users["manager"] as U).id;
    const l = await be.loadBook(mt, ORG, BID);
    const b = Book.restore({ ...(l.snapshot as never as ReturnType<Book["snapshot"]>), memberships: [{ id: "M1", orgId: ORG, buildingId: BID, userId: id, role: "manager", validFrom: "2020-01-01" }] as never }, () => new Date().toISOString());
    const fac = new BuildingConfig(b).addFacility(id, { kind: "custom", name: "Meeting room (synthetic)", active: true, optional: true, bookable: true }).id;
    new Maintenance(b).setBookingRule(id, fac, { openHour: 9, closeHour: 21, maxHours: 2, maxPerUnitPerWeek: 2 });
    await be.commitBook(mt, ORG, BID, l.version, { ...b.snapshot(), memberships: [] });
    const day = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
    const add = (who: string, unit: string, from: number, key: string = crypto.randomUUID()) => rpc<string>(tok(who), "booking_add", { ...place, p_facility: fac, p_unit: unit, p_day: day, p_from: from, p_to: from + 1, p_key: key });
    const two = await Promise.all([add("owner1", "U1", 10), add("owner2", "U2", 10)]); // at the same moment
    expect(two.filter((r) => r.ok)).toHaveLength(1);
    expect(msg(two.find((r) => !r.ok) as (typeof two)[number])).toMatch(/SLOT_TAKEN/);
    const key = crypto.randomUUID(), a = await add("owner1", "U1", 12, key), again = await add("owner1", "U1", 12, key);
    expect(a.ok && again.body === a.body).toBe(true);
    expect(msg(await add("owner1", "U2", 14))).toMatch(/NOT_YOUR_UNIT/);
    type V = { bookings: { id: string; unit: string | null }[]; cancelled: { id: string; note: string }[] };
    const view = async (w: string) => (await rpc<V>(tok(w), "bookings_view", place)).body;
    expect((await view("owner2")).bookings.find((x) => x.id === a.body)?.unit).toBeNull();
    expect((await view("manager")).bookings.find((x) => x.id === a.body)?.unit).toBe("U1");
    expect((await rpc(tok("contractor"), "bookings_view", place)).ok).toBe(false);
    expect((await rpc(tok("owner2"), "booking_cancel", { p_id: a.body, p_note: null })).ok).toBe(false);
    expect((await rpc(mt, "booking_cancel", { p_id: a.body, p_note: "Repair (synthetic)" })).ok).toBe(true);
    expect((await view("owner1")).cancelled.find((x) => x.id === a.body)?.note).toBe("Repair (synthetic)");
    const notes = await rpc<{ kind: string; ref: Record<string, string> }[]>(tok("owner1"), "connect_notifications", {});
    expect(notes.body.some((x) => x.kind === "booking" && x.ref["booking"] === a.body)).toBe(true);
  }, 60000);

  it("a debt reminder reaches only the unit that owes, with the amount of the server", async () => {
    const tok = (n: string) => (s2[n] as AuthResult).accessToken, place = { p_org: ORG, p_building: BID }, mt = tok("manager"), id = (users["manager"] as U).id;
    const l = await be.loadBook(mt, ORG, BID);
    const b = Book.restore({ ...(l.snapshot as never as ReturnType<Book["snapshot"]>), memberships: [{ id: "M1", orgId: ORG, buildingId: BID, userId: id, role: "manager", validFrom: "2020-01-01" }] as never }, () => new Date().toISOString());
    const past = new Date(Date.now() - 40 * 86400000).toISOString().slice(0, 10);
    b.importOpeningBalances(id, [{ unit: "U1", amountMinor: 4321 }], past as never, "syn-old");
    const units = new Treasury(b).sendReminders(id, new Date().toISOString().slice(0, 10) as never);
    expect(units).toContain("U1");
    await be.commitBook(mt, ORG, BID, l.version, { ...b.snapshot(), memberships: [] });
    const mine = await rpc<{ unit: string; overdueMinor: number }[]>(tok("owner1"), "reminders_mine", place);
    expect(mine.body).toHaveLength(1);
    expect(mine.body[0]?.unit).toBe("U1"); expect(mine.body[0]?.overdueMinor).toBeGreaterThanOrEqual(4321);
    const other = await rpc<{ unit: string }[]>(tok("owner2"), "reminders_mine", place);
    expect(other.body.some((x) => x.unit === "U1")).toBe(false);
    expect((await rpc(tok("owner1"), "reminders_sent", place)).ok).toBe(false);
    const sent = await rpc<{ unit: string; people: number }[]>(mt, "reminders_sent", place);
    expect(sent.body.find((x) => x.unit === "U1")?.people).toBeGreaterThanOrEqual(1);
    const notes = await rpc<{ kind: string; ref: Record<string, unknown> }[]>(tok("owner1"), "connect_notifications", {});
    const n = notes.body.find((x) => x.kind === "reminder");
    expect(n).toBeDefined(); expect(JSON.stringify(n?.ref)).not.toMatch(/4321/);
  }, 60000);

  it("revoking a membership ends access on the server at once", async () => {
    const adm = (s2["admin"] as AuthResult).accessToken;
    const mine = await rpc<{ id: string }[]>((s2["auditor"] as AuthResult).accessToken, "my_access", {});
    expect(mine.ok).toBe(true);
    const acc = await be.myAccess((s2["auditor"] as AuthResult).accessToken);
    const mid = acc.memberships.find((m) => m.role === "auditor" && m.buildingId === BID)?.id as string;
    expect((await rpc(adm, "revoke_membership", { p_org: ORG, p_membership: mid })).ok).toBe(true);
    await expect(be.loadBook((s2["auditor"] as AuthResult).accessToken, ORG, BID)).rejects.toMatchObject({ code: "FORBIDDEN" });
    // The same access, given again on the same day (it was refused before migration 13).
    const again = { p_org: ORG, p_building: BID, p_user: (users["auditor"] as U).id, p_role: "auditor" };
    expect((await rpc(adm, "grant_membership", again)).ok).toBe(true);
    expect((await be.loadBook((s2["auditor"] as AuthResult).accessToken, ORG, BID)).version).toBeGreaterThan(0);
    expect(msg(await rpc(adm, "grant_membership", again))).toMatch(/ALREADY_GRANTED/);
    const last = await rpc(adm, "revoke_membership", { p_org: ORG, p_membership: (await be.myAccess(adm)).memberships[0]?.id });
    expect(last.ok).toBe(false); // the last administrator cannot be removed
    expect(msg(last)).toMatch(/LAST_ADMIN/);
  }, 60000);
});
