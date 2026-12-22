import { describe, expect, it } from "vitest";
import { Book, canonical, fingerprint, type RuleInput } from "./book";
import { DomainError, PermissionDenied } from "./errors";
import { ACTIONS, ROLES, ROLE_ACTIONS, type Action, type Role } from "./permissions";
import type { Unit } from "./types";

const MIL = [150, 150, 125, 125, 125, 125, 100, 100];
const units: Unit[] = MIL.map((m, i) => ({ code: `U${i + 1}`, ownerLabel: `Owner ${i + 1}`, weights: { mil: m } }));
const equalRule = (over: Partial<RuleInput> = {}): RuleInput => ({
  effectiveFrom: "2027-01-01", split: { kind: "single", method: { kind: "equal" } }, denominator: { kind: "eligible" },
  exclusions: [], excludeManagerUnits: false, midPeriod: "reject", rotateRemainder: false, evidence: "General assembly 2026-12-10", ...over,
});
const sharesRule = (over: Partial<RuleInput> = {}): RuleInput => equalRule({ split: { kind: "single", method: { kind: "weighted", weight: "mil" } }, denominator: { kind: "fixedTotal", total: 1000 }, ...over });

const mem = (userId: string, role: Role, unit?: string) => ({ userId, role, validFrom: "2026-01-01", ...(unit ? { unit } : {}) });
function make(clockRef = { now: "2027-02-10T09:00:00Z" }) {
  const book = Book.create(
    {
      orgId: "org-1", buildingId: "b-1", name: "Demo", units,
      memberships: [mem("mgr", "manager"), mem("treas", "treasurer"), mem("aud", "auditor"), mem("dep", "deputy"), mem("org", "org_admin"), mem("ops", "platform_ops"), mem("con", "contractor"), mem("vot", "committee_voter"),
        mem("own5", "owner", "U5"), mem("own2", "owner", "U2"), mem("ten2", "tenant", "U2")],
    },
    () => clockRef.now,
  );
  return { book, clock: clockRef };
}
function seeded() {
  const { book, clock } = make();
  book.setManagerTerms("mgr", [
    { holder: "U1 owner", excludedUnits: ["U1"], startsInclusive: "2027-01-01", endsExclusive: "2027-02-01" },
    { holder: "U3 owner", excludedUnits: ["U3"], startsInclusive: "2027-02-01", endsExclusive: "2027-03-01" },
  ]);
  book.defineService("mgr", { id: "manager-fee", labels: { el: "Αμοιβή διαχειριστή", en: "Manager fee" }, category: "management", payer: "owner", payableTo: "manager", rule: equalRule({ excludeManagerUnits: true }) });
  book.defineService("mgr", { id: "cleaning", labels: { el: "Καθαριότητα", en: "Cleaning" }, category: "operations", payer: "owner", payableTo: "supplier", rule: equalRule() });
  book.defineService("mgr", { id: "garden", labels: { el: "Κήπος", en: "Garden" }, category: "operations", payer: "owner", payableTo: "supplier", rule: sharesRule() });
  book.addRecurring("mgr", { serviceId: "manager-fee", amountMinor: 6000, description: "Manager compensation", startsMonth: "2027-01" });
  return { book, clock };
}
const janFee = (b: Book) => { b.generateRecurring("mgr", "2027-01"); const pv = b.previewPeriod("mgr", "2027-01"); return b.publishPeriod("mgr", "2027-01", pv.token, "pub-jan"); };

