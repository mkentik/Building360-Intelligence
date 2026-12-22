import { Automation, Book, BuildingConfig, Community, Documents, Energy, Funds, Governance, Maintenance, Occupancy, Onboarding, Procurement, PropertyStructure, Reports, Rotation, Treasury } from "@b360/domain";

export interface Mods {
  config: BuildingConfig; funds: Funds; rotation: Rotation; community: Community; governance: Governance; documents: Documents;
  maintenance: Maintenance; procurement: Procurement; treasury: Treasury; energy: Energy; automation: Automation; occupancy: Occupancy; structure: PropertyStructure; onboarding: Onboarding; reports: Reports;
}
/** Module objects are thin views over book.ext, so they can be rebuilt around a restored book at any time. */
/** Unguessable invite code: 20 random characters (about 100 bits), no look-alike characters. */
export const randomInviteCode = (): string => {
  const a = new Uint8Array(20); crypto.getRandomValues(a);
  const abc = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return Array.from(a, (x) => abc[x % abc.length]).join("");
};
export const modsFor = (book: Book, inviteCode: () => string = randomInviteCode, capacity?: (activeUnits: number) => void): Mods => {
  const rotation = new Rotation(book);
  const structure = new PropertyStructure(book);
  // Keep manager rotation and the plan capacity in step with every applied structure change.
  structure.onApplied((c, userId) => { try { rotation.reconcileSequence(userId, c.input.from); } catch { /* no rotation rights or no policy: nothing to reconcile */ } });
  if (capacity) structure.setCapacityGuard(capacity);
  return build(book, inviteCode, rotation, structure);
};
const build = (book: Book, inviteCode: () => string, rotation: Rotation, structure: PropertyStructure, funds = new Funds(book), treasury = new Treasury(book)): Mods => ({
  config: new BuildingConfig(book), funds, rotation, community: new Community(book), governance: new Governance(book),
  documents: new Documents(book), maintenance: new Maintenance(book), procurement: new Procurement(book), treasury, energy: new Energy(book),
  automation: new Automation(book), occupancy: new Occupancy(book, inviteCode), structure, onboarding: new Onboarding(book),
  reports: new Reports(book, (u) => funds.position(u), (u, y) => treasury.budgetVsActual(u, y)),
});

