/**
 * An in-memory stand-in for the server, used only by tests. It follows the same rules as the SQL functions in supabase/migrations
 * (aal2 needed, read and write role lists, optimistic version, append-only ledger, server-owned memberships). The SQL itself is
 * tested against a real PostgreSQL in supabase/tests; this fake only lets the client be tested without a network.
 */
import { base32Decode, base32Encode, totp } from "@b360/domain";
import { BackendError, type Message, type StatementRow, type AccessInfo, type AuthResult, type Backend, type Factor, type LoadedBook, type MembershipRow } from "./backend";

export interface FakeUser { id: string; email: string; password: string; secret?: string; verified?: boolean }
const READ = ["org_admin", "manager", "deputy", "treasurer", "auditor"];
const WRITE = ["org_admin", "manager", "deputy", "treasurer"];

export class FakeServer {
  users: FakeUser[] = [];
  members: (MembershipRow & { userId: string })[] = [];
  buildings: { orgId: string; id: string; name: string }[] = [];
  books = new Map<string, { version: number; snapshot: { journals: unknown[]; audit: unknown[] } & Record<string, unknown> }[]>();
  messages: (Message & { orgId: string; buildingId: string })[] = [];
  statements: { orgId: string; buildingId: string; unit: string; period: string; payload: Record<string, unknown>; publishedAt: string; id: number }[] = [];
  down = false;
  failNextCommit: string | null = null;
  calls: string[] = [];
  tokens = new Map<string, { userId: string; aal: "aal1" | "aal2"; exp: number }>();
  nowS = () => { const ms = Date.now(); return (ms - (ms % 1000)) / 1000; };
  private n = 0;
  private key = (o: string, b: string) => `${o}/${b}`;

