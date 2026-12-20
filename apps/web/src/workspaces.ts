/**
 * Three synthetic demo workspaces for RC1. No real people, suppliers, prices or records.
 * Every supplier, quote and document below is a labelled demo fixture.
 */
import {
  Automation, Book, BuildingConfig, Community, Documents, Energy, Funds, Governance, Maintenance, Occupancy, Portfolio, Procurement,
  Rotation, Subscription, Treasury, type OrgState, type Role, type SubState,
} from "@b360/domain";
import { DEMO_NOW, MIL, createDemoBook, equalRule, sharesRule, type Persona } from "./seed";

export type WorkspaceId = "houses" | "apartment" | "company";
export const WORKSPACES: readonly WorkspaceId[] = ["houses", "apartment", "company"];

export interface Mods {
  config: BuildingConfig; funds: Funds; rotation: Rotation; community: Community; governance: Governance; documents: Documents;
  maintenance: Maintenance; procurement: Procurement; treasury: Treasury; energy: Energy; automation: Automation; occupancy: Occupancy;
}
/** Module objects are thin views over book.ext, so they can be rebuilt around a restored book at any time. */
export const modsFor = (book: Book): Mods => ({
  config: new BuildingConfig(book), funds: new Funds(book), rotation: new Rotation(book), community: new Community(book), governance: new Governance(book),
  documents: new Documents(book), maintenance: new Maintenance(book), procurement: new Procurement(book), treasury: new Treasury(book), energy: new Energy(book),
  automation: new Automation(book), occupancy: new Occupancy(book, () => "demo-invite-code-0001"),
});

export interface WorkspaceData { id: WorkspaceId; books: Book[]; sub: SubState; org?: OrgState }
export const PDF_HEAD = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
const SHA = (n: number) => n.toString(16).padStart(64, "0");

export const HOUSE_PERSONAS: readonly Persona[] = [
  { id: "mgr", role: "manager" }, { id: "treas", role: "treasurer" }, { id: "dep", role: "deputy" }, { id: "aud", role: "auditor" },
  { id: "org", role: "org_admin" }, { id: "own5", role: "owner", unit: "U5" }, { id: "own2", role: "owner", unit: "U2" }, { id: "own4", role: "owner", unit: "U4" },
  { id: "ten2", role: "tenant", unit: "U2" }, { id: "vot", role: "committee_voter" }, { id: "con", role: "contractor" }, { id: "ops", role: "platform_ops" },
];
const APT_UNITS = ["A1", "A2", "A3", "A4", "A5", "A6", "A7", "A8", "A9", "A10"];
const APT_MIL = [80, 90, 100, 100, 100, 100, 105, 105, 110, 110];
export const APT_PERSONAS: readonly Persona[] = [
  { id: "amgr", role: "manager" }, { id: "atreas", role: "treasurer" }, { id: "aaud", role: "auditor" }, { id: "aown3", role: "owner", unit: "A3" },
  { id: "aten7", role: "tenant", unit: "A7" }, { id: "acon", role: "contractor" },
];
export const CO_PERSONAS: readonly Persona[] = [
  { id: "coadmin", role: "org_admin" }, { id: "costaff", role: "manager" }, { id: "cofield", role: "manager" }, { id: "coaud", role: "auditor" }, { id: "cown", role: "owner", unit: "N1" },
];
export const personasFor = (id: WorkspaceId) => (id === "houses" ? HOUSE_PERSONAS : id === "apartment" ? APT_PERSONAS : CO_PERSONAS);

