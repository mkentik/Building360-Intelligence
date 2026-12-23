/**
 * Building configuration (M01/M02/M03): property type, structures, unit types, facilities, groups,
 * regional settings, and module enablement. Nothing is assumed: an elevator, heating, a pool or a garden
 * exist only if configured, and navigation and workflows read `enabledModules()`.
 */
import type { Book } from "./book";
import { DomainError } from "./errors";
import { Module, clone, req, text } from "./module";

export const PROPERTY_TYPES = ["apartment_building", "house_complex", "multi_building_complex", "commercial", "mixed_use"] as const;
export type PropertyType = (typeof PROPERTY_TYPES)[number];
export const UNIT_TYPES = ["apartment", "house", "shop", "office", "parking", "storage", "other"] as const;
export type UnitType = (typeof UNIT_TYPES)[number];
export const FACILITY_KINDS = [
  "elevator", "central_heating", "pool", "garden", "common_lighting", "parking", "solar_pv", "ev_charging", "gym", "security", "water_tank", "generator", "roof_terrace", "custom",
] as const;
export type FacilityKind = (typeof FACILITY_KINDS)[number];

export interface Facility { id: string; kind: FacilityKind; name: string; active: boolean; optional: boolean; structureId?: string; bookable: boolean }
export interface Structure { id: string; name: string }
export interface UnitGroup { id: string; name: string; units: string[] }
export interface RegionalSettings { country: string; currency: string; locale: "el-GR" | "en-GB" | "en-US" | "de-DE" | "fr-FR"; timezone: string; dateFormat: "dd/mm/yyyy" | "yyyy-mm-dd" | "mm/dd/yyyy"; vatRateBp: number }
export interface UnitProfile { type: UnitType; structureId?: string; floor?: number; areaM2?: number; category?: string }
export interface ConfigState {
  propertyType: PropertyType;
  structures: Structure[];
  unitProfiles: Record<string, UnitProfile>;
  facilities: Facility[];
  groups: UnitGroup[];
  regional: RegionalSettings;
  disabledModules: string[];
}

export const REGION_PACKS: Record<string, RegionalSettings> = {
  GR: { country: "GR", currency: "EUR", locale: "el-GR", timezone: "Europe/Athens", dateFormat: "dd/mm/yyyy", vatRateBp: 2400 },
  CY: { country: "CY", currency: "EUR", locale: "el-GR", timezone: "Asia/Nicosia", dateFormat: "dd/mm/yyyy", vatRateBp: 1900 },
  GB: { country: "GB", currency: "GBP", locale: "en-GB", timezone: "Europe/London", dateFormat: "dd/mm/yyyy", vatRateBp: 2000 },
  DE: { country: "DE", currency: "EUR", locale: "de-DE", timezone: "Europe/Berlin", dateFormat: "dd/mm/yyyy", vatRateBp: 1900 },
  US: { country: "US", currency: "USD", locale: "en-US", timezone: "America/New_York", dateFormat: "mm/dd/yyyy", vatRateBp: 0 },
};

/** Modules that are always available, and modules that depend on configuration. */
export const CORE_MODULES = ["home", "finance", "statements", "payments", "funds", "community", "documents", "maintenance", "procurement", "governance", "rotation", "reports", "settings"] as const;
export type ModuleKey = (typeof CORE_MODULES)[number] | "elevator" | "heating" | "pool" | "garden" | "bookings" | "parking" | "energy" | "ev" | "portfolio";