describe("8-house scenario (EUR 60 manager compensation)", () => {
  it("splits into 6 x 8.57 and one 8.58, U1 pays nothing", () => {
    const { book } = seeded();
    book.generateRecurring("mgr", "2027-01");
    const pv = book.previewPeriod("mgr", "2027-01");
    expect(pv.totalsByUnit).toEqual({ U1: 0, U2: 858, U3: 857, U4: 857, U5: 857, U6: 857, U7: 857, U8: 857 });
    expect(Object.values(pv.totalsByUnit).reduce((a, b) => a + b, 0)).toBe(6000);
    expect(pv.exemptions).toHaveLength(1);
  });
  it("posts no zero-value charge or journal line for the exempt unit", () => {
    const { book } = seeded();
    janFee(book);
    expect(book.charges("mgr", "U1")).toHaveLength(0);
    expect(book.journals("mgr").some((j) => j.lines.some((l) => l.account === "ar:U1"))).toBe(false);
    expect(book.journals("mgr").every((j) => j.lines.every((l) => l.debit + l.credit > 0))).toBe(true);
  });
  it("shows EUR 0.00 and the reason on the exempt statement and records an audit entry", () => {
    const { book } = seeded();
    janFee(book);
    const st = book.statement("mgr", "U1", "2027-01");
    const line = st.lines[0];
    expect(st.lines).toHaveLength(1);
    expect(line?.status).toBe("exempt");
    expect(line?.amountMinor).toBe(0);
    expect(line?.exempt?.code).toBe("manager");
    expect(line?.exempt?.reason.length).toBeGreaterThan(3);
    expect(st.totalDueMinor).toBe(0);
    const audit = book.auditLog("mgr").filter((a) => a.action === "charge.exempt");
    expect(audit).toHaveLength(1);
    expect(audit[0]?.detail?.["unit"]).toBe("U1");
  });
  it("manager changes at the month boundary: February excludes U3, not U1", () => {
    const { book } = seeded();
    janFee(book);
    book.generateRecurring("mgr", "2027-02");
    const pv = book.previewPeriod("mgr", "2027-02");
    expect(pv.totalsByUnit["U3"]).toBe(0);
    expect(pv.totalsByUnit["U1"]).toBe(858);
    expect(Object.values(pv.totalsByUnit).reduce((a, b) => a + b, 0)).toBe(6000);
  });
  it("partial payment of 100.00 on charges 85/95/120/80 pays oldest first, leaves 280.00", () => {
    const { book } = seeded();
    book.importOpeningBalances("mgr", [{ unit: "U5", amountMinor: 8500 }], "2026-12-01", "open-a");
    book.importOpeningBalances("mgr", [{ unit: "U5", amountMinor: 9500 }], "2026-12-05", "open-b");
    book.importOpeningBalances("mgr", [{ unit: "U5", amountMinor: 12000 }], "2026-12-10", "open-c");
    book.importOpeningBalances("mgr", [{ unit: "U5", amountMinor: 8000 }], "2026-12-15", "open-d");
    const { payment, receipt } = book.recordPayment("treas", { unit: "U5", amountMinor: 10000, date: "2027-02-09", method: "bank", reference: "IBAN ref 1", key: "p1" });
    expect(payment.allocations.map((a) => a.amountMinor)).toEqual([8500, 1500]);
    expect(receipt.balanceAfterMinor).toBe(28000);
    expect(receipt.settlement).toBe("partial");
    expect(book.unitBalanceFor("mgr", "U5").outstandingMinor).toBe(28000);
    expect(book.reconcile("mgr")).toEqual({ ok: true, problems: [] });
  });
});

