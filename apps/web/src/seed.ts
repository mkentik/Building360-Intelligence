import { Book, type Role, type RuleInput } from "@b360/domain";
import { building, units as mockUnits } from "@b360/mock-data";

export const DEMO_NOW = "2027-02-10T09:00:00Z";
export const MIL = [150, 150, 125, 125, 125, 125, 100, 100] as const;

export interface Persona { id: string; role: Role; unit?: string }
export const PERSONAS: readonly Persona[] = [
  { id: "mgr", role: "manager" }, { id: "treas", role: "treasurer" }, { id: "dep", role: "deputy" }, { id: "aud", role: "auditor" },
  { id: "org", role: "org_admin" }, { id: "own5", role: "owner", unit: "U5" }, { id: "own2", role: "owner", unit: "U2" },
  { id: "ten2", role: "tenant", unit: "U2" }, { id: "vot", role: "committee_voter" }, { id: "con", role: "contractor" }, { id: "ops", role: "platform_ops" },
];

const base = { effectiveFrom: "2027-01-01", exclusions: [] as { unit: string; reason: string }[], midPeriod: "reject" as const, rotateRemainder: false };
export const equalRule = (over: Partial<RuleInput> = {}): RuleInput => ({
  ...base, split: { kind: "single", method: { kind: "equal" } }, denominator: { kind: "eligible" }, excludeManagerUnits: false, evidence: "General assembly 2026-12-10 (synthetic)", ...over,
});
export const sharesRule = (total: number, over: Partial<RuleInput> = {}): RuleInput => ({
  ...base, split: { kind: "single", method: { kind: "weighted", weight: "mil" } }, denominator: { kind: "fixedTotal", total }, excludeManagerUnits: false, evidence: "General assembly 2026-12-10 (synthetic)", ...over,
});
export const mixedRule = (total: number, over: Partial<RuleInput> = {}): RuleInput => ({
  ...base,
  split: { kind: "mixed", components: [{ id: "equal", parts: 1, method: { kind: "equal" } }, { id: "shares", parts: 1, method: { kind: "weighted", weight: "mil" } }] },
  denominator: { kind: "fixedTotal", total }, excludeManagerUnits: false, evidence: "General assembly 2027-01-20 (synthetic)", ...over,
});

/** Synthetic 8-house demo: January published (one partial payment), February in draft. */
export function createDemoBook(now: () => string = () => DEMO_NOW): Book {
  const book = Book.create(
    {
      orgId: "demo-org", buildingId: "demo-building", name: building.name, timezone: building.timezone,
      units: mockUnits.map((u, i) => ({ code: u.code, ownerLabel: u.ownerLabel, weights: { mil: MIL[i] as number } })),
      memberships: PERSONAS.map((p) => ({ userId: p.id, role: p.role, validFrom: "2026-01-01", ...(p.unit ? { unit: p.unit } : {}) })),
    },
    now,
  );
  const total = MIL.reduce((a, b) => a + b, 0);
  book.setManagerTerms("mgr", [
    { holder: "U1", excludedUnits: ["U1"], startsInclusive: "2027-01-01", endsExclusive: "2027-02-01" },
    { holder: "U3", excludedUnits: ["U3"], startsInclusive: "2027-02-01", endsExclusive: "2028-01-01" },
  ]);
  book.defineService("mgr", { id: "manager-fee", labels: { el: "Αμοιβή διαχειριστή", en: "Manager fee" }, category: "management", payer: "owner", payableTo: "manager", rule: equalRule({ excludeManagerUnits: true }) });
  book.defineService("mgr", { id: "cleaning", labels: { el: "Καθαριότητα", en: "Cleaning" }, category: "operations", payer: "owner", payableTo: "supplier", rule: equalRule() });
  book.defineService("mgr", { id: "garden", labels: { el: "Κήπος", en: "Garden" }, category: "operations", payer: "owner", payableTo: "supplier", rule: sharesRule(total) });
  book.defineService("mgr", { id: "roof", labels: { el: "Επισκευή στέγης", en: "Roof repair" }, category: "repair", payer: "owner", payableTo: "supplier", rule: mixedRule(total) });
  book.addRecurring("mgr", { serviceId: "manager-fee", amountMinor: 6000, description: "Manager compensation", startsMonth: "2027-01" });
  book.generateRecurring("mgr", "2027-01");
  book.draftExpense("mgr", { serviceId: "cleaning", month: "2027-01", amountMinor: 12000, description: "Cleaning January", evidence: "Invoice C-101 (synthetic)", date: "2027-01-28" });
  book.draftExpense("mgr", { serviceId: "garden", month: "2027-01", amountMinor: 8000, description: "Garden January", evidence: "Invoice G-044 (synthetic)", date: "2027-01-28" });
  const pv = book.previewPeriod("mgr", "2027-01");
  book.publishPeriod("mgr", "2027-01", pv.token, "seed-publish-2027-01");
  book.recordPayment("treas", { unit: "U5", amountMinor: 1000, date: "2027-02-05", method: "bank", reference: "Bank transfer (synthetic)", key: "seed-pay-u5" });
  book.generateRecurring("mgr", "2027-02");
  book.draftExpense("mgr", { serviceId: "roof", month: "2027-02", amountMinor: 123457, description: "Roof repair (exceptional)", evidence: "Assembly decision 2027-01-20 (synthetic)", date: "2027-02-03" });
  return book;
}
