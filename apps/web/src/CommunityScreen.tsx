import { useEffect, useRef, useState } from "react";
import type { Incident } from "@b360/domain";
import { fmt } from "./i18n";
import { Empty, Feedback, Pill, Select, Sub, TextField, dayNextMonth, useDraft, useOnline, useRun, type Ctx } from "./ui";

const KINDS: Incident["kind"][] = ["maintenance", "safety", "noise", "complaint", "other"];
const PRIOS: Incident["priority"][] = ["low", "normal", "high", "urgent"];
const STATUSES: Incident["status"][] = ["open", "in_progress", "resolved", "closed"];

export function CommunityScreen({ c }: { c: Ctx }) {
  // With Connect on the server the conversations live in Messages. One module, one place.
  const chat = !c.store.connect?.();
  const [tab, setTab] = useState(chat ? "messages" : "announcements");
  const items = [
    ...(chat ? [{ id: "messages", label: c.t.subMessages }] : []),
    ...(c.can("announcement:read") ? [{ id: "announcements", label: c.t.subAnnouncements }] : []),
    ...(c.can("incident:report") || c.can("incident:manage") ? [{ id: "incidents", label: c.t.subIncidents }] : []),
    { id: "polls", label: c.t.subPolls },
  ];
  return (
    <section aria-labelledby="h-community">
      <h1 id="h-community">{c.t.communityTitle}</h1>
      <Sub items={items} value={tab} onChange={setTab} label={c.t.communityTitle} />
      {chat && tab === "messages" && <Messages c={c} />}
      {tab === "announcements" && <Announcements c={c} />}
      {tab === "incidents" && <Incidents c={c} />}
      {tab === "polls" && <Polls c={c} />}
    </section>
  );
}

function Messages({ c }: { c: Ctx }) {
  const m = c.mods.community;
  const chans = m.myChannels(c.userId);
  const [sel, setSel] = useState(chans[0]?.id ?? "");
  const msgs = sel ? m.view(c.userId, sel) : [];
  // Marking as read is a write. It runs after the messages are on the screen, never while React draws.
  const count = msgs.length;
  useEffect(() => { if (sel && count > 0) m.read(c.userId, sel); }, [m, c.userId, sel, count]);
  const [draft, setDraft] = useDraft(`${c.book.info().buildingId}-${sel}-${c.userId}`);
  const online = useOnline();
  const { run, error, ok } = useRun();
  if (chans.length === 0) return <Empty c={c} />;
  return (
    <div className="split">
      <nav aria-label={c.t.channels} className="split-list">
        <ul className="plain">
          {chans.map((ch) => (
            <li key={ch.id}><button type="button" aria-pressed={sel === ch.id} onClick={() => setSel(ch.id)}>{ch.name}{ch.unread > 0 ? ` (${ch.unread})` : ""}</button></li>
          ))}
        </ul>
      </nav>
      <div className="split-detail">
        <Feedback t={c.t} error={error} ok={ok} />
        <ul className="plain thread" aria-live="polite">
          {msgs.length === 0 && <li><Empty c={c} /></li>}
          {msgs.map((x) => (
            <li key={x.id} className="msg">
              <span className="label">{x.from} · {x.at.slice(0, 16).replace("T", " ")}</span>
              <p>{x.hidden && x.body.startsWith("[") ? c.t.hiddenMsg : x.body}</p>
              {x.from !== c.userId && !x.hidden && <button type="button" className="link" onClick={() => run(() => { m.report(c.userId, x.id, "Reported from app"); }, c.t.reported)}>{c.t.reportMsg}</button>}
            </li>
          ))}
        </ul>
        {c.can("message:send") && (
          <form onSubmit={(e) => { e.preventDefault(); run(() => { m.send(c.userId, sel, draft); setDraft(""); }); }}>
            <label htmlFor="composer" className="label">{c.t.writeMessage}</label>
            <textarea id="composer" value={draft} onChange={(e) => setDraft(e.target.value)} rows={3} />
            {draft && <p className="note">{c.t.draftKept}</p>}
            <button type="submit" disabled={!draft.trim() || !online}>{c.t.send}</button>
          </form>
        )}
      </div>
    </div>
  );
}