describe("publishing", () => {
  it("is idempotent for the same key and request", () => {
    const { book } = seeded();
    book.generateRecurring("mgr", "2027-01");
    const pv = book.previewPeriod("mgr", "2027-01");
    const a = book.publishPeriod("mgr", "2027-01", pv.token, "k1");
    const n = book.journals("mgr").length;
    const b = book.publishPeriod("mgr", "2027-01", pv.token, "k1");
    expect(b).toEqual(a);
    expect(book.journals("mgr").length).toBe(n);
  });
  it("rejects the same key with a different request", () => {
    const { book } = seeded();
    book.generateRecurring("mgr", "2027-01");
    const pv = book.previewPeriod("mgr", "2027-01");
    book.publishPeriod("mgr", "2027-01", pv.token, "k1");
    expect(() => book.publishPeriod("mgr", "2027-01", pv.token, "k1", "2027-01-20")).toThrow(/different request/);
  });
  it("rejects a duplicate publish with a new key", () => {
    const { book } = seeded();
    janFee(book);
    expect(() => book.publishPeriod("mgr", "2027-01", "x", "k2")).toThrowError(expect.objectContaining({ code: "PERIOD_ALREADY_PUBLISHED" }));
  });
  it("rejects a stale preview after an expense changes", () => {
    const { book } = seeded();
    book.generateRecurring("mgr", "2027-01");
    const pv = book.previewPeriod("mgr", "2027-01");
    book.draftExpense("mgr", { serviceId: "cleaning", month: "2027-01", amountMinor: 12000, description: "Cleaning Jan", evidence: "Invoice 77", date: "2027-01-20" });
    expect(() => book.publishPeriod("mgr", "2027-01", pv.token, "k3")).toThrowError(expect.objectContaining({ code: "STALE_PREVIEW" }));
  });
  it("requires an idempotency key", () => {
    const { book } = seeded();
    book.generateRecurring("mgr", "2027-01");
    const pv = book.previewPeriod("mgr", "2027-01");
    expect(() => book.publishPeriod("mgr", "2027-01", pv.token, "")).toThrowError(expect.objectContaining({ code: "IDEMPOTENCY_KEY_REQUIRED" }));
  });
  it("generates recurring expenses once per month", () => {
    const { book } = seeded();
    expect(book.generateRecurring("mgr", "2027-01")).toHaveLength(1);
    expect(book.generateRecurring("mgr", "2027-01")).toHaveLength(0);
  });
  it("requires evidence for exceptional expenses and refuses disabled services", () => {
    const { book } = seeded();
    expect(() => book.draftExpense("mgr", { serviceId: "cleaning", month: "2027-02", amountMinor: 100, description: "x", evidence: " ", date: "2027-02-01" })).toThrowError(expect.objectContaining({ code: "EVIDENCE_REQUIRED" }));
    book.setServiceEnabled("mgr", "cleaning", false);
    expect(() => book.draftExpense("mgr", { serviceId: "cleaning", month: "2027-02", amountMinor: 100, description: "x", evidence: "inv", date: "2027-02-01" })).toThrowError(expect.objectContaining({ code: "SERVICE_DISABLED" }));
  });
  it("splits an exceptional mixed 50/50 expense (equal + shares) exactly", () => {
    const { book } = seeded();
    book.defineService("mgr", { id: "roof", labels: { el: "Στέγη", en: "Roof repair" }, category: "repair", payer: "owner", payableTo: "supplier",
      rule: equalRule({ split: { kind: "mixed", components: [{ id: "eq", parts: 1, method: { kind: "equal" } }, { id: "sh", parts: 1, method: { kind: "weighted", weight: "mil" } }] }, denominator: { kind: "fixedTotal", total: 1000 } }) });
    book.draftExpense("mgr", { serviceId: "roof", month: "2027-02", amountMinor: 123457, description: "Roof", evidence: "Assembly 2027-01-20", date: "2027-02-02" });
    const pv = book.previewPeriod("mgr", "2027-02");
    expect(Object.values(pv.totalsByUnit).reduce((a, b) => a + b, 0)).toBe(123457);
  });
  it("rule versions apply by date and cannot reach published periods", () => {
    const { book } = seeded();
    janFee(book);
    expect(() => book.addRuleVersion("mgr", "cleaning", equalRule({ effectiveFrom: "2027-01-01" }))).toThrowError(expect.objectContaining({ code: "RETROACTIVE_RULE" }));
    book.addRuleVersion("mgr", "cleaning", sharesRule({ effectiveFrom: "2027-03-01" }));
    book.draftExpense("mgr", { serviceId: "cleaning", month: "2027-02", amountMinor: 8000, description: "Feb", evidence: "inv", date: "2027-02-05" });
    expect(book.previewPeriod("mgr", "2027-02").totalsByUnit["U1"]).toBe(1000); // still the equal rule in February
  });
  it("manager terms cannot be changed under a published period", () => {
    const { book } = seeded();
    janFee(book);
    expect(() => book.setManagerTerms("mgr", [{ holder: "x", excludedUnits: ["U2"], startsInclusive: "2027-01-01", endsExclusive: "2027-02-01" }])).toThrowError(expect.objectContaining({ code: "TERMS_LOCKED" }));
  });
});

