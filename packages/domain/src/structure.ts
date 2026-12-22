/**
 * Property structure (hierarchy, units over time, approvals).
 *
 * Hierarchy inside one managed property (one Book = one ledger, one access list, one audit trail):
 *   complex > building > entrance/wing > floor > unit.
 * A management company owns many Books and sees them through `Portfolio` (platform.ts).
 *
 * Rules that keep history safe:
 * - Nodes and units are never deleted and codes are never reused. Ids never change.
 * - Every financially significant change has an effective date on the first day of a month, after the last
 *   published or closed month. Published charges, receipts, balances and votes are never recalculated.
 * - Merge and split keep every weight total exactly (integers). A change in totals is a separate, approved weight change.
 * - After go-live a significant change needs a second person with `structure:approve`.
 * - The Book reads units by date (`Book.unitsAt`), so each future preview uses the units and weights of that month.
 */
import { runAsSystem, type Book } from "./book";
import { assertIsoDate, monthOf, type IsoDate } from "./dates";
import { UNIT_TYPES, type UnitType } from "./config";
import { DomainError } from "./errors";
import { Module, clone, req, text } from "./module";
import type { Unit } from "./types";
import { Occupancy, type UnitOnboarding } from "./occupancy";
export type { UnitOnboarding } from "./occupancy";

export const NODE_KINDS = ["complex", "building", "entrance", "floor"] as const;
export type NodeKind = (typeof NODE_KINDS)[number];
export interface Address { street: string; number: string; postalCode: string; city: string; region?: string; country: string }
export interface Equipment { id: string; kind: string; name: string; serial?: string; contractRef?: string; meterId?: string }
export interface Photo { sha256: string; caption: string; mime: "image/jpeg" | "image/png" | "image/webp" }
export interface StructNode {
  id: string; kind: NodeKind; parentId?: string; name: string; createdAt: string; createdBy: string;
  /** Floors only: level number (0 = ground, negative = basement). */
  level?: number;
  address?: Address;
  /** Micro-degrees (degrees x 1,000,000) as integers. */
  latMicro?: number; lonMicro?: number;
  photos: Photo[]; equipment: Equipment[]; documentIds: string[];
  /** Managers assigned to this building. Empty = every manager of the property. */
  managerUserIds: string[];
  fundIds: string[]; accountKeys: string[];
  status: "active" | "archived"; archivedFrom?: IsoDate;
}
export interface UnitMeta {
  code: string; type: UnitType; features: string[];
  placements: { nodeId: string; from: IsoDate }[];
  /** Active periods. `to` is exclusive. A unit may be archived and activated again. */
  periods: { from: IsoDate; to?: IsoDate }[];
  weightVersions: { from: IsoDate; weights: Record<string, number> }[];
  successors: string[]; predecessors: string[];
}
export type Scope =
  | { kind: "all" } | { kind: "node"; id: string } | { kind: "group"; id: string } | { kind: "unit"; unit: string };
export interface Group { id: string; name: string; units: string[] }
export interface Binding { id: string; serviceId: string; scope: Scope; from: IsoDate }

export interface NewUnit { code: string; type: UnitType; nodeId: string; ownerLabel: string; weights: Record<string, number>; features?: string[]; /** Owners and tenant, recorded in the same step so the new unit never starts without them. */ onboarding?: UnitOnboarding }
export type ChangeInput =
  | { kind: "addUnits"; from: IsoDate; units: NewUnit[] }
  | { kind: "setWeights"; from: IsoDate; unit: string; weights: Record<string, number> }
  | { kind: "archiveUnit"; from: IsoDate; unit: string; reason: string }
  | { kind: "activateUnit"; from: IsoDate; unit: string }
  | { kind: "relocate"; from: IsoDate; unit: string; nodeId: string }
  | { kind: "merge"; from: IsoDate; sources: string[]; into: Omit<NewUnit, "weights"> & { weights?: Record<string, number> } }
  | { kind: "split"; from: IsoDate; source: string; into: NewUnit[] }
  | { kind: "participation"; from: IsoDate; serviceId: string; unit: string; participates: boolean }
  | { kind: "bindScope"; from: IsoDate; serviceId: string; scope: Scope };
export type ChangeKind = ChangeInput["kind"];
export interface Impact {
  activeBefore: number; activeAfter: number;
  weightTotalsBefore: Record<string, number>; weightTotalsAfter: Record<string, number>;
  /** Share of the first weight key, in basis points, for units whose share changes. */
  shareChanges: { unit: string; beforeBp: number; afterBp: number }[];
  notes: string[];
}
export interface Change {
  id: string; kind: ChangeKind; input: ChangeInput; reason: string; significant: boolean;
  status: "pending" | "applied" | "rejected" | "withdrawn";
  /** "direct": applied by the proposer before the first period was published. "approved": a second person approved. */
  mode?: "direct" | "approved";
  proposedBy: string; proposedAt: string; decidedBy?: string; decidedAt?: string; decisionNote?: string;
  impact: Impact;
}
interface State { nodes: StructNode[]; units: Record<string, UnitMeta>; changes: Change[]; groups: Group[]; bindings: Binding[] }
export interface Filter { query?: string; type?: UnitType; nodeId?: string; active?: boolean; feature?: string }
export interface UnitRow { code: string; type: UnitType; ownerLabel: string; path: string[]; nodeId?: string; active: boolean; weights: Record<string, number>; features: string[] }

