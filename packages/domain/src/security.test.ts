import { describe, expect, it } from "vitest";
import { Auth, createBackup, csvCell, exportMyData, planErasure, restoreBackup, stageUnitImport, toCsv } from "./security";
import { Subscription } from "./subscription";
import { base32Decode, totp } from "./crypto";
import { makeBook } from "./fixtures";
import { PermissionDenied } from "./errors";

describe("authentication and sessions", () => {
  it("hashes passwords, locks out, requires MFA for privileged roles, expires sessions", () => {
    const clock = { now: "2027-02-10T09:00:00.000Z" };
    let n = 0;
    const auth = new Auth(Auth.initial(), () => clock.now, (len) => new Uint8Array(len).map(() => n++ % 256));
    auth.register("maria.manager", "correct horse 42");
    expect(() => auth.register("x.user", "short1")).toThrow(/12/);
    expect(() => auth.login("maria.manager", "correct horse 42", ["manager"])).toThrow(/two-factor/);
    const { secret } = auth.beginMfa("maria.manager");
    const sec = () => (Date.parse(clock.now) - (Date.parse(clock.now) % 1000)) / 1000;
    auth.confirmMfa("maria.manager", totp(base32Decode(secret), sec()));
    expect(() => auth.login("maria.manager", "correct horse 42", ["manager"])).toThrow(/code/);
    const s = auth.login("maria.manager", "correct horse 42", ["manager"], totp(base32Decode(secret), sec()));
    expect(s.mfa).toBe(true);
    expect(auth.check(s.id).userId).toBe("maria.manager");
    clock.now = "2027-02-10T09:45:00.000Z";
    expect(() => auth.check(s.id)).toThrow(/sign in/);
    for (let i = 0; i < 5; i++) expect(() => auth.login("maria.manager", "wrong password 1", ["manager"])).toThrow(/wrong/);
    expect(() => auth.login("maria.manager", "correct horse 42", ["manager"], totp(base32Decode(secret), sec()))).toThrow(/later/);
    expect(() => auth.login("nobody", "x", [])).toThrow(/wrong user or password/);
  });
});

describe("backup and restore", () => {
  it("restores an identical book and fails closed on tampering, wrong key or wrong tenant", () => {
    const { book, clock } = makeBook();
    book.recordPayment("treas", { unit: "U5", amountMinor: 500, date: "2027-02-01", method: "cash", reference: "r", key: "k" });
    expect(() => createBackup(book, "own5", "k1", clock.now)).toThrow(PermissionDenied);
    const b = createBackup(book, "mgr", "backup-key-1", clock.now);
    const r = restoreBackup(b, "backup-key-1", () => clock.now, { orgId: "org-1", buildingId: "b-1" });
    expect(r.unitBalanceFor("mgr", "U5").creditMinor).toBe(500);
    expect(r.reconcile("aud").ok).toBe(true);
    expect(() => restoreBackup({ ...b, payload: b.payload.replace("500", "900") }, "backup-key-1", () => clock.now)).toThrow(/checksum/);
    expect(() => restoreBackup(b, "other-key", () => clock.now)).toThrow(/signature/);
    expect(() => restoreBackup(b, "backup-key-1", () => clock.now, { orgId: "org-1", buildingId: "b-2" })).toThrow(/another building/);
  });
});

describe("privacy, import and export", () => {
  it("exports only the requester's own unit data and keeps financial records on erasure", () => {
    const { book } = makeBook();
    const d = exportMyData(book, "own5");
    expect(d.units).toEqual(["U5"]);
    expect(JSON.stringify(d)).not.toContain('"U2"');
    expect(planErasure(book, "own5").retained.join(" ")).toMatch(/financial retention/);
  });
  it("CSV export neutralises formulas", () => {
    expect(csvCell("=HYPERLINK(\"x\")")).toBe("\"'=HYPERLINK(\"\"x\"\")\"");
    expect(csvCell("-5")).toBe("'-5");
    expect(toCsv([["a", "+1"], ["b,c", 2]])).toBe("a,'+1\n\"b,c\",2");
  });
  it("staged import reports every error before anything changes", () => {
    const { book } = makeBook();
    expect(stageUnitImport(book, "code,mil\nU1,150\nU9,x").errors).toEqual(["line 3: unknown unit U9", "line 3: mil must be a whole number"]);
    expect(stageUnitImport(book, "code,mil\nU1,150").errors).toEqual([]);
  });
});

describe("profit protection", () => {
  it("AI is off on free; reserve/settle respects credits and the hard cap; billing never charges", () => {
    const clock = { now: "2027-02-10T09:00:00Z" };
    const sub = new Subscription(Subscription.initial(clock.now), () => clock.now);
    expect(() => sub.reserve("op1", 1, 0)).toThrow(/not included/);
    expect(sub.requestPlan("intelligence")).toMatchObject({ charged: false });
    expect(sub.state.tier).toBe("free");
    sub.simulatePlan("intelligence");
    expect(() => sub.reserve("op1", 1, 5)).toThrow(/cap/);
    sub.setHardCap(100);
    sub.reserve("op1", 2, 60);
    expect(() => sub.reserve("op1", 1, 1)).toThrow(/already/);
    expect(() => sub.reserve("op2", 1, 50)).toThrow(/cap/);
    sub.settle("op1", 1, 10);
    expect(sub.dashboard().aiCredits).toEqual({ used: 1, reserved: 0, included: 200 });
    expect(sub.dashboard().estimatedCostMinor).toBe(10);
    sub.setEmergencyOff(true);
    expect(() => sub.reserve("op3", 1, 1)).toThrow(/switched off/);
    expect(() => sub.checkUnits(81, 1)).toThrow(/80 units/);
    expect(sub.price("professional")).toEqual({ monthlyMinor: 999, annualMinor: 9990, confirmed: false });
    for (let i = 0; i < 3; i++) sub.rateLimit("u1:ai", 3, 60000);
    expect(() => sub.rateLimit("u1:ai", 3, 60000)).toThrow(/too many/);
    clock.now = "2027-03-01T00:00:00Z";
    expect(sub.dashboard().aiCredits.used).toBe(0);
  });
});