  addUser(u: FakeUser) { this.users.push(u); }
  grant(m: Omit<MembershipRow, "id" | "validFrom"> & { userId: string; validFrom?: string }) {
    this.members.push({ id: `m${this.members.length + 1}`, validFrom: "2020-01-01", ...m });
  }
  code(email: string, atS = this.nowS()): string {
    const u = this.users.find((x) => x.email === email);
    return totp(base32Decode(u?.secret ?? ""), atS);
  }
  private guard() { if (this.down) throw new BackendError("UNAVAILABLE"); }
  private session(u: FakeUser, aal: "aal1" | "aal2"): AuthResult {
    const t = `tok-${++this.n}`;
    const exp = this.nowS() + 3600;
    this.tokens.set(t, { userId: u.id, aal, exp });
    const factors: Factor[] = u.secret ? [{ id: `f-${u.id}`, type: "totp", status: u.verified ? "verified" : "unverified" }] : [];
    return { accessToken: t, refreshToken: `r-${t}`, userId: u.id, email: u.email, expiresAt: exp, aal, factors };
  }
  private who(token: string, needAal2 = false) {
    this.guard();
    const s = this.tokens.get(token);
    if (!s || s.exp < this.nowS()) throw new BackendError("SESSION_INVALID");
    if (needAal2 && s.aal !== "aal2") throw new BackendError("MFA_REQUIRED");
    return s;
  }
  private unitsOf(userId: string, org: string, building: string): string[] {
    return [...new Set(this.members.filter((m) => m.userId === userId && m.orgId === org && m.buildingId === building && (m.role === "owner" || m.role === "tenant") && m.unit).map((m) => m.unit as string))];
  }
  private rolesOf(userId: string, org: string, building: string) {
    return this.members.filter((m) => m.userId === userId && m.orgId === org && (m.buildingId === building || m.buildingId === null)).map((m) => m.role);
  }
  backend(): Backend {
    return {
      signInPassword: (email, password) => { this.guard(); this.calls.push("signIn"); const u = this.users.find((x) => x.email === email); if (!u || u.password !== password) return Promise.reject(new BackendError("BAD_CREDENTIALS")); return Promise.resolve(this.session(u, "aal1")); },
      refresh: (rt) => { this.guard(); const t = rt.replace(/^r-/, ""); const s = this.tokens.get(t); if (!s) return Promise.reject(new BackendError("SESSION_INVALID")); const u = this.users.find((x) => x.id === s.userId) as FakeUser; return Promise.resolve(this.session(u, s.aal)); },
      enrollTotp: (token) => { const s = this.who(token); const u = this.users.find((x) => x.id === s.userId) as FakeUser; u.secret = base32Encode(new Uint8Array(20).map((_, i) => (i * 7 + this.n) % 256)); u.verified = false; return Promise.resolve({ factorId: `f-${u.id}`, secret: u.secret, uri: `otpauth://totp/B360:${u.email}?secret=${u.secret}` }); },
      dropFactor: (token) => { const s = this.who(token); const u = this.users.find((x) => x.id === s.userId) as FakeUser; if (!u.verified) delete u.secret; return Promise.resolve(); },
      verifyTotp: (token, _f, code) => { const s = this.who(token); const u = this.users.find((x) => x.id === s.userId) as FakeUser; const ok = [0, -30, 30].some((d) => code === totp(base32Decode(u.secret ?? ""), this.nowS() + d));
        if (!ok) return Promise.reject(new BackendError("BAD_CODE")); u.verified = true; return Promise.resolve(this.session(u, "aal2")); },
      signOut: (token) => { this.tokens.delete(token); return Promise.resolve(); },
      updatePassword: (token, pw) => { const s = this.who(token); (this.users.find((x) => x.id === s.userId) as FakeUser).password = pw; return Promise.resolve(); },
      myAccess: (token): Promise<AccessInfo> => {
        const s = this.who(token); // RPC my_access needs a user, not aal2
        const mine = this.members.filter((m) => m.userId === s.userId);
        return Promise.resolve({
          userId: s.userId, aal: s.aal, memberships: mine.map((m) => ({ ...m })),
          buildings: this.buildings.filter((b) => mine.some((m) => m.orgId === b.orgId && (m.buildingId === b.id || m.buildingId === null))).map((b) => ({ orgId: b.orgId, buildingId: b.id, name: b.name })),
        });
      },
      loadBook: (token, org, building): Promise<LoadedBook> => {
        const s = this.who(token, true);
        if (!this.rolesOf(s.userId, org, building).some((r) => READ.includes(r))) return Promise.reject(new BackendError("FORBIDDEN"));
        const list = this.books.get(this.key(org, building)) ?? [];
        const head = list[list.length - 1];
        const memberships = this.members.filter((m) => m.orgId === org && (m.buildingId === building || m.buildingId === null)).map((m) => ({ ...m, buildingId: building }));
        return Promise.resolve({ version: head?.version ?? 0, sha256: head ? "x".repeat(64) : null, snapshot: head ? structuredClone(head.snapshot) : null, memberships });
      },
      bookHead: (token, org, building) => {
        const s = this.who(token, true);
        if (!this.rolesOf(s.userId, org, building).some((r) => READ.includes(r))) return Promise.reject(new BackendError("FORBIDDEN"));
        const list = this.books.get(this.key(org, building)) ?? [];
        return Promise.resolve({ version: list[list.length - 1]?.version ?? 0, sha256: null });
      },
      listMessages: (token, org, building, after) => {
        const s = this.who(token, true);
        const roles = this.rolesOf(s.userId, org, building);
        const units = this.unitsOf(s.userId, org, building);
        const mgmt = roles.some((r) => READ.includes(r));
        if (!mgmt && units.length === 0) return Promise.reject(new BackendError("FORBIDDEN"));
        return Promise.resolve(this.messages.filter((m) => m.orgId === org && m.buildingId === building && m.id > after && (mgmt || m.unit === null || units.includes(m.unit))).map((m) => ({ id: m.id, unit: m.unit, author: m.author, authorRole: m.authorRole, body: m.body, at: m.at })));
      },
      postMessage: (token, org, building, unit, body) => {
        const s = this.who(token, true);
        const roles = this.rolesOf(s.userId, org, building);
        const units = this.unitsOf(s.userId, org, building);
        if (!body.trim() || body.length > 4000) return Promise.reject(new BackendError("BAD_INPUT"));
        const mgmt = roles.some((r) => WRITE.includes(r));
        if (mgmt) { /* write roles may post to any unit or to the building */ }
        else if (units.length > 0) { if (unit === null || !units.includes(unit)) return Promise.reject(new BackendError("FORBIDDEN")); }
        else return Promise.reject(new BackendError("FORBIDDEN"));
        this.messages.push({ id: this.messages.length + 1, orgId: org, buildingId: building, unit, author: s.userId, authorRole: mgmt ? (roles.find((r) => WRITE.includes(r)) as string) : (roles.find((r) => r === "owner" || r === "tenant") as string), body, at: new Date().toISOString() });
        return Promise.resolve();
      },
      myStatements: (token, org, building) => {
        const s = this.who(token, true);
        const units = this.unitsOf(s.userId, org, building);
        if (units.length === 0) return Promise.reject(new BackendError("FORBIDDEN"));
        const latest = new Map<string, StatementRow>();
        for (const x of this.statements.filter((y) => y.orgId === org && y.buildingId === building && units.includes(y.unit))) latest.set(`${x.unit}/${x.period}`, { unit: x.unit, period: x.period, payload: x.payload, publishedAt: x.publishedAt });
        return Promise.resolve([...latest.values()].sort((a, b) => (a.period < b.period ? 1 : a.period > b.period ? -1 : a.unit.localeCompare(b.unit))));
      },
      publishStatement: (token, org, building, unit, period, payload) => {
        const s = this.who(token, true);
        if (!this.rolesOf(s.userId, org, building).some((r) => WRITE.includes(r))) return Promise.reject(new BackendError("FORBIDDEN"));
        if (!/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(period)) return Promise.reject(new BackendError("BAD_INPUT"));
        this.statements.push({ orgId: org, buildingId: building, unit, period, payload, publishedAt: new Date().toISOString(), id: this.statements.length + 1 });
        return Promise.resolve();
      },
      commitBook: (token, org, building, expected, snapshot) => {
        const s = this.who(token, true);
        this.calls.push("commit");
        if (this.failNextCommit) { const c = this.failNextCommit; this.failNextCommit = null; return Promise.reject(new BackendError(c)); }
        if (!this.rolesOf(s.userId, org, building).some((r) => WRITE.includes(r))) return Promise.reject(new BackendError("FORBIDDEN"));
        const k = this.key(org, building);
        const list = this.books.get(k) ?? [];
        const latest = list[list.length - 1];
        if ((latest?.version ?? 0) !== expected) return Promise.reject(new BackendError("VERSION_CONFLICT"));
        const next = snapshot as { journals: { lines: { debit: number; credit: number }[] }[]; audit: unknown[]; orgId: string; buildingId: string };
        if (next.orgId !== org || next.buildingId !== building) return Promise.reject(new BackendError("TENANT_MISMATCH"));
        for (const j of next.journals) if (j.lines.reduce((a, l) => a + l.debit - l.credit, 0) !== 0) return Promise.reject(new BackendError("UNBALANCED"));
        const prev = latest?.snapshot;
        if (prev) {
          for (const name of ["journals", "audit"] as const) {
            const a = prev[name] as unknown[]; const b = next[name];
            if (b.length < a.length || a.some((x, i) => JSON.stringify(x) !== JSON.stringify(b[i]))) return Promise.reject(new BackendError("HISTORY_REWRITTEN"));
          }
        }
        const clean = { ...(structuredClone(snapshot) as Record<string, unknown>), memberships: undefined } as unknown as { journals: unknown[]; audit: unknown[] } & Record<string, unknown>;
        delete clean["memberships"];
        const version = expected + 1;
        list.push({ version, snapshot: clean });
        this.books.set(k, list);
        return Promise.resolve({ version, sha256: "y".repeat(64) });
      },
    };
  }
}
