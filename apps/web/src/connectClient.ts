import { Outbox, backoffMs, canRetryLater, inspectFile, mergeMessages, stripPrivate, type ConnectChannel, type ConnectFile, type ConnectMessage, type NoticeKind, type Queued } from "@b360/domain";
import { BackendError, type ConnectBackend, type ConnectFn } from "./backend";
import { Realtime, type SocketLike } from "./realtime";

export interface Person { userId: string; name: string | null; roles: string[]; units: string[]; blocked: boolean }
export interface Notice { id: number; kind: NoticeKind; orgId: string; buildingId: string; ref: Record<string, unknown>; at: string; read: boolean }
export interface Prefs { off: string[]; quietFrom: string | null; quietTo: string | null; tz: string; preview: boolean; visible: boolean; name: string | null; lang: "el" | "en" }
export interface ReportRow { id: number; message: number; body: string; author: string; reason: string; status: "open" | "upheld" | "dismissed"; at: string }
export interface Retention { messageDays: number | null; fileDays: number | null; hold: boolean; canChange: boolean }
export interface ConnectStats { push: Record<string, number>; failures: { code: number | null; kind: string; count: number }[]; messagesToday: number; messagesLimit: number; pushesToday: number; pushesLimit: number; storageBytes: number; storageLimit: number }
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export interface ConnectDeps {
  backend: ConnectBackend; token: () => Promise<string>; userId: string; orgId: string; buildingId: string;
  /** Encrypted storage for unsent messages. Without it they live until the app closes. */
  storage: Store | null;
  changed: () => void;
  /** A code the whole session must know (the session ended). */
  ended: () => void;
  socket?: ((url: string) => SocketLike) | null;
  now?: () => string;
  uuid?: () => string;
}
export const MAX_FILE = 5 * 1024 * 1024;
/** Before hidden data is removed. Phones append previews and short videos to a photo. */
const MAX_RAW = 25 * 1024 * 1024;
const FILE_TYPES = ["image/jpeg", "image/png", "image/webp", "application/pdf"];
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const code = (e: unknown) => (e instanceof BackendError ? e.code : "UNAVAILABLE");

/** The messages of one person in one building: lists, the offline outbox, receipts, notices and the live connection. */
export class ConnectClient {
  channels: ConnectChannel[] = [];
  people: Person[] = [];
  notices: Notice[] = [];
  prefs: Prefs | null = null;
  /** "off": the server has no Connect. "offline": the last call did not reach the server; the lists show what was loaded before. */
  state: "loading" | "ready" | "offline" | "off" = "loading";
  private readonly byChannel = new Map<string, ConnectMessage[]>();
  private readonly complete = new Set<string>();
  private readonly outbox: Outbox;
  private cursor = -1;
  private rt: Realtime | null = null;
  private flushing = false;
  private failures = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<void> | null = null;
  private rerun = false;
  private ticks = 0;
  private lively = 0;
  private closed = false;
  constructor(private readonly d: ConnectDeps) {
    const key = `b360-draft-connect-${d.userId}-${d.orgId}-${d.buildingId}`;
    const s = d.storage;
    this.outbox = new Outbox((json) => { if (!s) return; if (json === null) s.removeItem(key); else s.setItem(key, json); }, s?.getItem(key) ?? null);
  }
  get me() { return this.d.userId; }
  /** True when unsent messages survive a closed app. */
  get durable() { return (this.d.storage as { mode?: string } | null)?.mode === "encrypted"; }
  get scope() { return { p_org: this.d.orgId, p_building: this.d.buildingId }; }
  live() { return this.rt?.isLive() ?? false; }
  /**
   * Called by the timer of the app (15 s). The live connection is only a hint and one hint can get lost, so the app also asks by itself:
   * at each call while there is no live connection, after a failed call and for a minute after something happened; else at every fourth.
   */
  poll(): void {
    this.ticks += 1;
    if (this.live() && this.state === "ready" && this.lively <= 0 && this.ticks % 4 !== 0) return;
    this.lively -= 1;
    void this.sync().catch(() => undefined);
  }
  messages(channel: string): readonly ConnectMessage[] { return this.byChannel.get(channel) ?? []; }
  waiting(channel?: string): readonly Queued[] { return this.outbox.list().filter((q) => channel === undefined || q.channel === channel); }
  hasOlder(channel: string) { return !this.complete.has(channel); }
  unread() { return this.channels.reduce((n, c) => n + (c.mutedUntil ? 0 : c.unread), 0) + this.notices.filter((x) => !x.read && !(x.kind === "message" && x.ref["channel"]) && x.orgId === this.d.orgId && x.buildingId === this.d.buildingId).length; }

