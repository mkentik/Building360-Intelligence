/**
 * Profit protection (M47-M50): tiers, entitlements, quotas, AI credits with atomic reserve and
 * reconcile, hard spending caps, rate limits, emergency off switch and an admin cost dashboard.
 * Billing is OFF: no plan can be charged and no paid provider is called in RC1.
 * Prices are the proposed gross EUR/month from business/PRICING.md and are not confirmed.
 */
import { DomainError } from "./errors";

export const TIERS = ["free", "starter", "professional", "intelligence", "business", "enterprise"] as const;
export type Tier = (typeof TIERS)[number];
export interface TierDef { priceMinorMonthly: number; maxUnits: number; maxBuildings: number; storageMb: number; aiCreditsMonthly: number; features: string[] }
const BASE = ["finance", "statements", "payments", "community", "documents", "maintenance", "funds", "rotation", "governance"];
export const TIER_DEFS: Record<Tier, TierDef> = {
  free: { priceMinorMonthly: 0, maxUnits: 8, maxBuildings: 1, storageMb: 100, aiCreditsMonthly: 0, features: BASE },
  starter: { priceMinorMonthly: 499, maxUnits: 12, maxBuildings: 1, storageMb: 500, aiCreditsMonthly: 0, features: [...BASE, "procurement"] },
  professional: { priceMinorMonthly: 999, maxUnits: 30, maxBuildings: 1, storageMb: 2000, aiCreditsMonthly: 20, features: [...BASE, "procurement", "treasury", "reports"] },
  intelligence: { priceMinorMonthly: 1999, maxUnits: 80, maxBuildings: 1, storageMb: 5000, aiCreditsMonthly: 200, features: [...BASE, "procurement", "treasury", "reports", "ai", "energy", "automation"] },
  business: { priceMinorMonthly: 4999, maxUnits: 200, maxBuildings: 10, storageMb: 20000, aiCreditsMonthly: 500, features: [...BASE, "procurement", "treasury", "reports", "ai", "energy", "automation", "portfolio", "branding", "bulk"] },
  enterprise: { priceMinorMonthly: 9999, maxUnits: 600, maxBuildings: 30, storageMb: 50000, aiCreditsMonthly: 1500, features: [...BASE, "procurement", "treasury", "reports", "ai", "energy", "automation", "portfolio", "branding", "bulk", "api", "whitelabel"] },
};
/** Regional price factor in basis points (assumption, to validate). */
export const REGION_FACTOR_BP: Record<string, number> = { GR: 10000, CY: 10000, DE: 11000, GB: 11000, US: 11000 };
export const ANNUAL_MONTHS_CHARGED = 10; // proposal: 2 months free on annual billing, only if margin supports it

export interface Usage { aiCreditsUsed: number; aiCreditsReserved: number; storageBytes: number; apiCalls: number; costMinorEstimated: number }
export interface SubState {
  tier: Tier; billingEnabled: false; trialEndsAt?: string; country: string; annual: boolean;
  hardCapMinor: number; emergencyOff: boolean; month: string; usage: Usage;
  reservations: Record<string, { credits: number; costMinor: number; at: string }>;
  rate: Record<string, number[]>; planRequests: { tier: Tier; at: string; status: "requested-owner-authorization" }[];
}