describe("payments, receipts, reversals and immutability", () => {
  function owing() {
    const s = seeded();
    janFee(s.book);
    return s;
  }
  it("issues a full-settlement receipt with balance 0", () => {
    const { book } = owing();
    const r = book.recordPayment("treas", { unit: "U3", amountMinor: 857, date: "2027-02-09", method: "cash", reference: "cash desk", key: "pf" });
    expect(r.receipt.settlement).toBe("full");
    expect(r.receipt.balanceAfterMinor).toBe(0);
    expect(book.statement("mgr", "U3", "2027-01").lines[0]?.status).toBe("paid");
  });
  it("keeps overpayment as credit, and applies it only on request", () => {
    const { book } = owing();
    const r = book.recordPayment("treas", { unit: "U3", amountMinor: 1000, date: "2027-02-09", method: "bank", reference: "ref", key: "po" });
    expect(r.receipt.unappliedMinor).toBe(143);
    expect(book.unitBalanceFor("mgr", "U3").creditMinor).toBe(143);
    book.generateRecurring("mgr", "2027-02");
    const pv = book.previewPeriod("mgr", "2027-02");
    book.publishPeriod("mgr", "2027-02", pv.token, "pub-feb");
    expect(book.unitBalanceFor("mgr", "U1").creditMinor).toBe(0);
    expect(book.reconcile("mgr").ok).toBe(true);
  });
  it("rejects future-dated payments and replays by idempotency key", () => {
    const { book } = owing();
    expect(() => book.recordPayment("treas", { unit: "U3", amountMinor: 100, date: "2027-03-01", method: "bank", reference: "r", key: "pfut" })).toThrowError(expect.objectContaining({ code: "FUTURE_DATE" }));
    const a = book.recordPayment("treas", { unit: "U3", amountMinor: 100, date: "2027-02-09", method: "bank", reference: "r", key: "pk" });
    const b = book.recordPayment("treas", { unit: "U3", amountMinor: 100, date: "2027-02-09", method: "bank", reference: "r", key: "pk" });
    expect(b.payment.id).toBe(a.payment.id);
    expect(book.payments("mgr", "U3")).toHaveLength(1);
  });
  it("reversal links the original, restores the balance and keeps both records", () => {
    const { book } = owing();
    const { payment } = book.recordPayment("treas", { unit: "U4", amountMinor: 857, date: "2027-02-09", method: "bank", reference: "r", key: "pr" });
    const before = book.journals("mgr").length;
    book.reversePayment("treas", payment.id, "bounced", "rv1");
    expect(book.unitBalanceFor("mgr", "U4").outstandingMinor).toBe(857);
    expect(book.journals("mgr").length).toBe(before + 1);
    const rev = book.journals("mgr").at(-1);
    expect(rev?.reverses).toBeDefined();
    expect(book.receipts("mgr", "U4")[0]?.voided).toBe(true);
    expect(book.reconcile("mgr").ok).toBe(true);
    expect(() => book.reversePayment("treas", payment.id, "again", "rv2")).toThrowError(expect.objectContaining({ code: "ALREADY_REVERSED" }));
  });
  it("a charge with active payments cannot be reversed; an unpaid one can", () => {
    const { book } = owing();
    book.recordPayment("treas", { unit: "U5", amountMinor: 100, date: "2027-02-09", method: "bank", reference: "r", key: "pc" });
    const c5 = book.charges("mgr", "U5")[0]!;
    expect(() => book.reverseCharge("mgr", c5.id, "wrong", "rc1")).toThrowError(expect.objectContaining({ code: "CHARGE_HAS_PAYMENTS" }));
    const c6 = book.charges("mgr", "U6")[0]!;
    book.reverseCharge("mgr", c6.id, "billed in error", "rc2");
    expect(book.unitBalanceFor("mgr", "U6").outstandingMinor).toBe(0);
    expect(book.reconcile("mgr").ok).toBe(true);
  });
  it("history is deeply frozen and cannot be mutated through returned data", () => {
    const { book } = owing();
    const j = book.journals("mgr")[0]!;
    expect(Object.isFrozen(j)).toBe(true);
    expect(() => { (j.lines as unknown as { debit: number }[])[0]!.debit = 1; }).toThrow();
    const snap = book.snapshot();
    snap.charges[0]!.amountMinor = 1;
    expect(book.charges("mgr", "U2")[0]?.amountMinor).toBe(858);
  });
  it("snapshot and restore keep the full state and verify history", () => {
    const { book, clock } = owing();
    const restored = Book.restore(book.snapshot(), () => clock.now);
    expect(restored.statement("mgr", "U2", "2027-01").totalDueMinor).toBe(858);
    expect(restored.reconcile("mgr").ok).toBe(true);
    const bad = book.snapshot();
    bad.journals[0]!.lines[0]!.debit += 1;
    expect(() => Book.restore(bad, () => clock.now)).toThrowError(expect.objectContaining({ code: "INTEGRITY_FAILED" }));
  });
  it("trial balance is balanced", () => {
    const { book } = owing();
    book.recordPayment("treas", { unit: "U2", amountMinor: 500, date: "2027-02-09", method: "bank", reference: "r", key: "tb" });
    expect(book.trialBalance("aud").balanced).toBe(true);
  });
});