function Announcements({ c }: { c: Ctx }) {
  const m = c.mods.community;
  const { run, error, ok } = useRun();
  const list = m.announcements(c.userId);
  const staff = c.can("announcement:publish");
  const rs = c.store.residents?.() ?? null; // production: residents confirm on the server, not in the book
  const load = useRef(rs);
  const [counts, setCounts] = useState<Record<string, { count: number; of: number }>>({});
  useEffect(() => { let live = true; load.current?.announcementCounts().then((x) => { if (live) setCounts(x); }, () => undefined); return () => { live = false; }; }, []);
  const blank = { title: "", body: "", confirm: false, audience: "all" as "all" | "owners" | "tenants" };
  const [f, setF] = useState(blank);
  const [editing, setEditing] = useState<string | null>(null);
  const [on, setOn] = useState<Record<string, string>>({});
  const input = () => ({ title: f.title, body: f.body, requireConfirm: f.confirm, audience: f.audience });
  const reset = () => { setF(blank); setEditing(null); };
  return (
    <>
      <Feedback t={c.t} error={error} ok={ok} />
      {list.length === 0 && <Empty c={c} />}
      <ul className="cards">
        {list.map((a) => (
          <li key={a.id} className="card" aria-labelledby={`t-${a.id}`}>
            <strong id={`t-${a.id}`}>{a.title} {a.pinned && <Pill text={c.t.pinned} />}</strong>
            {staff && a.status !== "published" && <Pill text={a.status === "draft" ? c.t.o6Draft : fmt(c.t.o6Scheduled, { date: a.publishOn ?? "" })} tone="warn" />}
            <p>{a.body}</p>
            <span className="note">{a.publishOn ?? a.at.slice(0, 10)}{staff ? ` · ${c.t.o6For}: ${c.t[`o6For_${a.audience}`]}` : ""}</span>
            {a.requireConfirm && (staff
              ? <span>{c.t.confirmations}: {!rs ? a.confirmedCount : counts[a.id] ? fmt(c.t.o7CountOf, { n: String(counts[a.id]?.count), of: String(counts[a.id]?.of) }) : "-"}</span>
              : a.confirmedBy.includes(c.userId) ? <Pill text={c.t.confirmed} tone="ok" /> : !rs && <button type="button" onClick={() => run(() => { m.confirm(c.userId, a.id); }, c.t.confirmed)}>{c.t.confirmRead}</button>)}
            {staff && a.status !== "published" && (<>
              <span className="actions">
                <button type="button" onClick={() => { setEditing(a.id); setF({ title: a.title, body: a.body, confirm: a.requireConfirm, audience: a.audience }); }}>{c.t.o6Edit}</button>
                <button type="button" onClick={() => run(() => { m.publishDraft(c.userId, a.id); if (editing === a.id) reset(); }, c.t.addedOk)}>{c.t.o6PublishNow}</button>
                {a.status === "scheduled" && <button type="button" onClick={() => run(() => { m.unschedule(c.userId, a.id); }, c.t.addedOk)}>{c.t.o6BackToDraft}</button>}
                <button type="button" onClick={() => run(() => { m.discardDraft(c.userId, a.id); if (editing === a.id) reset(); }, c.t.addedOk)}>{c.t.o6DeleteDraft}</button>
              </span>
              {a.status === "draft" && (<>
                <TextField label={c.t.o6PublishOn} value={on[a.id] ?? ""} onChange={(v) => setOn({ ...on, [a.id]: v })} />
                <button type="button" onClick={() => run(() => { m.publishDraft(c.userId, a.id, on[a.id] ?? ""); }, c.t.addedOk)}>{c.t.o6Schedule}</button>
                <span className="note">{rs ? c.t.o7ScheduleNote : c.t.o6ScheduleNote}</span>
              </>)}
            </>)}
          </li>
        ))}
      </ul>
      {staff && (
        <form className="form" onSubmit={(e) => { e.preventDefault(); run(() => { if (editing) m.updateDraft(c.userId, editing, input()); else m.announce(c.userId, input()); reset(); }, c.t.addedOk); }}>
          <TextField label={c.t.title} value={f.title} onChange={(v) => setF({ ...f, title: v })} />
          <TextField label={c.t.body} value={f.body} onChange={(v) => setF({ ...f, body: v })} />
          <Select label={c.t.o6For} value={f.audience} onChange={(v) => setF({ ...f, audience: v as "all" })} options={(["all", "owners", "tenants"] as const).map((v) => ({ value: v, label: c.t[`o6For_${v}`] }))} />
          <label className="check"><input type="checkbox" checked={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.checked })} /> {c.t.requireConfirm}</label>
          <span className="actions">
            <button type="submit">{editing ? c.t.o6SaveChanges : c.t.publishAnn}</button>
            {editing ? <button type="button" onClick={reset}>{c.t.cancel}</button> : <button type="button" onClick={() => run(() => { m.saveDraft(c.userId, input()); reset(); }, c.t.o6Drafted)}>{c.t.o6SaveDraft}</button>}
          </span>
        </form>
      )}
    </>
  );
}

