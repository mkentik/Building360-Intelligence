/**
 * Community (M13-M17): channels and direct messages, read receipts, attachments (metadata only),
 * mute/block/report, moderation, announcements with read confirmation, incidents/complaints and polls.
 * Privacy: residents only see channels they belong to; no resident sees another resident's debt here.
 */
import type { Book } from "./book";
import { assertIsoDate } from "./dates";
import { DomainError } from "./errors";
import { Module, clone, req, text } from "./module";

export interface Channel { id: string; kind: "building" | "group" | "direct"; name: string; members: string[]; createdBy: string; readOnly: boolean }
export interface Attachment { name: string; mime: string; bytes: number; sha256: string }
export interface Message { id: string; channelId: string; from: string; body: string; at: string; attachments: Attachment[]; readBy: string[]; hidden?: { by: string; reason: string } }
export interface Report { id: string; messageId: string; by: string; reason: string; status: "open" | "upheld" | "dismissed"; decidedBy?: string }
export interface Announcement { id: string; title: string; body: string; at: string; by: string; audience: "all" | "owners" | "tenants"; requireConfirm: boolean; confirmedBy: string[]; pinned: boolean; expires?: string; /** Not published: only staff see it. */ draft?: true; /** Visible from this date (time zone of the building). */ publishOn?: string }
export interface AnnouncementInput { title: string; body: string; audience?: "all" | "owners" | "tenants"; requireConfirm?: boolean; pinned?: boolean; expires?: string }
export type AnnouncementStatus = "draft" | "scheduled" | "published";
export interface Incident { id: string; kind: "complaint" | "maintenance" | "safety" | "noise" | "other"; title: string; body: string; unit?: string; by: string; at: string; status: "open" | "in_progress" | "resolved" | "closed"; priority: "low" | "normal" | "high" | "urgent"; history: { at: string; by: string; status: string; note: string }[]; workOrderId?: string; private: boolean; /** M33-07 */ confirmation?: { by: string; at: string; accepted: boolean }; /** M33-08 */ relatedTo?: string[] }
export interface Poll { id: string; question: string; options: string[]; by: string; closes: string; votes: Record<string, number>; anonymous: boolean; voters: string[] }
interface CommState { channels: Channel[]; messages: Message[]; reports: Report[]; blocks: Record<string, string[]>; mutes: Record<string, string[]>; announcements: Announcement[]; incidents: Incident[]; polls: Poll[] }

const ALLOWED_MIME = ["application/pdf", "image/jpeg", "image/png", "image/webp", "text/plain"];
const MAX_ATTACHMENT = 10 * 1024 * 1024;

