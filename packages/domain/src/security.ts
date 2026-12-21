/**
 * Security services (M51-M54): local accounts with PBKDF2 hashes, lockout, sessions with expiry and
 * revocation, TOTP MFA required for privileged roles, privacy requests (GDPR export, erasure with
 * financial-retention exceptions), signed backups with fail-closed restore, staged imports with
 * rollback and CSV export with a formula-injection guard.
 * The demo runs locally; a production server must re-implement these checks server-side with RLS.
 */
import { Book, runAsSystem } from "./book";
import { DomainError } from "./errors";
import { base32Decode, base32Encode, hmacSha256Hex, safeEqual, sha256, sha256Hex, toHex, utf8, verifyTotp } from "./crypto";
import type { BookState } from "./types";
import type { Clock } from "./book";

export interface Account { userId: string; salt: string; hash: string; iterations: number; failed: number; lockedUntil?: string; mfaSecret?: string; mfaEnabled: boolean }
/** Persisted sessions store only a SHA-256 of the bearer token, never the token itself. */
export interface Session { id: string; userId: string; createdAt: string; lastSeen: string; expiresAt: string; mfa: boolean; revoked?: boolean }
export interface AuthState { accounts: Account[]; sessions: Session[] }
export const PRIVILEGED = ["platform_ops", "org_admin", "manager", "treasurer"];
/** Default work factor for new accounts (OWASP 2023: 600,000 for PBKDF2-HMAC-SHA256). Each account stores its own count. */
export const KDF_ITERATIONS = 600_000;
export const IDLE_MS = 30 * 60000;
export const SESSION_MS = 12 * 3600000;
const MAX_FAILED = 5;
const LOCK_MS = 15 * 60000;

/** Password key derivation. The native version uses WebCrypto (fast, off the JavaScript heap). */
export type Kdf = (password: string, salt: string, iterations: number) => Promise<Uint8Array>;
export const nativeKdf: Kdf = async (password, salt, iterations) => {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new DomainError("NO_CRYPTO", "this device has no secure cryptography; sign-in is unavailable");
  const key = await subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: new TextEncoder().encode(salt), iterations }, key, 256);
  return new Uint8Array(bits);
};
const sha = (id: string) => sha256Hex(`b360-session:${id}`);
const rnd = (n: number) => globalThis.crypto.getRandomValues(new Uint8Array(n));

export interface AuthOptions { kdf?: Kdf; iterations?: number; random?: (n: number) => Uint8Array }

