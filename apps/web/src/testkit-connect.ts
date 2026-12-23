/**
 * An in-memory stand-in for the Connect functions, used only by tests. The real rules (membership, blocks, limits, receipts) are
 * tested on PostgreSQL in supabase/tests/91_connect.sql and on the staging server in connect.live.test.ts.
 */
import type { ConnectChannel, ConnectFile, ConnectKind, ConnectMessage, NoticeKind } from "@b360/domain";
import type { BookingFacility, Declaration, Invitation, ReminderSent, ResidentReminder } from "./appStore";
import { BackendError, type Backend, type ConnectFn, type ResidentFn } from "./backend";
import type { Notice, Person, Prefs, Retention } from "./connectClient";
import type { SocketLike } from "./realtime";
import type { FakeServer } from "./testkit-prod";

interface Chan { id: string; kind: ConnectKind; name: string | null; readOnly: boolean; by: string; members: Map<string, { read: number; delivered: number; muted: string | null }> }
export class FakeConnect {
  chans: Chan[] = []; msgs: ConnectMessage[] = []; blocks = new Set<string>(); reports: { id: number; message: number; reason: string; status: "open" | "upheld" | "dismissed" }[] = [];
  notices: (Notice & { user: string })[] = []; prefs = new Map<string, Prefs>(); files = new Map<string, ConnectFile & { blob?: Blob }>();
  sockets: { url: string; topic: string; s: SocketLike }[] = [];
  /** What the server's own check of a file answers. */
  verdict = "clean"; retention: Retention = { messageDays: null, fileDays: null, hold: false, canChange: false };
  down = false; refuse: string | null = null; loseAnswer = false; sends = 0;
  private n = 0;
  constructor(private readonly srv: FakeServer, private readonly org: string, private readonly building: string) {}
  private id() { this.n += 1; return `00000000-0000-4000-8000-${String(this.n).padStart(12, "0")}`; }
  channel(kind: ConnectKind, name: string | null, members: string[], by = members[0] as string, readOnly = false) {
    const c: Chan = { id: this.id(), kind, name, readOnly, by, members: new Map(members.map((m) => [m, { read: 0, delivered: 0, muted: null }])) };
    this.chans.push(c); return c.id;
  }
  notice(user: string, kind: NoticeKind, ref: Record<string, unknown>) { this.notices.unshift({ id: this.notices.length + 1, user, kind, orgId: this.org, buildingId: this.building, ref, at: "2027-01-01T10:00:00Z", read: false }); this.hint(user, "note"); }
  hint(user: string, what: string) { for (const x of this.sockets) if (x.topic === `realtime:b360:user:${user}`) x.s.onmessage?.({ data: JSON.stringify({ topic: x.topic, event: "broadcast", payload: { event: "sync", payload: { what } } }) }); }
  socket = (url: string): SocketLike => {
    const s: SocketLike = {
      readyState: 0, onopen: null, onmessage: null, onclose: null, onerror: null, close: () => { s.readyState = 3; this.sockets = this.sockets.filter((x) => x.s !== s); s.onclose?.(); },
      send: (raw) => { const m = JSON.parse(raw) as { topic: string; event: string }; if (m.event === "phx_join") { this.sockets.push({ url, topic: m.topic, s }); s.onmessage?.({ data: JSON.stringify({ topic: m.topic, event: "phx_reply", payload: { status: "ok" } }) }); } },
    };
    queueMicrotask(() => { if (this.down) { s.readyState = 3; s.onclose?.(); } else { s.readyState = 1; s.onopen?.(); } });
    return s;
  };
  attachTo(be: Backend): Backend {
    return { ...be, connect: {
      socketUrl: "wss://x.example.invalid/realtime",
      rpc: async (token, fn, a) => { await Promise.resolve(); if (this.down) throw new BackendError("UNAVAILABLE"); const s = this.srv.tokens.get(token); if (!s) throw new BackendError("SESSION_INVALID"); return structuredClone(this.run(s.userId, fn, a)); },
      upload: (_t, path, file) => { const f = [...this.files.values()].find((x) => x.path === path); if (f) f.blob = file; return Promise.resolve(); },
      scan: (id) => Promise.resolve(this.files.get(id) ? this.verdict : null),
      download: (_t, path) => { const f = [...this.files.values()].find((x) => x.path === path); return f?.blob ? Promise.resolve(f.blob) : Promise.reject(new BackendError("FILE_REFUSED")); },
    } };
  }
  private mine(me: string, id: unknown) { const c = this.chans.find((x) => x.id === id && x.members.has(me)); if (!c) throw new BackendError("FORBIDDEN"); return c; }
  private run(me: string, fn: ConnectFn, a: Record<string, unknown>): unknown {
    const seen = (m: ConnectMessage) => !this.blocks.has(`${me}>${m.author}`);
    const of = (c: Chan) => this.msgs.filter((m) => m.channel === c.id && seen(m));
    switch (fn) {
      case "people": return this.srv.users.map((u): Person => { const m = this.srv.members.filter((x) => x.userId === u.id); return { userId: u.id, name: this.prefs.get(u.id)?.name ?? null, roles: m.map((x) => x.role), units: m.flatMap((x) => (x.unit ? [x.unit] : [])), blocked: this.blocks.has(`${me}>${u.id}`) }; }).filter((p) => p.roles.length > 0);
      case "list": return this.chans.filter((c) => c.members.has(me)).map((c): ConnectChannel => { const own = c.members.get(me) as { read: number; muted: string | null }; const l = of(c); return { id: c.id, kind: c.kind, name: c.name, readOnly: c.readOnly, mine: c.by === me, mutedUntil: own.muted, unread: l.filter((m) => m.id > own.read && m.author !== me).length, last: l.at(-1) ?? null, members: c.kind === "building" ? [] : [...c.members].map(([userId, v]) => ({ userId, read: v.read, delivered: v.delivered })), readers: c.kind === "building" ? [...c.members].filter(([u]) => u !== me).map(([, v]) => v.read) : null }; });
      case "history": { const c = this.mine(me, a["p_channel"]); return of(c).filter((m) => a["p_before"] === null || m.id < Number(a["p_before"])).slice(-Number(a["p_limit"])); }
      case "sync": { const l = this.msgs.filter((m) => m.id > Number(a["p_after"]) && this.chans.some((c) => c.id === m.channel && c.members.has(me)) && seen(m)); for (const m of l) { const v = this.chans.find((c) => c.id === m.channel)?.members.get(me); if (v && v.delivered < m.id) { v.delivered = m.id; if (m.author !== me) queueMicrotask(() => { this.hint(m.author, "read"); }); } } return l; }
      case "send": {
        this.sends += 1;
        const c = this.mine(me, a["p_channel"]);
        if (this.refuse) throw new BackendError(this.refuse);
        const old = this.msgs.find((m) => m.key === a["p_key"] && m.author === me);
        if (old) return { id: old.id, repeat: true };
        const m: ConnectMessage = { id: this.msgs.length + 1, channel: c.id, author: me, authorRole: "", authorName: null, at: "2027-01-01T10:00:00Z", key: a["p_key"] as string, hidden: false, body: a["p_body"] as string, attachments: (a["p_attachments"] as string[]).map((x) => { const { blob: _b, ...f } = this.files.get(x) as ConnectFile & { blob?: Blob }; void _b; return f; }) };
        this.msgs.push(m);
        for (const u of c.members.keys()) if (u !== me) queueMicrotask(() => { this.hint(u, "message"); });
        if (this.loseAnswer) { this.loseAnswer = false; throw new BackendError("UNAVAILABLE"); }
        return { id: m.id, repeat: false };
      }
      case "read": { const v = this.mine(me, a["p_channel"]).members.get(me); if (v) { v.read = Math.max(v.read, Number(a["p_upto"])); v.delivered = Math.max(v.delivered, v.read); } for (const u of this.mine(me, a["p_channel"]).members.keys()) if (u !== me) queueMicrotask(() => { this.hint(u, "read"); }); return null; }
      case "open_direct": return this.chans.find((c) => c.kind === "direct" && c.members.has(me) && c.members.has(a["p_user"] as string))?.id ?? this.channel("direct", null, [me, a["p_user"] as string]);
      case "create": return this.channel(a["p_kind"] as ConnectKind, a["p_name"] as string, [me, ...(a["p_members"] as string[])], me, a["p_read_only"] as boolean);
      case "add": this.mine(me, a["p_channel"]).members.set(a["p_user"] as string, { read: 0, delivered: 0, muted: null }); return null;
      case "remove": this.mine(me, a["p_channel"]).members.delete(a["p_user"] as string); return null;
      case "mute": { const v = this.mine(me, a["p_channel"]).members.get(me); if (v) v.muted = a["p_until"] as string | null; return null; }
      case "block": { const k = `${me}>${a["p_user"] as string}`; if (a["p_on"]) this.blocks.add(k); else this.blocks.delete(k); return null; }
      case "report": this.reports.push({ id: this.reports.length + 1, message: a["p_message"] as number, reason: a["p_reason"] as string, status: "open" }); return null;
      case "reports_list": return this.reports.map((r) => { const m = this.msgs.find((x) => x.id === r.message) as ConnectMessage; return { ...r, body: m.body, author: m.author, at: m.at }; });
      case "decide": { const r = this.reports.find((x) => x.id === a["p_report"]) as { status: string; message: number }; r.status = a["p_uphold"] ? "upheld" : "dismissed"; if (a["p_uphold"]) this.msgs = this.msgs.map((m) => (m.id === r.message ? { ...m, hidden: true, body: "" } : m)); return null; }
      case "search": return this.msgs.filter((m) => m.body.toLowerCase().includes(String(a["p_q"]).toLowerCase()) && this.chans.some((c) => c.id === m.channel && c.members.has(me)));
      case "attach": { const id = this.id(); const f = { id, name: a["p_name"] as string, mime: a["p_mime"] as string, bytes: a["p_bytes"] as number, sha256: a["p_sha256"] as string, path: `${this.org}/${id}` }; this.files.set(id, f); return { id, path: f.path }; }
      case "notifications": return this.notices.filter((n) => n.user === me).map(({ user: _u, ...n }) => { void _u; return n; });
      case "notifications_read": this.notices = this.notices.map((n) => (n.user === me && (a["p_only"] === n.id || (a["p_only"] === undefined && n.id <= Number(a["p_upto"]))) ? { ...n, read: true } : n)); return null;
      case "prefs_get": return this.prefs.get(me) ?? { off: [], quietFrom: null, quietTo: null, tz: "Europe/Athens", preview: false, visible: false, name: null, lang: "el" };
      case "prefs_set": this.prefs.set(me, a["p"] as Prefs); return null;
      case "stats": return { push: { delivered: 2, failed: 1 }, failures: [], messagesToday: this.msgs.length, messagesLimit: 2000, pushesToday: 3, pushesLimit: 5000, storageBytes: 2048, storageLimit: 104857600 };
      case "retention_get": return this.retention;
      case "retention_set": this.retention = { ...this.retention, messageDays: a["p_message_days"] as number | null, fileDays: a["p_file_days"] as number | null, hold: a["p_hold"] as boolean }; return null;
      default: return null;
    }
  }
}