export class Community extends Module<CommState> {
  constructor(book: Book) {
    super(book, "community", () => ({ channels: [], messages: [], reports: [], blocks: {}, mutes: {}, announcements: [], incidents: [], polls: [] }));
  }
  private isStaff(userId: string) { return this.book.can(userId, "channel:manage"); }
  createChannel(userId: string, input: { kind: "building" | "group"; name: string; members: string[]; readOnly?: boolean }): Channel {
    this.need(userId, "channel:manage");
    const c: Channel = { id: this.id("CH"), kind: input.kind, name: text(input.name, "channel name", 80), members: [...new Set([userId, ...input.members])], createdBy: userId, readOnly: !!input.readOnly };
    this.st.channels.push(c);
    this.done(userId, "channel.create", c.id);
    return clone(c);
  }
  /** Direct message thread between two members (blocked users cannot open one). */
  direct(userId: string, other: string): Channel {
    this.need(userId, "message:send");
    req(userId !== other, "INVALID", "cannot message yourself");
    req(this.book.rolesOf(other).length > 0, "NOT_FOUND", "recipient is not a member of this building");
    req(!this.st.blocks[other]?.includes(userId) && !this.st.blocks[userId]?.includes(other), "BLOCKED", "messaging between these members is blocked");
    const existing = this.st.channels.find((c) => c.kind === "direct" && c.members.includes(userId) && c.members.includes(other));
    if (existing) return clone(existing);
    const c: Channel = { id: this.id("CH"), kind: "direct", name: "direct", members: [userId, other], createdBy: userId, readOnly: false };
    this.st.channels.push(c);
    this.done(userId, "channel.direct", c.id);
    return clone(c);
  }
  myChannels(userId: string) {
    const mine = this.st.channels.filter((c) => c.members.includes(userId) || (c.kind === "building" && this.book.rolesOf(userId).length > 0));
    return mine.map((c) => ({ ...clone(c), unread: this.st.messages.filter((m) => m.channelId === c.id && !m.readBy.includes(userId) && m.from !== userId && !m.hidden).length, muted: !!this.st.mutes[userId]?.includes(c.id) }));
  }
  private member(userId: string, channelId: string): Channel {
    const c = this.st.channels.find((x) => x.id === channelId);
    if (!c) throw new DomainError("NOT_FOUND", "channel not found");
    const ok = c.members.includes(userId) || (c.kind === "building" && this.book.rolesOf(userId).length > 0);
    if (!ok) { this.book.audit(userId, "channel.denied", channelId); throw new DomainError("NOT_A_MEMBER", "you are not a member of this channel"); }
    return c;
  }
  send(userId: string, channelId: string, body: string, attachments: Attachment[] = []): Message {
    this.need(userId, "message:send");
    const c = this.member(userId, channelId);
    req(!c.readOnly || this.isStaff(userId), "READ_ONLY", "this channel is read-only");
    if (c.kind === "direct") { const other = c.members.find((m) => m !== userId) as string; req(!this.st.blocks[other]?.includes(userId), "BLOCKED", "this member has blocked you"); }
    for (const a of attachments) {
      req(ALLOWED_MIME.includes(a.mime), "ATTACHMENT_TYPE", "only PDF, images and text files");
      req(Number.isSafeInteger(a.bytes) && a.bytes > 0 && a.bytes <= MAX_ATTACHMENT, "ATTACHMENT_SIZE", "attachments up to 10 MB");
      req(/^[0-9a-f]{64}$/.test(a.sha256), "ATTACHMENT_HASH", "attachment checksum required");
      text(a.name, "file name", 120);
    }
    const m: Message = { id: this.id("MSG"), channelId, from: userId, body: text(body, "message", 4000), at: this.now(), attachments: clone(attachments), readBy: [userId] };
    this.st.messages.push(m);
    this.done(userId, "message.send", m.id);
    return clone(m);
  }
  /** The messages that this person may see. Changes nothing, so a screen may call it while it draws. */
  view(userId: string, channelId: string): Message[] {
    this.member(userId, channelId);
    const blocked = new Set(this.st.blocks[userId] ?? []);
    const list = this.st.messages.filter((m) => m.channelId === channelId && !blocked.has(m.from));
    const staff = this.isStaff(userId);
    return list.map((m) => (m.hidden && !staff ? { ...clone(m), body: "[hidden by moderator]", attachments: [] } : clone(m)));
  }
  /** Marks the messages as read and returns them. Writes only when something was unread. */
  read(userId: string, channelId: string): Message[] {
    const seen = new Set(this.view(userId, channelId).map((m) => m.id));
    let changed = false;
    for (const m of this.st.messages) if (seen.has(m.id) && !m.readBy.includes(userId)) { m.readBy.push(userId); changed = true; }
    if (changed) this.book.touch();
    return this.view(userId, channelId);
  }
  mute(userId: string, channelId: string, on: boolean) {
    this.member(userId, channelId);
    const s = new Set(this.st.mutes[userId] ?? []);
    if (on) s.add(channelId); else s.delete(channelId);
    this.st.mutes[userId] = [...s];
    this.book.touch();
  }
  block(userId: string, other: string, on: boolean) {
    req(userId !== other, "INVALID", "cannot block yourself");
    const s = new Set(this.st.blocks[userId] ?? []);
    if (on) s.add(other); else s.delete(other);
    this.st.blocks[userId] = [...s];
    this.done(userId, on ? "member.block" : "member.unblock", other);
  }
  report(userId: string, messageId: string, reason: string): Report {
    const m = this.st.messages.find((x) => x.id === messageId);
    if (!m) throw new DomainError("NOT_FOUND", "message not found");
    this.member(userId, m.channelId);
    const r: Report = { id: this.id("REP"), messageId, by: userId, reason: text(reason, "reason", 500), status: "open" };
    this.st.reports.push(r);
    this.done(userId, "message.report", r.id);
    return clone(r);
  }
  moderate(userId: string, reportId: string, uphold: boolean, note: string) {
    this.need(userId, "moderation:act", reportId);
    const r = this.st.reports.find((x) => x.id === reportId);
    if (!r || r.status !== "open") throw new DomainError("NOT_OPEN", "report is not open");
    const why = uphold ? text(note, "note", 500) : "";
    r.status = uphold ? "upheld" : "dismissed"; r.decidedBy = userId;
    if (uphold) { const m = this.st.messages.find((x) => x.id === r.messageId); if (m) m.hidden = { by: userId, reason: why }; }
    this.done(userId, "moderation.decide", reportId, { upheld: uphold ? 1 : 0 });
  }
  reports(userId: string) { this.need(userId, "moderation:act"); return clone(this.st.reports); }