describe("roles and permissions (deny by default)", () => {
  it("has all 10 roles and every role has an entry", () => {
    expect(ROLES).toHaveLength(10);
    for (const r of ROLES) expect(ROLE_ACTIONS[r]).toBeDefined();
  });
  it("matches the role x action matrix for every membership in the book", () => {
    const { book } = make();
    const users: Record<string, Role> = { mgr: "manager", treas: "treasurer", aud: "auditor", dep: "deputy", org: "org_admin", ops: "platform_ops", con: "contractor", vot: "committee_voter" };
    for (const [u, role] of Object.entries(users)) for (const a of ACTIONS) {
      if (a.endsWith(":own")) continue;
      expect(book.can(u, a as Action), `${role} ${a}`).toBe(ROLE_ACTIONS[role].includes(a as Action));
    }
  });
  it("unknown users and platform_ops have no financial access", () => {
    const { book } = make();
    for (const a of ACTIONS) if (a !== "platform:operate") { expect(book.can("nobody", a)).toBe(false); expect(book.can("ops", a)).toBe(false); }
  });
  it("denied actions throw PermissionDenied and write an audit entry", () => {
    const { book } = seeded();
    expect(() => book.draftExpense("own5", { serviceId: "cleaning", month: "2027-02", amountMinor: 100, description: "x", evidence: "e", date: "2027-02-01" })).toThrow(PermissionDenied);
    expect(book.auditLog("mgr").some((a) => a.outcome === "denied" && a.userId === "own5")).toBe(true);
  });
  it("a resident sees only their own unit's statement, receipts and balance", () => {
    const { book } = seeded();
    janFee(book);
    expect(book.statement("own5", "U5", "2027-01").totalDueMinor).toBe(857);
    expect(book.statement("ten2", "U2", "2027-01").totalDueMinor).toBe(858);
    for (const fn of [() => book.statement("own5", "U2", "2027-01"), () => book.unitBalanceFor("own5", "U2"), () => book.receipts("own5", "U2"), () => book.charges("own5", "U2")]) expect(fn).toThrow(PermissionDenied);
    expect(() => book.unitBalances("own5")).toThrow(PermissionDenied);
    expect(() => book.journals("own5")).toThrow(PermissionDenied);
    expect(() => book.summary("own5")).toThrow(PermissionDenied);
  });
  it("committee voter sees aggregates only, no unit debt", () => {
    const { book } = seeded();
    janFee(book);
    expect(book.summary("vot").billedMinor).toBe(6000);
    expect(() => book.statement("vot", "U2", "2027-01")).toThrow(PermissionDenied);
    expect(() => book.unitBalances("vot")).toThrow(PermissionDenied);
  });
  it("deputy drafts and previews but cannot publish, pay or approve rules", () => {
    const { book } = seeded();
    book.generateRecurring("dep", "2027-01");
    const pv = book.previewPeriod("dep", "2027-01");
    expect(() => book.publishPeriod("dep", "2027-01", pv.token, "kd")).toThrow(PermissionDenied);
    expect(() => book.addRuleVersion("dep", "cleaning", equalRule({ effectiveFrom: "2027-06-01" }))).toThrow(PermissionDenied);
  });
  it("treasurer records payments but cannot publish or change rules; auditor is read-only", () => {
    const { book } = seeded();
    janFee(book);
    expect(() => book.publishPeriod("treas", "2027-02", "x", "kt")).toThrow(PermissionDenied);
    expect(() => book.recordPayment("aud", { unit: "U2", amountMinor: 1, date: "2027-02-01", method: "cash", reference: "r", key: "ka" })).toThrow(PermissionDenied);
    expect(book.reconcile("aud").ok).toBe(true);
  });
  it("membership is effective-dated and expires", () => {
    const { book, clock } = make();
    book.grantMembership("mgr", { userId: "temp", role: "treasurer", validFrom: "2027-02-01", validTo: "2027-02-12" });
    expect(book.can("temp", "payment:record")).toBe(true);
    clock.now = "2027-02-12T00:00:00Z";
    expect(book.can("temp", "payment:record")).toBe(false);
  });
  it("a subject cannot grant or revoke their own membership, and grant rules apply", () => {
    const { book } = make();
    expect(() => book.grantMembership("mgr", { userId: "mgr", role: "manager", validFrom: "2027-01-01" })).toThrow(PermissionDenied);
    expect(() => book.grantMembership("mgr", { userId: "x", role: "org_admin", validFrom: "2027-01-01" })).toThrow(PermissionDenied);
    expect(() => book.grantMembership("mgr", { userId: "x", role: "platform_ops", validFrom: "2027-01-01" })).toThrow(PermissionDenied);
    expect(() => book.grantMembership("treas", { userId: "x", role: "tenant", validFrom: "2027-01-01", unit: "U1" })).toThrow(PermissionDenied);
    const id = book.snapshot().memberships.find((m) => m.userId === "mgr")!.id;
    expect(() => book.revokeMembership("mgr", id, "2027-03-01")).toThrow(PermissionDenied);
    expect(() => book.grantMembership("mgr", { userId: "o9", role: "owner", validFrom: "2027-01-01" })).toThrowError(expect.objectContaining({ code: "UNIT_REQUIRED" }));
  });
  it("delegation works only for delegable actions", () => {
    const { book } = make();
    book.grantMembership("mgr", { userId: "d2", role: "deputy", validFrom: "2027-01-01", delegated: ["period:publish"] });
    expect(book.can("d2", "period:publish")).toBe(true);
    expect(() => book.grantMembership("mgr", { userId: "d3", role: "deputy", validFrom: "2027-01-01", delegated: ["member:manage"] })).toThrowError(expect.objectContaining({ code: "NOT_DELEGABLE" }));
  });
});

