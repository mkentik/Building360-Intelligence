import { describe, expect, it } from "vitest";
import * as domain from "./index";
import { Auth, Gateway, KDF_ITERATIONS, nativeKdf, createBackup, openSealedBackup, parseSealedBackup, sealBackup, sealBackupV1, rewrapBackup, describeBackup, generateRecoveryKey, parseRecoveryKey, recoveryKeyId, csvCell, exportMyData, planErasure, restoreBackup, stageUnitImport, toCsv } from "./security";
import { Treasury } from "./treasury";
import { Subscription } from "./subscription";
import { base32Decode, totp } from "./crypto";
import { makeBook } from "./fixtures";
import { PermissionDenied } from "./errors";

const fastAuth = (clock: { now: string }, state = Auth.initial()) => {
  let n = 0;
  return new Auth(state, () => clock.now, { iterations: 1000, random: (len) => new Uint8Array(len).map(() => n++ % 256) });
};
const sec = (clock: { now: string }) => (Date.parse(clock.now) - (Date.parse(clock.now) % 1000)) / 1000;

describe("authentication and sessions", () => {
  it("hashes passwords, locks out, requires MFA for privileged roles, expires sessions", async () => {
    const clock = { now: "2027-02-10T09:00:00.000Z" };
    const auth = fastAuth(clock);
    await auth.register("maria.manager", "correct horse 42");
    await expect(auth.register("x.user", "short1")).rejects.toThrow(/12/);
    await expect(auth.login("maria.manager", "correct horse 42", ["manager"])).rejects.toThrow(/two-factor/);
    await expect(auth.beginMfa("maria.manager", "not the password 1")).rejects.toThrow(/wrong/);
    const { secret } = await auth.beginMfa("maria.manager", "correct horse 42");
    auth.confirmMfa("maria.manager", totp(base32Decode(secret), sec(clock)));
    await expect(auth.login("maria.manager", "correct horse 42", ["manager"])).rejects.toThrow(/code/);
    const s = await auth.login("maria.manager", "correct horse 42", ["manager"], totp(base32Decode(secret), sec(clock)));
    expect(s.mfa).toBe(true);
    expect(auth.check(s.id).userId).toBe("maria.manager");
    clock.now = "2027-02-10T09:45:00.000Z";
    expect(() => auth.check(s.id)).toThrow(/sign in/);
    for (let i = 0; i < 5; i++) await expect(auth.login("maria.manager", "wrong password 1", ["manager"])).rejects.toThrow(/wrong/);
    await expect(auth.login("maria.manager", "correct horse 42", ["manager"], totp(base32Decode(secret), sec(clock)))).rejects.toThrow(/later/);
    await expect(auth.login("nobody", "x", [])).rejects.toThrow(/wrong user or password/);
  });

  it("a wrong two-step code counts as a failed attempt and locks the account", async () => {
    const clock = { now: "2027-02-10T09:00:00.000Z" };
    const auth = fastAuth(clock);
    await auth.register("tina.treasurer", "correct horse 42");
    const { secret } = await auth.beginMfa("tina.treasurer", "correct horse 42");
    auth.confirmMfa("tina.treasurer", totp(base32Decode(secret), sec(clock)));
    for (let i = 0; i < 5; i++) await expect(auth.login("tina.treasurer", "correct horse 42", ["treasurer"], "000000")).rejects.toThrow(/wrong/);
    await expect(auth.login("tina.treasurer", "correct horse 42", ["treasurer"], totp(base32Decode(secret), sec(clock)))).rejects.toThrow(/later/);
    clock.now = "2027-02-10T09:16:00.000Z"; // lock expired
    await expect(auth.login("tina.treasurer", "correct horse 42", ["treasurer"], totp(base32Decode(secret), sec(clock)))).resolves.toBeTruthy();
  });

  it("stores only a hash of the session token and rejects forged or idle tokens", async () => {
    const clock = { now: "2027-02-10T09:00:00.000Z" };
    const state = Auth.initial();
    const auth = fastAuth(clock, state);
    await auth.register("olga.owner", "correct horse 42");
    const s = await auth.login("olga.owner", "correct horse 42", ["owner"]);
    expect(JSON.stringify(state)).not.toContain(s.id);
    expect(() => auth.check("f".repeat(48))).toThrow(/sign in/);
    expect(auth.isActive("olga.owner")).toBe(true);
    clock.now = "2027-02-10T09:31:00.000Z"; // idle for more than 30 minutes
    expect(auth.isActive("olga.owner")).toBe(false);
    expect(() => auth.check(s.id)).toThrow(/sign in/);
  });

  it("sign-out and password change revoke sessions", async () => {
    const clock = { now: "2027-02-10T09:00:00.000Z" };
    const auth = fastAuth(clock);
    await auth.register("olga.owner", "correct horse 42");
    const a = await auth.login("olga.owner", "correct horse 42", ["owner"]);
    auth.revoke(a.id);
    expect(auth.isActive("olga.owner")).toBe(false);
    const b = await auth.login("olga.owner", "correct horse 42", ["owner"]);
    await expect(auth.changePassword("olga.owner", "wrong password 1", "another pass 99")).rejects.toThrow(/wrong/);
    await expect(auth.changePassword("olga.owner", "correct horse 42", "short")).rejects.toThrow(/12/);
    await auth.changePassword("olga.owner", "correct horse 42", "another pass 99");
    expect(() => auth.check(b.id)).toThrow(/sign in/);
    await expect(auth.login("olga.owner", "correct horse 42", ["owner"])).rejects.toThrow(/wrong/);
    await expect(auth.login("olga.owner", "another pass 99", ["owner"])).resolves.toBeTruthy();
  });

  it("native and pure-JS key derivation agree, and new accounts default to at least 600,000 iterations", async () => {
    const { pbkdf2, toHex } = await import("./crypto");
    expect(toHex(await nativeKdf("correct horse 42", "abcdef", 1000))).toBe(toHex(pbkdf2("correct horse 42", "abcdef", 1000)));
    expect(KDF_ITERATIONS).toBeGreaterThanOrEqual(600_000);
  });
});