  private async rpc(fn: ConnectFn, args: Record<string, unknown> = {}): Promise<unknown> {
    try {
      const t = await this.d.token();
      this.rt?.setToken(t);
      const r = await this.d.backend.rpc(t, fn, args);
      if (this.state === "offline") { this.state = "ready"; this.rt?.wake(); }
      return r;
    } catch (e) {
      const c = code(e);
      if (c === "UNAVAILABLE" && this.state !== "off") this.state = "offline";
      if (c === "SESSION_INVALID") this.d.ended();
      throw e;
    }
  }
  /** First load. A server without migration 10 turns the module off; it never breaks the sign-in. */
  async start(): Promise<void> {
    try { await this.sync(); } catch (e) { if (code(e) !== "UNAVAILABLE") { this.state = "off"; this.d.changed(); return; } }
    if (this.closed) return;
    if (this.d.socket !== null) {
      const token = await this.d.token().catch(() => "");
      if (this.closed) return;
      this.rt = new Realtime({
        url: this.d.backend.socketUrl, topic: `b360:user:${this.d.userId}`, token, ...(this.d.socket ? { open: this.d.socket } : {}),
        onHint: () => { this.lively = 4; void this.sync().catch(() => undefined); },
        onLive: (v) => { if (v) void this.sync().catch(() => undefined); this.d.changed(); },
      });
    }
  }
  stop() { this.closed = true; this.rt?.stop(); this.rt = null; if (this.timer) clearTimeout(this.timer); }

