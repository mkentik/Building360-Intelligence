/**
 * Assemblies and decisions (M18-M20): agenda, proxies, quorum, voting by unit or by shares,
 * secret or open ballots, minutes and an append-only decision register.
 * This is a record-keeping tool; it does not replace local legal requirements.
 */
import type { Book } from "./book";
import { DomainError } from "./errors";
import { Module, clone, req, text } from "./module";
import { sha256Hex } from "./crypto";

export interface AgendaItem { id: string; title: string; majorityBp: number; basis: "unit" | "shares"; secret: boolean; tally: { yes: number; no: number; abstain: number }; ballots: Record<string, "yes" | "no" | "abstain">; secretVoters: string[]; result?: "approved" | "rejected" }
export interface Assembly { id: string; title: string; date: string; quorumBp: number; weight: string; status: "draft" | "convened" | "open" | "closed"; items: AgendaItem[]; attendance: string[]; proxies: { from: string; to: string; doc: string }[]; minutes?: { text: string; hash: string; approvedBy: string; at: string };
  /** Weights of the units entitled to vote, frozen when the assembly is convened. Later structure changes never alter a past vote. */
  snap?: Record<string, number> }
export interface Decision { seq: number; assemblyId: string; itemId: string; title: string; result: string; yes: number; no: number; abstain: number; basis: string; at: string; hash: string; prevHash: string }
interface GovState { assemblies: Assembly[]; register: Decision[] }