describe("trusted core: access guard and system runner", () => {
  it("answers only for users with a live session once bound", async () => {
    const { book, clock } = makeBook();
    const auth = fastAuth(clock as unknown as { now: string });
    expect(book.can("own5", "statement:read:own", "U5")).toBe(true); // before binding: unchanged behaviour
    const gw = new Gateway(auth, () => [book]);
    gw.bind(book);
    expect(book.guarded).toBe(true);
    expect(book.can("own5", "statement:read:own", "U5")).toBe(false); // no session yet
    expect(() => book.unitBalanceFor("own5", "U5")).toThrow(PermissionDenied);
    await auth.register("aud", "correct horse 42");
    await gw.signIn("aud", "correct horse 42");
    expect(book.auditLog("aud").some((e) => e.userId === "own5" && e.outcome === "denied")).toBe(true); // the attempt is on record
  });

  it("a signed-in user is limited to their own permissions, and sign-out closes the book again", async () => {
    const { book, clock } = makeBook();
    const c = clock as unknown as { now: string };
    const auth = fastAuth(c);
    const gw = new Gateway(auth, () => [book]);
    gw.bind(book);
    await auth.register("own5", "correct horse 42");
    const s = await gw.signIn("own5", "correct horse 42");
    expect(book.can("own5", "statement:read:own", "U5")).toBe(true);
    expect(book.can("own5", "statement:read:own", "U2")).toBe(false); // own unit only
    expect(book.can("mgr", "expense:draft")).toBe(false); // someone else's id is useless while only own5 is signed in
    gw.signOut(s.id);
    expect(book.can("own5", "statement:read:own", "U5")).toBe(false);
  });

  it("a privileged user cannot sign in without two-step codes (roles come from the book, not the caller)", async () => {
    const { book, clock } = makeBook();
    const auth = fastAuth(clock as unknown as { now: string });
    const gw = new Gateway(auth, () => [book]);
    await auth.register("mgr", "correct horse 42");
    expect(gw.rolesOf("mgr")).toContain("manager");
    await expect(gw.signIn("mgr", "correct horse 42")).rejects.toThrow(/two-factor/);
  });

  it("the guard can be set once and system access is not reachable from outside", () => {
    const { book } = makeBook();
    book.setAccessGuard(() => true);
    expect(() => book.setAccessGuard(() => false)).toThrow(/already set/);
    expect((book as unknown as Record<string, unknown>)["asSystem"]).toBeUndefined();
    expect((book as unknown as Record<string, unknown>)["systemDepth"]).toBeUndefined();
    expect(Object.keys(domain)).not.toContain("runAsSystem");
    expect(Object.keys(domain)).not.toContain("asSystem");
  });

  it("modules still work through the internal system runner while the book is guarded", async () => {
    const { book, clock } = makeBook();
    const auth = fastAuth(clock as unknown as { now: string });
    const gw = new Gateway(auth, () => [book]);
    gw.bind(book);
    await auth.register("own5", "correct horse 42");
    await gw.signIn("own5", "correct horse 42");
    expect(() => book.summary("mgr")).toThrow(PermissionDenied); // another user's id is refused
    // The treasury reads the unit's debt internally (system runner) after it authorized the signed-in owner.
    const t = new Treasury(book);
    expect(t.createIntent("own5", "U5", 1000).status).toBe("created");
    expect(() => t.createIntent("own5", "U2", 1000)).toThrow(PermissionDenied);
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

describe("plan entitlements are enforced inside the book", () => {
  it("denies gated actions when the plan lacks the feature, never gates core bookkeeping, and is set once", () => {
    const { book, clock } = makeBook();
    const sub = new Subscription({ ...Subscription.initial(clock.now), tier: "free" }, () => clock.now);
    book.setEntitlementGuard((f) => sub.entitled(f));
    expect(() => book.setEntitlementGuard(() => true)).toThrow(/already set/);
    // Free plan: no procurement, reports, energy, AI, portfolio, branding, bulk import or API tokens.
    for (const a of ["quote:read", "rfq:manage", "vendor:manage", "award:approve", "report:read", "meter:manage", "ai:use", "automation:manage", "org:portfolio", "branding:manage", "import:run", "apitoken:manage"] as const) {
      expect(book.can("mgr", a) || book.can("org", a) || book.can("con", a) || book.can("ops", a), a).toBe(false);
    }
    // Core bookkeeping and community keep working on every plan.
    expect(book.can("treas", "payment:record")).toBe(true);
    expect(book.can("own5", "statement:read:own", "U5")).toBe(true);
    expect(book.can("mgr", "expense:draft")).toBe(true);
    sub.simulatePlan("starter");
    expect(book.can("mgr", "rfq:manage")).toBe(true);
    expect(book.can("con", "quote:submit")).toBe(true);
    expect(book.can("mgr", "report:read")).toBe(false); // reports need professional
    sub.simulatePlan("professional");
    expect(book.can("mgr", "report:read")).toBe(true);
    expect(book.can("mgr", "ai:use")).toBe(false); // AI needs intelligence
    sub.simulatePlan("intelligence");
    expect(book.can("mgr", "ai:use")).toBe(true);
    expect(book.can("org", "org:portfolio")).toBe(false); // portfolio needs business
    sub.simulatePlan("business");
    expect(book.can("org", "org:portfolio")).toBe(true);
  });
  it("a denied action throws and is written to the audit log", () => {
    const { book, clock } = makeBook();
    const sub = new Subscription({ ...Subscription.initial(clock.now), tier: "free" }, () => clock.now);
    book.setEntitlementGuard((f) => sub.entitled(f));
    expect(() => book.authorize("mgr", "rfq:manage")).toThrow(PermissionDenied);
    expect(book.auditLog("aud").some((e) => e.action === "rfq:manage" && e.outcome === "denied")).toBe(true);
  });
  it("an expired trial falls back to the free plan", () => {
    const { book, clock } = makeBook();
    const sub = new Subscription({ ...Subscription.initial(clock.now), tier: "free" }, () => clock.now);
    book.setEntitlementGuard((f) => sub.entitled(f));
    sub.simulatePlan("business", 14);
    expect(book.can("mgr", "report:read")).toBe(true);
    clock.now = "2027-03-01T09:00:00Z";
    expect(book.can("mgr", "report:read")).toBe(false);
  });
});

describe("encrypted backup and disaster recovery", () => {
  const pass = "correct horse battery";
  it("seals with a passphrase, restores an identical book and rejects every kind of damage", async () => {
    const { book, clock } = makeBook();
    book.recordPayment("treas", { unit: "U5", amountMinor: 500, date: "2027-02-01", method: "cash", reference: "r", key: "k" });
    await expect(sealBackup(book, "own5", pass, clock.now, { iterations: 1000 })).rejects.toThrow(PermissionDenied);
    await expect(sealBackup(book, "mgr", "short", clock.now, { iterations: 1000 })).rejects.toThrow(/12/);
    const f = await sealBackup(book, "mgr", pass, clock.now, { iterations: 1000 });
    const text = JSON.stringify(f);
    for (const word of ["journals", "payments", "backup-key", "unitId"]) expect(text).not.toContain(word); // ciphertext, not readable JSON. Words of 6+ characters only: a 3-letter word such as "mgr" occurs by chance in about 1 of 10 random base64 ciphertexts
    const r = await openSealedBackup(parseSealedBackup(text), pass, () => clock.now, { orgId: "org-1", buildingId: "b-1" });
    expect(r.unitBalanceFor("mgr", "U5").creditMinor).toBe(500);
    expect(r.reconcile("aud").ok).toBe(true);
    await expect(openSealedBackup(f, "wrong passphrase!", () => clock.now)).rejects.toThrow(/wrong passphrase or damaged/);
    const flip = (x: string) => x.slice(0, 20) + (x[20] === "A" ? "B" : "A") + x.slice(21);
    await expect(openSealedBackup({ ...f, ct: flip(f.ct) }, pass, () => clock.now)).rejects.toThrow(/damaged/);
    await expect(openSealedBackup({ ...f, buildingId: "b-2" }, pass, () => clock.now)).rejects.toThrow(/damaged/); // header is authenticated
    await expect(openSealedBackup(f, pass, () => clock.now, { orgId: "org-1", buildingId: "b-9" })).rejects.toThrow(/another building/);
    expect(() => parseSealedBackup("{not json")).toThrow(/not a backup/);
    expect(() => parseSealedBackup(JSON.stringify({ ...f, slots: [{ ...f.slots[0], iterations: 1 }] }))).toThrow(/not a backup/);
    expect(() => parseSealedBackup(JSON.stringify({ ...f, slots: [] }))).toThrow(/not a backup/);
    expect(() => parseSealedBackup(JSON.stringify({ ...f, format: "x" }))).toThrow(/not a backup/);
  });
  it("uses a new salt and nonce for every backup", async () => {
    const { book, clock } = makeBook();
    const a = await sealBackup(book, "mgr", pass, clock.now, { iterations: 1000 });
    const b = await sealBackup(book, "mgr", pass, clock.now, { iterations: 1000 });
    expect(a.slots[0]?.salt).not.toBe(b.slots[0]?.salt);
    expect(a.iv).not.toBe(b.iv);
    expect(a.ct).not.toBe(b.ct);
  });
});

describe("optional user-held recovery key for backups", () => {
  const pass = "correct horse battery";
  const seal = async (opts: { recoveryKey?: string } = {}) => {
    const { book, clock } = makeBook();
    book.recordPayment("treas", { unit: "U5", amountMinor: 700, date: "2027-02-01", method: "cash", reference: "r", key: "k" });
    return { book, clock, f: await sealBackup(book, "mgr", pass, clock.now, { iterations: 1000, ...opts }) };
  };
  it("generates a 256-bit key with a typing check, in a readable format", () => {
    const k = generateRecoveryKey();
    expect(k).toMatch(/^B360R(-[A-Z2-7]{7}){8}$/);
    expect(parseRecoveryKey(k)).toHaveLength(32);
    expect(parseRecoveryKey(k.toLowerCase().replace(/-/g, " "))).toEqual(parseRecoveryKey(k)); // case, spaces and dashes do not matter
    expect(generateRecoveryKey()).not.toBe(k);
    expect(recoveryKeyId(k)).toMatch(/^[0-9a-f]{12}$/);
    // one wrong character, a missing group and a foreign text are all caught
    const flipped = k.slice(0, 8) + (k[8] === "A" ? "B" : "A") + k.slice(9);
    expect(() => parseRecoveryKey(flipped)).toThrow(/typing mistake/);
    expect(() => parseRecoveryKey(k.slice(0, -8))).toThrow(/incomplete/);
    expect(() => parseRecoveryKey("hello world")).toThrow(/incomplete/);
  });
  it("writes no recovery slot unless the user asks for one", async () => {
    const { f } = await seal();
    expect(f.slots.map((s) => s.kind)).toEqual(["passphrase"]);
    expect(describeBackup(f)).toEqual({ version: 2, hasRecoveryKey: false });
  });
  it("opens with the passphrase alone and with the recovery key alone, never with a wrong one", async () => {
    const key = generateRecoveryKey();
    const { f, clock } = await seal({ recoveryKey: key });
    expect(f.slots.map((s) => s.kind)).toEqual(["passphrase", "recovery"]);
    const viaPass = await openSealedBackup(f, { passphrase: pass }, () => clock.now);
    const viaKey = await openSealedBackup(f, { recoveryKey: key }, () => clock.now);
    expect(viaKey.unitBalanceFor("mgr", "U5").creditMinor).toBe(700);
    expect(viaKey.snapshot().journals).toEqual(viaPass.snapshot().journals);
    expect(viaKey.reconcile("aud").ok).toBe(true);
    await expect(openSealedBackup(f, { recoveryKey: generateRecoveryKey() }, () => clock.now)).rejects.toThrow(/wrong passphrase or damaged/);
    await expect(openSealedBackup(f, { passphrase: "another passphrase" }, () => clock.now)).rejects.toThrow(/wrong passphrase or damaged/);
    // a recovery key text for a file without that key slot fails the same way
    const none = await seal();
    await expect(openSealedBackup(none.f, { recoveryKey: key }, () => clock.now)).rejects.toThrow(/wrong passphrase or damaged/);
    await expect(openSealedBackup(f, { recoveryKey: key.slice(0, -2) }, () => clock.now)).rejects.toThrow(/incomplete/);
  });
  it("keeps the secrets out of the file and out of the audit log", async () => {
    const key = generateRecoveryKey();
    const { f, book } = await seal({ recoveryKey: key });
    const text = JSON.stringify(f);
    expect(text).not.toContain(pass);
    expect(text).not.toContain(key.replace(/-/g, ""));
    expect(text).not.toContain(parseRecoveryKey(key).join(","));
    expect(JSON.stringify(book.snapshot().audit)).not.toContain(key.slice(6, 20));
    expect(text).toContain(recoveryKeyId(key)); // the public id is there, the key is not
  });
  it("refuses a malformed key before anything is written", async () => {
    const { book, clock } = makeBook();
    const before = book.snapshot().audit.length;
    await expect(sealBackup(book, "mgr", pass, clock.now, { iterations: 1000, recoveryKey: "B360R-WRONG" })).rejects.toThrow(/recovery key/);
    expect(book.snapshot().audit.length).toBe(before);
  });
  it("rotates: the new file opens with the new secrets only, the body is not re-encrypted", async () => {
    const oldKey = generateRecoveryKey();
    const newKey = generateRecoveryKey();
    const { f, clock } = await seal({ recoveryKey: oldKey });
    const g = await rewrapBackup(f, { recoveryKey: oldKey }, { passphrase: "a brand new passphrase", recoveryKey: newKey }, { iterations: 1000 });
    expect(g.ct).toBe(f.ct); // same ciphertext: only the key slots changed
    expect(g.iv).toBe(f.iv);
    expect((await openSealedBackup(g, { recoveryKey: newKey }, () => clock.now)).unitBalanceFor("mgr", "U5").creditMinor).toBe(700);
    expect((await openSealedBackup(g, "a brand new passphrase", () => clock.now)).reconcile("aud").ok).toBe(true);
    await expect(openSealedBackup(g, { recoveryKey: oldKey }, () => clock.now)).rejects.toThrow(/wrong passphrase or damaged/);
    await expect(openSealedBackup(g, pass, () => clock.now)).rejects.toThrow(/wrong passphrase or damaged/);
    expect(describeBackup(g).recoveryKeyId).toBe(recoveryKeyId(newKey));
    // dropping the recovery key altogether is also possible
    const h = await rewrapBackup(g, { recoveryKey: newKey }, { passphrase: "a brand new passphrase" }, { iterations: 1000 });
    expect(describeBackup(h).hasRecoveryKey).toBe(false);
    await expect(openSealedBackup(h, { recoveryKey: newKey }, () => clock.now)).rejects.toThrow(/wrong passphrase or damaged/);
    // rotation needs a valid current secret and a strong new passphrase
    await expect(rewrapBackup(f, { recoveryKey: generateRecoveryKey() }, { passphrase: "a brand new passphrase" })).rejects.toThrow(/wrong passphrase or damaged/);
    await expect(rewrapBackup(f, pass, { passphrase: "short" })).rejects.toThrow(/12/);
  });
  it("detects tampering with a key slot, the header or the body", async () => {
    const key = generateRecoveryKey();
    const { f, clock } = await seal({ recoveryKey: key });
    const flip = (x: string) => x.slice(0, 10) + (x[10] === "A" ? "B" : "A") + x.slice(11);
    const slot = f.slots[1];
    if (!slot || slot.kind !== "recovery") throw new Error("setup");
    await expect(openSealedBackup({ ...f, slots: [f.slots[0]!, { ...slot, wrapped: flip(slot.wrapped) }] }, { recoveryKey: key }, () => clock.now)).rejects.toThrow(/damaged/);
    await expect(openSealedBackup({ ...f, createdAt: "2027-01-01T00:00:00Z" }, { recoveryKey: key }, () => clock.now)).rejects.toThrow(/damaged/);
    await expect(openSealedBackup({ ...f, ct: flip(f.ct) }, { recoveryKey: key }, () => clock.now)).rejects.toThrow(/damaged/);
    // the tenant check still applies when the recovery key is used
    await expect(openSealedBackup(f, { recoveryKey: key }, () => clock.now, { orgId: "org-1", buildingId: "b-9" })).rejects.toThrow(/another building/);
  });
  it("still opens RC2 (v1) files with the passphrase and refuses to re-protect them", async () => {
    const { book, clock } = makeBook();
    const v1 = await sealBackupV1(book, "mgr", pass, clock.now, { iterations: 1000 });
    expect(describeBackup(v1)).toEqual({ version: 1, hasRecoveryKey: false });
    expect((await openSealedBackup(v1, pass, () => clock.now)).reconcile("aud").ok).toBe(true);
    await expect(openSealedBackup(v1, { recoveryKey: generateRecoveryKey() }, () => clock.now)).rejects.toThrow(/wrong passphrase or damaged/);
    await expect(rewrapBackup(v1, pass, { passphrase: "a brand new passphrase" })).rejects.toThrow(/only v2/);
  });
  it("needs the backup permission to write a backup with a recovery key", async () => {
    const { book, clock } = makeBook();
    await expect(sealBackup(book, "own5", pass, clock.now, { iterations: 1000, recoveryKey: generateRecoveryKey() })).rejects.toThrow(PermissionDenied);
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