  /** Brings everything up to date. Calls that arrive while one runs are joined into one more run. */
  sync(): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (this.running) { this.rerun = true; return this.running; }
    const loop = async () => { do { this.rerun = false; await this.pull(); } while (this.rerun && !this.closed); };
    this.running = loop().finally(() => { this.running = null; if (!this.closed) this.d.changed(); });
    return this.running;
  }
  private async pull(): Promise<void> {
    let list = (await this.rpc("list", this.scope)) as ConnectChannel[];
    if (this.cursor < 0) {
      // First time: start before the oldest message that this person's devices have not confirmed.
      let from = list.reduce((m, c) => Math.max(m, c.last?.id ?? 0), 0);
      for (const c of list) { const own = c.members.find((m) => m.userId === this.me); if (own && c.last && c.last.id > own.delivered) from = Math.min(from, own.delivered); }
      this.cursor = from;
    }
    for (;;) {
      const fresh = (await this.rpc("sync", { ...this.scope, p_after: this.cursor })) as ConnectMessage[];
      for (const m of fresh) { if (this.byChannel.has(m.channel)) this.byChannel.set(m.channel, mergeMessages(this.messages(m.channel), [m])); this.cursor = Math.max(this.cursor, m.id); }
      if (fresh.length > 0) list = (await this.rpc("list", this.scope)) as ConnectChannel[];
      if (fresh.length < 200) break;
    }
    this.channels = list;
    this.notices = (await this.rpc("notifications", { p_limit: 50 })) as Notice[];
    const known = new Set(this.people.map((x) => x.userId));
    if (this.people.length === 0 || list.some((c) => c.members.some((m) => m.userId !== this.me && !known.has(m.userId)))) this.people = (await this.rpc("people", this.scope)) as Person[];
    this.prefs ??= (await this.rpc("prefs_get")) as Prefs;
    if (this.state !== "off") this.state = "ready";
    void this.flush();
  }
  async open(channel: string): Promise<void> {
    if (this.byChannel.has(channel)) return;
    await this.older(channel);
  }
  async older(channel: string): Promise<void> {
    const have = this.messages(channel);
    const page = (await this.rpc("history", { p_channel: channel, p_before: have[0]?.id ?? null, p_limit: 50 })) as ConnectMessage[];
    if (page.length < 50) this.complete.add(channel);
    this.byChannel.set(channel, mergeMessages(page, this.messages(channel)));
    this.d.changed();
  }
  async markRead(channel: string): Promise<void> {
    const c = this.channels.find((x) => x.id === channel);
    const last = this.messages(channel).at(-1);
    if (!c || !last || c.unread === 0) return;
    await this.rpc("read", { p_channel: channel, p_upto: last.id });
    this.channels = this.channels.map((x) => (x.id === channel ? { ...x, unread: 0 } : x));
    this.notices = this.notices.map((x) => (x.kind === "message" && x.ref["channel"] === channel ? { ...x, read: true } : x));
    this.d.changed();
  }

  /** Puts the message in the outbox and returns at once. The key makes a repeated send harmless. */
  send(channel: string, body: string, files: ConnectFile[] = []): void {
    this.lively = 4;
    this.outbox.add({ key: (this.d.uuid ?? (() => crypto.randomUUID()))(), channel, body, files, at: (this.d.now ?? (() => new Date().toISOString()))() });
    this.d.changed();
    void this.flush();
  }
  retry(key: string) { this.outbox.again(key); this.d.changed(); void this.flush(); }
  discard(key: string) { this.outbox.done(key); this.d.changed(); }
  async flush(): Promise<void> {
    if (this.flushing || this.closed) return;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.flushing = true;
    try {
      for (let q = this.outbox.next(); q && !this.closed; q = this.outbox.next()) {
        try {
          const r = (await this.rpc("send", { p_channel: q.channel, p_key: q.key, p_body: q.body, p_attachments: q.files.map((f) => f.id) })) as { id: number };
          if (this.byChannel.has(q.channel)) {
            const mine: ConnectMessage = { id: r.id, channel: q.channel, author: this.me, authorRole: "", authorName: null, at: q.at, key: q.key, hidden: false, body: q.body, attachments: q.files };
            this.byChannel.set(q.channel, mergeMessages([mine], this.messages(q.channel)));
          }
          this.outbox.done(q.key);
          this.failures = 0;
        } catch (e) {
          const c = code(e);
          if (canRetryLater(c)) { this.failures += 1; if (!this.closed) this.timer = setTimeout(() => { this.timer = null; void this.flush(); }, c === "RATE_LIMIT" ? 60000 : backoffMs(this.failures)); return; }
          this.outbox.refuse(q.key, c);
        }
        this.d.changed();
      }
    } finally { this.flushing = false; this.d.changed(); }
  }
  /** The browser says that the network is back. */
  wake() { this.failures = 0; this.rt?.wake(); void this.sync().catch(() => undefined); void this.flush(); }

  /**
   * Removes hidden data from a photo, checks the content, uploads the file and asks the server to check it too. Nobody can send or open a
   * file before the server's own check. The check here only gives the answer earlier.
   */
  async attach(channel: string, file: File): Promise<ConnectFile> {
    if (!FILE_TYPES.includes(file.type)) throw new BackendError("ATTACHMENT_TYPE");
    if (file.size < 1 || file.size > MAX_RAW) throw new BackendError("ATTACHMENT_SIZE");
    const bytes = new Uint8Array(stripPrivate(file.type, new Uint8Array(await file.arrayBuffer())));
    if (bytes.length > MAX_FILE) throw new BackendError("ATTACHMENT_SIZE");
    const seen = await inspectFile(file.type, bytes);
    if (!seen.ok) throw new BackendError(seen.reason === "TYPE" ? "ATTACHMENT_TYPE" : "ATTACHMENT_UNSAFE");
    const sha256 = hex(await crypto.subtle.digest("SHA-256", bytes));
    const name = file.name.slice(-120) || "file";
    const r = (await this.rpc("attach", { p_channel: channel, p_name: name, p_mime: file.type, p_bytes: bytes.length, p_sha256: sha256 })) as { id: string; path: string };
    await this.d.backend.upload(await this.d.token(), r.path, new Blob([bytes], { type: file.type }), file.type);
    // No answer now is fine: the server checks waiting files every minute, and the outbox sends the message after that.
    if ((await this.d.backend.scan(r.id).catch(() => null)) === "rejected") throw new BackendError("ATTACHMENT_UNSAFE");
    return { id: r.id, path: r.path, name, mime: file.type, bytes: bytes.length, sha256 };
  }
  /** Downloads a file and refuses it when it is not the file that the sender described. */
  async file(f: ConnectFile): Promise<Blob> {
    const b = await this.d.backend.download(await this.d.token(), f.path);
    const bytes = await b.arrayBuffer();
    if (hex(await crypto.subtle.digest("SHA-256", bytes)) !== f.sha256) throw new BackendError("FILE_CHANGED");
    return new Blob([bytes], { type: f.mime });
  }

  private async change(fn: ConnectFn, args: Record<string, unknown>): Promise<unknown> { const r = await this.rpc(fn, args); await this.sync(); return r; }
  async direct(userId: string) { return (await this.change("open_direct", { ...this.scope, p_user: userId })) as string; }
  async create(kind: "group" | "service", name: string, members: string[], readOnly = false) { return (await this.change("create", { ...this.scope, p_kind: kind, p_name: name, p_members: members, p_read_only: readOnly })) as string; }
  async addMember(channel: string, userId: string) { await this.change("add", { p_channel: channel, p_user: userId }); }
  async removeMember(channel: string, userId: string) { await this.change("remove", { p_channel: channel, p_user: userId }); }
  async mute(channel: string, until: string | null) { await this.change("mute", { p_channel: channel, p_until: until }); }
  async block(userId: string, on: boolean) {
    await this.rpc("block", { ...this.scope, p_user: userId, p_on: on });
    this.people = []; this.byChannel.clear(); this.complete.clear(); // shown messages change
    await this.sync();
  }
  async report(message: number, reason: string) { await this.rpc("report", { p_message: message, p_reason: reason }); }
  async reports() { return (await this.rpc("reports_list", this.scope)) as ReportRow[]; }
  async decide(id: number, uphold: boolean, note: string) { await this.rpc("decide", { p_report: id, p_uphold: uphold, p_note: note }); this.byChannel.clear(); await this.sync(); }
  async search(q: string) { return (await this.rpc("search", { ...this.scope, p_q: q })) as ConnectMessage[]; }
  async stats() { return (await this.rpc("stats", this.scope)) as ConnectStats; }
  async readNotice(id: number) { await this.rpc("notifications_read", { p_upto: 0, p_only: id }); this.notices = this.notices.map((n) => (n.id === id ? { ...n, read: true } : n)); this.d.changed(); }
  async readAll() { const top = this.notices[0]?.id ?? 0; await this.rpc("notifications_read", { p_upto: top }); this.notices = this.notices.map((n) => ({ ...n, read: true })); this.d.changed(); }
  async savePrefs(p: Prefs) { await this.rpc("prefs_set", { p }); this.prefs = p; this.people = []; await this.sync(); }
  async retention() { return (await this.rpc("retention_get", this.scope)) as Retention; }
  /** Company administrators only. Days, or null to keep. */
  async saveRetention(r: Pick<Retention, "messageDays" | "fileDays" | "hold">) { await this.rpc("retention_set", { p_org: this.d.orgId, p_message_days: r.messageDays, p_file_days: r.fileDays, p_hold: r.hold }); }
  async pushKey() { return (await this.rpc("push_key")) as string | null; }
  async addDevice(platform: "webpush" | "fcm", endpoint: string, p256dh: string | null, auth: string | null, label: string) { await this.rpc("device_add", { p_platform: platform, p_endpoint: endpoint, p_p256dh: p256dh, p_auth: auth, p_label: label }); }
  async removeDevice(endpoint: string) { await this.rpc("device_remove", { p_endpoint: endpoint }); }
}
