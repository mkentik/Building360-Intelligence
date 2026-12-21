/**
 * Ownership and occupancy (M03/M04): ownership shares over time, tenants, history and invitations.
 * Fractions are integers (numerator/denominator), never floats.
 */
import type { Book } from "./book";
import { DomainError } from "./errors";
import { Module, clone, req, text } from "./module";
import { sha256Hex } from "./crypto";
import type { Role } from "./permissions";

export interface Ownership { id: string; unit: string; holder: string; num: number; den: number; from: string; to?: string; evidence: string }
export interface Tenancy { id: string; unit: string; tenant: string; from: string; to?: string; paysServices: string[] }
export interface Invitation { id: string; unit?: string; role: Role; codeHash: string; expires: string; usedBy?: string; revoked?: boolean }
/** Ownership and occupancy supplied with a new, merged or split unit. Shares are exact fractions that add up to 100%. */
export interface UnitOnboarding {
  owners: { holder: string; num: number; den: number; evidence: string }[];
  tenant?: { tenant: string; paysServices?: string[]; to?: string };
}
interface OccState { ownerships: Ownership[]; tenancies: Tenancy[]; invitations: Invitation[] }

const active = (from: string, to: string | undefined, d: string) => from <= d && (to === undefined || d < to);
const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

export class Occupancy extends Module<OccState> {
  constructor(book: Book, private readonly random: () => string = defaultRandom) {
    super(book, "occupancy", () => ({ ownerships: [], tenancies: [], invitations: [] }));
  }
  /** Total share held on a date, as an exact reduced fraction. */
  private shareAt(unit: string, d: string, ignore?: string): [number, number] {
    let n = 0, den = 1;
    for (const o of this.st.ownerships) if (o.unit === unit && o.id !== ignore && active(o.from, o.to, d)) { n = n * o.den + o.num * den; den *= o.den; const g = gcd(n, den); n /= g; den /= g; }
    return [n, den];
  }
  addOwnership(userId: string, input: Omit<Ownership, "id">): Ownership {
    this.need(userId, "occupancy:manage", input.unit);
    req(this.book.unitCodes().includes(input.unit), "NOT_FOUND", "unknown unit");
    req(Number.isSafeInteger(input.num) && Number.isSafeInteger(input.den) && input.num > 0 && input.den > 0 && input.num <= input.den, "INVALID_SHARE", "share must be a fraction between 0 and 1");
    req(!input.to || input.to > input.from, "INVALID_RANGE", "end must be after start");
    text(input.evidence, "evidence (deed or contract reference)");
    // Check every date where the set of active owners could change.
    const points = [input.from, ...this.st.ownerships.filter((o) => o.unit === input.unit).flatMap((o) => [o.from, o.to ?? ""])].filter((d) => d && d >= input.from && (!input.to || d < input.to));
    for (const d of points) {
      const [n, den] = this.shareAt(input.unit, d);
      req(n * input.den + input.num * den <= den * input.den, "SHARE_OVER_100", `ownership on ${d} would exceed 100%`);
    }
    const o: Ownership = { ...clone(input), holder: text(input.holder, "holder", 120), id: this.id("OWN") };
    this.st.ownerships.push(o);
    this.done(userId, "ownership.add", o.id, { unit: o.unit });
    return clone(o);
  }
  /** Transfer: ends current ownership on `date` and starts the new holders. Atomic. */
  transfer(userId: string, unit: string, date: string, to: { holder: string; num: number; den: number }[], evidence: string) {
    this.need(userId, "occupancy:manage", unit);
    const sum = to.reduce<[number, number]>(([n, d], x) => { const nn = n * x.den + x.num * d, dd = d * x.den, g = gcd(nn, dd); return [nn / g, dd / g]; }, [0, 1]);
    req(sum[0] === sum[1], "SHARE_NOT_100", "new ownership shares must add up to 100%");
    return this.book.transaction(() => {
      for (const o of this.st.ownerships) if (o.unit === unit && active(o.from, o.to, date)) o.to = date;
      return to.map((x) => this.addOwnership(userId, { unit, holder: x.holder, num: x.num, den: x.den, from: date, evidence }));
    });
  }
  /**
   * Records the owners (and a tenant) of a unit from a date. Used by structure changes, which have already been authorised.
   * Shares must add up to exactly 100%. Nothing is recorded unless all of it is valid.
   */
  onboardUnit(userId: string, unit: string, date: string, spec: UnitOnboarding) {
    req(spec.owners.length >= 1 && spec.owners.length <= 50, "ONBOARDING_OWNERS", "a unit needs at least one owner");
    const sum = spec.owners.reduce<[number, number]>(([n, d], x) => {
      req(Number.isSafeInteger(x.num) && Number.isSafeInteger(x.den) && x.num > 0 && x.den > 0 && x.num <= x.den, "INVALID_SHARE", "share must be a fraction between 0 and 1");
      const nn = n * x.den + x.num * d, dd = d * x.den, g = gcd(nn, dd);
      return [nn / g, dd / g];
    }, [0, 1]);
    req(sum[0] === sum[1], "SHARE_NOT_100", `the owner shares of unit ${unit} must add up to exactly 100%`);
    this.book.transaction(() => {
      for (const o of spec.owners) this.addOwnership(userId, { unit, holder: o.holder, num: o.num, den: o.den, from: date, evidence: o.evidence });
      if (spec.tenant) this.addTenancy(userId, { unit, tenant: spec.tenant.tenant, from: date, ...(spec.tenant.to ? { to: spec.tenant.to } : {}), paysServices: [...(spec.tenant.paysServices ?? [])] });
    });
  }
  /** Ends every ownership and tenancy of a unit that leaves billing (merge, split). The records stay as history. */
  closeUnit(userId: string, unit: string, date: string) {
    let n = 0;
    for (const o of this.st.ownerships) if (o.unit === unit && o.from < date && (o.to === undefined || o.to > date)) { o.to = date; n++; }
    for (const t of this.st.tenancies) if (t.unit === unit && t.from < date && (t.to === undefined || t.to > date)) { t.to = date; n++; }
    if (n) this.done(userId, "occupancy.close", unit, { records: n, date });
    return n;
  }
  /** True when the unit has any ownership record active on the date. */
  hasOwners(unit: string, date: string): boolean {
    return this.st.ownerships.some((o) => o.unit === unit && active(o.from, o.to, date));
  }
  ownersAt(userId: string, unit: string, date: string): Ownership[] {
    this.ownRead(userId, unit);
    return clone(this.st.ownerships.filter((o) => o.unit === unit && active(o.from, o.to, date)));
  }
  history(userId: string, unit: string) {
    this.ownRead(userId, unit);
    return { ownerships: clone(this.st.ownerships.filter((o) => o.unit === unit)), tenancies: clone(this.st.tenancies.filter((t) => t.unit === unit)) };
  }
  /** Units without full (100%) recorded ownership on a date. */
  coverageGaps(userId: string, date: string): string[] {
    this.need(userId, "occupancy:manage");
    return this.book.unitCodes().filter((u) => { const [n, d] = this.shareAt(u, date); return n !== d; });
  }
  addTenancy(userId: string, input: Omit<Tenancy, "id">): Tenancy {
    this.need(userId, "occupancy:manage", input.unit);
    req(this.book.unitCodes().includes(input.unit), "NOT_FOUND", "unknown unit");
    req(!input.to || input.to > input.from, "INVALID_RANGE", "end must be after start");
    const overlap = this.st.tenancies.some((t) => t.unit === input.unit && t.from < (input.to ?? "9999") && input.from < (t.to ?? "9999"));
    req(!overlap, "TENANCY_OVERLAP", "another tenancy covers these dates");
    const t: Tenancy = { ...clone(input), tenant: text(input.tenant, "tenant", 120), id: this.id("TEN") };
    this.st.tenancies.push(t);
    this.done(userId, "tenancy.add", t.id, { unit: t.unit });
    return clone(t);
  }
  endTenancy(userId: string, id: string, date: string) {
    const t = this.st.tenancies.find((x) => x.id === id);
    if (!t) throw new DomainError("NOT_FOUND", "tenancy not found");
    this.need(userId, "occupancy:manage", t.unit);
    req(date > t.from, "INVALID_RANGE", "end must be after start");
    t.to = date;
    this.done(userId, "tenancy.end", id);
  }
  /** Who pays a service for a unit on a date: the tenant if the lease says so, otherwise the owner. */
  responsibleParty(unit: string, serviceId: string, date: string): "tenant" | "owner" {
    return this.st.tenancies.some((t) => t.unit === unit && active(t.from, t.to, date) && t.paysServices.includes(serviceId)) ? "tenant" : "owner";
  }
  private ownRead(userId: string, unit: string) {
    if (this.book.can(userId, "occupancy:manage")) return;
    this.need(userId, "occupancy:read:own", unit, unit);
  }
  /** Invitation codes are shown once; only a hash is stored. */
  invite(userId: string, input: { unit?: string; role: Role; days: number }): { id: string; code: string } {
    this.need(userId, "member:manage", input.unit);
    req(Number.isSafeInteger(input.days) && input.days >= 1 && input.days <= 30, "INVALID_EXPIRY", "invitations expire in 1-30 days");
    req(!["platform_ops", "org_admin"].includes(input.role), "ROLE_NOT_INVITABLE", "this role cannot be invited by code");
    const code = this.random();
    const exp = new Date(Date.parse(this.now()) + input.days * 86400000).toISOString();
    const inv: Invitation = { id: this.id("INV"), role: input.role, codeHash: sha256Hex(code), expires: exp, ...(input.unit ? { unit: input.unit } : {}) };
    this.st.invitations.push(inv);
    this.done(userId, "invite.create", inv.id, { role: input.role });
    return { id: inv.id, code };
  }
  accept(newUserId: string, code: string) {
    const h = sha256Hex(code.trim());
    const inv = this.st.invitations.find((i) => i.codeHash === h);
    if (!inv || inv.revoked || inv.usedBy || inv.expires <= this.now()) { this.book.audit(newUserId, "invite.reject", inv?.id ?? "unknown"); throw new DomainError("INVITE_INVALID", "this invitation is invalid, used or expired"); }
    req(/^[a-z0-9][a-z0-9._-]{2,63}$/.test(newUserId), "INVALID_USER", "invalid user id");
    return this.book.transaction(() => {
      inv.usedBy = newUserId;
      const m = this.book.grantByInvitation(newUserId, inv.id, { role: inv.role, ...(inv.unit ? { unit: inv.unit } : {}) });
      this.done(newUserId, "invite.accept", inv.id);
      return m;
    });
  }
  revokeInvite(userId: string, id: string) {
    this.need(userId, "member:manage");
    const inv = this.st.invitations.find((i) => i.id === id);
    if (!inv) throw new DomainError("NOT_FOUND", "invitation not found");
    inv.revoked = true;
    this.done(userId, "invite.revoke", id);
  }
}

export function defaultRandom(): string {
  const b = new Uint8Array(12);
  globalThis.crypto.getRandomValues(b);
  return Array.from(b, (x) => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[x & 31]).join("");
}