  private annInput(input: AnnouncementInput) {
    const audience = input.audience ?? "all";
    req(["all", "owners", "tenants"].includes(audience), "INVALID_AUDIENCE", "audience is all, owners or tenants");
    if (input.expires) assertIsoDate(input.expires, "expiry date");
    return { title: text(input.title, "title", 200), body: text(input.body, "body", 8000), audience, requireConfirm: !!input.requireConfirm, pinned: !!input.pinned, ...(input.expires ? { expires: input.expires } : {}) };
  }
  announce(userId: string, input: AnnouncementInput): Announcement {
    this.need(userId, "announcement:publish");
    const a: Announcement = { ...this.annInput(input), id: this.id("ANN"), at: this.now(), by: userId, confirmedBy: [] };
    this.st.announcements.push(a);
    this.done(userId, "announcement.publish", a.id);
    return clone(a);
  }
  private annStatus(a: Announcement): AnnouncementStatus {
    return a.draft ? "draft" : a.publishOn && a.publishOn > this.today() ? "scheduled" : "published";
  }
  /** An announcement that residents have not seen yet. A published one is a record and never changes. */
  private unpublished(userId: string, id: string): Announcement {
    this.need(userId, "announcement:publish", id);
    const a = this.st.announcements.find((x) => x.id === id);
    if (!a) throw new DomainError("NOT_FOUND", "announcement not found");
    req(this.annStatus(a) !== "published", "PUBLISHED", "this announcement is already published");
    return a;
  }
  private annView(a: Announcement) { return { ...clone(a), status: this.annStatus(a) }; }
  saveDraft(userId: string, input: AnnouncementInput) {
    this.need(userId, "announcement:publish");
    const a: Announcement = { ...this.annInput(input), id: this.id("ANN"), at: this.now(), by: userId, confirmedBy: [], draft: true };
    this.st.announcements.push(a);
    this.done(userId, "announcement.draft", a.id);
    return this.annView(a);
  }
  updateDraft(userId: string, id: string, input: AnnouncementInput) {
    const a = this.unpublished(userId, id);
    const next = this.annInput(input);
    delete a.expires;
    Object.assign(a, next);
    this.done(userId, "announcement.edit", id);
    return this.annView(a);
  }
  /** Publishes now, or on a later date. No server job runs: the announcement becomes visible when the date arrives. */
  publishDraft(userId: string, id: string, on?: string) {
    const a = this.unpublished(userId, id);
    if (on !== undefined) { assertIsoDate(on, "publish date"); req(on >= this.today(), "PAST_DATE", "the publish date is in the past"); }
    req(!a.expires || a.expires > (on ?? this.today()), "INVALID_RANGE", "the announcement would expire before it is published");
    delete a.draft; delete a.publishOn;
    a.at = this.now();
    if (on !== undefined && on > this.today()) a.publishOn = on;
    this.done(userId, a.publishOn ? "announcement.schedule" : "announcement.publish", id, a.publishOn ? { on: a.publishOn } : {});
    return this.annView(a);
  }
  /** Turns a scheduled announcement back into a draft. */
  unschedule(userId: string, id: string) {
    const a = this.unpublished(userId, id);
    a.draft = true; delete a.publishOn;
    this.done(userId, "announcement.unschedule", id);
    return this.annView(a);
  }
  discardDraft(userId: string, id: string) {
    this.unpublished(userId, id);
    this.st.announcements = this.st.announcements.filter((x) => x.id !== id);
    this.done(userId, "announcement.discard", id);
  }
  private sees(userId: string, a: Announcement) {
    if (this.book.can(userId, "announcement:publish")) return true;
    if (this.annStatus(a) !== "published") return false;
    if (a.expires && a.expires <= this.today()) return false;
    const roles = this.book.rolesOf(userId);
    return a.audience === "all" || (a.audience === "owners" && roles.includes("owner")) || (a.audience === "tenants" && roles.includes("tenant"));
  }
  announcements(userId: string) {
    this.need(userId, "announcement:read");
    const when = (a: Announcement) => a.publishOn ?? a.at;
    return this.st.announcements.filter((a) => this.sees(userId, a)).sort((a, b) => Number(b.pinned) - Number(a.pinned) || (when(a) < when(b) ? 1 : -1))
      .map((a) => ({ ...this.annView(a), confirmedBy: this.book.can(userId, "announcement:publish") ? [...a.confirmedBy] : a.confirmedBy.filter((u) => u === userId), confirmedCount: a.confirmedBy.length }));
  }
  confirm(userId: string, id: string) {
    this.need(userId, "announcement:read");
    const a = this.st.announcements.find((x) => x.id === id);
    if (!a || !this.sees(userId, a)) throw new DomainError("NOT_FOUND", "announcement not found");
    if (!a.confirmedBy.includes(userId)) a.confirmedBy.push(userId);
    this.done(userId, "announcement.confirm", id);
  }
  reportIncident(userId: string, input: { kind: Incident["kind"]; title: string; body: string; unit?: string; priority?: Incident["priority"]; private?: boolean }): Incident {
    this.need(userId, "incident:report");
    if (input.unit) req(this.book.can(userId, "incident:manage") || this.book.unitsOf(userId).includes(input.unit), "NOT_YOUR_UNIT", "you can report only for your own unit");
    const i: Incident = { id: this.id("INC"), kind: input.kind, title: text(input.title, "title", 200), body: text(input.body, "description", 4000), by: userId, at: this.now(), status: "open", priority: input.priority ?? "normal", history: [], private: !!input.private, ...(input.unit ? { unit: input.unit } : {}) };
    i.history.push({ at: i.at, by: userId, status: "open", note: "reported" });
    this.st.incidents.push(i);
    this.done(userId, "incident.report", i.id, { kind: i.kind });
    return clone(i);
  }
  updateIncident(userId: string, id: string, status: Incident["status"], note: string, workOrderId?: string) {
    this.need(userId, "incident:manage", id);
    const i = this.st.incidents.find((x) => x.id === id);
    if (!i) throw new DomainError("NOT_FOUND", "incident not found");
    req(i.status !== "closed", "CLOSED", "closed incidents cannot change");
    const why = text(note, "note", 1000);
    i.status = status;
    if (workOrderId) i.workOrderId = workOrderId;
    i.history.push({ at: this.now(), by: userId, status, note: why });
    this.done(userId, "incident.update", id, { status });
  }
  /** M33-05: hours to first answer (leave "open") and to resolution, by priority. Targets are a building decision, not a legal promise. */
  static readonly SLA_HOURS: Record<Incident["priority"], { respond: number; resolve: number }> = { urgent: { respond: 2, resolve: 24 }, high: { respond: 8, resolve: 72 }, normal: { respond: 48, resolve: 240 }, low: { respond: 120, resolve: 720 } };
  slaStatus(userId: string, id: string, onIso: string): { respond: "met" | "ok" | "breached"; resolve: "met" | "ok" | "breached"; hoursOpen: number } {
    this.need(userId, "incident:manage", id);
    const i = this.st.incidents.find((x) => x.id === id);
    if (!i) throw new DomainError("NOT_FOUND", "incident not found");
    const t = Community.SLA_HOURS[i.priority];
    const h = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 3600000;
    const first = i.history.find((x) => x.status !== "open");
    const done = i.status !== "resolved" && i.status !== "closed" ? undefined : [...i.history].reverse().find((x) => x.status === "resolved" || x.status === "closed");
    const st = (end: { at: string } | undefined, limit: number): "met" | "ok" | "breached" => (end ? (h(i.at, end.at) <= limit ? "met" : "breached") : h(i.at, onIso) <= limit ? "ok" : "breached");
    return { respond: st(first, t.respond), resolve: st(done, t.resolve), hoursOpen: h(i.at, onIso) };
  }
  /** M33-07: the reporter says whether the fix worked. "No" reopens the incident; "yes" closes it. */
  confirmResolved(userId: string, id: string, accepted: boolean, note: string) {
    const i = this.st.incidents.find((x) => x.id === id);
    if (!i) throw new DomainError("NOT_FOUND", "incident not found");
    req(i.by === userId, "NOT_REPORTER", "only the person who reported it can confirm");
    req(i.status === "resolved", "NOT_RESOLVED", "the incident is not marked resolved");
    const why = text(note, "note", 1000);
    i.confirmation = { by: userId, at: this.now(), accepted };
    i.status = accepted ? "closed" : "open";
    i.history.push({ at: this.now(), by: userId, status: i.status, note: why });
    this.done(userId, "incident.confirm", id, { accepted: accepted ? 1 : 0 });
  }
  /** M33-08: link a new incident to earlier ones about the same problem. Staff only; links are both ways. */
  linkRecurring(userId: string, id: string, otherId: string) {
    this.need(userId, "incident:manage", id);
    req(id !== otherId, "SAME_INCIDENT", "an incident cannot repeat itself");
    const a = this.st.incidents.find((x) => x.id === id); const b = this.st.incidents.find((x) => x.id === otherId);
    if (!a || !b) throw new DomainError("NOT_FOUND", "incident not found");
    a.relatedTo = [...new Set([...(a.relatedTo ?? []), otherId])]; b.relatedTo = [...new Set([...(b.relatedTo ?? []), id])];
    this.done(userId, "incident.link", id);
  }
  /** Possible repeats: same kind and unit (or both without a unit) reported in the last 90 days. A suggestion, never an automatic link. */
  recurrenceCandidates(userId: string, id: string) {
    this.need(userId, "incident:manage", id);
    const a = this.st.incidents.find((x) => x.id === id);
    if (!a) throw new DomainError("NOT_FOUND", "incident not found");
    return clone(this.st.incidents.filter((x) => x.id !== id && x.kind === a.kind && x.unit === a.unit && Math.abs(Date.parse(a.at) - Date.parse(x.at)) <= 90 * 86400000 && !(a.relatedTo ?? []).includes(x.id)));
  }
  /** Staff see all; residents see public incidents and their own private ones. */
  incidents(userId: string) {
    const staff = this.book.can(userId, "incident:manage");
    return clone(this.st.incidents.filter((i) => staff || !i.private || i.by === userId));
  }
  createPoll(userId: string, question: string, options: string[], closes: string, anonymous = true): Poll {
    this.need(userId, "poll:create");
    req(options.length >= 2 && options.length <= 10 && new Set(options).size === options.length, "INVALID_OPTIONS", "2-10 distinct options");
    const p: Poll = { id: this.id("POLL"), question: text(question, "question", 300), options: options.map((o) => text(o, "option", 120)), by: userId, closes, votes: {}, anonymous, voters: [] };
    this.st.polls.push(p);
    this.done(userId, "poll.create", p.id);
    return clone(p);
  }
  /** Informal poll (not a legal vote: assemblies use governance). One vote per member. */
  votePoll(userId: string, id: string, option: number) {
    this.need(userId, "message:send");
    const p = this.st.polls.find((x) => x.id === id);
    if (!p) throw new DomainError("NOT_FOUND", "poll not found");
    req(this.now() < p.closes, "CLOSED", "poll closed");
    req(!p.voters.includes(userId), "ALREADY_VOTED", "already voted");
    req(Number.isSafeInteger(option) && option >= 0 && option < p.options.length, "INVALID_OPTION", "invalid option");
    p.voters.push(userId);
    p.votes[String(option)] = (p.votes[String(option)] ?? 0) + 1;
    if (!p.anonymous) this.book.audit(userId, "poll.vote", id, { option }); else this.book.touch();
  }
  polls(userId: string) {
    this.need(userId, "message:send");
    return this.st.polls.map((p) => ({ id: p.id, question: p.question, options: [...p.options], closes: p.closes, results: p.options.map((_, i) => p.votes[String(i)] ?? 0), voted: p.voters.includes(userId), anonymous: p.anonymous }));
  }
}