/** The mandatory eight-house scenario (master prompt section 17). */
export function seedHouses(now: () => string = () => DEMO_NOW): Book {
  // Seeded as of 2027-02-08 (before the quote deadline), then the clock follows the caller.
  let seeding = true;
  const book = createDemoBook(() => (seeding ? "2027-02-08T09:00:00Z" : now()));
  book.grantMembership("org", { userId: "own4", role: "owner", unit: "U4", validFrom: "2026-01-01" });
  const m = modsFor(book);
  // Configuration: houses, no elevator, no heating; garden, lighting, optional pool kept off.
  m.config.setPropertyType("mgr", "house_complex", [{ id: "S1", name: "Συγκρότημα κατοικιών (demo)" }]);
  m.config.addFacility("mgr", { kind: "garden", name: "Garden", active: true, optional: false, bookable: false });
  m.config.addFacility("mgr", { kind: "common_lighting", name: "Outdoor lighting", active: true, optional: false, bookable: false });
  const pool = m.config.addFacility("mgr", { kind: "pool", name: "Pool (optional)", active: false, optional: true, bookable: true });
  m.maintenance.setBookingRule("mgr", pool.id, { openHour: 9, closeHour: 21, maxHours: 2, maxPerUnitPerWeek: 3 });
  // Reserves and a project.
  const fundBase = { contingencyBp: 0, inflationBpPerYear: 0, weighting: { kind: "equal" as const }, autoStopAtTarget: true, evidence: "General assembly 2026-12-10 (synthetic)" };
  const reserve = m.funds.create("mgr", { ...fundBase, labels: { el: "Αποθεματικό", en: "General reserve" }, purpose: "general", targetMinor: 400000, startMonth: "2027-02", deadline: "2028-01", exemptions: [] });
  const roof = m.funds.create("mgr", { ...fundBase, labels: { el: "Ταμείο στέγης", en: "Roof fund" }, purpose: "project", targetMinor: 240000, startMonth: "2027-02", deadline: "2027-07", contingencyBp: 1000, weighting: { kind: "weighted", weight: "mil" }, exemptions: [] });
  m.funds.issue("mgr", reserve.id, "2027-02", "2027-02-28", "seed-fund-reserve-2027-02");
  m.funds.issue("mgr", roof.id, "2027-02", "2027-02-28", "seed-fund-roof-2027-02");
  m.funds.createProject("mgr", { name: "Roof insulation phase 2 (demo)", fundId: roof.id, budgetMinor: 264000, contractor: "Synthetic Roofing Co. (demo)", milestones: [
    { name: "Materials", amountMinor: 104000, due: "2027-05-15" }, { name: "Works", amountMinor: 120000, due: "2027-06-30" }, { name: "Final inspection", amountMinor: 40000, due: "2027-07-31" },
  ] });
  m.funds.addCapex("mgr", { name: "Garden irrigation renewal", year: 2028, estimateMinor: 180000, fundId: reserve.id });
  // Rotation: U3 holds 2027. Next term from 2028: U4 refuses, the skip is approved, U5 is proposed and accepts.
  m.rotation.setPolicy("mgr", { mode: "rotation", termMonths: 12, sequence: MIL.map((_, i) => `U${i + 1}`), approvalsRequired: 1, monthlyFeeMinor: 6000, managerUnitExempt: true });
  m.rotation.recordCurrentTerm("mgr", { unit: "U3", userId: "mgr", holder: "Owner of U3", from: "2027-02-01", kind: "rotation" });
  const c1 = m.rotation.propose("mgr", "2028-01-01");
  m.rotation.respond("own4", c1.id, false, "Works abroad in 2028 (synthetic)");
  const c2 = m.rotation.approveSkip("org", c1.id, "Committee decision 2027-02-08 (synthetic)");
  m.rotation.respond("own5", c2.id, true);
  m.rotation.approveAppointment("org", c2.id, "General assembly 2027-02-09 (synthetic)");
  for (const k of ["documents", "keys"]) { m.rotation.sign("mgr", c2.id, k); m.rotation.sign("own5", c2.id, k); }
  // Community.
  const ch = m.community.createChannel("mgr", { kind: "building", name: "Όλοι οι κάτοικοι", members: [] });
  m.community.send("mgr", ch.id, "Καλησπέρα. Ο κηπουρός έρχεται την Πέμπτη. (demo)");
  m.community.send("own5", ch.id, "Ευχαριστώ για την ενημέρωση. (demo)");
  m.community.announce("mgr", { title: "Γενική συνέλευση 20/02", body: "Θέμα: στέγη και αποθεματικό. (demo)", requireConfirm: true, pinned: true });
  m.community.reportIncident("own5", { kind: "maintenance", title: "Καμένη λάμπα στο μονοπάτι", body: "Κοντά στην U5. (demo)", unit: "U5", priority: "normal" });
  m.community.createPoll("mgr", "Ώρα συνέλευσης;", ["18:00", "19:30"], "2027-02-18");
  // Governance.
  const a = m.governance.create("mgr", { title: "Τακτική συνέλευση 2027 (demo)", date: "2027-02-20", quorumBp: 5001, items: [
    { title: "Έγκριση έργου στέγης", majorityBp: 6666, basis: "shares" }, { title: "Ύψος αποθεματικού", majorityBp: 5001, basis: "unit" },
  ] });
  m.governance.convene("mgr", a.id);
  // Documents.
  m.documents.upload("mgr", { title: "Πρακτικά συνέλευσης 2026-12 (demo)", category: "minutes", access: "owners", mime: "application/pdf", bytes: 48211, head: PDF_HEAD, sha256: SHA(1) });
  m.documents.upload("mgr", { title: "Ασφαλιστήριο (demo)", category: "insurance", access: "staff", mime: "application/pdf", bytes: 120044, head: PDF_HEAD, sha256: SHA(2), retainUntil: "2034-12-31" });
  // Maintenance: only for equipment that exists.
  const pump = m.maintenance.addAsset("mgr", { type: "irrigation_pump", name: "Irrigation pump", location: "Garden shed", installed: "2021-04-01", warrantyUntil: "2026-04-01", lifecycleYears: 10 });
  const panel = m.maintenance.addAsset("mgr", { type: "lighting_panel", name: "Lighting panel", location: "Entrance", installed: "2019-06-01", lifecycleYears: 20 });
  m.maintenance.addPlan("mgr", { assetId: pump.id, task: "Garden irrigation check", trigger: { kind: "calendar", everyMonths: 3 }, lastDone: "2026-10-15", compliance: false });
  m.maintenance.addPlan("mgr", { assetId: panel.id, task: "Common lighting inspection", trigger: { kind: "calendar", everyMonths: 6 }, lastDone: "2026-12-01", compliance: true });
  const wo = m.maintenance.createWorkOrder("mgr", { title: "Replace path light near U5", assetId: panel.id, due: "2027-02-20", priority: "normal" });
  m.maintenance.assign("mgr", wo.id, "con");
  m.maintenance.addContract("mgr", { vendor: "Synthetic Garden Services (demo)", subject: "Garden maintenance", starts: "2026-03-01", ends: "2027-03-01", noticeDays: 30, amountMinor: 8000, autoRenew: false });
  m.maintenance.addPart("mgr", { name: "LED path bulb", assetType: "lighting_panel", qty: 1, minQty: 2 });
  // Procurement: manual vendors and quotes with source documents, no award yet.
  const v1 = m.procurement.addVendor("mgr", { name: "Synthetic Roofing Co. (demo)", categories: ["roofing"], source: "manual", userIds: ["con"] });
  const v2 = m.procurement.addVendor("mgr", { name: "Demo Insulation Ltd (demo)", categories: ["roofing"], source: "manual" });
  const rfq = m.procurement.createRfq("mgr", { title: "Roof insulation phase 2", category: "roofing", items: [{ description: "Insulation membrane", qty: 120, unit: "m2" }, { description: "Labour", qty: 1, unit: "job" }], deadline: "2027-02-09", baselineMinor: 280000, baselineEvidence: "2026 quote archive Q-2026-11 (synthetic)" });
  m.procurement.invite("mgr", rfq.id, [v1.id, v2.id]);
  const items = rfq.items.map((i) => i.id);
  m.procurement.submitQuote("mgr", rfq.id, { vendorId: v1.id, lines: [{ itemId: items[0] as string, priceMinor: 1200 }, { itemId: items[1] as string, priceMinor: 108000 }], annualMaintenanceMinor: 6000, warrantyMonths: 60, contractMonths: 0, startDays: 21, notes: "", sourceDoc: "Quote PDF SR-17 (synthetic)" });
  m.procurement.submitQuote("mgr", rfq.id, { vendorId: v2.id, lines: [{ itemId: items[0] as string, priceMinor: 1100 }, { itemId: items[1] as string, priceMinor: 126000 }], annualMaintenanceMinor: 9000, warrantyMonths: 36, contractMonths: 0, startDays: 10, notes: "", sourceDoc: "Quote PDF DI-4 (synthetic)" });
  // Energy: lighting meter with verified readings.
  const lm = m.energy.addMeter("mgr", { kind: "electricity", name: "Outdoor lighting", uom: "kWh", source: "manual" });
  m.energy.submit("mgr", lm.id, 1200, "2027-01-01");
  m.energy.verify("mgr", lm.id, "2027-01-01");
  m.energy.submit("mgr", lm.id, 1340, "2027-02-01");
  m.energy.verify("mgr", lm.id, "2027-02-01");
  // Treasury and automation.
  m.treasury.setBudget("mgr", 2027, { "manager-fee": 72000, cleaning: 144000, garden: 96000, roof: 123457 }, "General assembly 2026-12-10 (synthetic)");
  m.automation.add("mgr", { name: "Recurring drafts on the 1st", trigger: { kind: "monthly", day: 1 }, action: "generate-recurring-drafts" });
  seeding = false;
  return book;
}