export class BuildingConfig extends Module<ConfigState> {
  constructor(book: Book) {
    super(book, "config", () => ({
      propertyType: "apartment_building", structures: [{ id: "S1", name: "Main" }], unitProfiles: {}, facilities: [], groups: [], regional: clone(REGION_PACKS["GR"] as RegionalSettings), disabledModules: [],
    }));
  }
  view() {
    return clone(this.st);
  }
  setPropertyType(userId: string, t: PropertyType, structures?: Structure[]) {
    this.need(userId, "building:configure");
    req(PROPERTY_TYPES.includes(t), "INVALID_TYPE", "unknown property type");
    if (structures) {
      req(structures.length > 0 && new Set(structures.map((s) => s.id)).size === structures.length, "INVALID_STRUCTURES", "structures need unique ids");
      for (const s of structures) text(s.name, "structure name", 80);
      this.st.structures = clone(structures);
    }
    req(t !== "multi_building_complex" || this.st.structures.length >= 2, "INVALID_STRUCTURES", "a multi-building complex needs at least two buildings");
    this.st.propertyType = t;
    this.done(userId, "config.type", t);
  }
  setUnitProfile(userId: string, unit: string, p: UnitProfile) {
    this.need(userId, "building:configure", unit);
    req(this.book.unitCodes().includes(unit), "NOT_FOUND", "unknown unit");
    req(UNIT_TYPES.includes(p.type), "INVALID_TYPE", "unknown unit type");
    req(!p.structureId || this.st.structures.some((s) => s.id === p.structureId), "NOT_FOUND", "unknown structure");
    req(p.areaM2 === undefined || (Number.isSafeInteger(p.areaM2) && p.areaM2 > 0), "INVALID_AREA", "area must be a positive integer of m²");
    this.st.unitProfiles[unit] = clone(p);
    this.done(userId, "config.unit", unit);
  }
  addFacility(userId: string, f: Omit<Facility, "id">): Facility {
    this.need(userId, "building:configure");
    req(FACILITY_KINDS.includes(f.kind), "INVALID_KIND", "unknown facility kind");
    req(!f.structureId || this.st.structures.some((s) => s.id === f.structureId), "NOT_FOUND", "unknown structure");
    const fac: Facility = { ...clone(f), name: text(f.name, "facility name", 80), id: this.id("FAC") };
    this.st.facilities.push(fac);
    this.done(userId, "config.facility.add", fac.id, { kind: f.kind });
    return clone(fac);
  }
  setFacilityActive(userId: string, id: string, active: boolean) {
    this.need(userId, "building:configure", id);
    const f = this.st.facilities.find((x) => x.id === id);
    if (!f) throw new DomainError("NOT_FOUND", "facility not found");
    f.active = active;
    this.done(userId, active ? "config.facility.on" : "config.facility.off", id);
  }
  defineGroup(userId: string, name: string, units: string[]): UnitGroup {
    this.need(userId, "building:configure");
    const known = this.book.unitCodes();
    req(units.length > 0 && units.every((u) => known.includes(u)), "INVALID_GROUP", "a group needs known units");
    const g: UnitGroup = { id: this.id("GRP"), name: text(name, "group name", 80), units: [...new Set(units)] };
    this.st.groups.push(g);
    this.done(userId, "config.group", g.id);
    return clone(g);
  }
  applyRegion(userId: string, country: string) {
    this.need(userId, "building:configure");
    const pack = REGION_PACKS[country];
    if (!pack) throw new DomainError("NOT_FOUND", "no regional pack for this country");
    this.st.regional = clone(pack);
    this.done(userId, "config.region", country);
  }
  setModuleDisabled(userId: string, key: string, disabled: boolean) {
    this.need(userId, "building:configure");
    req(!["home", "finance", "settings"].includes(key), "REQUIRED_MODULE", "core finance modules cannot be hidden");
    this.st.disabledModules = disabled ? [...new Set([...this.st.disabledModules, key])] : this.st.disabledModules.filter((k) => k !== key);
    this.done(userId, "config.module", key, { disabled: disabled ? 1 : 0 });
  }
  /** Units for an obligation scope: individual, group, structure (building) or the whole complex. */
  unitsFor(scope: { kind: "unit"; unit: string } | { kind: "group"; id: string } | { kind: "structure"; id: string } | { kind: "complex" }): string[] {
    const all = this.book.unitCodes();
    if (scope.kind === "complex") return all;
    if (scope.kind === "unit") { req(all.includes(scope.unit), "NOT_FOUND", "unknown unit"); return [scope.unit]; }
    if (scope.kind === "group") { const g = this.st.groups.find((x) => x.id === scope.id); if (!g) throw new DomainError("NOT_FOUND", "group not found"); return [...g.units]; }
    const u = all.filter((c) => this.st.unitProfiles[c]?.structureId === scope.id);
    req(u.length > 0, "EMPTY_SCOPE", "no units are assigned to this building");
    return u;
  }
  hasFacility(kind: FacilityKind): boolean {
    return this.st.facilities.some((f) => f.kind === kind && f.active);
  }
  /** Navigation adapts to the actual configuration. */
  enabledModules(): ModuleKey[] {
    const m: ModuleKey[] = [...CORE_MODULES];
    if (this.hasFacility("elevator")) m.push("elevator");
    if (this.hasFacility("central_heating")) m.push("heating");
    if (this.hasFacility("pool")) m.push("pool");
    if (this.hasFacility("garden")) m.push("garden");
    if (this.st.facilities.some((f) => f.active && f.bookable)) m.push("bookings");
    if (this.hasFacility("parking")) m.push("parking");
    if (this.hasFacility("solar_pv") || this.hasFacility("common_lighting")) m.push("energy");
    if (this.hasFacility("ev_charging")) m.push("ev");
    if (this.st.propertyType === "multi_building_complex") m.push("portfolio");
    return m.filter((k) => !this.st.disabledModules.includes(k));
  }
  /** Maintenance task templates only for equipment that exists. */
  maintenanceTemplates(): { facilityId: string; task: string; everyMonths: number }[] {
    const T: Partial<Record<FacilityKind, [string, number][]>> = {
      elevator: [["Elevator monthly service", 1], ["Elevator annual certification", 12]],
      central_heating: [["Boiler service before season", 12], ["Burner emissions check", 12]],
      pool: [["Pool water quality check", 1], ["Pool pump service", 6]],
      garden: [["Garden irrigation check", 3], ["Tree pruning", 12]],
      common_lighting: [["Common lighting inspection", 6]],
      solar_pv: [["PV panel cleaning", 6], ["Inverter check", 12]],
      generator: [["Generator test run", 1]],
      water_tank: [["Water tank cleaning", 12]],
      ev_charging: [["EV charger inspection", 12]],
    };
    return this.st.facilities.filter((f) => f.active).flatMap((f) => (T[f.kind] ?? []).map(([task, everyMonths]) => ({ facilityId: f.id, task, everyMonths })));
  }
}