export class Governance extends Module<GovState> {
  constructor(book: Book) { super(book, "governance", () => ({ assemblies: [], register: [] })); }
  create(userId: string, input: { title: string; date: string; quorumBp: number; weight?: string; items: { title: string; majorityBp: number; basis: "unit" | "shares"; secret?: boolean }[] }): Assembly {
    this.need(userId, "assembly:manage");
    req(Number.isSafeInteger(input.quorumBp) && input.quorumBp > 0 && input.quorumBp <= 10000, "INVALID_QUORUM", "quorum 1-10000 bp");
    req(input.items.length > 0 && input.items.every((i) => i.majorityBp > 5000 && i.majorityBp <= 10000), "INVALID_ITEMS", "agenda items need a majority rule");
    const a: Assembly = { id: this.id("GA"), title: text(input.title, "title", 200), date: input.date, quorumBp: input.quorumBp, weight: input.weight ?? "mil", status: "draft", attendance: [], proxies: [],
      items: input.items.map((i) => ({ id: this.id("AI"), title: text(i.title, "item", 300), majorityBp: i.majorityBp, basis: i.basis, secret: !!i.secret, tally: { yes: 0, no: 0, abstain: 0 }, ballots: {}, secretVoters: [] })) };
    this.st.assemblies.push(a);
    this.done(userId, "assembly.create", a.id);
    return clone(a);
  }
  /** Voting weights of an assembly: the frozen snapshot, or today's active units for an assembly not yet convened. */
  private weightsOf(a: Assembly): Record<string, number> {
    if (a.snap) return a.snap;
    const w = this.book.unitWeights();
    return Object.fromEntries(this.book.activeUnitCodes().map((u) => [u, w[u]?.[a.weight] ?? 0]));
  }
  private get(id: string) { const a = this.st.assemblies.find((x) => x.id === id); if (!a) throw new DomainError("NOT_FOUND", "assembly not found"); return a; }
  convene(userId: string, id: string) { this.need(userId, "assembly:manage", id); const a = this.get(id); req(a.status === "draft", "INVALID_STATE", "already convened"); a.status = "convened"; const w = this.book.unitWeights(); a.snap = Object.fromEntries(this.book.activeUnitCodes().map((u) => [u, w[u]?.[a.weight] ?? 0])); this.done(userId, "assembly.convene", id); }
  /** A unit owner appoints a proxy for one assembly. */
  grantProxy(userId: string, id: string, toUser: string, doc: string) {
    this.need(userId, "proxy:grant", id);
    const a = this.get(id);
    req(a.status === "convened" || a.status === "draft", "INVALID_STATE", "proxies are recorded before voting opens");
    const units = this.book.unitsOf(userId);
    req(units.length > 0 && this.book.rolesOf(userId).includes("owner"), "NOT_OWNER", "only unit owners grant proxies");
    req(toUser !== userId && this.book.rolesOf(toUser).length > 0, "INVALID_PROXY", "proxy must be another member");
    req(!a.proxies.some((p) => p.from === userId), "PROXY_EXISTS", "a proxy already exists");
    a.proxies.push({ from: userId, to: toUser, doc: text(doc, "proxy document reference") });
    this.done(userId, "proxy.grant", id, { to: toUser });
  }
  /** Units a user represents in person or by proxy. */
  private represented(a: Assembly, userId: string): string[] {
    const own = this.book.rolesOf(userId).includes("owner") ? this.book.unitsOf(userId) : [];
    const proxied = a.proxies.filter((p) => p.to === userId).flatMap((p) => this.book.unitsOf(p.from));
    const gaveAway = a.proxies.some((p) => p.from === userId);
    return [...new Set([...(gaveAway ? [] : own), ...proxied])];
  }
  checkIn(userId: string, id: string, attendee: string) {
    this.need(userId, "assembly:manage", id);
    const a = this.get(id);
    req(a.status === "convened", "INVALID_STATE", "assembly not convened");
    for (const u of this.represented(a, attendee)) if (!a.attendance.includes(u)) a.attendance.push(u);
    this.done(userId, "assembly.checkin", id, { attendee });
  }
  quorum(id: string) {
    const a = this.get(id);
    const sw = this.weightsOf(a);
    const total = Object.values(sw).reduce((s, x) => s + x, 0);
    const present = a.attendance.reduce((s, u) => s + (sw[u] ?? 0), 0);
    return { presentUnits: a.attendance.length, totalUnits: Object.keys(sw).length, presentWeight: present, totalWeight: total, reached: present * 10000 >= total * a.quorumBp };
  }
  open(userId: string, id: string) {
    this.need(userId, "assembly:manage", id);
    const a = this.get(id);
    req(a.status === "convened", "INVALID_STATE", "assembly not convened");
    req(this.quorum(id).reached, "NO_QUORUM", "quorum not reached");
    a.status = "open";
    this.done(userId, "assembly.open", id);
  }
  vote(userId: string, id: string, itemId: string, choice: "yes" | "no" | "abstain") {
    this.need(userId, "vote:cast", id);
    const a = this.get(id);
    req(a.status === "open", "INVALID_STATE", "voting is not open");
    const item = a.items.find((i) => i.id === itemId);
    if (!item) throw new DomainError("NOT_FOUND", "agenda item not found");
    const units = this.represented(a, userId).filter((u) => a.attendance.includes(u));
    req(units.length > 0, "NO_VOTING_RIGHT", "you represent no present unit");
    const w = this.weightsOf(a);
    for (const u of units) {
      const key = item.secret ? sha256Hex(`${a.id}|${item.id}|${u}`) : u;
      req(!(item.secret ? item.secretVoters.includes(key) : item.ballots[u]), "ALREADY_VOTED", `unit ${u} already voted`);
      const weight = item.basis === "unit" ? 1 : (w[u] ?? 0);
      item.tally[choice] += weight;
      if (item.secret) item.secretVoters.push(key); else item.ballots[u] = choice;
    }
    // Secret ballots keep only who voted (hashed), never what.
    if (item.secret) this.book.touch(); else this.done(userId, "vote.cast", item.id, { units: units.length, choice });
  }
  close(userId: string, id: string) {
    this.need(userId, "assembly:manage", id);
    const a = this.get(id);
    req(a.status === "open", "INVALID_STATE", "assembly not open");
    a.status = "closed";
    const w = this.weightsOf(a);
    for (const item of a.items) {
      const base = item.basis === "unit" ? a.attendance.length : a.attendance.reduce((s, u) => s + (w[u] ?? 0), 0);
      // Threshold is "at least majorityBp of the present weight" (use 5001 for a simple majority, 6666 for two thirds).
      item.result = item.tally.yes * 10000 >= base * item.majorityBp ? "approved" : "rejected";
      const prev = this.st.register.at(-1)?.hash ?? "0".repeat(64);
      const d: Omit<Decision, "hash"> = { seq: this.st.register.length + 1, assemblyId: a.id, itemId: item.id, title: item.title, result: item.result, yes: item.tally.yes, no: item.tally.no, abstain: item.tally.abstain, basis: item.basis, at: this.now(), prevHash: prev };
      this.st.register.push({ ...d, hash: sha256Hex(prev + JSON.stringify(d)) });
    }
    this.done(userId, "assembly.close", id);
    return clone(a.items.map((i) => ({ id: i.id, title: i.title, result: i.result, tally: i.tally })));
  }
  recordMinutes(userId: string, id: string, minutes: string) {
    this.need(userId, "assembly:manage", id);
    const a = this.get(id);
    req(a.status === "closed", "INVALID_STATE", "minutes follow the closing");
    req(!a.minutes, "MINUTES_LOCKED", "minutes are final; add a correction as a new decision");
    const t = text(minutes, "minutes", 50000);
    a.minutes = { text: t, hash: sha256Hex(t), approvedBy: userId, at: this.now() };
    this.done(userId, "assembly.minutes", id);
  }
  list(userId: string) {
    this.need(userId, "announcement:read");
    return this.st.assemblies.map((a) => ({ ...clone(a), items: a.items.map((i) => ({ ...clone(i), ballots: i.secret ? {} : clone(i.ballots), secretVoters: [] })) }));
  }
  register(userId: string) { this.need(userId, "announcement:read"); return clone(this.st.register); }
  /** Tamper check over the hash chain. */
  verifyRegister(): boolean {
    let prev = "0".repeat(64);
    for (const d of this.st.register) {
      const { hash, ...rest } = d;
      if (rest.prevHash !== prev || sha256Hex(prev + JSON.stringify(rest)) !== hash) return false;
      prev = hash;
    }
    return true;
  }
}