export class Subscription {
  constructor(private readonly s: SubState, private readonly now: () => string) {}
  static initial(now: string, country = "GR"): SubState {
    return { tier: "free", billingEnabled: false, country, annual: false, hardCapMinor: 0, emergencyOff: false, month: now.slice(0, 7), usage: { aiCreditsUsed: 0, aiCreditsReserved: 0, storageBytes: 0, apiCalls: 0, costMinorEstimated: 0 }, reservations: {}, rate: {}, planRequests: [] };
  }
  get state(): Readonly<SubState> { return this.s; }
  def(): TierDef { return TIER_DEFS[this.s.tier]; }
  private roll() {
    const m = this.now().slice(0, 7);
    if (m !== this.s.month) { this.s.month = m; this.s.usage = { ...this.s.usage, aiCreditsUsed: 0, aiCreditsReserved: 0, apiCalls: 0, costMinorEstimated: 0 }; this.s.reservations = {}; }
  }
  entitled(feature: string): boolean {
    if (this.s.trialEndsAt && this.now() >= this.s.trialEndsAt && this.s.tier !== "free") return TIER_DEFS.free.features.includes(feature);
    return this.def().features.includes(feature);
  }
  checkUnits(units: number, buildings: number) {
    const d = this.def();
    if (units > d.maxUnits || buildings > d.maxBuildings) throw new DomainError("QUOTA_EXCEEDED", `plan ${this.s.tier} allows ${d.maxUnits} units in ${d.maxBuildings} building(s)`);
  }
  addStorage(bytes: number) {
    if (this.s.usage.storageBytes + bytes > this.def().storageMb * 1024 * 1024) throw new DomainError("STORAGE_QUOTA", "storage quota reached; archive or delete non-retained files");
    this.s.usage.storageBytes += bytes;
  }
  /** Sliding-window rate limit per key (e.g. user id + action). */
  rateLimit(key: string, max: number, windowMs: number) {
    const t = Date.parse(this.now());
    const hits = (this.s.rate[key] ?? []).filter((x) => x > t - windowMs);
    if (hits.length >= max) throw new DomainError("RATE_LIMITED", "too many requests; try again later");
    hits.push(t);
    this.s.rate[key] = hits;
  }
  /**
   * Atomic reserve before any costly action: fails closed when the feature is not entitled, the
   * off switch is on, credits are insufficient or the worst-case cost would pass the hard cap.
   */
  reserve(opId: string, credits: number, worstCostMinor: number) {
    this.roll();
    if (this.s.emergencyOff) throw new DomainError("EMERGENCY_OFF", "costly features are switched off");
    if (!this.entitled("ai")) throw new DomainError("NOT_ENTITLED", "AI is not included in this plan");
    if (this.s.reservations[opId]) throw new DomainError("DUPLICATE_OPERATION", "operation already reserved");
    if (!Number.isSafeInteger(credits) || credits < 1 || !Number.isSafeInteger(worstCostMinor) || worstCostMinor < 0) throw new DomainError("INVALID_RESERVATION", "invalid reservation");
    const u = this.s.usage;
    if (u.aiCreditsUsed + u.aiCreditsReserved + credits > this.def().aiCreditsMonthly) throw new DomainError("CREDITS_EXHAUSTED", "monthly AI credits used up");
    const reservedCost = Object.values(this.s.reservations).reduce((a, r) => a + r.costMinor, 0);
    if (u.costMinorEstimated + reservedCost + worstCostMinor > this.s.hardCapMinor) throw new DomainError("HARD_CAP", "this action would pass the monthly spending cap");
    this.s.reservations[opId] = { credits, costMinor: worstCostMinor, at: this.now() };
    u.aiCreditsReserved += credits;
  }
  /** Settles a reservation with the metered actual (never more than reserved). */
  settle(opId: string, actualCredits: number, actualCostMinor: number) {
    const r = this.s.reservations[opId];
    if (!r) throw new DomainError("NOT_FOUND", "reservation not found");
    delete this.s.reservations[opId];
    this.s.usage.aiCreditsReserved -= r.credits;
    this.s.usage.aiCreditsUsed += Math.min(r.credits, Math.max(0, actualCredits));
    this.s.usage.costMinorEstimated += Math.min(r.costMinor, Math.max(0, actualCostMinor));
  }
  release(opId: string) {
    const r = this.s.reservations[opId];
    if (!r) return;
    delete this.s.reservations[opId];
    this.s.usage.aiCreditsReserved -= r.credits;
  }
  setHardCap(minor: number) {
    if (!Number.isSafeInteger(minor) || minor < 0) throw new DomainError("INVALID_CAP", "cap in cents");
    this.s.hardCapMinor = minor;
  }
  setEmergencyOff(on: boolean) { this.s.emergencyOff = on; }
  /** Plan changes are recorded as requests; billing stays off until the owner authorizes it. */
  requestPlan(tier: Tier) {
    if (!TIERS.includes(tier)) throw new DomainError("INVALID_TIER", "unknown tier");
    this.s.planRequests.push({ tier, at: this.now(), status: "requested-owner-authorization" });
    return { charged: false, note: "Billing is disabled in this build. No payment is taken and the plan does not change." };
  }
  /** Demo-only plan switch to explore entitlements; never charges. */
  simulatePlan(tier: Tier, trialDays?: number) {
    if (!TIERS.includes(tier)) throw new DomainError("INVALID_TIER", "unknown tier");
    this.s.tier = tier;
    if (trialDays) this.s.trialEndsAt = new Date(Date.parse(this.now()) + trialDays * 86400000).toISOString();
    else delete this.s.trialEndsAt;
  }
  /** Proposed gross price in cents for display (VAT inclusive, unconfirmed). */
  price(tier: Tier = this.s.tier) {
    const f = REGION_FACTOR_BP[this.s.country] ?? 10000;
    const monthly = Number((BigInt(TIER_DEFS[tier].priceMinorMonthly) * BigInt(f)) / 10000n);
    return { monthlyMinor: monthly, annualMinor: monthly * ANNUAL_MONTHS_CHARGED, confirmed: false };
  }
  /** Admin revenue and cost view (estimates; billing off so revenue is 0). */
  dashboard() {
    this.roll();
    const d = this.def();
    return {
      tier: this.s.tier, billingEnabled: false, revenueMinor: 0, estimatedCostMinor: this.s.usage.costMinorEstimated, hardCapMinor: this.s.hardCapMinor,
      aiCredits: { used: this.s.usage.aiCreditsUsed, reserved: this.s.usage.aiCreditsReserved, included: d.aiCreditsMonthly },
      storage: { usedBytes: this.s.usage.storageBytes, quotaBytes: d.storageMb * 1024 * 1024 }, emergencyOff: this.s.emergencyOff,
      planRequests: [...this.s.planRequests],
    };
  }
}
