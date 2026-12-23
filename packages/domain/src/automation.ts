/**
 * Automation (M40): rules that PREPARE work for a person. They create drafts, reminders
 * and work orders, never publish periods, pay, approve or transfer money.
 * A rule runs when a person with the permission checks the rules. Nothing runs by itself on a server.
 */
import type { Book } from "./book";
import { Community } from "./community";
import { DomainError } from "./errors";
import { Funds } from "./funds";
import { Maintenance } from "./maintenance";
import { Module, clone, req, text } from "./module";
import { ROLES, type Role } from "./permissions";

export const AUTO_EVENTS = ["incident.urgent", "contract.notice", "fund.below-target"] as const;
export type AutoEvent = (typeof AUTO_EVENTS)[number];
export type Trigger = { kind: "monthly"; day: number } | { kind: "event"; event: AutoEvent };
export const AUTO_ACTIONS = ["generate-recurring-drafts", "send-reminders", "create-work-order", "notify-manager"] as const;
export type AutoAction = (typeof AUTO_ACTIONS)[number];
export interface RuleBody { name: string; trigger: Trigger; action: AutoAction; onlyRoles?: Role[]; needsApproval?: boolean }
export interface RuleVersionInfo extends RuleBody { version: number; at: string; by: string }
/** `version` and `history` are missing in rules that an older app saved: that means version 1. */
export interface AutoRule extends RuleBody { id: string; enabled: boolean; lastRun?: string; version?: number; history?: RuleVersionInfo[] }
export interface AutoRun { id: string; ruleId: string; at: string; key: string; result: string; status?: "done" | "waiting" | "refused" | "failed"; reason?: string; ref?: string; decidedBy?: string }
/** One piece of work that a rule wants to do now. */
export interface AutoDue { ruleId: string; name: string; action: AutoAction; key: string; reason: string; ref: string; waits: boolean }
export type AutoHandlers = Partial<Record<AutoAction, (due: { reason: string; ref: string }) => string>>;
interface AState { rules: AutoRule[]; runs: AutoRun[]; inbox: { id: string; at: string; text: string }[] }

const bodyOf = (r: RuleBody): RuleBody => clone({ name: r.name, trigger: r.trigger, action: r.action, ...(r.onlyRoles?.length ? { onlyRoles: r.onlyRoles } : {}), ...(r.needsApproval ? { needsApproval: true } : {}) });
function checked(r: RuleBody): RuleBody {
  req(AUTO_ACTIONS.includes(r.action), "UNSAFE_ACTION", "automation can only prepare work");
  if (r.trigger.kind === "monthly") req(Number.isSafeInteger(r.trigger.day) && r.trigger.day >= 1 && r.trigger.day <= 28, "INVALID_DAY", "day 1-28");
  else req(AUTO_EVENTS.includes(r.trigger.event), "INVALID_EVENT", "unknown event");
  req((r.onlyRoles ?? []).every((x) => ROLES.includes(x)), "INVALID_ROLE", "unknown role");
  return { ...bodyOf(r), name: text(r.name, "name", 80) };
}