export class Auth {
  private readonly kdf: Kdf;
  private readonly iterations: number;
  private readonly random: (n: number) => Uint8Array;
  constructor(private readonly s: AuthState, private readonly now: () => string, opts: AuthOptions = {}) {
    this.kdf = opts.kdf ?? nativeKdf;
    this.iterations = opts.iterations ?? KDF_ITERATIONS;
    this.random = opts.random ?? rnd;
  }
  static initial(): AuthState { return { accounts: [], sessions: [] }; }
  hasAccount(userId: string): boolean { return this.s.accounts.some((a) => a.userId === userId); }
  mfaEnabled(userId: string): boolean { return this.s.accounts.find((a) => a.userId === userId)?.mfaEnabled === true; }
  async register(userId: string, password: string): Promise<void> {
    if (!/^[a-z0-9][a-z0-9._-]{2,63}$/.test(userId)) throw new DomainError("INVALID_USER", "invalid user id");
    Auth.checkPassword(password);
    if (this.hasAccount(userId)) throw new DomainError("EXISTS", "account exists");
    const salt = toHex(this.random(16));
    this.s.accounts.push({ userId, salt, hash: toHex(await this.kdf(password, salt, this.iterations)), iterations: this.iterations, failed: 0, mfaEnabled: false });
  }
  static checkPassword(password: string): void {
    if (password.length < 12 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) throw new DomainError("WEAK_PASSWORD", "at least 12 characters with letters and digits");
  }
  /** Returns a session. Privileged users need two-step codes. Generic errors avoid user enumeration. */
  async login(userId: string, password: string, roles: string[], totpCode?: string): Promise<Session> {
    const a = this.s.accounts.find((x) => x.userId === userId);
    const t = this.now();
    if (a?.lockedUntil && Date.parse(t) < Date.parse(a.lockedUntil)) throw new DomainError("LOCKED", "too many attempts; try again later");
    // Unknown users cost the same time as known ones.
    const derived = await this.kdf(password, a?.salt ?? "00000000000000000000000000000000", a?.iterations ?? this.iterations);
    const ok = !!a && safeEqual(toHex(derived), a.hash);
    const fail = (): never => {
      if (a) { a.failed += 1; if (a.failed >= MAX_FAILED) { a.lockedUntil = new Date(Date.parse(t) + LOCK_MS).toISOString(); a.failed = 0; } }
      throw new DomainError("BAD_CREDENTIALS", "wrong user or password");
    };
    if (!a || !ok) return fail();
    const privileged = roles.some((r) => PRIVILEGED.includes(r));
    if (privileged && !a.mfaEnabled) throw new DomainError("MFA_SETUP_REQUIRED", "set up two-factor authentication first");
    let mfa = false;
    if (a.mfaEnabled) {
      if (!totpCode) throw new DomainError("MFA_REQUIRED", "enter your authenticator code");
      if (!verifyTotp(base32Decode(a.mfaSecret as string), totpCode, (Date.parse(t) - (Date.parse(t) % 1000)) / 1000)) return fail();
      mfa = true;
    }
    a.failed = 0;
    const raw = toHex(this.random(24));
    const s: Session = { id: sha(raw), userId, createdAt: t, lastSeen: t, expiresAt: new Date(Date.parse(t) + SESSION_MS).toISOString(), mfa };
    this.s.sessions.push(s);
    return { ...s, id: raw };
  }
  /**
   * MFA enrolment. The account password must be proven again, so a stolen session cannot replace the secret.
   * The secret is shown once and counts only after a valid code.
   */
  async beginMfa(userId: string, password: string): Promise<{ secret: string; uri: string }> {
    const a = this.s.accounts.find((x) => x.userId === userId);
    if (!a || !safeEqual(toHex(await this.kdf(password, a.salt, a.iterations)), a.hash)) throw new DomainError("BAD_CREDENTIALS", "wrong user or password");
    if (a.mfaEnabled) throw new DomainError("MFA_ALREADY", "two-factor authentication is already on");
    a.mfaSecret = base32Encode(this.random(20));
    return { secret: a.mfaSecret, uri: `otpauth://totp/Building360:${encodeURIComponent(userId)}?secret=${a.mfaSecret}&issuer=Building360` };
  }
  confirmMfa(userId: string, code: string) {
    const a = this.s.accounts.find((x) => x.userId === userId);
    if (!a?.mfaSecret) throw new DomainError("NOT_FOUND", "no enrolment in progress");
    const t = Date.parse(this.now());
    if (!verifyTotp(base32Decode(a.mfaSecret), code, (t - (t % 1000)) / 1000)) throw new DomainError("BAD_CODE", "wrong code");
    a.mfaEnabled = true;
  }
  async changePassword(userId: string, oldPassword: string, newPassword: string): Promise<void> {
    const a = this.s.accounts.find((x) => x.userId === userId);
    if (!a || !safeEqual(toHex(await this.kdf(oldPassword, a.salt, a.iterations)), a.hash)) throw new DomainError("BAD_CREDENTIALS", "wrong user or password");
    Auth.checkPassword(newPassword);
    a.salt = toHex(this.random(16));
    a.iterations = this.iterations;
    a.hash = toHex(await this.kdf(newPassword, a.salt, a.iterations));
    this.revokeAll(userId); // every device signs in again
  }
  private valid(s: Session, t: string): boolean {
    return !s.revoked && Date.parse(t) < Date.parse(s.expiresAt) && Date.parse(t) - Date.parse(s.lastSeen) <= IDLE_MS;
  }
  /** Validates a session token and records activity. Throws when expired, idle too long, revoked or unknown. */
  check(token: string): Session {
    const id = sha(token);
    const s = this.s.sessions.find((x) => x.id === id);
    const t = this.now();
    if (!s || !this.valid(s, t)) throw new DomainError("SESSION_INVALID", "please sign in again");
    s.lastSeen = t;
    return { ...s, id: token };
  }
  /** Who holds this token? Null if it is unknown, expired, idle or revoked. Records nothing. */
  peek(token: string): string | null {
    const id = sha(token);
    const s = this.s.sessions.find((x) => x.id === id);
    return s && this.valid(s, this.now()) ? s.userId : null;
  }
  /** Read-only check used by the access guard: true if this user has a live session. Records nothing. */
  isActive(userId: string): boolean {
    const t = this.now();
    return this.s.sessions.some((x) => x.userId === userId && this.valid(x, t));
  }
  revoke(token: string) { const id = sha(token); const s = this.s.sessions.find((x) => x.id === id); if (s) s.revoked = true; }
  revokeAll(userId: string) { for (const s of this.s.sessions) if (s.userId === userId) s.revoked = true; }
  /** Drops sessions that can no longer be used. */
  prune() { const t = this.now(); this.s.sessions = this.s.sessions.filter((x) => this.valid(x, t)); }
}