/** The same for migration 12. The real rules are tested in supabase/tests/93_residents.sql and on staging. */
export class FakeResidents {
  decls: (Declaration & { by: string; key: string })[] = []; invites: (Invitation & { code: string })[] = []; calls: { fn: string; args: Record<string, unknown> }[] = [];
  confirmed: { id: string; by: string }[] = [];
  refuse: string | null = null; loseAnswer = false;
  readonly today = new Date().toISOString().slice(0, 10);
  facilities: BookingFacility[] = []; reminders: ResidentReminder[] = []; sent: ReminderSent[] = [];
  bookings: { id: string; key?: string; facility: string; unit: string; day: string; from: number; to: number; by: string; status: "confirmed" | "cancelled"; note: string | null }[] = [];
  constructor(private readonly srv: FakeServer, private readonly org: string, private readonly building: string) {}
  attachTo(be: Backend): Backend {
    return { ...be, residents: {
      rpc: async (token, fn, a) => {
        await Promise.resolve();
        const s = this.srv.tokens.get(token); if (!s) throw new BackendError("SESSION_INVALID");
        this.calls.push({ fn, args: a });
        if (this.refuse) { const c = this.refuse; this.refuse = null; throw new BackendError(c); }
        const r = this.run(s.userId, fn, a);
        if (this.loseAnswer) { this.loseAnswer = false; throw new BackendError("UNAVAILABLE"); }
        return structuredClone(r);
      },
      onboard: async (code, email, password) => {
        await Promise.resolve();
        if (!this.invites.some((i) => i.code === code && i.email === email && i.status === "open")) throw new BackendError("INVITE_INVALID");
        if (this.srv.users.some((u) => u.email === email)) return "ACCOUNT_EXISTS";
        this.srv.addUser({ id: `new-${this.srv.users.length}`, email, password }); return "CREATED";
      },
    } };
  }
  private anns() { return ((this.srv.books.get(`${this.org}/${this.building}`)?.at(-1)?.snapshot as { ext?: { community?: { announcements?: { id: string; title: string; body: string; at: string; audience: string; draft?: boolean; requireConfirm: boolean }[] } } } | undefined)?.ext?.community?.announcements ?? []); }
  private run(me: string, fn: ResidentFn, a: Record<string, unknown>): unknown {
    const plain = ({ by: _b, key: _k, ...d }: (typeof this.decls)[number]) => { void _b; void _k; return d; };
    const find = () => { const d = this.decls.find((x) => x.id === a["p_id"]); if (!d) throw new BackendError("NOT_FOUND"); if (d.status !== "pending") throw new BackendError("ALREADY_DECIDED"); return d; };
    switch (fn) {
      case "declaration_add": {
        if (!this.decls.some((d) => d.key === a["p_key"])) this.decls.unshift({ id: `d${this.decls.length + 1}`, by: me, key: a["p_key"] as string, unit: a["p_unit"] as string, amountMinor: a["p_amount"] as number, paidOn: a["p_paid_on"] as string, method: a["p_method"] as "bank", reference: a["p_reference"] as string | null, status: "pending", paymentId: null, note: null, at: "2027-01-01T10:00:00Z" });
        return null;
      }
      case "declaration_mine": return this.decls.filter((d) => d.by === me).map(plain);
      case "declaration_list": return this.decls.filter((d) => d.status !== "withdrawn").map(plain);
      case "declaration_withdraw": find().status = "withdrawn"; return null;
      case "declaration_decide": {
        const d = find();
        if (a["p_confirm"]) {
          const pays = (this.srv.books.get(`${this.org}/${this.building}`)?.at(-1)?.snapshot["payments"] ?? []) as { id: string; unit: string; amountMinor: number }[];
          if (!pays.some((p) => p.id === a["p_payment"] && p.unit === d.unit && p.amountMinor === d.amountMinor)) throw new BackendError("PAYMENT_MISMATCH");
        }
        d.status = a["p_confirm"] ? "confirmed" : "rejected"; d.paymentId = a["p_payment"] as string | null; d.note = a["p_note"] as string | null; return null;
      }
      case "invitation_create": { const i = { id: `i${this.invites.length + 1}`, code: `CODE-${this.invites.length + 1}`, role: a["p_role"] as string, unit: a["p_unit"] as string | null, email: a["p_email"] as string, at: "2027-01-01T10:00:00Z", expiresAt: "2027-01-08T10:00:00Z", status: "open" as const }; this.invites.unshift(i); return { id: i.id, code: i.code }; }
      case "invitation_list": return this.invites.map(({ code: _c, ...i }) => { void _c; return i; });
      case "invitation_revoke": { const i = this.invites.find((x) => x.id === a["p_id"]); if (i) i.status = "revoked"; return null; }
      // The server's rules on dates and audiences are tested in supabase/tests/94_announcements.sql. This double knows drafts and owners only.
      case "announcements_mine": return this.anns().filter((x) => !x.draft && x.audience !== "tenants").map((x) => ({ id: x.id, title: x.title, body: x.body, date: x.at.slice(0, 10), pinned: false, requireConfirm: x.requireConfirm, confirmed: this.confirmed.some((y) => y.id === x.id && y.by === me) }));
      case "announcement_confirm": this.confirmed.push({ id: a["p_id"] as string, by: me }); return null;
      case "announcements_confirmed": return Object.fromEntries(this.anns().filter((x) => x.requireConfirm).map((x) => [x.id, { count: this.confirmed.filter((y) => y.id === x.id).length, of: 1 }]));
      // The booking and reminder rules of the server are tested in supabase/tests/95_bookings_reminders.sql.
      case "bookings_view": {
        const staff = me === "mgr", units = ["U1"];
        return { today: this.today, facilities: this.facilities,
          bookings: this.bookings.filter((b) => b.status === "confirmed").map(({ id, facility, unit, day, from, to, by }) => ({ id, facility, day, from, to, unit: staff || units.includes(unit) ? unit : null, mine: by === me, inBook: false })),
          cancelled: this.bookings.filter((b) => b.status === "cancelled" && b.by === me && b.note).map(({ id, facility, day, from, to, note }) => ({ id, facility, day, from, to, note })) };
      }
      case "booking_add": {
        if (!this.bookings.some((b) => b.key === a["p_key"])) this.bookings.push({ id: `b${this.bookings.length + 1}`, key: a["p_key"] as string, facility: a["p_facility"] as string, unit: a["p_unit"] as string, day: a["p_day"] as string, from: a["p_from"] as number, to: a["p_to"] as number, by: me, status: "confirmed", note: null });
        return null;
      }
      case "booking_cancel": { const b = this.bookings.find((x) => x.id === a["p_id"]); if (!b) throw new BackendError("FORBIDDEN"); b.status = "cancelled"; b.note = a["p_note"] as string | null; return null; }
      case "reminders_mine": return this.reminders;
      case "reminders_sent": return this.sent;
      case "invitation_accept": {
        const mail = this.srv.users.find((u) => u.id === me)?.email, i = this.invites.find((x) => x.code === a["p_code"] && x.email === mail && x.status === "open");
        if (!i) throw new BackendError("INVITE_INVALID");
        i.status = "used"; this.srv.grant({ userId: me, orgId: this.org, buildingId: this.building, role: i.role, ...(i.unit ? { unit: i.unit } : {}) }); return null;
      }
    }
  }
}
