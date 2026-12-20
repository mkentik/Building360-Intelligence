/**
 * Automation (M45): scheduled rules that PREPARE work for a person. They create drafts, reminders
 * and work orders, never publish periods, pay, approve or transfer money.
 */
import type { Book } from "./book";
import { DomainError } from "./errors";
import { Module, clone, req, text } from "./module";

export type Trigger = { kind: "monthly"; day: number } | { kind: "event"; event: "incident.urgent" | "fund.below-target" | "contract.notice" };
export type AutoAction = "generate-recurring-drafts" | "send-reminders" | "create-work-order" | "notify-manager";
export interface AutoRule { id: string; name: string; trigger: Trigger; action: AutoAction; enabled: boolean; lastRun?: string }
export interface AutoRun { id: string; ruleId: string; at: string; key: string; result: string }
interface AState { rules: AutoRule[]; runs: AutoRun[]; inbox: { id: string; at: string; text: string }[] }
const SAFE_ACTIONS: AutoAction[] = ["generate-recurring-drafts", "send-reminders", "create-work-order", "notify-manager"];

export class Automation extends Module<AState> {
  constructor(book: Book) { super(book, "automation", () => ({ rules: [], runs: [], inbox: [] })); }
  add(userId: string, r: Omit<AutoRule, "id" | "enabled" | "lastRun">): AutoRule {
    this.need(userId, "automation:manage");
    req(SAFE_ACTIONS.includes(r.action), "UNSAFE_ACTION", "automation can only prepare work");
    req(r.trigger.kind !== "monthly" || (Number.isSafeInteger(r.trigger.day) && r.trigger.day >= 1 && r.trigger.day <= 28), "INVALID_DAY", "day 1-28");
    const x: AutoRule = { ...clone(r), name: text(r.name, "name", 80), id: this.id("AUTO"), enabled: true };
    this.st.rules.push(x);
    this.done(userId, "automation.add", x.id);
    return clone(x);
  }
  setEnabled(userId: string, id: string, on: boolean) {
    this.need(userId, "automation:manage");
    const r = this.st.rules.find((x) => x.id === id);
    if (!r) throw new DomainError("NOT_FOUND", "rule not found");
    r.enabled = on;
    this.done(userId, "automation.toggle", id, { on: on ? 1 : 0 });
  }
  /** Rules due on `date` (idempotent per rule and month/event key). Handlers are provided by the app. */
  run(userId: string, date: string, handlers: Partial<Record<AutoAction, () => string>>, event?: string) {
    this.need(userId, "automation:manage");
    const done: AutoRun[] = [];
    for (const r of this.st.rules.filter((x) => x.enabled)) {
      const due = r.trigger.kind === "monthly" ? Number(date.slice(8, 10)) >= r.trigger.day : r.trigger.event === event;
      if (!due) continue;
      const key = r.trigger.kind === "monthly" ? `${r.id}:${date.slice(0, 7)}` : `${r.id}:${event}:${date}`;
      if (this.st.runs.some((x) => x.key === key)) continue;
      const h = handlers[r.action];
      const result = h ? h() : r.action === "notify-manager" ? this.notify(`${r.name}: ${event ?? date}`) : "no handler";
      const run = { id: this.id("RUN"), ruleId: r.id, at: this.now(), key, result };
      this.st.runs.push(run);
      r.lastRun = run.at;
      done.push(run);
    }
    this.done(userId, "automation.run", date, { runs: done.length });
    return clone(done);
  }
  private notify(t: string) { this.st.inbox.push({ id: this.id("NTF"), at: this.now(), text: t }); return "notified"; }
  inbox(userId: string) { this.need(userId, "automation:manage"); return clone(this.st.inbox); }
  rules(userId: string) { this.need(userId, "automation:manage"); return clone(this.st.rules); }
  runs(userId: string) { this.need(userId, "automation:manage"); return clone(this.st.runs); }
}
