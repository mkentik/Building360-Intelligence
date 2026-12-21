/**
 * Enterprise platform (M49-M53): organisations with many buildings, staff assignments, portfolio
 * dashboard, consolidated reports, bulk jobs, branding and white-label, API tokens and export.
 * Every building stays a separate Book (tenant): the portfolio reads each one through that
 * building's own permission checks and refuses books from another organisation.
 */
import { runAsSystem, type Book } from "./book";
import { DomainError } from "./errors";
import { clone, req, text } from "./module";
import { sha256Hex, toHex } from "./crypto";
import { PropertyStructure } from "./structure";

export interface Branding { displayName: string; primary: string; accent: string; logoSha256?: string; whiteLabel: boolean; footer: string }
export interface ApiToken { id: string; name: string; prefix: string; hash: string; scopes: ("read:summary" | "read:statements" | "write:payments")[]; buildingIds: string[]; expires: string; revoked?: boolean; createdBy: string }
export interface Job { id: string; kind: string; at: string; items: { buildingId: string; status: "ok" | "failed" | "skipped"; detail: string }[] }
export interface PortfolioGroup { id: string; name: string; buildingIds: string[] }
export interface OrgState { orgId: string; name: string; staff: { userId: string; buildingIds: string[]; title: string }[]; branding: Branding; tokens: ApiToken[]; jobs: Job[]; portfolios?: PortfolioGroup[] }

const HEX = /^#[0-9a-fA-F]{6}$/;

