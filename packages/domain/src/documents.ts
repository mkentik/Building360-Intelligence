/**
 * Document vault (M21/M22): metadata, versions with checksums, access levels, quarantine of
 * untrusted uploads, retention and an integrity manifest. File bytes are stored by the platform
 * adapter (browser storage in the demo); this module never executes or interprets file content.
 */
import type { Book } from "./book";
import { DomainError } from "./errors";
import { Module, clone, req, text } from "./module";
import { sha256Hex } from "./crypto";

export type Access = "staff" | "owners" | "residents" | "unit";
export interface DocVersion { n: number; sha256: string; bytes: number; mime: string; at: string; by: string; status: "quarantine" | "clean" | "rejected"; note?: string }
export interface Doc { id: string; title: string; category: "invoice" | "contract" | "minutes" | "insurance" | "certificate" | "plan" | "statement" | "other"; access: Access; unit?: string; versions: DocVersion[]; retainUntil?: string; tags: string[]; deleted?: { by: string; at: string; reason: string } }
interface DocState { docs: Doc[] }
const MIME = ["application/pdf", "image/jpeg", "image/png", "image/webp", "text/plain", "text/csv"];
const MAX = 25 * 1024 * 1024;

/** Content checks for untrusted uploads (magic bytes must match the declared type). */
export function scanUpload(mime: string, head: Uint8Array): { ok: boolean; reason?: string } {
  const starts = (sig: number[]) => sig.every((b, i) => head[i] === b);
  if (!MIME.includes(mime)) return { ok: false, reason: "type not allowed" };
  if (mime === "application/pdf" && !starts([0x25, 0x50, 0x44, 0x46])) return { ok: false, reason: "not a PDF" };
  if (mime === "image/png" && !starts([0x89, 0x50, 0x4e, 0x47])) return { ok: false, reason: "not a PNG" };
  if (mime === "image/jpeg" && !starts([0xff, 0xd8, 0xff])) return { ok: false, reason: "not a JPEG" };
  if (mime === "image/webp" && !(starts([0x52, 0x49, 0x46, 0x46]) && head[8] === 0x57 && head[9] === 0x45 && head[10] === 0x42 && head[11] === 0x50)) return { ok: false, reason: "not a WebP" };
  if (starts([0x4d, 0x5a])) return { ok: false, reason: "executable content" };
  if (mime === "application/pdf") {
    const s = new TextDecoder("latin1").decode(head);
    if (/\/JavaScript|\/JS\s|\/Launch|\/EmbeddedFile/.test(s)) return { ok: false, reason: "PDF with active content" };
  }
  return { ok: true };
}

export class Documents extends Module<DocState> {
  constructor(book: Book) { super(book, "documents", () => ({ docs: [] })); }
  upload(userId: string, input: { title: string; category: Doc["category"]; access: Access; unit?: string; mime: string; bytes: number; head: Uint8Array; sha256: string; retainUntil?: string; tags?: string[] }): Doc {
    this.need(userId, "document:manage");
    req(MIME.includes(input.mime), "TYPE_NOT_ALLOWED", "PDF, images, text and CSV only");
    req(Number.isSafeInteger(input.bytes) && input.bytes > 0 && input.bytes <= MAX, "TOO_LARGE", "files up to 25 MB");
    req(/^[0-9a-f]{64}$/.test(input.sha256), "CHECKSUM_REQUIRED", "SHA-256 checksum required");
    req(input.access !== "unit" || (input.unit && this.book.unitCodes().includes(input.unit)), "UNIT_REQUIRED", "unit documents need a unit");
    const scan = scanUpload(input.mime, input.head);
    const v: DocVersion = { n: 1, sha256: input.sha256, bytes: input.bytes, mime: input.mime, at: this.now(), by: userId, status: scan.ok ? "clean" : "rejected", ...(scan.reason ? { note: scan.reason } : {}) };
    const d: Doc = { id: this.id("DOC"), title: text(input.title, "title", 200), category: input.category, access: input.access, versions: [v], tags: (input.tags ?? []).map((t) => text(t, "tag", 40)), ...(input.unit ? { unit: input.unit } : {}), ...(input.retainUntil ? { retainUntil: input.retainUntil } : {}) };
    this.st.docs.push(d);
    this.done(userId, scan.ok ? "document.upload" : "document.quarantine.reject", d.id, { sha256: v.sha256.slice(0, 12) });
    return clone(d);
  }
  addVersion(userId: string, id: string, input: { mime: string; bytes: number; head: Uint8Array; sha256: string }) {
    this.need(userId, "document:manage", id);
    const d = this.doc(id);
    const scan = scanUpload(input.mime, input.head);
    req(input.bytes > 0 && input.bytes <= MAX && /^[0-9a-f]{64}$/.test(input.sha256), "INVALID_FILE", "invalid file");
    d.versions.push({ n: d.versions.length + 1, sha256: input.sha256, bytes: input.bytes, mime: input.mime, at: this.now(), by: userId, status: scan.ok ? "clean" : "rejected", ...(scan.reason ? { note: scan.reason } : {}) });
    this.done(userId, "document.version", id, { n: d.versions.length });
    return clone(d);
  }
  private doc(id: string) { const d = this.st.docs.find((x) => x.id === id && !x.deleted); if (!d) throw new DomainError("NOT_FOUND", "document not found"); return d; }
  private canSee(userId: string, d: Doc): boolean {
    if (d.deleted) return false;
    if (this.book.can(userId, "document:read")) return true; // staff, auditor, committee
    const roles = this.book.rolesOf(userId);
    if (d.access === "residents") return roles.includes("owner") || roles.includes("tenant");
    if (d.access === "owners") return roles.includes("owner");
    if (d.access === "unit") return !!d.unit && this.book.can(userId, "document:read:own", d.unit);
    return false;
  }
  list(userId: string, filter: { category?: Doc["category"]; q?: string } = {}) {
    const q = filter.q?.toLowerCase();
    return clone(this.st.docs.filter((d) => this.canSee(userId, d) && (!filter.category || d.category === filter.category) && (!q || d.title.toLowerCase().includes(q) || d.tags.some((t) => t.toLowerCase().includes(q))))
      .map((d) => ({ ...d, latest: d.versions.at(-1) })));
  }
  /** Returns metadata for download only for clean versions the user may see. */
  open(userId: string, id: string) {
    const d = this.st.docs.find((x) => x.id === id);
    if (!d || !this.canSee(userId, d)) { this.book.audit(userId, "document.denied", id); throw new DomainError("NOT_FOUND", "document not found"); }
    const v = d.versions.at(-1) as DocVersion;
    req(v.status === "clean", "QUARANTINED", "this file did not pass the safety check");
    this.book.audit(userId, "document.open", id);
    return clone({ ...d, latest: v });
  }
  /** Soft delete; refused while under retention. */
  remove(userId: string, id: string, reason: string) {
    this.need(userId, "document:manage", id);
    const d = this.doc(id);
    req(!d.retainUntil || d.retainUntil <= this.today(), "RETENTION", `kept until ${d.retainUntil ?? ""}`);
    d.deleted = { by: userId, at: this.now(), reason: text(reason, "reason") };
    this.done(userId, "document.delete", id);
  }
  /** Integrity manifest: one line per version plus a checksum over all lines. */
  manifest(userId: string) {
    this.need(userId, "document:read");
    const lines = this.st.docs.flatMap((d) => d.versions.map((v) => `${d.id}\tv${v.n}\t${v.sha256}\t${v.bytes}\t${v.status}`));
    return { lines, sha256: sha256Hex(lines.join("\n")) };
  }
}