function Incidents({ c }: { c: Ctx }) {
  const m = c.mods.community;
  const { run, error, ok } = useRun();
  const list = m.incidents(c.userId);
  const [f, setF] = useState({ kind: "maintenance" as Incident["kind"], title: "", body: "", priority: "normal" as Incident["priority"] });
  const [unit, setUnit] = useState(c.ownUnit ?? c.ownUnits[0] ?? "");
  const manage = c.can("incident:manage");
  return (
    <>
      <Feedback t={c.t} error={error} ok={ok} />
      {list.length === 0 && <Empty c={c} />}
      <ul className="cards">
        {list.map((i) => (
          <li key={i.id} className="card">
            <strong>{i.title}</strong>
            <span>{c.t[`k_${i.kind}` as "k_other"]} · {c.t[`p_${i.priority}` as "p_low"]} · <Pill text={c.t[`inc_${i.status}` as "inc_open"]} tone={i.status === "resolved" || i.status === "closed" ? "ok" : "warn"} /></span>
            <p>{i.body}</p>
            <IncidentFacts c={c} i={i} manage={manage} run={run} />
            {manage && i.status !== "closed" && (
              <span className="actions">
                {STATUSES.filter((s) => s !== i.status).map((s) => <button key={s} type="button" onClick={() => run(() => { m.updateIncident(c.userId, i.id, s, "Updated in app"); }, c.t[`inc_${s}` as "inc_open"])}>{c.t[`inc_${s}` as "inc_open"]}</button>)}
              </span>
            )}
          </li>
        ))}
      </ul>
      {c.can("incident:report") && (
        <form className="form" onSubmit={(e) => { e.preventDefault(); run(() => { m.reportIncident(c.userId, { ...f, ...(unit ? { unit } : {}) }); setF({ ...f, title: "", body: "" }); }, c.t.addedOk); }}>
          <h2>{c.t.reportIncident}</h2>
          {c.ownUnits.length > 1 && <Select label={c.t.unit} value={unit} onChange={setUnit} options={c.ownUnits.map((u) => ({ value: u, label: u }))} />}
          <Select label={c.t.kind} value={f.kind} onChange={(v) => setF({ ...f, kind: v as Incident["kind"] })} options={KINDS.map((k) => ({ value: k, label: c.t[`k_${k}` as "k_other"] }))} />
          <Select label={c.t.priority} value={f.priority} onChange={(v) => setF({ ...f, priority: v as Incident["priority"] })} options={PRIOS.map((k) => ({ value: k, label: c.t[`p_${k}` as "p_low"] }))} />
          <TextField label={c.t.title} value={f.title} onChange={(v) => setF({ ...f, title: v })} />
          <TextField label={c.t.body} value={f.body} onChange={(v) => setF({ ...f, body: v })} />
          <button type="submit">{c.t.reportIncident}</button>
        </form>
      )}
    </>
  );
}

