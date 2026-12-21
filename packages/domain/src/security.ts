/**
 * Security services (M51-M54): local accounts with PBKDF2 hashes, lockout, sessions with expiry and
 * revocation, TOTP MFA required for privileged roles, privacy requests (GDPR export, erasure with
 * financial-retention exceptions), signed backups with fail-closed restore, staged imports with
 * rollback and CSV export with a formula-injection guard.
 * The demo runs locally; a production server must re-implement these checks server-side with RLS.
 */
import { Book, runAsSystem } from "./book";
import { DomainError } from "./errors";
import { base32Decode, base32Encode, hmacSha256Hex, safeEqual, sha256Hex, toHex, verifyTotp } from "./crypto";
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
 * Encrypted backup file. The passphrase is stretched with PBKDF2-HMAC-SHA256 into 64 bytes: the first 32 are an
 * AES-256-GCM key, the last 32 are the HMAC key that signs the inner backup. Header fields are bound as GCM
 * additional data, so changing the tenant, date or work factor fails decryption. Nothing here is stored: the
 * user keeps the passphrase. A wrong passphrase and a damaged file look the same on purpose.
 */
export interface SealedBackup { format: "b360-backup-enc-v1"; createdAt: string; orgId: string; buildingId: string; salt: string; iterations: number; iv: string; ct: string }
export const BACKUP_PASSPHRASE_MIN = 12;
const b64 = (u: Uint8Array) => btoa(Array.from(u, (c) => String.fromCharCode(c)).join(""));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const aadOf = (h: Pick<SealedBackup, "format" | "createdAt" | "orgId" | "buildingId" | "salt" | "iterations">) => new TextEncoder().encode(JSON.stringify([h.format, h.createdAt, h.orgId, h.buildingId, h.salt, h.iterations]));
async function backupKeys(pass: string, salt: string, iterations: number): Promise<{ aes: CryptoKey; hmacKey: string }> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new DomainError("NO_CRYPTO", "this device has no secure cryptography");
  const base = await subtle.importKey("raw", new TextEncoder().encode(pass), "PBKDF2", false, ["deriveBits"]);
  const bits = new Uint8Array(await subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: unb64(salt), iterations }, base, 512));
  const aes = await subtle.importKey("raw", bits.slice(0, 32), "AES-GCM", false, ["encrypt", "decrypt"]);
  return { aes, hmacKey: toHex(bits.slice(32)) };
}
export async function sealBackup(book: Book, userId: string, passphrase: string, now: string, opts: { iterations?: number } = {}): Promise<SealedBackup> {
  if (passphrase.length < BACKUP_PASSPHRASE_MIN) throw new DomainError("WEAK_PASSPHRASE", `at least ${BACKUP_PASSPHRASE_MIN} characters`);
  const iterations = opts.iterations ?? KDF_ITERATIONS;
  const salt = b64(rnd(16));
  const { aes, hmacKey } = await backupKeys(passphrase, salt, iterations);
  const inner = createBackup(book, userId, hmacKey, now); // checks backup:manage and writes the audit entry
  const iv = rnd(12);
  const head = { format: "b360-backup-enc-v1" as const, createdAt: inner.createdAt, orgId: inner.orgId, buildingId: inner.buildingId, salt, iterations };
  const ct = new Uint8Array(await globalThis.crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aadOf(head) }, aes, new TextEncoder().encode(JSON.stringify(inner))));
  return { ...head, iv: b64(iv), ct: b64(ct) };
}
/** Parses untrusted file text into a SealedBackup. Anything else is rejected. */
export function parseSealedBackup(text: string): SealedBackup {
  let v: unknown;
  try { v = JSON.parse(text); } catch { throw new DomainError("BACKUP_FORMAT", "not a backup file"); }
  const o = v as Record<string, unknown>;
  const str = (k: string) => typeof o[k] === "string" && (o[k] as string).length < 50_000_000;
  if (!o || o["format"] !== "b360-backup-enc-v1" || !["createdAt", "orgId", "buildingId", "salt", "iv", "ct"].every(str)
    || typeof o["iterations"] !== "number" || !Number.isInteger(o["iterations"]) || o["iterations"] < 1000 || o["iterations"] > 5_000_000) throw new DomainError("BACKUP_FORMAT", "not a backup file");
  return o as unknown as SealedBackup;
}
/** Decrypts, verifies tag, checksum, signature, tenant and journal balance, and only then returns the restored book. */
export async function openSealedBackup(file: SealedBackup, passphrase: string, clock: Clock, expect?: { orgId: string; buildingId: string }): Promise<Book> {
  const f = parseSealedBackup(JSON.stringify(file));
  let inner: Backup;
  try {
    const { aes, hmacKey } = await backupKeys(passphrase, f.salt, f.iterations);
    const pt = await globalThis.crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(f.iv), additionalData: aadOf(f) }, aes, unb64(f.ct));
    inner = JSON.parse(new TextDecoder().decode(pt)) as Backup;
    if (inner.orgId !== f.orgId || inner.buildingId !== f.buildingId || inner.createdAt !== f.createdAt) throw new Error("header mismatch");
    const book = restoreBackup(inner, hmacKey, clock, expect);
    const rec = runAsSystem(book, () => book.reconcile("system"));
    if (!rec.ok) throw new DomainError("BACKUP_UNBALANCED", "journal does not balance");
    return book;
  } catch (e) {
    if (e instanceof DomainError && (e.code === "BACKUP_TENANT" || e.code === "NO_CRYPTO")) throw e;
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