describe("tenant isolation", () => {
  it("two books with the same unit names never share access or data", () => {
    const a = make().book;
    const bState = Book.create({ orgId: "org-2", buildingId: "b-2", name: "Other", units, memberships: [mem("mgr2", "manager"), mem("own5", "owner", "U9")] }, () => "2027-02-10T09:00:00Z");
    expect(a.can("mgr2", "period:publish")).toBe(false);
    expect(bState.can("mgr", "period:publish")).toBe(false);
    expect(() => bState.statement("own5", "U5", "2027-01")).toThrow(PermissionDenied); // own5 is U9 in book B
    expect(() => a.recordPayment("mgr2", { unit: "U5", amountMinor: 1, date: "2027-02-01", method: "cash", reference: "r", key: "x" })).toThrow(PermissionDenied);
  });
  it("a membership scoped to another org or building is ignored", () => {
    const s = make().book.snapshot();
    s.memberships.push({ id: "M-X", userId: "intruder", role: "manager", orgId: "org-OTHER", buildingId: "b-1", validFrom: "2026-01-01" });
    s.memberships.push({ id: "M-Y", userId: "intruder2", role: "manager", orgId: "org-1", buildingId: "b-OTHER", validFrom: "2026-01-01" });
    const b = Book.restore(s, () => "2027-02-10T09:00:00Z");
    expect(b.can("intruder", "period:publish")).toBe(false);
    expect(b.can("intruder2", "period:publish")).toBe(false);
  });
});

