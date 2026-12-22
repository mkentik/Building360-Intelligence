/**
 * Platform administration (M52): a platform operator creates, suspends and reactivates management companies.
 * The operator list is part of the platform state. The operator sees company names, status and counts only:
 * no ledger, no balances and no resident data. Every action is recorded with the operator and a reason.
 */
import { DomainError } from "./errors";
import { clone, req, text } from "./module";
import { Portfolio, type OrgState } from "./platform";

export interface OrgRecord { orgId: string; name: string; firstAdmin: string; status: "active" | "suspended"; createdAt: string; createdBy: string; reason?: string }
export interface PlatformState { operators: string[]; orgs: OrgRecord[]; audit: { at: string; by: string; action: string; orgId: string; reason?: string }[] }

export class PlatformAdmin {
  private readonly portfolios = new Map<string, Portfolio>();
  constructor(private readonly s: PlatformState, private readonly now: () => string) {}
  static initial(operators: string[]): PlatformState { return { operators: [...new Set(operators)], orgs: [], audit: [] }; }
  get state(): Readonly<PlatformState> { return this.s; }
  private need(userId: string) {
    if (!this.s.operators.includes(userId)) {
      this.s.audit.push({ at: this.now(), by: userId, action: "denied", orgId: "-" });
      throw new DomainError("PERMISSION_DENIED", "only a platform operator may do this");
    }
  }
  /** Creates a company and its first administrator. The company state is returned for the caller to store. */
  createOrg(userId: string, input: { orgId: string; name: string; firstAdmin: string }): OrgState {
    this.need(userId);
    req(/^[a-z0-9][a-z0-9-]{1,39}$/.test(input.orgId), "INVALID_ID", "company id: 2-40 chars, a-z 0-9 and hyphen");
    req(!this.s.orgs.some((o) => o.orgId === input.orgId), "DUPLICATE_ORG", "this company id exists; ids are never reused");
    req(/^[a-z0-9][a-z0-9._-]{2,63}$/.test(input.firstAdmin), "INVALID_USER", "invalid administrator id");
    const name = text(input.name, "name", 120);
    const st = { ...Portfolio.initial(input.orgId, name), admins: [input.firstAdmin], status: "active" as const };
    this.s.orgs.push({ orgId: input.orgId, name, firstAdmin: input.firstAdmin, status: "active", createdAt: this.now(), createdBy: userId });
    this.s.audit.push({ at: this.now(), by: userId, action: "org.create", orgId: input.orgId });
    return st;
  }
  /** Links a company's portfolio so that its counts can be shown. The operator never reads its financial data. */
  attach(p: Portfolio) {
    req(this.s.orgs.some((o) => o.orgId === p.state.orgId), "NOT_FOUND", "unknown company");
    this.portfolios.set(p.state.orgId, p);
  }
  private setStatus(userId: string, orgId: string, status: "active" | "suspended", reason: string) {
    this.need(userId);
    const o = this.s.orgs.find((x) => x.orgId === orgId);
    if (!o) throw new DomainError("NOT_FOUND", "unknown company");
    o.reason = text(reason, "reason", 300); o.status = status;
    const p = this.portfolios.get(orgId);
    if (p) (p.state as OrgState).status = status;
    this.s.audit.push({ at: this.now(), by: userId, action: status === "suspended" ? "org.suspend" : "org.reactivate", orgId, reason: o.reason });
  }
  suspendOrg(userId: string, orgId: string, reason: string) { this.setStatus(userId, orgId, "suspended", reason); }
  reactivateOrg(userId: string, orgId: string, reason: string) { this.setStatus(userId, orgId, "active", reason); }
  /** Company list with counts only. */
  overview(userId: string) {
    this.need(userId);
    return this.s.orgs.map((o) => {
      const p = this.portfolios.get(o.orgId);
      const st = p?.state;
      return { ...clone(o), buildings: st?.buildings?.length ?? p?.buildingIds().length ?? 0, complexes: st?.complexes?.length ?? 0, staff: st?.staff.length ?? 0 };
    });
  }
  auditTrail(userId: string) { this.need(userId); return clone(this.s.audit); }
}