export function seedApartment(now: () => string = () => DEMO_NOW): Book {
  const p = (id: string, role: Role, unit?: string) => ({ userId: id, role, validFrom: "2026-01-01", ...(unit ? { unit } : {}) });
  const book = Book.create({
    orgId: "demo-apartment-org", buildingId: "demo-apartment", name: "Πολυκατοικία Δοκιμής (demo)", timezone: "Europe/Athens",
    units: APT_UNITS.map((u, i) => ({ code: u, ownerLabel: `Synthetic owner ${u}`, weights: { mil: APT_MIL[i] as number, elevator: i < 2 ? 0 : 100 + i * 10 } })),
    memberships: [...APT_PERSONAS.map((x) => p(x.id, x.role, x.unit)), p("aorg", "org_admin")],
  }, now);
  const total = APT_MIL.reduce((a, b) => a + b, 0);
  book.defineService("amgr", { id: "elevator", labels: { el: "Ανελκυστήρας", en: "Elevator" }, category: "operations", payer: "tenant", payableTo: "supplier", rule: sharesRule(total, { split: { kind: "single", method: { kind: "weighted", weight: "elevator" } }, denominator: { kind: "eligible" } }) });
  book.defineService("amgr", { id: "heating", labels: { el: "Θέρμανση", en: "Heating" }, category: "operations", payer: "tenant", payableTo: "supplier", rule: equalRule({ split: { kind: "single", method: { kind: "weighted", weight: "measured:heat" } } }) });
  book.defineService("amgr", { id: "cleaning", labels: { el: "Καθαριότητα", en: "Cleaning" }, category: "operations", payer: "tenant", payableTo: "supplier", rule: sharesRule(total) });
  book.draftExpense("amgr", { serviceId: "elevator", month: "2027-01", amountMinor: 9000, description: "Elevator service January", evidence: "Invoice EL-12 (synthetic)", date: "2027-01-25" });
  book.draftExpense("amgr", { serviceId: "cleaning", month: "2027-01", amountMinor: 15000, description: "Cleaning January", evidence: "Invoice CL-3 (synthetic)", date: "2027-01-28" });
  book.draftExpense("amgr", { serviceId: "heating", month: "2027-01", amountMinor: 64000, description: "Heating oil January", evidence: "Invoice HO-88 (synthetic)", date: "2027-01-30", kind: "seasonal",
    measured: { heat: Object.fromEntries(APT_UNITS.map((u, i) => [u, 300 + i * 25])) } });
  const pv = book.previewPeriod("amgr", "2027-01");
  book.publishPeriod("amgr", "2027-01", pv.token, "seed-apt-2027-01");
  book.recordPayment("atreas", { unit: "A3", amountMinor: 5000, date: "2027-02-04", method: "bank", reference: "Bank transfer (synthetic)", key: "seed-apt-pay-a3" });
  const m = modsFor(book);
  m.config.setPropertyType("amgr", "apartment_building");
  const el = m.config.addFacility("amgr", { kind: "elevator", name: "Elevator", active: true, optional: false, bookable: false });
  m.config.addFacility("amgr", { kind: "central_heating", name: "Central heating", active: true, optional: false, bookable: false });
  m.config.addFacility("amgr", { kind: "parking", name: "Parking", active: true, optional: false, bookable: false });
  const lift = m.maintenance.addAsset("amgr", { type: "elevator", name: "Elevator", facilityId: el.id, location: "Core", installed: "2012-05-01", lifecycleYears: 25 });
  m.maintenance.addPlan("amgr", { assetId: lift.id, task: "Elevator annual certification", trigger: { kind: "calendar", everyMonths: 12 }, lastDone: "2026-01-20", compliance: true });
  m.maintenance.addPlan("amgr", { assetId: lift.id, task: "Elevator monthly service", trigger: { kind: "calendar", everyMonths: 1 }, lastDone: "2027-01-25", compliance: false });
  m.maintenance.addSpot("amgr", "P1", "A3");
  m.maintenance.addSpot("amgr", "P2");
  for (const [i, u] of APT_UNITS.entries()) {
    const mt = m.energy.addMeter("amgr", { kind: "heat", name: `Heat ${u}`, unit: u, uom: "kWh", source: "manual" });
    m.energy.submit("amgr", mt.id, 1000 + i * 40, "2027-01-01");
    m.energy.verify("amgr", mt.id, "2027-01-01");
  }
  m.community.announce("amgr", { title: "Elevator inspection 15/02", body: "The elevator stops 09:00-11:00. (demo)" });
  return book;
}