const EPOCH: IsoDate = "1970-01-01";
const dayBefore = (d: IsoDate): IsoDate => new Date(Date.parse(`${d}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
const activeOn = (m: UnitMeta, d: IsoDate) => m.periods.some((p) => p.from <= d && (p.to === undefined || d < p.to));
const weightsOn = (m: UnitMeta, d: IsoDate): Record<string, number> | undefined => [...m.weightVersions].sort((a, b) => (a.from < b.from ? -1 : 1)).filter((v) => v.from <= d).pop()?.weights;
const SIGNIFICANT: ReadonlySet<ChangeKind> = new Set(["addUnits", "setWeights", "archiveUnit", "activateUnit", "merge", "split", "participation", "bindScope"]);
class Simulated extends Error { constructor(readonly impact: Impact) { super("simulated"); } }

/** "37.975" -> 37975000. Strict decimal text only; no floating point. */
export function parseCoordinate(s: string, max: 90 | 180): number {
  const m = /^(-?)(\d{1,3})(?:\.(\d{1,6}))?$/.exec(s.trim());
  if (!m) throw new DomainError("INVALID_COORDINATE", "coordinate must be a decimal number such as 37.975");
  const micro = Number(m[2]) * 1_000_000 + Number((m[3] ?? "").padEnd(6, "0"));
  if (micro > max * 1_000_000) throw new DomainError("INVALID_COORDINATE", `coordinate must be within ${max} degrees`);
  return m[1] ? -micro : micro;
}

export class PropertyStructure extends Module<State> {
  private hooks: ((c: Change, userId: string) => void)[] = [];
  private capacity: ((activeUnits: number) => void) | null = null;
  constructor(book: Book) {
    super(book, "structure", () => ({ nodes: [], units: {}, changes: [], groups: [], bindings: [] }));
    try {
      book.setUnitProvider({
        activeAt: (d) => this.activeAt(d),
        weightsOf: (code, d) => { const m = this.st.units[code]; return m ? weightsOn(m, d) ?? weightsOn(m, EPOCH) ?? this.baseline(code) : undefined; },
      });
    } catch (e) { if (!(e instanceof DomainError) || e.code !== "ALREADY_SET") throw e; }
  }
  /** Called after a change is applied (not for a simulation). Use it to keep other modules in step. */
  onApplied(fn: (c: Change, userId: string) => void) { this.hooks.push(fn); }
  /** Plan capacity check, for example `(n) => subscription.checkUnits(n, 1)`. It must throw to refuse. */
  setCapacityGuard(fn: (activeUnits: number) => void) { this.capacity = fn; }

  /* ---------------- dated view of units (used by the Book) ---------------- */
  private baseline(code: string): Record<string, number> | undefined { return this.book.unitRegistry().find((u) => u.code === code)?.weights as Record<string, number> | undefined; }
  private metaOf(u: Unit): UnitMeta | undefined { return this.st.units[u.code]; }
  private activeAt(d: IsoDate): Unit[] {
    return this.book.unitRegistry().flatMap((u) => {
      const m = this.metaOf(u);
      if (!m) return [u]; // legacy unit created with the book: active from the start with its baseline weights
      if (!activeOn(m, d)) return [];
      return [{ ...u, weights: weightsOn(m, d) ?? u.weights }];
    });
  }
  private ensureMeta(code: string): UnitMeta {
    const have = this.st.units[code];
    if (have) return have;
    const u = this.book.unitRegistry().find((x) => x.code === code);
    if (!u) throw new DomainError("NOT_FOUND", "unknown unit");
    const m: UnitMeta = { code, type: "apartment", features: [], placements: [], periods: [{ from: EPOCH }], weightVersions: [{ from: EPOCH, weights: { ...u.weights } }], successors: [], predecessors: [] };
    this.st.units[code] = m;
    return m;
  }
  private nodeOf(id: string): StructNode {
    const n = this.st.nodes.find((x) => x.id === id);
    if (!n) throw new DomainError("NOT_FOUND", "unknown structure node");
    return n;
  }
  private ancestors(id: string): StructNode[] {
    const out: StructNode[] = [];
    for (let n: StructNode | undefined = this.st.nodes.find((x) => x.id === id); n; n = n.parentId ? this.st.nodes.find((x) => x.id === n?.parentId) : undefined) out.unshift(n);
    return out;
  }
  private placementOn(m: UnitMeta, d: IsoDate): string | undefined { return [...m.placements].sort((a, b) => (a.from < b.from ? -1 : 1)).filter((p) => p.from <= d).pop()?.nodeId ?? m.placements[0]?.nodeId; }

  /* ---------------- reading ---------------- */
  private read(userId: string) {
    if (this.book.can(userId, "structure:manage") || this.book.can(userId, "ledger:read") || this.book.can(userId, "summary:read")) return;
    this.need(userId, "structure:manage");
  }
  view(userId: string) { this.read(userId); return clone(this.st); }
  changes(userId: string) { this.read(userId); return clone(this.st.changes); }
  pending(userId: string) { this.read(userId); return clone(this.st.changes.filter((c) => c.status === "pending")); }
  unitMeta(userId: string, code: string): UnitMeta { this.read(userId); return clone(this.ensureMetaReadOnly(code)); }
  private ensureMetaReadOnly(code: string): UnitMeta {
    return this.st.units[code] ?? { code, type: "apartment", features: [], placements: [], periods: [{ from: EPOCH }], weightVersions: [{ from: EPOCH, weights: this.baseline(code) ?? {} }], successors: [], predecessors: [] };
  }
  /** Units a scope covers on a date. A unit takes part only while it is active. */
  scopeUnits(scope: Scope, date: IsoDate): string[] {
    const active = this.book.unitsAt(date).map((u) => u.code);
    if (scope.kind === "all") return active;
    if (scope.kind === "unit") return active.filter((c) => c === scope.unit);
    if (scope.kind === "group") { const g = this.st.groups.find((x) => x.id === scope.id); if (!g) throw new DomainError("NOT_FOUND", "group not found"); return active.filter((c) => g.units.includes(c)); }
    this.nodeOf(scope.id);
    return active.filter((c) => { const m = this.st.units[c]; const at = m ? this.placementOn(m, date) : undefined; return !!at && this.ancestors(at).some((n) => n.id === scope.id); });
  }
  /** Search and filter units on a date. Needs read access to the property. */
  search(userId: string, date: IsoDate, f: Filter = {}): UnitRow[] {
    this.read(userId);
    const q = f.query?.trim().toLowerCase();
    const reg = this.book.unitRegistry();
    const rows: UnitRow[] = reg.map((u) => {
      const m = this.ensureMetaReadOnly(u.code);
      const at = this.placementOn(m, date);
      const path = at ? this.ancestors(at).map((n) => n.name) : [];
      return { code: u.code, type: m.type, ownerLabel: u.ownerLabel, path, ...(at ? { nodeId: at } : {}), active: activeOn(m, date), weights: { ...(weightsOn(m, date) ?? u.weights) }, features: [...m.features] };
    });
    return rows.filter((r) =>
      (f.active === undefined || r.active === f.active) && (!f.type || r.type === f.type) && (!f.feature || r.features.includes(f.feature)) &&
      (!f.nodeId || (!!r.nodeId && this.ancestors(r.nodeId).some((n) => n.id === f.nodeId))) &&
      (!q || r.code.toLowerCase().includes(q) || r.ownerLabel.toLowerCase().includes(q) || r.path.some((p) => p.toLowerCase().includes(q)))).sort((a, b) => (a.code < b.code ? -1 : 1));
  }
  /** Counts per node: units by type, weight totals. Used by dashboards and the wizard review. */
  summaryByNode(userId: string, date: IsoDate) {
    this.read(userId);
    return this.st.nodes.map((n) => {
      const codes = this.scopeUnits({ kind: "node", id: n.id }, date);
      const byType: Record<string, number> = {};
      const totals: Record<string, number> = {};
      for (const u of this.book.unitsAt(date).filter((x) => codes.includes(x.code))) {
        const t = this.ensureMetaReadOnly(u.code).type;
        byType[t] = (byType[t] ?? 0) + 1;
        for (const [k, v] of Object.entries(u.weights)) totals[k] = (totals[k] ?? 0) + v;
      }
      return { id: n.id, kind: n.kind, name: n.name, parentId: n.parentId, units: codes.length, byType, weightTotals: totals };
    });
  }

  /* ---------------- nodes: complexes, buildings, entrances, floors ---------------- */
  private buildingOf(nodeId: string): StructNode | undefined { return this.ancestors(nodeId).find((n) => n.kind === "building"); }
  /** A manager listed on a building's assignment may change only that building. Organisation administrators are not limited. */
  private scopeCheck(userId: string, nodeId: string | undefined) {
    if (!nodeId) return;
    const b = this.buildingOf(nodeId);
    if (!b || b.managerUserIds.length === 0 || b.managerUserIds.includes(userId)) return;
    if (this.book.rolesOf(userId).includes("org_admin")) return;
    this.book.audit(userId, "structure.scope.denied", b.id);
    throw new DomainError("PERMISSION_DENIED", "this building is assigned to other managers");
  }
  /** Full postal address: every field but the region is required, the country is a two-letter code. */
  private cleanAddress(a: Address | undefined): Address {
    req(!!a, "BUILDING_ADDRESS_REQUIRED", "an active building needs a full postal address: street, number, postal code, city and country");
    const x = a as Address;
    const out: Address = { street: text(x.street, "street", 120), number: text(x.number, "number", 20), postalCode: text(x.postalCode, "postal code", 12), city: text(x.city, "city", 80), country: text(x.country, "country", 2), ...(x.region ? { region: text(x.region, "region", 80) } : {}) };
    req(/^[A-Z]{2}$/.test(out.country), "INVALID_COUNTRY", "country is a two-letter code");
    return out;
  }
  /** Active buildings that lack identification. Name and id always exist. The postal address is mandatory. Coordinates are reported, not required. */
  identityGaps(userId: string): { id: string; name: string; missing: string[]; advice: string[] }[] {
    this.read(userId);
    return this.st.nodes.filter((n) => n.kind === "building" && n.status === "active").map((n) => {
      const a = n.address;
      const missing = [!a?.street && "street", !a?.number && "number", !a?.postalCode && "postalCode", !a?.city && "city", !a?.country && "country"].filter(Boolean) as string[];
      const advice = n.latMicro === undefined ? ["coordinates"] : [];
      return { id: n.id, name: n.name, missing, advice };
    }).filter((g) => g.missing.length > 0 || g.advice.length > 0);
  }
  addNode(userId: string, input: { kind: NodeKind; parentId?: string; name: string; level?: number; address?: Address; latMicro?: number; lonMicro?: number }): StructNode {
    this.need(userId, "structure:manage");
    if (input.kind === "building") this.cleanAddress(input.address);
    req(NODE_KINDS.includes(input.kind), "INVALID_KIND", "unknown node kind");
    const parent = input.parentId ? this.nodeOf(input.parentId) : undefined;
    if (parent) this.scopeCheck(userId, parent.id);
    const okParent: Record<NodeKind, NodeKind[]> = { complex: [], building: ["complex"], entrance: ["building"], floor: ["entrance", "building"] };
    req(parent ? okParent[input.kind].includes(parent.kind) : input.kind === "complex" || input.kind === "building", "INVALID_PARENT", `a ${input.kind} cannot sit under ${parent?.kind ?? "the top level"}`);
    req(parent?.status !== "archived", "NODE_ARCHIVED", "the parent is archived");
    const name = text(input.name, "name", 120);
    req(!this.st.nodes.some((n) => n.parentId === input.parentId && n.kind === input.kind && n.name.toLowerCase() === name.toLowerCase()), "DUPLICATE_NAME", "a sibling with this name exists");
    req(input.kind !== "floor" || Number.isSafeInteger(input.level), "LEVEL_REQUIRED", "a floor needs a level number");
    const n: StructNode = { id: this.id("N"), kind: input.kind, ...(input.parentId ? { parentId: input.parentId } : {}), name, createdAt: this.now(), createdBy: userId, ...(input.level !== undefined ? { level: input.level } : {}), photos: [], equipment: [], documentIds: [], managerUserIds: [], fundIds: [], accountKeys: [], status: "active" };
    this.st.nodes.push(n);
    this.done(userId, "structure.node.add", n.id, { kind: n.kind });
    if (input.address || input.latMicro !== undefined) this.updateNode(userId, n.id, { ...(input.address ? { address: input.address } : {}), ...(input.latMicro !== undefined ? { latMicro: input.latMicro } : {}), ...(input.lonMicro !== undefined ? { lonMicro: input.lonMicro } : {}) });
    return clone(this.nodeOf(n.id));
  }
  /** Edits the descriptive data of a node. The id, kind and parent never change. Every edit is audited. */
  updateNode(userId: string, id: string, patch: Partial<Pick<StructNode, "name" | "level" | "address" | "latMicro" | "lonMicro" | "photos" | "equipment" | "documentIds" | "managerUserIds" | "fundIds" | "accountKeys">>) {
    this.need(userId, "structure:manage", id);
    const n = this.nodeOf(id);
    this.scopeCheck(userId, id);
    // All fields or none: a wrong field undoes the ones before it.
    this.book.transaction(() => {
    if (patch.name !== undefined) n.name = text(patch.name, "name", 120);
    if (patch.level !== undefined) { req(n.kind === "floor" && Number.isSafeInteger(patch.level), "INVALID_LEVEL", "only floors have a level"); n.level = patch.level; }
    if (patch.address) {
      req(n.kind === "building" || n.kind === "complex", "ADDRESS_ON_BUILDING", "the postal address belongs to a building or complex");
      n.address = this.cleanAddress(patch.address);
    }
    if (patch.latMicro !== undefined || patch.lonMicro !== undefined) {
      const lat = patch.latMicro ?? n.latMicro, lon = patch.lonMicro ?? n.lonMicro;
      req(Number.isSafeInteger(lat) && Number.isSafeInteger(lon) && Math.abs(lat as number) <= 90_000_000 && Math.abs(lon as number) <= 180_000_000, "INVALID_COORDINATE", "latitude and longitude are required together, in micro-degrees");
      n.latMicro = lat as number; n.lonMicro = lon as number;
    }
    if (patch.photos) { req(patch.photos.length <= 20 && patch.photos.every((p) => /^[0-9a-f]{64}$/.test(p.sha256) && ["image/jpeg", "image/png", "image/webp"].includes(p.mime)), "INVALID_PHOTO", "photo needs a SHA-256 and a jpeg, png or webp type"); n.photos = patch.photos.map((p) => ({ ...p, caption: text(p.caption, "caption", 200) })); }
    if (patch.equipment) { n.equipment = patch.equipment.map((e, i) => ({ ...e, id: e.id || `EQ-${i + 1}`, kind: text(e.kind, "equipment kind", 60), name: text(e.name, "equipment name", 120) })); req(new Set(n.equipment.map((e) => e.id)).size === n.equipment.length, "DUPLICATE_EQUIPMENT", "equipment ids must be unique"); }
    if (patch.documentIds) n.documentIds = [...new Set(patch.documentIds)];
    if (patch.fundIds) n.fundIds = [...new Set(patch.fundIds)];
    if (patch.accountKeys) { req(patch.accountKeys.every((k) => /^[a-z0-9:_-]{1,60}$/.test(k)), "INVALID_ACCOUNT", "ledger account keys only; bank numbers are never stored here"); n.accountKeys = [...new Set(patch.accountKeys)]; }
    if (patch.managerUserIds) { req(n.kind === "building", "MANAGERS_ON_BUILDING", "managers are assigned to a building"); n.managerUserIds = [...new Set(patch.managerUserIds)]; }
    this.done(userId, "structure.node.update", id, { fields: Object.keys(patch).length });
    });
  }
  archiveNode(userId: string, id: string, from: IsoDate, reason: string) {
    this.need(userId, "structure:manage", id);
    assertIsoDate(from, "date");
    const n = this.nodeOf(id);
    this.scopeCheck(userId, id);
    req(n.status === "active", "NODE_ARCHIVED", "already archived");
    const busy = this.scopeUnits({ kind: "node", id }, from);
    req(busy.length === 0, "NODE_NOT_EMPTY", `${busy.length} active unit(s) are still placed here; relocate or archive them first`);
    req(!this.st.nodes.some((c) => c.parentId === id && c.status === "active"), "NODE_NOT_EMPTY", "archive the child nodes first");
    const why = text(reason, "reason", 300);
    n.status = "archived"; n.archivedFrom = from;
    this.done(userId, "structure.node.archive", id, { reason: why });
  }
  defineGroup(userId: string, name: string, units: string[]): Group {
    this.need(userId, "structure:manage");
    const known = this.book.unitCodes();
    req(units.length > 0 && units.every((u) => known.includes(u)), "INVALID_GROUP", "a group needs known units");
    const g: Group = { id: this.id("PG"), name: text(name, "group name", 80), units: [...new Set(units)] };
    this.st.groups.push(g);
    this.done(userId, "structure.group", g.id);
    return clone(g);
  }

  /** Sets the type and features of a unit (for units created with the book, or to correct a type). Not financial. */
  classifyUnit(userId: string, unit: string, type: UnitType, features: string[] = []) {
    this.need(userId, "structure:manage", unit);
    req(UNIT_TYPES.includes(type), "INVALID_TYPE", "unknown unit type");
    const m = this.ensureMeta(unit);
    this.scopeCheck(userId, this.placementOn(m, this.today()));
    m.type = type; m.features = [...new Set(features.map((x) => text(x, "feature", 40)))];
    this.done(userId, "structure.unit.classify", unit, { type });
  }
  /** Finds nodes by name, street, city or postal code. */
  findNodes(userId: string, query: string): StructNode[] {
    this.read(userId);
    const q = query.trim().toLowerCase();
    return clone(this.st.nodes.filter((n) => !q || n.name.toLowerCase().includes(q) || [n.address?.street, n.address?.city, n.address?.postalCode].some((x) => x?.toLowerCase().includes(q))));
  }
  /* ---------------- changes ---------------- */
  private needEffective(from: IsoDate) {
    assertIsoDate(from, "effective date");
    req(from.endsWith("-01"), "EFFECTIVE_DATE", "a financial change starts on the first day of a month");
    const lk = this.book.lockedThrough();
    req(!lk || monthOf(from) > lk, "RETROACTIVE", "the change would start in a published or closed month; history is never rewritten");
  }
  private newUnit(userId: string, u: NewUnit, from: IsoDate, keys: string[]): void {
    req(UNIT_TYPES.includes(u.type), "INVALID_TYPE", "unknown unit type");
    const node = this.nodeOf(u.nodeId);
    req(node.kind !== "complex" && node.status === "active", "INVALID_PLACEMENT", "place a unit in a building, entrance or floor that is active");
    this.scopeCheck(userId, u.nodeId);
    this.needIdentified(u.nodeId);
    req(keys.every((k) => Number.isSafeInteger(u.weights[k]) && (u.weights[k] as number) >= 0), "MISSING_WEIGHT", `unit ${u.code} needs these integer weights: ${keys.join(", ")}`);
    req(Object.keys(u.weights).every((k) => keys.includes(k)) || keys.length === 0, "UNKNOWN_WEIGHT", `unit ${u.code} has a weight no other unit has`);
    this.book.registerUnit(userId, { code: u.code, ownerLabel: text(u.ownerLabel, "owner label", 120), weights: { ...u.weights } });
    this.st.units[u.code] = { code: u.code, type: u.type, features: [...new Set(u.features ?? [])], placements: [{ nodeId: u.nodeId, from }], periods: [{ from }], weightVersions: [{ from, weights: { ...u.weights } }], successors: [], predecessors: [] };
  }
  private occ?: Occupancy;
  private occupancy(): Occupancy { return (this.occ ??= new Occupancy(this.book)); }
  private onboard(userId: string, u: { code: string; onboarding?: UnitOnboarding }, from: IsoDate) {
    if (u.onboarding) runAsSystem(this.book, () => this.occupancy().onboardUnit(userId, u.code, from, u.onboarding as UnitOnboarding));
  }
  /** Owners of units that leave billing are ended by a merge or split. The new unit must then say who owns it. */
  private needOnboarding(sources: string[], into: { code: string; onboarding?: UnitOnboarding }[], prev: IsoDate) {
    const owned = sources.filter((s) => runAsSystem(this.book, () => this.occupancy().hasOwners(s, prev)));
    if (owned.length === 0) return;
    const missing = into.filter((u) => !u.onboarding).map((u) => u.code);
    req(missing.length === 0, "ONBOARDING_REQUIRED", `unit(s) ${owned.join(", ")} have recorded owners; say who owns ${missing.join(", ")} from the change date`);
  }
  /** Active units without a complete (100%) ownership record on a date. */
  onboardingGaps(userId: string, date: IsoDate): string[] {
    this.read(userId);
    return this.book.unitsAt(date).map((u) => u.code).filter((c) => { const own = runAsSystem(this.book, () => this.occupancy().coverageGaps("system", date)); return own.includes(c); });
  }
  /** A unit can be placed only in a building whose identification is complete. */
  private needIdentified(nodeId: string) {
    const b = this.buildingOf(nodeId);
    req(!b || (!!b.address?.street && !!b.address.number && !!b.address.postalCode && !!b.address.city && !!b.address.country), "BUILDING_INCOMPLETE", `building ${b?.name ?? ""} has no full postal address`);
  }
  private weightKeys(): string[] {
    const reg = this.book.unitRegistry();
    return [...new Set(reg.flatMap((u) => Object.keys(u.weights)))].sort();
  }
  private sumAt(codes: string[], d: IsoDate): Record<string, number> {
    const out: Record<string, number> = {};
    const w = this.book.unitWeights(d);
    for (const c of codes) for (const [k, v] of Object.entries(w[c] ?? {})) out[k] = (out[k] ?? 0) + v;
    return out;
  }
  private execute(userId: string, c: ChangeInput, id: string): void {
    const from = c.from;
    if (c.kind !== "relocate") this.needEffective(from); else assertIsoDate(from, "effective date");
    if (c.kind === "addUnits") {
      req(c.units.length > 0 && c.units.length <= 2000, "INVALID_UNITS", "1 to 2000 units per change");
      const keys = this.book.unitRegistry().length ? this.weightKeys() : Object.keys(c.units[0]?.weights ?? {});
      for (const u of c.units) { this.newUnit(userId, u, from, keys.length ? keys : Object.keys(u.weights)); this.onboard(userId, u, from); }
    } else if (c.kind === "setWeights") {
      const m = this.ensureMeta(c.unit);
      req(activeOn(m, from) || m.periods.some((p) => p.from >= from), "UNIT_INACTIVE", "the unit is not active on this date");
      const keys = this.weightKeys();
      req(keys.every((k) => Number.isSafeInteger(c.weights[k]) && (c.weights[k] as number) >= 0) && Object.keys(c.weights).every((k) => keys.includes(k)), "MISSING_WEIGHT", `weights must be integers for: ${keys.join(", ")}`);
      const last = [...m.weightVersions].sort((a, b) => (a.from < b.from ? -1 : 1)).pop();
      req(!last || from >= last.from, "WEIGHT_ORDER", "a new weight version must not start before the current one");
      if (last && last.from === from) { req(this.book.publishedPeriodCount() === 0, "WEIGHT_ORDER", "a weight version that already started cannot be replaced"); last.weights = { ...c.weights }; } else m.weightVersions.push({ from, weights: { ...c.weights } });
    } else if (c.kind === "archiveUnit") {
      const m = this.ensureMeta(c.unit);
      const p = m.periods.find((x) => x.to === undefined);
      req(p && p.from < from, "UNIT_INACTIVE", "the unit is not active before this date");
      (p as { to?: IsoDate }).to = from;
      text(c.reason, "reason", 300);
    } else if (c.kind === "activateUnit") {
      const m = this.ensureMeta(c.unit);
      const last = [...m.periods].sort((a, b) => (a.from < b.from ? -1 : 1)).pop();
      req(last?.to !== undefined && last.to <= from, "UNIT_ACTIVE", "the unit is already active, or its archive date is later");
      m.periods.push({ from });
    } else if (c.kind === "relocate") {
      const m = this.ensureMeta(c.unit);
      const node = this.nodeOf(c.nodeId);
      req(node.kind !== "complex" && node.status === "active", "INVALID_PLACEMENT", "place a unit in a building, entrance or floor that is active");
      const cur = this.placementOn(m, from);
      this.scopeCheck(userId, cur); this.scopeCheck(userId, c.nodeId);
      this.needIdentified(c.nodeId);
      const last = [...m.placements].sort((a, b) => (a.from < b.from ? -1 : 1)).pop();
      req(!last || from >= last.from, "PLACEMENT_ORDER", "a move must not start before the current placement");
      if (last && last.from === from) last.nodeId = c.nodeId; else m.placements.push({ nodeId: c.nodeId, from });
    } else if (c.kind === "merge") {
      req(new Set(c.sources).size === c.sources.length && c.sources.length >= 2, "INVALID_MERGE", "merge needs two or more different units");
      const prev = dayBefore(from);
      const sum = this.sumAt(c.sources, prev);
      for (const s of c.sources) { const m = this.ensureMeta(s); req(activeOn(m, prev), "UNIT_INACTIVE", `unit ${s} is not active before the merge date`); this.scopeCheck(userId, this.placementOn(m, prev)); }
      if (c.into.weights) req(Object.keys(sum).every((k) => c.into.weights?.[k] === sum[k]) && Object.keys(c.into.weights).length === Object.keys(sum).length, "WEIGHT_NOT_CONSERVED", "a merge keeps the weight totals exactly; change weights as a separate approved change");
      this.needOnboarding(c.sources, [c.into], prev);
      for (const s of c.sources) { const p = this.ensureMeta(s).periods.find((x) => x.to === undefined); (p as { to?: IsoDate }).to = from; }
      this.newUnit(userId, { ...c.into, weights: sum }, from, Object.keys(sum));
      for (const s of c.sources) this.occupancy().closeUnit(userId, s, from);
      this.onboard(userId, c.into, from);
      const created = this.st.units[c.into.code] as UnitMeta;
      created.predecessors = [...c.sources];
      for (const s of c.sources) this.ensureMeta(s).successors.push(c.into.code);
    } else if (c.kind === "split") {
      req(c.into.length >= 2, "INVALID_SPLIT", "a split makes two or more units");
      const prev = dayBefore(from);
      const m = this.ensureMeta(c.source);
      req(activeOn(m, prev), "UNIT_INACTIVE", "the unit is not active before the split date");
      this.scopeCheck(userId, this.placementOn(m, prev));
      const whole = this.sumAt([c.source], prev);
      const parts = this.sumAt([], prev);
      for (const k of Object.keys(whole)) parts[k] = c.into.reduce((a, u) => a + (u.weights[k] ?? 0), 0);
      req(Object.keys(whole).every((k) => parts[k] === whole[k]) && c.into.every((u) => Object.keys(u.weights).every((k) => k in whole)), "WEIGHT_NOT_CONSERVED", "the parts must add up exactly to the weights of the original unit");
      const p = m.periods.find((x) => x.to === undefined); (p as { to?: IsoDate }).to = from;
      this.needOnboarding(c.source ? [c.source] : [], c.into, prev);
      for (const u of c.into) { this.newUnit(userId, u, from, Object.keys(whole)); (this.st.units[u.code] as UnitMeta).predecessors = [c.source]; m.successors.push(u.code); }
      this.occupancy().closeUnit(userId, c.source, from);
      for (const u of c.into) this.onboard(userId, u, from);
    } else if (c.kind === "participation") {
      this.rulePatch(userId, c.serviceId, from, `change ${id}`, (cur) => ({ units: this.nextParticipants(cur, c.unit, c.participates, from) }));
    } else {
      this.scopeUnits(c.scope, from);
      const b: Binding = { id: this.id("BND"), serviceId: c.serviceId, scope: c.scope, from };
      this.st.bindings = this.st.bindings.filter((x) => x.serviceId !== c.serviceId);
      this.st.bindings.push(b);
    }
    // Capacity, then keep every bound service in step with its scope.
    const active = this.book.unitsAt(from).length;
    if (this.capacity && c.kind !== "relocate" && c.kind !== "participation") this.capacity(active);
    this.syncBindings(userId, from, id);
  }
  private nextParticipants(cur: { participants?: string[] | undefined; exclusions: { unit: string; reason: string }[] }, unit: string, on: boolean, from: IsoDate): { participants?: string[]; exclusions?: { unit: string; reason: string }[] } {
    const active = this.book.unitsAt(from).map((u) => u.code);
    req(active.includes(unit), "UNIT_INACTIVE", "the unit is not active on this date");
    if (cur.participants) { const set = new Set(cur.participants); if (on) set.add(unit); else set.delete(unit); return { participants: [...set] }; }
    const ex = cur.exclusions.filter((e) => e.unit !== unit);
    return { exclusions: on ? ex : [...ex, { unit, reason: "excluded by structure change" }] };
  }
  /** Writes a new rule version (or amends one that starts on the same date and has not been used yet). */
  private rulePatch(userId: string, serviceId: string, from: IsoDate, evidence: string, fn: (cur: { participants?: string[] | undefined; exclusions: { unit: string; reason: string }[] }) => { units?: { participants?: string[]; exclusions?: { unit: string; reason: string }[] } } | { participants?: string[]; exclusions?: { unit: string; reason: string }[] }): void {
    runAsSystem(this.book, () => {
      const svc = this.book.viewConfig(userId).services.find((s) => s.id === serviceId);
      if (!svc) throw new DomainError("NOT_FOUND", "service not found");
      const last = [...svc.rules].sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? -1 : 1)).filter((r) => r.effectiveFrom <= from).pop() ?? svc.rules[0];
      if (!last) throw new DomainError("NO_RULE", "the service has no rule yet");
      const r = fn({ participants: last.participants, exclusions: last.exclusions });
      const patch = "units" in r && r.units ? r.units : (r as { participants?: string[]; exclusions?: { unit: string; reason: string }[] });
      if (last.effectiveFrom === from) { this.book.amendRuleVersion(userId, serviceId, last.id, patch); return; }
      const rule = clone(last) as Partial<typeof last>;
      delete rule.id; delete rule.approvedBy; delete rule.approvedAt;
      this.book.addRuleVersion(userId, serviceId, { ...(rule as Omit<typeof last, "id" | "approvedBy" | "approvedAt">), effectiveFrom: from, evidence, ...(patch.participants ? { participants: patch.participants } : {}), ...(patch.exclusions ? { exclusions: patch.exclusions } : {}) });
    });
  }
  private syncBindings(userId: string, from: IsoDate, changeId: string) {
    for (const b of this.st.bindings) {
      const want = this.scopeUnits(b.scope, from);
      if (want.length === 0) continue;
      const svc = runAsSystem(this.book, () => this.book.viewConfig(userId).services.find((s) => s.id === b.serviceId));
      if (!svc) continue;
      const last = [...svc.rules].sort((a, z) => (a.effectiveFrom < z.effectiveFrom ? -1 : 1)).filter((r) => r.effectiveFrom <= from).pop();
      const have = last?.participants ? [...last.participants].filter((u) => this.book.unitsAt(from).some((x) => x.code === u)).sort().join(",") : "*";
      if (have === [...want].sort().join(",")) continue;
      this.rulePatch(userId, b.serviceId, from, `structure change ${changeId}`, () => ({ participants: [...want] }));
    }
  }

  private impactOf(userId: string, c: ChangeInput, id: string): Impact {
    const before = this.book.unitsAt(c.from);
    const totalsB = this.sumAt(before.map((u) => u.code), c.from);
    const notes: string[] = [];
    try {
      this.book.transaction(() => {
        this.execute(userId, c, id);
        const after = this.book.unitsAt(c.from);
        const totalsA = this.sumAt(after.map((u) => u.code), c.from);
        const key = Object.keys(totalsA)[0] ?? Object.keys(totalsB)[0];
        const bp = (w: number, t: number) => (t > 0 ? (w * 10_000 - ((w * 10_000) % t)) / t : 0);
        const share = (units: Unit[], t: Record<string, number>) => new Map(units.map((u) => [u.code, key ? bp(u.weights[key] ?? 0, t[key] ?? 0) : 0]));
        const sb = share(before, totalsB), sa = share(after, totalsA);
        const changes = [...new Set([...sb.keys(), ...sa.keys()])].filter((u) => (sb.get(u) ?? 0) !== (sa.get(u) ?? 0)).map((u) => ({ unit: u, beforeBp: sb.get(u) ?? 0, afterBp: sa.get(u) ?? 0 }));
        const gone = before.filter((u) => !after.some((x) => x.code === u.code)).map((u) => u.code);
        if (gone.length) {
          const bal = runAsSystem(this.book, () => this.book.unitBalances("system"));
          for (const u of gone) { const b = bal.find((x) => x.unit === u); if (b && (b.outstandingMinor || b.creditMinor)) notes.push(`unit ${u} keeps a balance (owed ${b.outstandingMinor}, credit ${b.creditMinor} minor units); it stays visible and collectible`); }
          const terms = runAsSystem(this.book, () => this.book.managerTermsView());
          for (const t of terms) if (t.endsExclusive > c.from && t.excludedUnits.some((u) => gone.includes(u))) notes.push(`manager term ${t.id} exempts a unit that leaves billing: review the manager terms`);
        }
        if (Object.keys(totalsB).some((k) => totalsA[k] !== totalsB[k])) notes.push("the weight totals change; shares of all other units move with them");
        throw new Simulated({ activeBefore: before.length, activeAfter: after.length, weightTotalsBefore: totalsB, weightTotalsAfter: totalsA, shareChanges: changes, notes });
      });
    } catch (e) { if (e instanceof Simulated) return e.impact; throw e; }
    throw new DomainError("INTERNAL", "simulation did not finish");
  }
  /** What a change would do, without keeping it. Needs the right to manage the structure. */
  preview(userId: string, input: ChangeInput): Impact {
    this.need(userId, "structure:manage");
    return this.impactOf(userId, clone(input), "PREVIEW");
  }
  /**
   * Proposes a change. Before the first period is published, or for a non-financial change, it is applied at once
   * and audited. After go-live a significant change waits for a second person.
   */
  propose(userId: string, input: ChangeInput, reason: string): Change {
    this.need(userId, "structure:manage");
    const inp = clone(input);
    const id = this.id("CHG");
    const impact = this.impactOf(userId, inp, id);
    const significant = SIGNIFICANT.has(inp.kind);
    const direct = !significant || this.book.publishedPeriodCount() === 0;
    const c: Change = { id, kind: inp.kind, input: inp, reason: text(reason, "reason", 500), significant, status: direct ? "applied" : "pending", ...(direct ? { mode: "direct" as const, decidedBy: userId, decidedAt: this.now() } : {}), proposedBy: userId, proposedAt: this.now(), impact };
    this.book.transaction(() => {
      if (direct) this.execute(userId, inp, id);
      this.st.changes.push(c);
      this.done(userId, direct ? "structure.apply" : "structure.propose", id, { kind: inp.kind, significant: significant ? 1 : 0 });
    });
    if (direct) this.fire(c, userId);
    return clone(c);
  }
  private get(id: string): Change { const c = this.st.changes.find((x) => x.id === id); if (!c) throw new DomainError("NOT_FOUND", "change not found"); return c; }
  /** A second person approves and applies a pending change. The proposer cannot approve their own change. */
  approve(userId: string, id: string, note = ""): Change {
    this.need(userId, "structure:approve", id);
    const c = this.get(id);
    req(c.status === "pending", "INVALID_STATE", "this change is not waiting for approval");
    if (c.proposedBy === userId) { this.book.audit(userId, "structure.approve.self-denied", id); throw new DomainError("SELF_APPROVAL", "a different person must approve this change"); }
    this.book.transaction(() => {
      this.execute(userId, c.input, id);
      c.impact = this.impactOfApplied(c);
      c.status = "applied"; c.mode = "approved"; c.decidedBy = userId; c.decidedAt = this.now(); if (note) c.decisionNote = text(note, "note", 500);
      this.done(userId, "structure.approve", id, { kind: c.kind });
    });
    this.fire(c, userId);
    return clone(c);
  }
  private impactOfApplied(c: Change): Impact { return c.impact; }
  reject(userId: string, id: string, note: string): Change {
    this.need(userId, "structure:approve", id);
    const c = this.get(id);
    req(c.status === "pending", "INVALID_STATE", "this change is not waiting for approval");
    c.decisionNote = text(note, "reason", 500); c.status = "rejected"; c.decidedBy = userId; c.decidedAt = this.now();
    this.done(userId, "structure.reject", id);
    return clone(c);
  }
  withdraw(userId: string, id: string): Change {
    this.need(userId, "structure:manage", id);
    const c = this.get(id);
    req(c.status === "pending" && c.proposedBy === userId, "INVALID_STATE", "only the proposer can withdraw a pending change");
    c.status = "withdrawn"; c.decidedBy = userId; c.decidedAt = this.now();
    this.done(userId, "structure.withdraw", id);
    return clone(c);
  }
  private fire(c: Change, userId: string) { for (const h of this.hooks) h(clone(c), userId); }
}