export class Automation extends Module<AState> {
  constructor(book: Book) { super(book, "automation", () => ({ rules: [], runs: [], inbox: [] })); }
  add(userId: string, r: RuleBody): AutoRule {
    this.need(userId, "automation:manage");
    const x: AutoRule = { ...checked(r), id: this.id("AUTO"), enabled: true, version: 1, history: [] };
    this.st.rules.push(x);
    this.done(userId, "automation.add", x.id);
    return clone(x);
  }
  /** M40-08: every change keeps the version before it. */
  update(userId: string, id: string, patch: Partial<RuleBody>): AutoRule {
    this.need(userId, "automation:manage", id);
    const r = this.rule(id), next = checked({ ...bodyOf(r), ...patch }); // check before any change
    const version = r.version ?? 1;
    (r.history ??= []).push({ ...bodyOf(r), version, at: this.now(), by: userId });
    delete r.onlyRoles; delete r.needsApproval;
    Object.assign(r, next, { version: version + 1 });
    this.done(userId, "automation.update", id, { version: version + 1 });
    return clone(r);
  }
  versions(userId: string, id: string): RuleVersionInfo[] { this.need(userId, "automation:manage"); return clone(this.rule(id).history ?? []); }
  restore(userId: string, id: string, version: number): AutoRule {
    this.need(userId, "automation:manage", id);
    const old = this.rule(id).history?.find((v) => v.version === version);
    if (!old) throw new DomainError("NOT_FOUND", "this version does not exist");
    return this.update(userId, id, { onlyRoles: [], needsApproval: false, ...bodyOf(old) });
  }
  setEnabled(userId: string, id: string, on: boolean) {
    this.need(userId, "automation:manage");
    this.rule(id).enabled = on;
    this.done(userId, "automation.toggle", id, { on: on ? 1 : 0 });
  }
  /** M40-07: two active rules that do the same work for the same person. "twice": the same monthly work on two days. */
  conflicts(userId: string): { a: string; b: string; kind: "same" | "twice" }[] {
    this.need(userId, "automation:manage");
    const on = this.st.rules.filter((r) => r.enabled), out: { a: string; b: string; kind: "same" | "twice" }[] = [];
    on.forEach((a, i) => on.slice(i + 1).forEach((b) => {
      if (a.action !== b.action || (a.onlyRoles && b.onlyRoles && !a.onlyRoles.some((x) => b.onlyRoles?.includes(x)))) return;
      const same = a.trigger.kind === "monthly" ? b.trigger.kind === "monthly" && a.trigger.day === b.trigger.day : b.trigger.kind === "event" && a.trigger.event === b.trigger.event;
      if (same) out.push({ a: a.id, b: b.id, kind: "same" });
      else if (a.trigger.kind === "monthly" && b.trigger.kind === "monthly") out.push({ a: a.id, b: b.id, kind: "twice" });
    }));
    return out;
  }
  /** M40-04: events are read from the records of the building. Nobody types them in. */
  private events(userId: string, date: string): { event: AutoEvent; ref: string; reason: string }[] {
    const out: { event: AutoEvent; ref: string; reason: string }[] = [];
    if (this.book.can(userId, "incident:manage")) for (const i of new Community(this.book).incidents(userId)) if (i.priority === "urgent" && (i.status === "open" || i.status === "in_progress")) out.push({ event: "incident.urgent", ref: i.id, reason: i.title });
    if (this.book.can(userId, "workorder:manage")) for (const a of new Maintenance(this.book).alerts(date)) if (a.kind === "auto-renewal" || a.kind === "contract-expiry") out.push({ event: "contract.notice", ref: a.ref, reason: a.text });
    if (this.book.can(userId, "fund:read")) {
      const f = new Funds(this.book), soon = new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) + 2, 1)).toISOString().slice(0, 7);
      for (const x of f.list(userId)) if (x.status === "active" && x.deadline <= soon && x.balanceMinor < f.adjustedTarget(x)) out.push({ event: "fund.below-target", ref: x.id, reason: `${x.labels.en}: ${x.deadline}` });
    }
    return out;
  }
  private due(userId: string, date: string, event?: AutoEvent): AutoDue[] {
    const roles = this.book.rolesOf(userId), found = event ? [] : this.events(userId, date), out: AutoDue[] = [];
    for (const r of this.st.rules) {
      if (!r.enabled || (r.onlyRoles && !r.onlyRoles.some((x) => roles.includes(x)))) continue; // M40-02
      const t = r.trigger;
      const hits = t.kind === "monthly" ? (Number(date.slice(8, 10)) >= t.day ? [{ key: date.slice(0, 7), ref: date.slice(0, 7), reason: date.slice(0, 7) }] : [])
        : event ? (t.event === event ? [{ key: `${event}:${date}`, ref: date, reason: event }] : []) : found.filter((x) => x.event === t.event).map((x) => ({ key: `${x.event}:${x.ref}`, ref: x.ref, reason: x.reason }));
      for (const h of hits) {
        const key = `${r.id}:${h.key}`;
        if (!this.st.runs.some((x) => x.key === key && x.status !== "failed")) out.push({ ruleId: r.id, name: r.name, action: r.action, key, ref: h.ref, reason: h.reason, waits: !!r.needsApproval });
      }
    }
    return out;
  }
  /** M40-05: what `run` would do now. It writes nothing. */
  preview(userId: string, date: string): AutoDue[] { this.need(userId, "automation:manage"); return this.due(userId, date); }
  /** Work that is due on `date`, once for each rule and month or record. A step that fails is recorded and can run again. */
  run(userId: string, date: string, handlers: AutoHandlers, event?: AutoEvent): AutoRun[] {
    this.need(userId, "automation:manage");
    const made = this.due(userId, date, event).map((d) => {
      const run: AutoRun = { id: this.id("RUN"), ruleId: d.ruleId, at: this.now(), key: d.key, reason: d.reason, ref: d.ref, result: "", status: "waiting" };
      if (!d.waits) this.perform(run, d.action, handlers);
      this.st.runs.push(run);
      this.rule(d.ruleId).lastRun = run.at;
      return run;
    });
    this.done(userId, "automation.run", date, { runs: made.length });
    return clone(made);
  }
  /** M40-06: a person agrees or refuses. Only then the prepared step happens. */
  decide(userId: string, runId: string, agree: boolean, handlers: AutoHandlers): AutoRun {
    this.need(userId, "automation:manage", runId);
    const run = this.st.runs.find((x) => x.id === runId);
    if (!run) throw new DomainError("NOT_FOUND", "step not found");
    req(run.status === "waiting", "ALREADY_DECIDED", "this step is already decided");
    if (agree) this.perform(run, this.rule(run.ruleId).action, handlers); else run.status = "refused";
    run.decidedBy = userId;
    this.done(userId, agree ? "automation.agree" : "automation.refuse", runId);
    return clone(run);
  }
  private perform(run: AutoRun, action: AutoAction, handlers: AutoHandlers) {
    const h = handlers[action], what = { reason: run.reason ?? "", ref: run.ref ?? "" };
    try {
      run.result = h ? h(what) : action === "notify-manager" ? this.notify(`${this.rule(run.ruleId).name}: ${what.reason}`) : "no handler";
      run.status = h || action === "notify-manager" ? "done" : "failed";
    } catch (e) { run.status = "failed"; run.result = e instanceof DomainError ? e.code : "ERROR"; }
  }
  private rule(id: string): AutoRule { const r = this.st.rules.find((x) => x.id === id); if (!r) throw new DomainError("NOT_FOUND", "rule not found"); return r; }
  private notify(t: string) { this.st.inbox.push({ id: this.id("NTF"), at: this.now(), text: t }); return "notified"; }
  inbox(userId: string) { this.need(userId, "automation:manage"); return clone(this.st.inbox); }
  rules(userId: string) { this.need(userId, "automation:manage"); return clone(this.st.rules); }
  runs(userId: string) { this.need(userId, "automation:manage"); return clone(this.st.runs); }
}
