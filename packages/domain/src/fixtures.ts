/** Synthetic test fixtures (no real people or data). Used by module tests. */
import { Book, type RuleInput } from "./book";
import type { Role } from "./permissions";
import type { Unit } from "./types";

export const MIL = [150, 150, 125, 125, 125, 125, 100, 100];
export const fixtureUnits: Unit[] = MIL.map((m, i) => ({ code: `U${i + 1}`, ownerLabel: `Owner ${i + 1}`, weights: { mil: m, m2: 80 + i * 5 } }));
export const equalRule = (over: Partial<RuleInput> = {}): RuleInput => ({
  effectiveFrom: "2027-01-01", split: { kind: "single", method: { kind: "equal" } }, denominator: { kind: "eligible" },
  exclusions: [], excludeManagerUnits: false, midPeriod: "reject", rotateRemainder: false, evidence: "General assembly 2026-12-10", ...over,
});
export const sharesRule = (over: Partial<RuleInput> = {}): RuleInput =>
  equalRule({ split: { kind: "single", method: { kind: "weighted", weight: "mil" } }, denominator: { kind: "fixedTotal", total: 1000 }, ...over });
export const mem = (userId: string, role: Role, unit?: string) => ({ userId, role, validFrom: "2026-01-01", ...(unit ? { unit } : {}) });

export function makeBook(clockRef = { now: "2027-02-10T09:00:00Z" }, buildingId = "b-1") {
  const book = Book.create(
    {
      orgId: "org-1", buildingId, name: "Demo", units: fixtureUnits,
      memberships: [
        mem("mgr", "manager"), mem("treas", "treasurer"), mem("aud", "auditor"), mem("dep", "deputy"), mem("org", "org_admin"),
        mem("ops", "platform_ops"), mem("con", "contractor"), mem("vot", "committee_voter"),
        mem("own1", "owner", "U1"), mem("own2", "owner", "U2"), mem("own3", "owner", "U3"), mem("own4", "owner", "U4"),
        mem("own5", "owner", "U5"), mem("own6", "owner", "U6"), mem("own7", "owner", "U7"), mem("own8", "owner", "U8"), mem("ten2", "tenant", "U2"),
      ],
    },
    () => clockRef.now,
  );
  return { book, clock: clockRef };
}
