/**
 * Security services (M51-M54): local accounts with PBKDF2 hashes, lockout, sessions with expiry and
 * revocation, TOTP MFA required for privileged roles, privacy requests (GDPR export, erasure with
 * financial-retention exceptions), signed backups with fail-closed restore, staged imports with
 * rollback and CSV export with a formula-injection guard.
 * The demo runs locally; a production server must re-implement these checks server-side with RLS.
 */
import { Book } from "./book";
import { DomainError } from "./errors";
import { base32Decode, base32Encode, hmacSha256Hex, pbkdf2, safeEqual, sha256Hex, toHex, verifyTotp } from "./crypto";
import type { BookState } from "./types";
import type { Clock } from "./book";

export interface Account { userId: string; salt: string; hash: string; iterations: number; failed: number; lockedUntil?: string; mfaSecret?: string; mfaEnabled: boolean }
export interface Session { id: string; userId: string; createdAt: string; lastSeen: string; expiresAt: string; mfa: boolean; revoked?: boolean }
export interface AuthState { accounts: Account[]; sessions: Session[] }
export const PRIVILEGED = ["platform_ops", "org_admin", "manager", "treasurer"];
const ITER = 10000;

export class Auth {
  constructor(private readonly s: AuthState, private readonly now: () => string, private readonly random: (n: number) => Uint8Array = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n))) {}
  static initial(): AuthState { return { accounts: [], sessions: [] }; }
  register(userId: string, password: string) {
    if (!/^[a-z0-9][a-z0-9._-]{2,63}$/.test(userId)) throw new DomainError("INVALID_USER", "invalid user id");
    if (password.length < 12 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) throw new DomainError("WEAK_PASSWORD", "at least 12 characters with letters and digits");
    if (this.s.accounts.some((a) => a.userId === userId)) throw new DomainError("EXISTS", "account exists");
    const salt = toHex(this.random(16));
    this.s.accounts.push({ userId, salt, hash: toHex(pbkdf2(password, salt, ITER)), iterations: ITER, failed: 0, mfaEnabled: false });
  }
  /** Returns a session, or `mfa-required` for privileged users with MFA on. Generic errors avoid user enumeration. */
  login(userId: string, password: string, roles: string[], totpCode?: string): Session {
    const a = this.s.accounts.find((x) => x.userId === userId);
    const t = this.now();
    if (a?.lockedUntil && t < a.lockedUntil) throw new DomainError("LOCKED", "too many attempts; try again later");
    const ok = !!a && safeEqual(toHex(pbkdf2(password, a.salt, a.iterations)), a.hash);
    if (!a || !ok) {
      if (a) { a.failed += 1; if (a.failed >= 5) { a.lockedUntil = new Date(Date.parse(t) + 15 * 60000).toISOString(); a.failed = 0; } }
      throw new DomainError("BAD_CREDENTIALS", "wrong user or password");
    }
    const privileged = roles.some((r) => PRIVILEGED.includes(r));
    if (privileged && !a.mfaEnabled) throw new DomainError("MFA_SETUP_REQUIRED", "set up two-factor authentication first");
    let mfa = false;
    if (a.mfaEnabled) {
      if (!totpCode) throw new DomainError("MFA_REQUIRED", "enter your authenticator code");
      if (!verifyTotp(base32Decode(a.mfaSecret as string), totpCode, (Date.parse(t) - (Date.parse(t) % 1000)) / 1000)) { a.failed += 1; throw new DomainError("BAD_CREDENTIALS", "wrong code"); }
      mfa = true;
    }
    a.failed = 0;
    const s: Session = { id: toHex(this.random(24)), userId, createdAt: t, lastSeen: t, expiresAt: new Date(Date.parse(t) + 12 * 3600000).toISOString(), mfa };
    this.s.sessions.push(s);
    return { ...s };
  }
  /** MFA enrolment: secret shown once as base32 / otpauth URI; enabled only after a valid code. */
  beginMfa(userId: string): { secret: string; uri: string } {
    const a = this.s.accounts.find((x) => x.userId === userId);
    if (!a) throw new DomainError("NOT_FOUND", "account not found");
    a.mfaSecret = base32Encode(this.random(20));
    a.mfaEnabled = false;
    return { secret: a.mfaSecret, uri: `otpauth://totp/Building360:${encodeURIComponent(userId)}?secret=${a.mfaSecret}&issuer=Building360` };
  }
  confirmMfa(userId: string, code: string) {
    const a = this.s.accounts.find((x) => x.userId === userId);
    if (!a?.mfaSecret) throw new DomainError("NOT_FOUND", "no enrolment in progress");
    const t = Date.parse(this.now());
    if (!verifyTotp(base32Decode(a.mfaSecret), code, (t - (t % 1000)) / 1000)) throw new DomainError("BAD_CODE", "wrong code");
    a.mfaEnabled = true;
  }
  /** Validates a session: expiry, 30-minute idle timeout and revocation. */
  check(sessionId: string): Session {
    const s = this.s.sessions.find((x) => x.id === sessionId);
    const t = this.now();
    if (!s || s.revoked || t >= s.expiresAt || Date.parse(t) - Date.parse(s.lastSeen) > 30 * 60000) throw new DomainError("SESSION_INVALID", "please sign in again");
    s.lastSeen = t;
    return { ...s };
  }
  revoke(sessionId: string) { const s = this.s.sessions.find((x) => x.id === sessionId); if (s) s.revoked = true; }
  revokeAll(userId: string) { for (const s of this.s.sessions) if (s.userId === userId) s.revoked = true; }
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