/**
 * The trusted entry point for sign-in. The only way to get a user id that the books accept:
 * after `bind`, a book answers only for users that hold a live session issued here.
 * In RC2 this runs in the same process as the screens. A production server runs the same code next to the database.
 */
export class Gateway {
  constructor(readonly auth: Auth, private readonly books: () => Book[]) {}
  bind(book: Book): void { book.setAccessGuard((userId) => this.auth.isActive(userId)); }
  rolesOf(userId: string): string[] { return [...new Set(this.books().flatMap((b) => b.rolesOf(userId)))]; }
  signIn(userId: string, password: string, totpCode?: string): Promise<Session> { return this.auth.login(userId, password, this.rolesOf(userId), totpCode); }
  signOut(token: string): void { this.auth.revoke(token); }
}

/** Backups: canonical JSON + SHA-256 + HMAC with a backup key. Restore fails closed on any mismatch. */
export interface Backup { format: "b360-backup-v1"; createdAt: string; orgId: string; buildingId: string; sha256: string; hmac: string; payload: string }
export function createBackup(book: Book, userId: string, key: string, now: string): Backup {
  book.authorize(userId, "backup:manage");
  const payload = JSON.stringify(book.snapshot());
  const info = book.info();
  book.audit(userId, "backup.create", info.buildingId);
  return { format: "b360-backup-v1", createdAt: now, orgId: info.orgId, buildingId: info.buildingId, sha256: sha256Hex(payload), hmac: hmacSha256Hex(key, payload), payload };
}
export function restoreBackup(b: Backup, key: string, clock: Clock, expect?: { orgId: string; buildingId: string }): Book {
  if (b.format !== "b360-backup-v1") throw new DomainError("BACKUP_FORMAT", "unknown backup format");
  if (sha256Hex(b.payload) !== b.sha256) throw new DomainError("BACKUP_CORRUPT", "checksum mismatch");
  if (!safeEqual(hmacSha256Hex(key, b.payload), b.hmac)) throw new DomainError("BACKUP_UNTRUSTED", "signature mismatch");
  const state = JSON.parse(b.payload) as BookState;
  if (expect && (state.orgId !== expect.orgId || state.buildingId !== expect.buildingId)) throw new DomainError("BACKUP_TENANT", "backup belongs to another building");
  return Book.restore(state, clock);
}

