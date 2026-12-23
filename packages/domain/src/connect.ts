/**
 * Building360 Connect, shared rules (extends M19 and M20): the offline outbox, receipts, message lists and deep links.
 * No network and no storage here. The server (supabase/migrations/20261222000010) decides about access, limits and duplicates.
 */
export type ConnectKind = "direct" | "group" | "building" | "service";
export interface ConnectFile { id: string; name: string; mime: string; bytes: number; sha256: string; path: string; /** The retention period ended and the server deleted the content. */ gone?: boolean }
export interface ConnectMessage { id: number; channel: string; author: string; authorRole: string; authorName: string | null; at: string; key: string | null; hidden: boolean; body: string; attachments: ConnectFile[] }
export interface ConnectMember { userId: string; read: number; delivered: number }
export interface ConnectChannel { id: string; kind: ConnectKind; name: string | null; readOnly: boolean; mine: boolean; mutedUntil: string | null; unread: number; last: ConnectMessage | null; members: ConnectMember[]; readers: number[] | null }
export const NOTICE_KINDS = ["message", "expense", "payment", "approval", "meeting", "vote", "maintenance", "announcement", "booking", "reminder", "emergency"] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

export interface Queued { key: string; channel: string; body: string; files: ConnectFile[]; at: string; state: "waiting" | "refused"; code?: string }
/** Codes that a later try can pass. Everything else needs a decision by the writer. */
const RETRY = new Set(["UNAVAILABLE", "SESSION_INVALID", "MFA_REQUIRED", "RATE_LIMIT", "QUOTA_MESSAGES", "ATTACHMENT_PENDING"]);
export const canRetryLater = (code: string): boolean => RETRY.has(code);
/** Wait before the next automatic try, in milliseconds: 2 s, 4 s, 8 s ... at most 60 s. */
export const backoffMs = (failures: number): number => Math.min(60000, 1000 * 2 ** Math.min(Math.max(failures, 1), 6));

/** Messages that still wait for the server, oldest first. The key goes to the server, so a repeated send is stored once. */
export class Outbox {
  private items: Queued[] = [];
  constructor(private readonly save: (json: string | null) => void, stored: string | null = null) {
    if (stored) {
      try {
        const x = JSON.parse(stored) as Queued[];
        if (Array.isArray(x)) this.items = x.filter((q) => q && typeof q.key === "string" && typeof q.channel === "string" && typeof q.body === "string" && Array.isArray(q.files)).slice(0, 200);
      } catch { /* a damaged queue is dropped; nothing half-read is ever sent */ }
    }
  }
  private keep() { this.save(this.items.length ? JSON.stringify(this.items) : null); }
  list(): readonly Queued[] { return this.items; }
  next(): Queued | undefined { return this.items.find((q) => q.state === "waiting"); }
  add(q: Omit<Queued, "state">): void {
    if (this.items.length >= 200) throw new Error("OUTBOX_FULL");
    if (this.items.some((x) => x.key === q.key)) return;
    this.items = [...this.items, { ...q, state: "waiting" }]; this.keep();
  }
  done(key: string): void { this.items = this.items.filter((q) => q.key !== key); this.keep(); }
  refuse(key: string, code: string): void { this.items = this.items.map((q) => (q.key === key ? { ...q, state: "refused", code } : q)); this.keep(); }
  again(key: string): void { this.items = this.items.map((q) => (q.key === key ? { key: q.key, channel: q.channel, body: q.body, files: q.files, at: q.at, state: "waiting" as const } : q)); this.keep(); }
}

/** One list, ordered by id, without duplicates. The newer copy wins (a message can become hidden). */
export function mergeMessages(old: readonly ConnectMessage[], fresh: readonly ConnectMessage[]): ConnectMessage[] {
  const m = new Map(old.map((x) => [x.id, x]));
  for (const x of fresh) m.set(x.id, x);
  return [...m.values()].sort((a, b) => a.id - b.id);
}
export interface MessageReceipt { state: "sent" | "delivered" | "read"; read: number; of: number | null }
/** What the writer sees below an own message. For the whole building only the number of readers is known, not who. */
export function receiptOf(c: Pick<ConnectChannel, "members" | "readers">, me: string, id: number): MessageReceipt {
  if (c.readers) { const n = c.readers.filter((r) => r >= id).length; return { state: n > 0 ? "read" : "sent", read: n, of: null }; }
  const others = c.members.filter((m) => m.userId !== me);
  const read = others.filter((m) => m.read >= id).length;
  const all = (f: (m: ConnectMember) => boolean) => others.length > 0 && others.every(f);
  return { state: all((m) => m.read >= id) ? "read" : all((m) => m.delivered >= id) ? "delivered" : "sent", read, of: others.length };
}

export interface DeepLink { kind: NoticeKind; org: string; building: string; n?: number; channel?: string; thread?: string; message?: number }
/** Reads "#go?kind=...". The text is untrusted: only known fields with a plain form pass, and it opens a screen, it never acts. */
export function parseLink(hash: string): DeepLink | null {
  const at = hash.indexOf("#go?");
  if (at < 0 || hash.length > 1000) return null;
  const q = new URLSearchParams(hash.slice(at + 4));
  const kind = q.get("kind"), org = q.get("org") ?? "", building = q.get("building") ?? "";
  if (!NOTICE_KINDS.includes(kind as NoticeKind) || !/^[0-9a-f-]{36}$/.test(org) || !/^[\w.-]{1,64}$/.test(building)) return null;
  const num = (k: string) => { const v = q.get(k); return v && /^[0-9]{1,15}$/.test(v) ? Number(v) : undefined; };
  const n = num("n"), message = num("message"), channel = q.get("channel"), thread = q.get("thread");
  return {
    kind: kind as NoticeKind, org, building, ...(n === undefined ? {} : { n }), ...(message === undefined ? {} : { message }),
    ...(channel && /^[0-9a-f-]{36}$/.test(channel) ? { channel } : {}), ...(thread !== null && /^[^<>&"]{0,40}$/.test(thread) ? { thread } : {}),
  };
}