export class Portfolio {
  private readonly books = new Map<string, Book>();
  constructor(private readonly s: OrgState, private readonly now: () => string, private readonly random: (n: number) => Uint8Array = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n))) {}
  static initial(orgId: string, name: string): OrgState {
    return { orgId, name, staff: [], tokens: [], jobs: [], branding: { displayName: name, primary: "#1f5f8b", accent: "#e0a030", whiteLabel: false, footer: "" } };
  }
  get state(): Readonly<OrgState> { return this.s; }
  attach(book: Book) {
    const i = book.info();
    if (i.orgId !== this.s.orgId) throw new DomainError("TENANT_MISMATCH", "this building belongs to another organisation");
    this.books.set(i.buildingId, book);
  }
  buildingIds() { return [...this.books.keys()]; }
  private orgAdmin(userId: string) {
    // org_admin in at least one building of this org; checked per building on every read.
    if (![...this.books.values()].some((b) => b.can(userId, "org:portfolio"))) throw new DomainError("PERMISSION_DENIED", "not an organisation administrator");
  }
  /** Buildings a user can see: those where they hold any role. */
  visible(userId: string): string[] {
    return [...this.books.entries()].filter(([, b]) => b.rolesOf(userId).length > 0).map(([id]) => id);
  }
  /** Portfolio dashboard from each building's own summary permission. */
  dashboard(userId: string) {
    return this.visible(userId).flatMap((id) => {
      const b = this.books.get(id) as Book;
      if (!b.can(userId, "summary:read")) return [];
      const s = b.summary(userId);
      return [{ buildingId: id, name: b.info().name, billedMinor: s.billedMinor, collectedMinor: s.collectedMinor, outstandingMinor: s.outstandingMinor, units: b.activeUnitCodes().length }];
    });
  }
  consolidated(userId: string) {
    const rows = this.dashboard(userId);
    return { buildings: rows.length, units: rows.reduce((a, r) => a + r.units, 0), billedMinor: rows.reduce((a, r) => a + r.billedMinor, 0), collectedMinor: rows.reduce((a, r) => a + r.collectedMinor, 0), outstandingMinor: rows.reduce((a, r) => a + r.outstandingMinor, 0), rows };
  }
  /** Groups buildings of one organisation into a named portfolio. Only organisation administrators. */
  createPortfolio(userId: string, name: string, buildingIds: string[]): PortfolioGroup {
    this.orgAdmin(userId);
    req(buildingIds.length > 0 && buildingIds.every((id) => this.books.has(id)), "NOT_FOUND", "unknown building");
    const g: PortfolioGroup = { id: `PF-${(this.s.portfolios?.length ?? 0) + 1}`, name: text(name, "name", 80), buildingIds: [...new Set(buildingIds)] };
    this.s.portfolios = [...(this.s.portfolios ?? []), g];
    return clone(g);
  }
  /** Side-by-side figures for buildings the user may read. Each figure comes from that building's own permission check. */
  compare(userId: string, portfolioId?: string) {
    const ids = portfolioId ? this.s.portfolios?.find((p) => p.id === portfolioId)?.buildingIds ?? [] : undefined;
    return this.dashboard(userId).filter((r) => !ids || ids.includes(r.buildingId)).map((r) => ({
      ...r,
      collectionBp: r.billedMinor > 0 ? (r.collectedMinor * 10_000 - ((r.collectedMinor * 10_000) % r.billedMinor)) / r.billedMinor : 0,
      outstandingPerUnitMinor: r.units > 0 ? (r.outstandingMinor - (r.outstandingMinor % r.units)) / r.units : 0,
    }));
  }
  /** Advanced search across the buildings the user can read: buildings, nodes (name, address) and units (code, owner label, type). */
  search(userId: string, query: string, filter: { type?: import("./config").UnitType; active?: boolean } = {}) {
    const q = query.trim().toLowerCase();
    const out: { buildingId: string; kind: "building" | "node" | "unit"; id: string; label: string }[] = [];
    for (const id of this.visible(userId)) {
      const b = this.books.get(id) as Book;
      if (q && b.info().name.toLowerCase().includes(q) && !filter.type) out.push({ buildingId: id, kind: "building", id, label: b.info().name });
      const st = new PropertyStructure(b);
      try {
        if (!filter.type) for (const n of st.findNodes(userId, q)) if (q) out.push({ buildingId: id, kind: "node", id: n.id, label: `${n.name}${n.address ? `, ${n.address.street} ${n.address.number}, ${n.address.city}` : ""}` });
        for (const u of st.search(userId, b.todayIso(), { ...(q ? { query: q } : {}), ...(filter.type ? { type: filter.type } : {}), ...(filter.active !== undefined ? { active: filter.active } : {}) })) out.push({ buildingId: id, kind: "unit", id: u.code, label: `${u.code} ${u.ownerLabel} (${u.type})` });
      } catch { /* no read access to this building's structure: skipped */ }
    }
    return out;
  }
  assignStaff(userId: string, staffUserId: string, buildingIds: string[], title: string) {
    this.orgAdmin(userId);
    req(buildingIds.every((id) => this.books.has(id)), "NOT_FOUND", "unknown building");
    for (const id of buildingIds) {
      const b = this.books.get(id) as Book;
      if (!b.rolesOf(staffUserId).includes("manager")) b.grantMembership(userId, { userId: staffUserId, role: "manager", validFrom: b.todayIso() });
    }
    this.s.staff = this.s.staff.filter((x) => x.userId !== staffUserId);
    this.s.staff.push({ userId: staffUserId, buildingIds: [...buildingIds], title: text(title, "title", 80) });
  }
  /** Bulk job: runs per building, records each result; one failure does not stop the others. */
  bulk(userId: string, kind: string, fn: (book: Book, buildingId: string) => string): Job {
    this.orgAdmin(userId);
    const job: Job = { id: `JOB-${this.s.jobs.length + 1}`, kind: text(kind, "kind", 60), at: this.now(), items: [] };
    for (const [id, b] of this.books) {
      if (!b.can(userId, "org:portfolio") && !b.rolesOf(userId).includes("manager")) { job.items.push({ buildingId: id, status: "skipped", detail: "no access" }); continue; }
      try { job.items.push({ buildingId: id, status: "ok", detail: b.transaction(() => fn(b, id)) }); }
      catch (e) { job.items.push({ buildingId: id, status: "failed", detail: e instanceof Error ? e.message : "error" }); }
    }
    this.s.jobs.push(job);
    return clone(job);
  }
  setBranding(userId: string, b: Branding) {
    this.orgAdmin(userId);
    req(HEX.test(b.primary) && HEX.test(b.accent), "INVALID_COLOR", "colors as #RRGGBB");
    req(!b.logoSha256 || /^[0-9a-f]{64}$/.test(b.logoSha256), "INVALID_LOGO", "logo checksum");
    this.s.branding = { ...clone(b), displayName: text(b.displayName, "name", 80), footer: b.footer ? text(b.footer, "footer", 300) : "" };
  }
  /** Token secret is returned once; only its hash is stored. */
  createToken(userId: string, name: string, scopes: ApiToken["scopes"], buildingIds: string[], days: number): { token: string; id: string } {
    this.orgAdmin(userId);
    req(scopes.length > 0 && buildingIds.length > 0 && buildingIds.every((id) => this.books.has(id)), "INVALID_TOKEN", "scopes and known buildings required");
    req(Number.isSafeInteger(days) && days >= 1 && days <= 365, "INVALID_EXPIRY", "1-365 days");
    const secret = `b360_${toHex(this.random(24))}`;
    const t: ApiToken = { id: `TOK-${this.s.tokens.length + 1}`, name: text(name, "name", 60), prefix: secret.slice(0, 9), hash: sha256Hex(secret), scopes: [...scopes], buildingIds: [...buildingIds], expires: new Date(Date.parse(this.now()) + days * 86400000).toISOString(), createdBy: userId };
    this.s.tokens.push(t);
    return { token: secret, id: t.id };
  }
  revokeToken(userId: string, id: string) { this.orgAdmin(userId); const t = this.s.tokens.find((x) => x.id === id); if (t) t.revoked = true; }
  /** API architecture: every call is authorised by token scope and building list, then by data minimisation. */
  apiCall(token: string, scope: ApiToken["scopes"][number], buildingId: string) {
    const t = this.s.tokens.find((x) => x.hash === sha256Hex(token));
    if (!t || t.revoked || this.now() >= t.expires) throw new DomainError("UNAUTHORIZED", "invalid token");
    if (!t.scopes.includes(scope) || !t.buildingIds.includes(buildingId)) throw new DomainError("FORBIDDEN", "token not allowed for this request");
    const b = this.books.get(buildingId);
    if (!b) throw new DomainError("NOT_FOUND", "building not found");
    if (scope === "read:summary") { const s = runAsSystem(b, () => b.summary("system")); return { buildingId, billedMinor: s.billedMinor, collectedMinor: s.collectedMinor, outstandingMinor: s.outstandingMinor }; }
    throw new DomainError("NOT_IMPLEMENTED", "this API scope is defined but not served in RC1");
  }
  /** Full organisation export (snapshots of every building plus checksum). */
  exportAll(userId: string) {
    this.orgAdmin(userId);
    const buildings = [...this.books.entries()].map(([id, b]) => { b.authorize(userId, "export:run"); return { id, state: b.snapshot() }; });
    const payload = JSON.stringify({ org: { orgId: this.s.orgId, name: this.s.name, branding: this.s.branding }, buildings });
    return { payload, sha256: sha256Hex(payload) };
  }
}