/**
 * Encrypted backup file, format v2 (RC3).
 *
 * The backup body is encrypted with a random 64-byte master key M (first 32 bytes: AES-256-GCM key, last 32 bytes:
 * HMAC key that signs the inner backup). M never leaves the file in clear. It is wrapped once per "slot":
 *   - a passphrase slot: PBKDF2-HMAC-SHA256 stretches the passphrase into the wrapping key;
 *   - an optional recovery slot: a random 256-bit recovery key the USER holds (HKDF-SHA256 gives the wrapping key).
 * Either secret opens the file. There is no master key, no hidden slot and no server copy: the application never
 * stores a passphrase or a recovery key. Header fields are bound as GCM additional data, so changing the tenant or
 * date fails decryption. A wrong secret and a damaged file look the same on purpose.
 * Rotation re-wraps M under new secrets without touching the body (`rewrapBackup`). Files in format v1 (RC2, one
 * passphrase) can still be opened.
 */
export interface SealedBackupV1 { format: "b360-backup-enc-v1"; createdAt: string; orgId: string; buildingId: string; salt: string; iterations: number; iv: string; ct: string }
export interface PassphraseSlot { kind: "passphrase"; salt: string; iterations: number; iv: string; wrapped: string }
export interface RecoverySlot { kind: "recovery"; keyId: string; salt: string; iv: string; wrapped: string }
export interface SealedBackupV2 { format: "b360-backup-enc-v2"; createdAt: string; orgId: string; buildingId: string; slots: (PassphraseSlot | RecoverySlot)[]; iv: string; ct: string }
export type SealedBackup = SealedBackupV1 | SealedBackupV2;
/** What the user presents to open a backup: the passphrase or the recovery key text. */
export type BackupSecret = string | { passphrase: string } | { recoveryKey: string };
export const BACKUP_PASSPHRASE_MIN = 12;
const b64 = (u: Uint8Array) => btoa(Array.from(u, (c) => String.fromCharCode(c)).join(""));
const unb64 = (s: string): Uint8Array<ArrayBuffer> => { const bin = atob(s); const out = new Uint8Array(new ArrayBuffer(bin.length)); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out; };
const subtleOf = (): SubtleCrypto => {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new DomainError("NO_CRYPTO", "this device has no secure cryptography");
  return subtle;
};
const aadOfV1 = (h: Pick<SealedBackupV1, "format" | "createdAt" | "orgId" | "buildingId" | "salt" | "iterations">) => new TextEncoder().encode(JSON.stringify([h.format, h.createdAt, h.orgId, h.buildingId, h.salt, h.iterations]));
async function backupKeysV1(pass: string, salt: string, iterations: number): Promise<{ aes: CryptoKey; hmacKey: string }> {
  const subtle = subtleOf();
  const base = await subtle.importKey("raw", new TextEncoder().encode(pass), "PBKDF2", false, ["deriveBits"]);
  const bits = new Uint8Array(await subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: unb64(salt), iterations }, base, 512));
  const aes = await subtle.importKey("raw", bits.slice(0, 32), "AES-GCM", false, ["encrypt", "decrypt"]);
  return { aes, hmacKey: toHex(bits.slice(32)) };
}

/* ---- recovery key: 256 random bits, shown once to the user, never stored by the application ---- */
const RK_PREFIX = "B360R";
const RK_CHECK_CHARS = 4;
const checkChars = (key: Uint8Array) => base32Encode(sha256(new Uint8Array([...utf8("b360-recovery-check"), ...key]))).slice(0, RK_CHECK_CHARS);
/** A new recovery key as text: `B360R-` and eight groups of seven characters. The last four characters are a typing check. */
export function generateRecoveryKey(random: (n: number) => Uint8Array = rnd): string {
  const key = random(32);
  const body = base32Encode(key) + checkChars(key); // 52 + 4 characters
  const groups = body.match(/.{1,7}/g) ?? [];
  return `${RK_PREFIX}-${groups.join("-")}`;
}
/** Reads a recovery key typed or pasted by the user. Case, spaces and dashes do not matter. A typing mistake is detected. */
export function parseRecoveryKey(text: string): Uint8Array {
  const clean = text.toUpperCase().replace(/[\s-]/g, "");
  const body = clean.startsWith(RK_PREFIX) && /^[A-Z2-7]*$/.test(clean.slice(RK_PREFIX.length)) ? clean.slice(RK_PREFIX.length) : "";
  if (body.length !== 52 + RK_CHECK_CHARS) throw new DomainError("RECOVERY_KEY_INVALID", "the recovery key is incomplete or has wrong characters");
  const key = base32Decode(body.slice(0, 52)).slice(0, 32);
  if (key.length !== 32 || !safeEqual(checkChars(key), body.slice(52))) throw new DomainError("RECOVERY_KEY_INVALID", "the recovery key has a typing mistake");
  return key;
}
/** Short public identifier of a recovery key (not secret): lets the user see which key a backup file expects. */
export const recoveryKeyId = (text: string): string => toHex(sha256(new Uint8Array([...utf8("b360-recovery-id"), ...parseRecoveryKey(text)]))).slice(0, 12);

