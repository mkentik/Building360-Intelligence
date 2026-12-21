import { Automation, Book, BuildingConfig, Community, Documents, Energy, Funds, Governance, Maintenance, Occupancy, Procurement, Rotation, Treasury } from "@b360/domain";

export interface Mods {
  config: BuildingConfig; funds: Funds; rotation: Rotation; community: Community; governance: Governance; documents: Documents;
  maintenance: Maintenance; procurement: Procurement; treasury: Treasury; energy: Energy; automation: Automation; occupancy: Occupancy;
}
/** Module objects are thin views over book.ext, so they can be rebuilt around a restored book at any time. */
/** Unguessable invite code: 20 random characters (about 100 bits), no look-alike characters. */
export const randomInviteCode = (): string => {
  const a = new Uint8Array(20); crypto.getRandomValues(a);
  const abc = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return Array.from(a, (x) => abc[x % abc.length]).join("");
};
export const modsFor = (book: Book, inviteCode: () => string = randomInviteCode): Mods => ({
  config: new BuildingConfig(book), funds: new Funds(book), rotation: new Rotation(book), community: new Community(book), governance: new Governance(book),
  documents: new Documents(book), maintenance: new Maintenance(book), procurement: new Procurement(book), treasury: new Treasury(book), energy: new Energy(book),
  automation: new Automation(book), occupancy: new Occupancy(book, inviteCode),
});