const CO_BUILDINGS = [
  { id: "co-north", name: "North Tower (demo)", units: ["N1", "N2", "N3", "N4", "N5", "N6"] },
  { id: "co-south", name: "South Court (demo)", units: ["S1", "S2", "S3", "S4"] },
  { id: "co-east", name: "East Residences (demo)", units: ["E1", "E2", "E3", "E4", "E5"] },
];
export const CO_ORG = "demo-mgmt-co";
export function seedCompany(now: () => string = () => DEMO_NOW): { books: Book[]; org: OrgState } {
  const books = CO_BUILDINGS.map((b, bi) => {
    const book = Book.create({
      orgId: CO_ORG, buildingId: b.id, name: b.name, timezone: "Europe/Athens",
      units: b.units.map((u) => ({ code: u, ownerLabel: `Synthetic owner ${u}`, weights: { mil: 100 } })),
      memberships: [
        { userId: "coadmin", role: "org_admin", validFrom: "2026-01-01" }, { userId: "coaud", role: "auditor", validFrom: "2026-01-01" },
        { userId: bi === 2 ? "cofield" : "costaff", role: "manager" as Role, validFrom: "2026-01-01" },
        ...(bi === 0 ? [{ userId: "cown", role: "owner" as Role, unit: "N1", validFrom: "2026-01-01" }] : []),
      ],
    }, now);
    const mgr = bi === 2 ? "cofield" : "costaff";
    book.defineService(mgr, { id: "cleaning", labels: { el: "Καθαριότητα", en: "Cleaning" }, category: "operations", payer: "owner", payableTo: "supplier", rule: equalRule() });
    book.draftExpense(mgr, { serviceId: "cleaning", month: "2027-01", amountMinor: 6000 + bi * 1500, description: "Cleaning January", evidence: `Invoice CO-${bi + 1} (synthetic)`, date: "2027-01-28" });
    const pv = book.previewPeriod(mgr, "2027-01");
    book.publishPeriod(mgr, "2027-01", pv.token, `seed-co-${b.id}`);
    if (bi === 0) book.recordPayment(mgr, { unit: "N1", amountMinor: 1000, date: "2027-02-03", method: "bank", reference: "Bank transfer (synthetic)", key: "seed-co-n1" });
    modsFor(book).config.setPropertyType(mgr, "apartment_building");
    return book;
  });
  const org = Portfolio.initial(CO_ORG, "Demo Management Co.");
  const pf = new Portfolio(org, now);
  for (const b of books) pf.attach(b);
  pf.assignStaff("coadmin", "costaff", ["co-north", "co-south"], "Building manager");
  pf.assignStaff("coadmin", "cofield", ["co-east"], "Field manager");
  return { books, org };
}

export function seedWorkspace(id: WorkspaceId, now: () => string = () => DEMO_NOW): WorkspaceData {
  const t = now();
  if (id === "houses") return { id, books: [seedHouses(now)], sub: { ...Subscription.initial(t), tier: "intelligence" } };
  if (id === "apartment") return { id, books: [seedApartment(now)], sub: { ...Subscription.initial(t), tier: "professional" } };
  const { books, org } = seedCompany(now);
  return { id, books, org, sub: { ...Subscription.initial(t), tier: "business" } };
}