const slotAad = (f: Pick<SealedBackupV2, "format" | "createdAt" | "orgId" | "buildingId">, s: PassphraseSlot | RecoverySlot) =>
  new TextEncoder().encode(JSON.stringify([f.format, s.kind, f.createdAt, f.orgId, f.buildingId, s.salt, s.kind === "passphrase" ? s.iterations : s.keyId]));
const bodyAad = (f: Pick<SealedBackupV2, "format" | "createdAt" | "orgId" | "buildingId">) => new TextEncoder().encode(JSON.stringify([f.format, f.createdAt, f.orgId, f.buildingId]));
async function wrapKey(secret: { passphrase: string } | { recoveryKey: Uint8Array }, salt: string, iterations: number): Promise<CryptoKey> {
  const subtle = subtleOf();
  if ("passphrase" in secret) {
    const base = await subtle.importKey("raw", new TextEncoder().encode(secret.passphrase), "PBKDF2", false, ["deriveKey"]);
    return subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: unb64(salt), iterations }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  }
  const ikm = await subtle.importKey("raw", new Uint8Array(secret.recoveryKey), "HKDF", false, ["deriveKey"]);
  return subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: unb64(salt), info: new TextEncoder().encode("b360 backup recovery wrap v1") }, ikm, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
async function makeSlot(head: Pick<SealedBackupV2, "format" | "createdAt" | "orgId" | "buildingId">, master: Uint8Array, secret: { passphrase: string; iterations: number } | { recoveryKey: string }): Promise<PassphraseSlot | RecoverySlot> {
  const salt = b64(rnd(16));
  const iv = rnd(12);
  let slot: PassphraseSlot | RecoverySlot;
  let key: CryptoKey;
  if ("passphrase" in secret) {
    if (secret.passphrase.length < BACKUP_PASSPHRASE_MIN) throw new DomainError("WEAK_PASSPHRASE", `at least ${BACKUP_PASSPHRASE_MIN} characters`);
    slot = { kind: "passphrase", salt, iterations: secret.iterations, iv: b64(iv), wrapped: "" };
    key = await wrapKey({ passphrase: secret.passphrase }, salt, secret.iterations);
  } else {
    slot = { kind: "recovery", keyId: recoveryKeyId(secret.recoveryKey), salt, iv: b64(iv), wrapped: "" };
    key = await wrapKey({ recoveryKey: parseRecoveryKey(secret.recoveryKey) }, salt, 0);
  }
  const wrapped = new Uint8Array(await subtleOf().encrypt({ name: "AES-GCM", iv, additionalData: slotAad(head, slot) }, key, new Uint8Array(master)));
  return { ...slot, wrapped: b64(wrapped) };
}
const normSecret = (s: BackupSecret): { passphrase: string } | { recoveryKey: string } => (typeof s === "string" ? { passphrase: s } : s);
/** Unwraps M with the user's secret. Any failure is one generic error. */
async function unwrapMaster(f: SealedBackupV2, secret: BackupSecret): Promise<Uint8Array> {
  const sec = normSecret(secret);
  let candidates: (PassphraseSlot | RecoverySlot)[];
  let key: (slot: PassphraseSlot | RecoverySlot) => Promise<CryptoKey>;
  if ("recoveryKey" in sec) {
    const bytes = parseRecoveryKey(sec.recoveryKey); // a typing mistake is reported as such (the check is local, not a secret oracle)
    const id = recoveryKeyId(sec.recoveryKey);
    candidates = f.slots.filter((s): s is RecoverySlot => s.kind === "recovery" && s.keyId === id);
    key = (s) => wrapKey({ recoveryKey: bytes }, s.salt, 0);
  } else {
    candidates = f.slots.filter((s) => s.kind === "passphrase");
    key = (s) => wrapKey({ passphrase: sec.passphrase }, s.salt, (s as PassphraseSlot).iterations);
  }
  for (const s of candidates) {
    try {
      const m = new Uint8Array(await subtleOf().decrypt({ name: "AES-GCM", iv: unb64(s.iv), additionalData: slotAad(f, s) }, await key(s), unb64(s.wrapped)));
      if (m.length === 64) return m;
    } catch { /* try the next slot */ }
  }
  throw new DomainError("BACKUP_DECRYPT", "wrong passphrase or damaged file");
}
export interface SealOptions { iterations?: number; /** Optional user-held recovery key (from generateRecoveryKey). Adds a second slot. */ recoveryKey?: string }
export async function sealBackup(book: Book, userId: string, passphrase: string, now: string, opts: SealOptions = {}): Promise<SealedBackupV2> {
  if (passphrase.length < BACKUP_PASSPHRASE_MIN) throw new DomainError("WEAK_PASSPHRASE", `at least ${BACKUP_PASSPHRASE_MIN} characters`);
  if (opts.recoveryKey !== undefined) parseRecoveryKey(opts.recoveryKey); // reject a bad key before anything is written
  const iterations = opts.iterations ?? KDF_ITERATIONS;
  const master = rnd(64);
  const inner = createBackup(book, userId, toHex(master.slice(32)), now); // checks backup:manage and writes the audit entry
  const head = { format: "b360-backup-enc-v2" as const, createdAt: inner.createdAt, orgId: inner.orgId, buildingId: inner.buildingId };
  const slots = [await makeSlot(head, master, { passphrase, iterations })];
  if (opts.recoveryKey !== undefined) slots.push(await makeSlot(head, master, { recoveryKey: opts.recoveryKey }));
  const iv = rnd(12);
  const aes = await subtleOf().importKey("raw", master.slice(0, 32), "AES-GCM", false, ["encrypt"]);
  const ct = new Uint8Array(await subtleOf().encrypt({ name: "AES-GCM", iv, additionalData: bodyAad(head) }, aes, new TextEncoder().encode(JSON.stringify(inner))));
  return { ...head, slots, iv: b64(iv), ct: b64(ct) };
}
/**
 * Rotation and re-protection without re-encrypting the body: opens M with the CURRENT secret and writes a new file
 * whose slots hold only the NEW secrets. The old passphrase and the old recovery key stop working on the new file.
 * Copies of the old file keep working with the old secrets: delete them if the old secret may be exposed.
 */