describe("helpers", () => {
  it("canonical JSON ignores key order and undefined; fingerprint is stable", () => {
    expect(canonical({ b: 1, a: [2, { d: 1, c: undefined }] })).toBe(canonical({ a: [2, { d: 1 }], b: 1 }));
    expect(fingerprint("abc")).toBe(fingerprint("abc"));
    expect(fingerprint("abc")).not.toBe(fingerprint("abd"));
    expect(DomainError).toBeDefined();
  });
  describe("shared expense reference (server-computed share posted once per building)", () => {
    const share = (b: Book, id: string, amountMinor = 6667) => b.draftExpense("mgr", { serviceId: "cleaning", month: "2027-02", amountMinor, description: "Shared roof", evidence: `shared:${id}`, date: "2027-02-10", sharedRef: { sharedId: id } });
    it("stores the reference and refuses a second post of the same share", () => {
      const { book } = seeded();
      const e = share(book, "sx-2027-02-cx1-10000");
      expect(e.sharedRef).toEqual({ sharedId: "sx-2027-02-cx1-10000" });
      expect(() => share(book, "sx-2027-02-cx1-10000")).toThrowError(expect.objectContaining({ code: "SHARED_ALREADY_POSTED" }));
      expect(share(book, "sx-2027-02-cx1-20000", 100).sharedRef?.sharedId).toBe("sx-2027-02-cx1-20000");
    });
    it("refuses malformed ids and keeps plain expenses free of a reference", () => {
      const { book } = seeded();
      for (const bad of ["", "short", "has space in it", "x".repeat(81), "semi;colon;id"]) expect(() => share(book, bad)).toThrowError(expect.objectContaining({ code: "INVALID_SHARED_REF" }));
      const plain = book.draftExpense("mgr", { serviceId: "cleaning", month: "2027-02", amountMinor: 100, description: "x", evidence: "inv", date: "2027-02-10" });
      expect("sharedRef" in plain).toBe(false);
    });
    it("survives a snapshot round trip", () => {
      const { book } = seeded();
      share(book, "sx-2027-02-cx1-10000");
      const again = Book.restore(JSON.parse(JSON.stringify(book.snapshot())), () => "2027-02-10T09:00:00Z");
      expect(again.snapshot().expenses.some((x) => x.sharedRef?.sharedId === "sx-2027-02-cx1-10000")).toBe(true);
    });
  });
  describe("register evidence: manager compensation routing, any rule, expense dates, adjustments", () => {
    it("M12-03: the published fee is owed to the manager role, exactly EUR 60", () => {
      const { book } = seeded();
      janFee(book);
      expect(book.accountBalance("payable:manager", "credit")).toBe(6000);
      expect(book.accountBalance("payable:supplier", "credit")).toBe(0);
    });
    it("M12-05: the fee can use a weighted rule and still adds up to the cent", () => {
      const { book } = seeded();
      book.defineService("mgr", { id: "fee-w", labels: { el: "Αμοιβή", en: "Fee weighted" }, category: "management", payer: "owner", payableTo: "manager", rule: sharesRule({ excludeManagerUnits: true, denominator: { kind: "eligible" } }) });
      book.draftExpense("mgr", { serviceId: "fee-w", month: "2027-02", amountMinor: 6000, description: "Fee", evidence: "Contract 5", date: "2027-03-02" });
      const pv = book.previewPeriod("mgr", "2027-02");
      const total = Object.values(pv.totalsByUnit).reduce((a, b) => a + b, 0);
      expect(total).toBe(6000);
      expect(pv.totalsByUnit["U3"] ?? 0).toBe(0); // the February manager's unit pays nothing
    });
    it("M07-05: the expense date and the billing month are separate", () => {
      const { book } = seeded();
      const e = book.draftExpense("mgr", { serviceId: "cleaning", month: "2027-02", amountMinor: 1000, description: "Late invoice", evidence: "Inv 9", date: "2027-01-28" });
      expect(e.period).toBe("2027-02");
      expect(e.date).toBe("2027-01-28");
    });
    it("M08-07: an adjustment adds to the unit balance, needs a reason and is idempotent", () => {
      const { book } = seeded();
      const before = book.unitBalanceFor("mgr", "U2").outstandingMinor;
      expect(() => book.postAdjustment("mgr", { unit: "U2", amountMinor: 500, reason: " ", key: "adj-0" })).toThrowError(expect.objectContaining({ code: "REASON_REQUIRED" }));
      const id = book.postAdjustment("mgr", { unit: "U2", amountMinor: 500, reason: "Meter correction", key: "adj-1" });
      expect(book.postAdjustment("mgr", { unit: "U2", amountMinor: 500, reason: "Meter correction", key: "adj-1" })).toBe(id);
      expect(book.unitBalanceFor("mgr", "U2").outstandingMinor).toBe(before + 500);
      expect(book.reconcile("mgr").ok).toBe(true);
      book.reverseCharge("mgr", id, "Wrong unit", "adj-rev-1");
      expect(book.unitBalanceFor("mgr", "U2").outstandingMinor).toBe(before);
    });
  });
});
