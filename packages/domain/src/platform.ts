/**
 * Enterprise platform (M49-M53): organisations with many buildings, staff assignments, portfolio
 * dashboard, consolidated reports, bulk jobs, branding and white-label, API tokens and export.
 * Every building stays a separate Book (tenant): the portfolio reads each one through that
 * building's own permission checks and refuses books from another organisation.
 */
import { Book, runAsSystem, type RuleInput } from "./book";
import { DomainError } from "./errors";
import { clone, req, text } from "./module";
import { sha256Hex, toHex } from "./crypto";
import { PropertyStructure, type Address } from "./structure";
import { Funds } from "./funds";
import { allocate, sum } from "./money";
import type { IsoDate, Month } from "./dates";
import { assertIsoDate, assertMonth, dateIn } from "./dates";
import type { Labels } from "./types";
import type { Role } from "./permissions";

export interface Branding { displayName: string; primary: string; accent: string; logoSha256?: string; whiteLabel: boolean; footer: string }
export interface ApiToken { id: string; name: string; prefix: string; hash: string; scopes: ("read:summary" | "read:statements" | "write:payments")[]; buildingIds: string[]; expires: string; revoked?: boolean; createdBy: string }
export interface Job { id: string; kind: string; at: string; items: { buildingId: string; status: "ok" | "failed" | "skipped"; detail: string }[] }
export interface PortfolioGroup { id: string; name: string; buildingIds: string[] }
/** Identity of a managed building. The id never changes. Name, address and coordinates are mandatory or recorded with every edit. */
export interface BuildingIdentity { buildingId: string; name: string; address: Address; latMicro?: number; lonMicro?: number; createdAt: string; createdBy: string; edits: { at: string; by: string; fields: string[] }[] }
export type SharedBasis = { kind: "equal" } | { kind: "weight"; weight: string } | { kind: "fixed"; shares: Record<string, number> };
export interface SharedExpense {
  id: string; serviceId: string; month: Month; amountMinor: number; description: string; evidence: string; date: IsoDate; key: string; basis: SharedBasis;
  /** One line per building. The sum equals amountMinor. Each line points at the draft expense posted in that building. */
  allocations: { buildingId: string; amountMinor: number; expenseId: string }[]; recordedBy: string; recordedAt: string;
}
export interface ComplexRecord { id: string; name: string; address: Address; buildingIds: string[]; shared: SharedExpense[]; createdBy: string; createdAt: string; status: "active" | "archived" }
export interface OrgState {
  orgId: string; name: string; staff: { userId: string; buildingIds: string[]; title: string }[]; branding: Branding; tokens: ApiToken[]; jobs: Job[]; portfolios?: PortfolioGroup[];
  buildings?: BuildingIdentity[]; complexes?: ComplexRecord[];
  /** Organisation administrators named when the company was created. They can create the first building. */
  admins?: string[];
  /** A suspended company cannot be changed by its administrators. Set by a platform operator, always with a reason. */
  status?: "active" | "suspended";
}
export interface NewBuilding { buildingId: string; name: string; address: Address; latMicro?: number; lonMicro?: number; units: { code: string; ownerLabel: string; weights: Record<string, number> }[]; managers?: string[]; timezone?: string }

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
    if (this.s.status === "suspended") throw new DomainError("ORG_SUSPENDED", "this company is suspended by the platform operator");
    if (this.s.admins?.includes(userId)) return;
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

  /* ---------------- enterprise: building identity, complexes, shared expenses ---------------- */
  private static address(a: Address | undefined): Address {
    req(!!a, "BUILDING_ADDRESS_REQUIRED", "a building needs a full postal address: street, number, postal code, city and country");
    const x = a as Address;
    const out: Address = { street: text(x.street, "street", 120), number: text(x.number, "number", 20), postalCode: text(x.postalCode, "postal code", 12), city: text(x.city, "city", 80), country: text(x.country, "country", 2), ...(x.region ? { region: text(x.region, "region", 80) } : {}) };
    req(/^[A-Z]{2}$/.test(out.country), "INVALID_COUNTRY", "country is a two-letter code");
    return out;
  }
  private static geo(lat: number | undefined, lon: number | undefined) {
    if (lat === undefined && lon === undefined) return {};
    req(Number.isSafeInteger(lat) && Number.isSafeInteger(lon) && Math.abs(lat as number) <= 90_000_000 && Math.abs(lon as number) <= 180_000_000, "INVALID_COORDINATE", "latitude and longitude are required together, in micro-degrees");
    return { latMicro: lat as number, lonMicro: lon as number };
  }
  /** Organisation administrators only. Creates a new building as its own Book: its own ledger, access list, reserve funds and audit trail. */
  createBuilding(userId: string, input: NewBuilding, clock?: () => string): Book {
    this.orgAdmin(userId);
    req(/^[a-z0-9][a-z0-9-]{1,39}$/.test(input.buildingId), "INVALID_ID", "building id: 2-40 chars, a-z 0-9 and hyphen");
    req(!this.books.has(input.buildingId) && !(this.s.buildings ?? []).some((b) => b.buildingId === input.buildingId), "DUPLICATE_BUILDING", "this building id exists; ids are never reused");
    const name = text(input.name, "name", 120);
    const address = Portfolio.address(input.address);
    const geo = Portfolio.geo(input.latMicro, input.lonMicro);
    const managers = [...new Set(input.managers ?? [])];
    const today = dateIn(this.now(), input.timezone ?? "Europe/Athens");
    const book = Book.create({
      orgId: this.s.orgId, buildingId: input.buildingId, name, ...(input.timezone ? { timezone: input.timezone } : {}), allowEmpty: input.units.length === 0,
      units: input.units.map((u) => ({ code: u.code, ownerLabel: u.ownerLabel, weights: { ...u.weights } })),
      memberships: [{ userId, role: "org_admin", validFrom: today }, ...managers.filter((m) => m !== userId).map((m) => ({ userId: m, role: "manager" as Role, validFrom: today }))],
    }, clock ?? this.now);
    this.books.set(input.buildingId, book);
    this.s.buildings = [...(this.s.buildings ?? []), { buildingId: input.buildingId, name, address, ...geo, createdAt: this.now(), createdBy: userId, edits: [] }];
    return book;
  }
  /** Records identity data for a building that already exists (for example the demo buildings). The id never changes. */
  registerIdentity(userId: string, buildingId: string, v: { address: Address; latMicro?: number; lonMicro?: number }) {
    this.orgAdmin(userId);
    const b = this.books.get(buildingId);
    req(!!b, "NOT_FOUND", "unknown building");
    req(!(this.s.buildings ?? []).some((x) => x.buildingId === buildingId), "IDENTITY_EXISTS", "this building already has an identity record; use updateIdentity");
    this.s.buildings = [...(this.s.buildings ?? []), { buildingId, name: (b as Book).info().name, address: Portfolio.address(v.address), ...Portfolio.geo(v.latMicro, v.lonMicro), createdAt: this.now(), createdBy: userId, edits: [] }];
  }
  /** Name, address and coordinates can be corrected. The id cannot. Every edit is recorded. */
  updateIdentity(userId: string, buildingId: string, patch: { name?: string; address?: Address; latMicro?: number; lonMicro?: number }) {
    this.orgAdmin(userId);
    const i = (this.s.buildings ?? []).find((x) => x.buildingId === buildingId);
    req(!!i, "NOT_FOUND", "this building has no identity record");
    const rec = i as BuildingIdentity;
    const fields: string[] = [];
    const next = { ...rec }; // all fields or none
    if (patch.name !== undefined) { next.name = text(patch.name, "name", 120); fields.push("name"); }
    if (patch.address) { next.address = Portfolio.address(patch.address); fields.push("address"); }
    if (patch.latMicro !== undefined || patch.lonMicro !== undefined) { Object.assign(next, Portfolio.geo(patch.latMicro ?? next.latMicro, patch.lonMicro ?? next.lonMicro)); fields.push("coordinates"); }
    Object.assign(rec, next);
    rec.edits.push({ at: this.now(), by: userId, fields });
  }
  /** Buildings of this organisation that have no complete identity (record, name and full address). */
  identityGaps(userId: string): { buildingId: string; name: string; problem: string }[] {
    this.orgAdmin(userId);
    return [...this.books.entries()].flatMap(([id, b]) => {
      const rec = (this.s.buildings ?? []).find((x) => x.buildingId === id);
      if (!rec) return [{ buildingId: id, name: b.info().name, problem: "NO_IDENTITY_RECORD" }];
      const a = rec.address;
      return a.street && a.number && a.postalCode && a.city && a.country && rec.name ? [] : [{ buildingId: id, name: rec.name, problem: "ADDRESS_INCOMPLETE" }];
    });
  }
  identities(userId: string): BuildingIdentity[] {
    const seen = new Set(this.visible(userId));
    return clone((this.s.buildings ?? []).filter((b) => seen.has(b.buildingId)));
  }
  /** Groups buildings into a complex. A building belongs to one complex only. The complex has its own address. */
  createComplex(userId: string, input: { name: string; address: Address; buildingIds: string[] }): ComplexRecord {
    this.orgAdmin(userId);
    req(input.buildingIds.length >= 1 && input.buildingIds.every((id) => this.books.has(id)), "NOT_FOUND", "unknown building");
    const taken = new Set((this.s.complexes ?? []).filter((c) => c.status === "active").flatMap((c) => c.buildingIds));
    req(input.buildingIds.every((id) => !taken.has(id)), "BUILDING_IN_COMPLEX", "a building belongs to one complex only");
    const c: ComplexRecord = { id: `CX-${(this.s.complexes?.length ?? 0) + 1}`, name: text(input.name, "name", 120), address: Portfolio.address(input.address), buildingIds: [...new Set(input.buildingIds)], shared: [], createdBy: userId, createdAt: this.now(), status: "active" };
    this.s.complexes = [...(this.s.complexes ?? []), c];
    return clone(c);
  }
  complexes(userId: string): ComplexRecord[] {
    const seen = new Set(this.visible(userId));
    return clone((this.s.complexes ?? []).filter((c) => c.buildingIds.some((id) => seen.has(id))));
  }
  private complex(id: string): ComplexRecord {
    const c = (this.s.complexes ?? []).find((x) => x.id === id);
    if (!c) throw new DomainError("NOT_FOUND", "complex not found");
    return c;
  }
  /** Defines the same service in every building of the complex. Each building keeps its own rule version, so each can later change it on its own. */
  defineSharedService(userId: string, complexId: string, input: { id: string; labels: Labels; category: string; payer: "owner" | "tenant"; rule: RuleInput }) {
    // Each building checks service:manage and rule:approve for this user. Separation of duties: an organisation administrator alone cannot do it.
    const c = this.complex(complexId);
    for (const id of c.buildingIds) (this.books.get(id) as Book).defineService(userId, { id: input.id, labels: input.labels, category: input.category, payer: input.payer, payableTo: "supplier", rule: input.rule });
  }
  private basisWeights(c: ComplexRecord, basis: SharedBasis, date: IsoDate): Record<string, number> {
    const out: Record<string, number> = {};
    for (const id of c.buildingIds) {
      const b = this.books.get(id) as Book;
      const units = b.unitsAt(date);
      if (basis.kind === "equal") out[id] = 1;
      else if (basis.kind === "weight") out[id] = sum(units.map((u) => u.weights[basis.weight] ?? 0));
      else { const w = basis.shares[id]; req(Number.isSafeInteger(w) && (w as number) >= 0, "INVALID_SHARES", `a fixed share is required for building ${id}`); out[id] = w as number; }
    }
    if (basis.kind === "fixed") req(Object.keys(basis.shares).every((k) => c.buildingIds.includes(k)), "INVALID_SHARES", "a share names a building outside the complex");
    return out;
  }
  /**
   * A cost of the whole complex (lift contractor for the shared garage, shared garden, shared heating plant).
   * It is recorded once at complex level, split across the buildings by an exact integer rule, and each building receives its
   * part as one draft expense in its own ledger. The complex total is never added on top of the building parts.
   * Repeating the same key returns the same record. The same key with other data is refused.
   */
  recordSharedExpense(userId: string, complexId: string, input: { serviceId: string; month: Month; amountMinor: number; description: string; evidence: string; date: IsoDate; basis: SharedBasis; key: string }): SharedExpense {
    // The user needs expense:draft in every building of the complex (a manager of all of them). Each building checks it.
    const c = this.complex(complexId);
    req(c.status === "active", "COMPLEX_ARCHIVED", "the complex is archived");
    req(/^[A-Za-z0-9:_-]{6,80}$/.test(input.key), "INVALID_KEY", "an idempotency key of 6-80 characters is required");
    assertMonth(input.month); assertIsoDate(input.date, "date");
    req(Number.isSafeInteger(input.amountMinor) && input.amountMinor > 0, "INVALID_AMOUNT", "the amount is a positive whole number of cents");
    const same = JSON.stringify({ ...input, description: input.description.trim() });
    const prior = c.shared.find((x) => x.key === input.key);
    if (prior) {
      const { id: _i, allocations: _a, recordedBy: _b, recordedAt: _c, ...rest } = prior;
      void _i; void _a; void _b; void _c;
      req(JSON.stringify(rest) === same, "IDEMPOTENCY_CONFLICT", "this key was used for different data");
      return clone(prior);
    }
    text(input.description, "description", 300); text(input.evidence, "evidence", 300);
    const weights = this.basisWeights(c, input.basis, `${input.month}-01`);
    const parts = allocate(input.amountMinor, weights, c.buildingIds);
    const sx: SharedExpense = { id: `SX-${c.shared.length + 1}`, ...clone(input), description: input.description.trim(), allocations: [], recordedBy: userId, recordedAt: this.now() };
    const posted: { buildingId: string; expenseId: string }[] = [];
    try {
      for (const id of c.buildingIds) {
        const amt = parts[id] ?? 0;
        if (amt === 0) continue;
        const b = this.books.get(id) as Book;
        const e = b.draftExpense(userId, { serviceId: input.serviceId, month: input.month, amountMinor: amt, description: `${input.description.trim()} (${c.name}: ${sx.id})`, evidence: `${c.id}/${sx.id}: ${input.evidence}`, date: input.date, kind: "exceptional", invoiceRef: `${c.id}/${sx.id}` });
        posted.push({ buildingId: id, expenseId: e.id });
        sx.allocations.push({ buildingId: id, amountMinor: amt, expenseId: e.id });
      }
    } catch (e) {
      for (const p of posted) { try { (this.books.get(p.buildingId) as Book).deleteDraftExpense(userId, p.expenseId); } catch { /* a draft that cannot be removed stays visible to the reconciliation */ } }
      throw e;
    }
    c.shared.push(sx);
    return clone(sx);
  }
  /** Checks that every shared expense is fully allocated, that each building draft or posting exists once with the same amount, and that no building expense is linked twice. */
  reconcileComplex(userId: string, complexId: string): { ok: boolean; problems: string[]; sharedTotalMinor: number; allocatedMinor: number } {
    const c = this.complex(complexId);
    const problems: string[] = [];
    const seen = new Set<string>();
    for (const sx of c.shared) {
      const total = sum(sx.allocations.map((a) => a.amountMinor));
      if (total !== sx.amountMinor) problems.push(`${sx.id}: parts add up to ${total}, not ${sx.amountMinor}`);
      for (const a of sx.allocations) {
        const k = `${a.buildingId}/${a.expenseId}`;
        if (seen.has(k)) problems.push(`${sx.id}: expense ${k} is linked twice`);
        seen.add(k);
        const e = (this.books.get(a.buildingId) as Book).expenses(userId, sx.month).find((x) => x.id === a.expenseId);
        if (!e) problems.push(`${sx.id}: expense ${k} is missing`);
        else if (e.amountMinor !== a.amountMinor) problems.push(`${sx.id}: expense ${k} has ${e.amountMinor}, expected ${a.amountMinor}`);
      }
    }
    return { ok: problems.length === 0, problems, sharedTotalMinor: sum(c.shared.map((x) => x.amountMinor)), allocatedMinor: sum(c.shared.flatMap((x) => x.allocations.map((a) => a.amountMinor))) };
  }
  /** Reserve funds of each building, side by side. Balances are never netted across buildings. */
  fundsByBuilding(userId: string) {
    return this.visible(userId).flatMap((id) => {
      const b = this.books.get(id) as Book;
      if (!b.can(userId, "fund:read")) return [];
      return [{ buildingId: id, name: b.info().name, funds: new Funds(b).list(userId).map((f) => ({ id: f.id, name: f.labels.en, targetMinor: f.targetMinor, balanceMinor: f.balanceMinor, status: f.status })) }];
    });
  }
  /**
   * Complex report. Each building keeps its own figures. "Shared" is counted once, from the complex register.
   * expensesMinor = costs booked in the buildings (direct and shared parts together). It equals directMinor + sharedMinor.
   */
  complexReport(userId: string, complexId: string, month: Month) {
    const c = this.complex(complexId);
    const sharedIds = new Set(c.shared.flatMap((x) => x.allocations.map((a) => `${a.buildingId}/${a.expenseId}`)));
    const rows = c.buildingIds.flatMap((id) => {
      const b = this.books.get(id) as Book;
      if (!b.can(userId, "summary:read")) return [];
      const ex = b.can(userId, "expense:draft") || b.can(userId, "ledger:read") ? b.expenses(userId, month) : [];
      const shared = ex.filter((e) => sharedIds.has(`${id}/${e.id}`));
      const sm = b.summary(userId);
      return [{ buildingId: id, name: b.info().name, directMinor: sum(ex.filter((e) => !sharedIds.has(`${id}/${e.id}`)).map((e) => e.amountMinor)), sharedPartMinor: sum(shared.map((e) => e.amountMinor)), billedMinor: sm.billedMinor, collectedMinor: sm.collectedMinor, outstandingMinor: sm.outstandingMinor }];
    });
    const sharedMinor = sum(c.shared.filter((x) => x.month === month).map((x) => x.amountMinor));
    const direct = sum(rows.map((r) => r.directMinor));
    return { complexId, month, rows, directMinor: direct, sharedMinor, expensesMinor: direct + sharedMinor, billedMinor: sum(rows.map((r) => r.billedMinor)), collectedMinor: sum(rows.map((r) => r.collectedMinor)), outstandingMinor: sum(rows.map((r) => r.outstandingMinor)) };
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