export async function rewrapBackup(file: SealedBackup, current: BackupSecret, next: { passphrase: string; recoveryKey?: string }, opts: { iterations?: number } = {}): Promise<SealedBackupV2> {
  const f = parseSealedBackup(JSON.stringify(file));
  if (f.format !== "b360-backup-enc-v2") throw new DomainError("BACKUP_FORMAT", "only v2 backups can be re-protected: restore it and create a new backup");
  if (next.recoveryKey !== undefined) parseRecoveryKey(next.recoveryKey);
  const master = await unwrapMaster(f, current);
  const head = { format: f.format, createdAt: f.createdAt, orgId: f.orgId, buildingId: f.buildingId };
  const slots = [await makeSlot(head, master, { passphrase: next.passphrase, iterations: opts.iterations ?? KDF_ITERATIONS })];
  if (next.recoveryKey !== undefined) slots.push(await makeSlot(head, master, { recoveryKey: next.recoveryKey }));
  return { ...f, slots };
}
/** What a file offers, without any secret: used to tell the user which key to look for. */
export function describeBackup(file: SealedBackup): { version: 1 | 2; hasRecoveryKey: boolean; recoveryKeyId?: string } {
  if (file.format === "b360-backup-enc-v1") return { version: 1, hasRecoveryKey: false };
  const r = file.slots.find((s): s is RecoverySlot => s.kind === "recovery");
  return { version: 2, hasRecoveryKey: Boolean(r), ...(r ? { recoveryKeyId: r.keyId } : {}) };
}
/** Legacy v1 writer (RC2 format). Kept only so compatibility with old files stays tested. */
export async function sealBackupV1(book: Book, userId: string, passphrase: string, now: string, opts: { iterations?: number } = {}): Promise<SealedBackupV1> {
  if (passphrase.length < BACKUP_PASSPHRASE_MIN) throw new DomainError("WEAK_PASSPHRASE", `at least ${BACKUP_PASSPHRASE_MIN} characters`);
  const iterations = opts.iterations ?? KDF_ITERATIONS;
  const salt = b64(rnd(16));
  const { aes, hmacKey } = await backupKeysV1(passphrase, salt, iterations);
  const inner = createBackup(book, userId, hmacKey, now);
  const iv = rnd(12);
  const head = { format: "b360-backup-enc-v1" as const, createdAt: inner.createdAt, orgId: inner.orgId, buildingId: inner.buildingId, salt, iterations };
  const ct = new Uint8Array(await subtleOf().encrypt({ name: "AES-GCM", iv, additionalData: aadOfV1(head) }, aes, new TextEncoder().encode(JSON.stringify(inner))));
  return { ...head, iv: b64(iv), ct: b64(ct) };
}
/** Parses untrusted file text into a SealedBackup. Anything else is rejected. */
export function parseSealedBackup(text: string): SealedBackup {
  let v: unknown;
  try { v = JSON.parse(text); } catch { throw new DomainError("BACKUP_FORMAT", "not a backup file"); }
  const o = v as Record<string, unknown> | null;
  const bad = () => new DomainError("BACKUP_FORMAT", "not a backup file");
  if (!o || typeof o !== "object") throw bad();
  const str = (r: Record<string, unknown>, k: string) => typeof r[k] === "string" && (r[k] as string).length < 50_000_000;
  const common = ["createdAt", "orgId", "buildingId", "iv", "ct"].every((k) => str(o, k));
  if (o["format"] === "b360-backup-enc-v1") {
    if (!common || !str(o, "salt") || typeof o["iterations"] !== "number" || !Number.isInteger(o["iterations"]) || o["iterations"] < 1000 || o["iterations"] > 5_000_000) throw bad();
    return o as unknown as SealedBackupV1;
  }
  if (o["format"] === "b360-backup-enc-v2") {
    const slots = o["slots"];
    if (!common || !Array.isArray(slots) || slots.length < 1 || slots.length > 4) throw bad();
    for (const s of slots) {
      const r = s as Record<string, unknown>;
      if (!r || typeof r !== "object" || !["salt", "iv", "wrapped"].every((k) => str(r, k))) throw bad();
      if (r["kind"] === "passphrase") { if (typeof r["iterations"] !== "number" || !Number.isInteger(r["iterations"]) || r["iterations"] < 1000 || r["iterations"] > 5_000_000) throw bad(); }
      else if (r["kind"] === "recovery") { if (!str(r, "keyId")) throw bad(); }
      else throw bad();
    }
    return o as unknown as SealedBackupV2;
  }
  throw bad();
}
/** Decrypts, verifies tag, checksum, signature, tenant and journal balance, and only then returns the restored book. */
export async function openSealedBackup(file: SealedBackup, secret: BackupSecret, clock: Clock, expect?: { orgId: string; buildingId: string }): Promise<Book> {
  const f = parseSealedBackup(JSON.stringify(file));
  let inner: Backup;
  let hmacKey: string;
  try {
    let pt: ArrayBuffer;
    if (f.format === "b360-backup-enc-v1") {
      const sec = normSecret(secret);
      if (!("passphrase" in sec)) throw new DomainError("BACKUP_DECRYPT", "wrong passphrase or damaged file");
      const k = await backupKeysV1(sec.passphrase, f.salt, f.iterations);
      hmacKey = k.hmacKey;
      pt = await subtleOf().decrypt({ name: "AES-GCM", iv: unb64(f.iv), additionalData: aadOfV1(f) }, k.aes, unb64(f.ct));
    } else {
      const master = await unwrapMaster(f, secret);
      hmacKey = toHex(master.slice(32));
      const aes = await subtleOf().importKey("raw", master.slice(0, 32), "AES-GCM", false, ["decrypt"]);
      pt = await subtleOf().decrypt({ name: "AES-GCM", iv: unb64(f.iv), additionalData: bodyAad(f) }, aes, unb64(f.ct));
    }
    inner = JSON.parse(new TextDecoder().decode(pt)) as Backup;
    if (inner.orgId !== f.orgId || inner.buildingId !== f.buildingId || inner.createdAt !== f.createdAt) throw new Error("header mismatch");
    const book = restoreBackup(inner, hmacKey, clock, expect);
    const rec = runAsSystem(book, () => book.reconcile("system"));
    if (!rec.ok) throw new DomainError("BACKUP_UNBALANCED", "journal does not balance");
    return book;
  } catch (e) {
    if (e instanceof DomainError && (e.code === "BACKUP_TENANT" || e.code === "NO_CRYPTO" || e.code === "RECOVERY_KEY_INVALID")) throw e;
    throw new DomainError("BACKUP_DECRYPT", "wrong passphrase or damaged file");
  }
}