/** Response times for staff, possible repeats, and the reporter's own answer after "resolved". */
function IncidentFacts({ c, i, manage, run }: { c: Ctx; i: Incident; manage: boolean; run: ReturnType<typeof useRun>["run"] }) {
  const { t } = c;
  const m = c.mods.community;
  const [note, setNote] = useState("");
  const word = { met: t.t5SlaMet, ok: t.t5SlaOk, breached: t.t5SlaBreached };
  const sla = manage && i.status !== "closed" ? m.slaStatus(c.userId, i.id, c.book.nowIso()) : null;
  const near = manage && i.status !== "closed" ? m.recurrenceCandidates(c.userId, i.id).filter((x) => !i.relatedTo?.includes(x.id)) : [];
  const answer = (yes: boolean) => run(() => { if (!yes && !note.trim()) throw new Error(t.t5IncNoteNeeded); m.confirmResolved(c.userId, i.id, yes, note.trim() || "OK"); setNote(""); }, t.t5IncConfirmed);
  return (
    <>
      {sla && <Pill text={fmt(t.t5IncSla, { r: word[sla.respond], s: word[sla.resolve] })} tone={sla.respond === "breached" || sla.resolve === "breached" ? "bad" : "ok"} />}
      {i.relatedTo && i.relatedTo.length > 0 && <span className="note">{fmt(t.t5IncLinked, { ids: i.relatedTo.join(", ") })}</span>}
      {near.map((x) => <span key={x.id} className="note">{t.t5IncRelated}: {x.title} ({x.id}) <button type="button" onClick={() => run(() => { m.linkRecurring(c.userId, i.id, x.id); }, t.addedOk)}>{t.t5IncLink}: {x.id}</button></span>)}
      {i.by === c.userId && i.status === "resolved" && (
        <div className="confirm" role="group" aria-label={i.title}>
          <TextField label={t.t5IncNote} value={note} onChange={setNote} />
          <span className="actions"><button type="button" onClick={() => answer(true)}>{t.t5IncYes}</button><button type="button" onClick={() => answer(false)}>{t.t5IncNo}</button></span>
        </div>
      )}
    </>
  );
}

function Polls({ c }: { c: Ctx }) {
  const m = c.mods.community;
  const { run, error, ok } = useRun();
  const list = c.can("message:send") ? m.polls(c.userId) : [];
  const [f, setF] = useState({ q: "", opts: "", closes: dayNextMonth(c.book.currentDate, "01") });
  return (
    <>
      <Feedback t={c.t} error={error} ok={ok} />
      {list.length === 0 && <Empty c={c} />}
      {list.map((p) => (
        <fieldset key={p.id}>
          <legend>{p.question}</legend>
          <p className="note">{c.t.closes}: {p.closes}</p>
          <ul className="plain">
            {p.options.map((o, i) => (
              <li key={o}>{p.voted
                ? `${o}: ${p.results[i] ?? 0} ${c.t.votes}`
                : <button type="button" onClick={() => run(() => { m.votePoll(c.userId, p.id, i); }, c.t.voted)}>{c.t.vote}: {o}</button>}</li>
            ))}
          </ul>
        </fieldset>
      ))}
      {c.can("poll:create") && (
        <form className="form" onSubmit={(e) => { e.preventDefault(); run(() => { m.createPoll(c.userId, f.q, f.opts.split(",").map((s) => s.trim()).filter(Boolean), f.closes); setF({ ...f, q: "", opts: "" }); }, c.t.addedOk); }}>
          <h2>{c.t.newPoll}</h2>
          <TextField label={c.t.question} value={f.q} onChange={(v) => setF({ ...f, q: v })} />
          <TextField label={c.t.optionsComma} value={f.opts} onChange={(v) => setF({ ...f, opts: v })} />
          <TextField label={c.t.deadline} value={f.closes} onChange={(v) => setF({ ...f, closes: v })} />
          <button type="submit">{c.t.add}</button>
        </form>
      )}
    </>
  );
}
