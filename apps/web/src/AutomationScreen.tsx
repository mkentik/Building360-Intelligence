import { useState } from "react";
import { AUTO_ACTIONS, AUTO_EVENTS, type AutoAction, type AutoHandlers, type AutoRule, type Role, type Trigger } from "@b360/domain";
import { fmt } from "./i18n";
import { Empty, Feedback, Pill, Select, TextField, useRun, type Ctx } from "./ui";

const BLANK = { id: "", name: "", when: "monthly", day: "1", action: "generate-recurring-drafts" as AutoAction, who: "", gate: false };
const ROLES_HERE: Role[] = ["manager", "treasurer", "org_admin", "deputy"];

/** M40: rules that prepare work. The person who presses "Run" is the one who acts, with that person's own permissions. */
export function AutomationPanel({ c }: { c: Ctx }) {
  const { t } = c;
  const a = c.mods.automation;
  const { run, error, ok } = useRun();
  const [f, setF] = useState(BLANK);
  const today = c.book.currentDate;
  const rules = a.rules(c.userId), due = a.preview(c.userId, today), runs = a.runs(c.userId), inbox = a.inbox(c.userId);
  const name = (id: string) => rules.find((r) => r.id === id)?.name ?? id;
  const waiting = runs.filter((r) => r.status === "waiting");
  const handlers: AutoHandlers = {
    "generate-recurring-drafts": () => fmt(t.o8Drafts, { n: String(c.book.generateRecurring(c.userId, today.slice(0, 7)).length) }),
    "send-reminders": () => fmt(t.o8Sent, { n: String(c.mods.treasury.sendReminders(c.userId, today).length) }),
    "create-work-order": (d) => fmt(t.o8Order, { id: c.mods.maintenance.createWorkOrder(c.userId, { title: d.reason.slice(0, 200) }).id }),
  };
  const when = (x: Trigger) => (x.kind === "monthly" ? `${t.o8Monthly}: ${x.day}` : t[`o8E_${x.event}`]);
  const edit = (r: AutoRule) => setF({ id: r.id, name: r.name, when: r.trigger.kind === "monthly" ? "monthly" : r.trigger.event, day: r.trigger.kind === "monthly" ? String(r.trigger.day) : "1", action: r.action, who: r.onlyRoles?.[0] ?? "", gate: !!r.needsApproval });
  const save = () => run(() => {
    const trigger: Trigger = f.when === "monthly" ? { kind: "monthly", day: /^\d{1,2}$/.test(f.day) ? Number(f.day) : 0 } : { kind: "event", event: f.when as (typeof AUTO_EVENTS)[number] };
    const body = { name: f.name, trigger, action: f.action, onlyRoles: f.who ? [f.who as Role] : [], needsApproval: f.gate };
    if (f.id) a.update(c.userId, f.id, body); else a.add(c.userId, body);
    setF(BLANK);
  }, t.addedOk);
  return (
    <section aria-labelledby="h-auto">
      <h2 id="h-auto">{t.o8Auto}</h2>
      <p className="note">{t.o8Intro}</p>
      <Feedback t={t} error={error} ok={ok} />
      {a.conflicts(c.userId).map((x) => <p key={x.a + x.b} className="alert">{fmt(x.kind === "same" ? t.o8Same : t.o8Twice, { a: name(x.a), b: name(x.b) })}</p>)}
      <h3 id="h-auto-now">{t.o8Now}</h3>
      {due.length === 0 ? <p>{t.o8Nothing}</p> : (<>
        <ul aria-labelledby="h-auto-now">{due.map((d) => <li key={d.key}>{d.name}: {t[`o8A_${d.action}`]} ({d.reason}){d.waits ? `, ${t.o8Waits}` : ""}</li>)}</ul>
        <button type="button" onClick={() => run(() => fmt(t.o8Ran, { n: String(a.run(c.userId, today, handlers).length) }))}>{t.o8Run}</button>
      </>)}
      {waiting.length > 0 && (<>
        <h3>{t.o8Waiting}</h3>
        <ul>{waiting.map((r) => (
          <li key={r.id}>{r.reason} <span className="actions">
            <button type="button" onClick={() => run(() => { a.decide(c.userId, r.id, true, handlers); }, t.o8S_done)}>{t.o8Agree}: {name(r.ruleId)}</button>
            <button type="button" onClick={() => run(() => { a.decide(c.userId, r.id, false, handlers); }, t.o8S_refused)}>{t.o8Refuse}: {name(r.ruleId)}</button>
          </span></li>
        ))}</ul>
      </>)}
      <h3>{t.o8Rules}</h3>
      {rules.length === 0 ? <Empty c={c} /> : (
        <ul className="cards">{rules.map((r) => (
          <li key={r.id} className="card">
            <strong>{r.name}</strong>
            <span>{when(r.trigger)}</span>
            <span>{t[`o8A_${r.action}`]}{r.needsApproval ? `, ${t.o8Waits}` : ""}</span>
            {r.onlyRoles && <span>{t.o8Who}: {r.onlyRoles.map((x) => t[`role_${x}`]).join(", ")}</span>}
            <span className="note">{fmt(t.o8Version, { n: String(r.version ?? 1) })}</span>
            {!r.enabled && <Pill text={t.o8IsOff} tone="warn" />}
            <div className="actions">
              <button type="button" onClick={() => edit(r)}>{t.o8Change}: {r.name}</button>
              <button type="button" onClick={() => run(() => { a.setEnabled(c.userId, r.id, !r.enabled); }, t.addedOk)}>{r.enabled ? t.o8Off : t.o8On}: {r.name}</button>
              {a.versions(c.userId, r.id).slice(-3).map((v) => <button key={v.version} type="button" onClick={() => run(() => { a.restore(c.userId, r.id, v.version); }, t.addedOk)}>{fmt(t.o8Back, { n: String(v.version), name: v.name })}</button>)}
            </div>
          </li>
        ))}</ul>
      )}
      <form className="form" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <h3>{f.id ? `${t.o8Change}: ${name(f.id)}` : t.o8Add}</h3>
        <TextField label={t.o8Name} value={f.name} onChange={(v) => setF({ ...f, name: v })} />
        <Select label={t.o8When} value={f.when} onChange={(v) => setF({ ...f, when: v })} options={[{ value: "monthly", label: t.o8Monthly }, ...AUTO_EVENTS.map((e) => ({ value: e as string, label: t[`o8E_${e}`] }))]} />
        {f.when === "monthly" && <TextField label={t.o8Day} value={f.day} onChange={(v) => setF({ ...f, day: v })} inputMode="numeric" />}
        <Select label={t.o8What} value={f.action} onChange={(v) => setF({ ...f, action: v as AutoAction })} options={AUTO_ACTIONS.map((x) => ({ value: x, label: t[`o8A_${x}`] }))} />
        <Select label={t.o8Who} value={f.who} onChange={(v) => setF({ ...f, who: v })} options={[{ value: "", label: t.o8Anyone }, ...ROLES_HERE.map((r) => ({ value: r as string, label: t[`role_${r}` as "role_manager"] }))]} />
        <label className="check"><input type="checkbox" checked={f.gate} onChange={(e) => setF({ ...f, gate: e.target.checked })} /> {t.o8Gate}</label>
        <div className="actions"><button type="submit">{f.id ? t.o8Save : t.o8Add}</button>{f.id && <button type="button" onClick={() => setF(BLANK)}>{t.o8Stop}</button>}</div>
      </form>
      {runs.length > 0 && <><h3>{t.o8Log}</h3><ul>{runs.slice(-10).reverse().map((r) => <li key={r.id}>{r.at.slice(0, 10)} · {name(r.ruleId)} · {t[`o8S_${r.status ?? "done"}`]}{r.result ? ` · ${r.result}` : ""}</li>)}</ul></>}
      {inbox.length > 0 && <><h3>{t.o8Notes}</h3><ul>{inbox.slice(-10).reverse().map((x) => <li key={x.id}>{x.at.slice(0, 10)} · {x.text}</li>)}</ul></>}
    </section>
  );
}