/** Neutralises spreadsheet formulas in exported cells (CSV injection). */
export function csvCell(v: unknown): string {
  let s = v === undefined || v === null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export const toCsv = (rows: unknown[][]): string => rows.map((r) => r.map(csvCell).join(",")).join("\n");

/** GDPR helpers on top of the book. Financial records are kept (legal retention); identity fields are pseudonymised. */
export function exportMyData(book: Book, userId: string) {
  const units = book.unitsOf(userId);
  book.audit(userId, "privacy.export", units.join(","));
  return {
    userId, roles: book.rolesOf(userId), units,
    statements: units.map((u) => ({ unit: u, balance: book.unitBalanceFor(userId, u), charges: book.charges(userId, u), receipts: book.receipts(userId, u) })),
    generatedAt: book.nowIso(), note: "Data held about you in this building. Financial records are kept for legal retention periods.",
  };
}
export interface ErasureRequest { id: string; userId: string; at: string; status: "received" | "completed" | "refused"; retained: string[] }
export function planErasure(book: Book, userId: string): ErasureRequest {
  const retained = book.unitsOf(userId).length ? ["ledger entries and receipts (financial retention)", "audit log (security)"] : ["audit log (security)"];
  book.audit(userId, "privacy.erasure.request", userId);
  return { id: book.newId("ERA"), userId, at: book.nowIso(), status: "received", retained };
}

/** Staged import of unit weights: validate everything, preview, then apply atomically or not at all. */
export function stageUnitImport(book: Book, csv: string): { rows: { code: string; weights: Record<string, number> }[]; errors: string[] } {
  const lines = csv.replace(/\r/g, "").split("\n").filter((l) => l.trim());
  const [head, ...rest] = lines;
  const cols = (head ?? "").split(",").map((c) => c.trim());
  const errors: string[] = [];
  if (cols[0] !== "code" || cols.length < 2) errors.push("header must start with: code,<weight names>");
  const known = book.unitCodes();
  const rows = rest.map((l, i) => {
    const cells = l.split(",").map((c) => c.trim());
    const code = cells[0] ?? "";
    if (!known.includes(code)) errors.push(`line ${i + 2}: unknown unit ${code.slice(0, 20)}`);
    const weights: Record<string, number> = {};
    cols.slice(1).forEach((c, j) => { const v = cells[j + 1] ?? ""; if (!/^\d{1,9}$/.test(v)) errors.push(`line ${i + 2}: ${c} must be a whole number`); weights[c] = Number(v); });
    return { code, weights };
  });
  return { rows, errors };
}
