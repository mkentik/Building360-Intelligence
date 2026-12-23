import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { Declaration, Invitation, Residents } from "./appStore";
import { parseEuroToMinor } from "./eur";
import { fmt, type Messages } from "./i18n";
import { Field, Pill, eur, type Ctx } from "./ui";

type Money = Pick<Ctx, "il" | "locale">;
const day = (iso: string, locale: string) => new Date(iso).toLocaleDateString(locale, { dateStyle: "short" });
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const why = (t: Messages, e: unknown) => {
  const x = e as { code?: string; message?: string }, code = x.code ?? "ERROR";
  return (t as unknown as Record<string, string>)[`rsE_${code}`] ?? fmt(t.rsE_OTHER, { code: x.message && x.message !== code ? `${code}: ${x.message}` : code });
};
const tone = (s: Declaration["status"]) => (s === "confirmed" ? "ok" : s === "rejected" ? "bad" : s === "pending" ? "warn" : "neutral");
const methodName = (t: Messages, m: Declaration["method"]) => (m === "bank" ? t.bank : m === "cash" ? t.cash : t.rsOther);

/** Loads a list, runs one action at a time and shows a refusal as text. `stamp` changes when a new notification arrived. */
function useList<T>(t: Messages, load: () => Promise<T[]>, stamp: number) {
  const [rows, setRows] = useState<T[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const job = useRef(load);
  useEffect(() => { job.current = load; });
  const reload = useCallback(async () => { setRows(await job.current()); }, []);
  useEffect(() => {
    let on = true;
    job.current().then((r) => { if (on) setRows(r); }, (e: unknown) => { if (on) setErr(why(t, e)); });
    return () => { on = false; };
  }, [stamp, t]);
  const act = async (fn: () => Promise<unknown>, done?: string): Promise<boolean> => {
    setBusy(true); setErr(null); setOk(null);
    let good = true;
    try { await fn(); setOk(done ?? null); } catch (e) { good = false; setErr(why(t, e)); }
    await reload().catch(() => undefined); // after a refusal too: another person may have changed the list
    setBusy(false);
    return good;
  };
  return { rows, busy, act, note: <div aria-live="polite">{err && <p role="alert" className="alert">{err}</p>}{ok && <p role="status" className="okmsg">{ok}</p>}</div> };
}
function Line({ d, t, c }: { d: Declaration; t: Messages; c: Money }) {
  return <p><strong>{d.unit} · {eur(c as Ctx, d.amountMinor)}</strong> · {day(d.paidOn, c.locale)} · {methodName(t, d.method)}{d.reference ? ` · ${d.reference}` : ""} <Pill text={t[`rsS_${d.status}`]} tone={tone(d.status)} /></p>;
}

/** Owner or tenant: what the management announced. The server sends only what this person may read. */
export function Announcements({ rs, t, c, stamp }: { rs: Residents; t: Messages; c: Money; stamp: number }) {
  const { rows, busy, act, note } = useList(t, () => rs.announcements(), stamp);
  return (
    <section aria-labelledby="h-ann">
      <h2 id="h-ann">{t.o7Title}</h2>
      {note}
      {rows?.length === 0 && <p>{t.o7None}</p>}
      <ul className="cards">
        {rows?.map((a) => (
          <li key={a.id} className="card" aria-labelledby={`ann-${a.id}`}>
            <strong id={`ann-${a.id}`}>{a.title} {a.pinned && <Pill text={t.pinned} />}</strong>
            <p>{a.body}</p>
            <span className="note">{day(a.date, c.locale)}</span>
            {a.requireConfirm && (a.confirmed ? <Pill text={t.confirmed} tone="ok" /> : <button type="button" disabled={busy} onClick={() => void act(() => rs.confirmAnnouncement(a.id), t.confirmed)}>{t.confirmRead}</button>)}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Owner or tenant: say that a payment was made, and follow the answer. */
export function DeclarePayments({ rs, units, t, c, stamp }: { rs: Residents; units: string[]; t: Messages; c: Money; stamp: number }) {
  const { rows, busy, act, note } = useList(t, () => rs.declarations(), stamp);
  const [unit, setUnit] = useState(units[0] ?? "");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(today);
  const [method, setMethod] = useState<Declaration["method"]>("bank");
  const [ref, setRef] = useState("");
  const [bad, setBad] = useState(false);
  // The same key until the server has the declaration, so a second press after a lost answer stores nothing twice.
  const key = useRef<{ of: string; key: string } | null>(null);
  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    const amountMinor = parseEuroToMinor(amount);
    setBad(amountMinor === null);
    if (amountMinor === null) return;
    const d = { unit, amountMinor, paidOn: date, method, reference: ref }, of = JSON.stringify(d);
    if (key.current?.of !== of) key.current = { of, key: crypto.randomUUID() };
    const k = key.current.key;
    if (await act(() => rs.declare({ ...d, key: k }), t.rsSent)) { key.current = null; setAmount(""); setRef(""); }
  };
  return (
    <section aria-labelledby="h-decl">
      <h2 id="h-decl">{t.rsDeclare}</h2>
      <p className="note">{t.rsDeclareHelp}</p>
      <form onSubmit={(e) => void submit(e)} noValidate>
        {units.length > 1 && <Field label={t.unit}>{(id) => <select id={id} value={unit} onChange={(e) => setUnit(e.target.value)}>{units.map((u) => <option key={u} value={u}>{u}</option>)}</select>}</Field>}
        <Field label={t.amount}>{(id) => <input id={id} inputMode="decimal" value={amount} aria-invalid={bad} onChange={(e) => setAmount(e.target.value)} required />}</Field>
        <Field label={t.rsPaidOn}>{(id) => <input id={id} type="date" value={date} max={today()} onChange={(e) => setDate(e.target.value)} required />}</Field>
        <Field label={t.method}>{(id) => <select id={id} value={method} onChange={(e) => setMethod(e.target.value as Declaration["method"])}><option value="bank">{t.bank}</option><option value="cash">{t.cash}</option><option value="other">{t.rsOther}</option></select>}</Field>
        <Field label={t.rsRef}>{(id) => <><input id={id} value={ref} maxLength={60} autoComplete="off" aria-describedby={`${id}-h`} onChange={(e) => setRef(e.target.value)} /><span id={`${id}-h`} className="note">{t.rsRefHelp}</span></>}</Field>
        <button type="submit" disabled={busy || !amount.trim() || !date}>{t.rsSend}</button>
        {bad && <p role="alert" className="alert">{t.amountInvalid}</p>}
      </form>
      {note}
      <h3>{t.rsDecls}</h3>
      {rows?.length === 0 && <p className="empty">{t.rsNone}</p>}
      <ul className="plain">{rows?.map((d) => (
        <li key={d.id} className="msg"><Line d={d} t={t} c={c} />{d.note && <p className="note">{d.note}</p>}
          {d.status === "pending" && <button type="button" className="link" disabled={busy} onClick={() => void act(() => rs.withdraw(d.id))}>{t.rsWithdraw}</button>}</li>
      ))}</ul>
    </section>
  );
}

function Decide({ d, used, rs, c, busy, act }: { d: Declaration; used: Set<string>; rs: Residents; c: Ctx; busy: boolean; act: (fn: () => Promise<unknown>, done?: string) => Promise<boolean> }) {
  const t = c.t, s = c.book.snapshot();
  const undone = new Set(s.reversals.filter((r) => r.kind === "payment").map((r) => r.targetId));
  const match = s.payments.filter((p) => p.unit === d.unit && p.amountMinor === d.amountMinor && !undone.has(p.id) && !used.has(p.id));
  const [picked, setPicked] = useState<string | null>(null);
  const pay = picked ?? match[0]?.id ?? "";
  const [method, setMethod] = useState<"bank" | "cash">(d.method === "cash" ? "cash" : "bank");
  const [reason, setReason] = useState("");
  const confirm = () => act(async () => {
    // The book posts the payment under its own rules. The key belongs to the declaration, so it is recorded at most once.
    const id = pay || c.book.recordPayment(c.userId, { unit: d.unit, amountMinor: d.amountMinor, date: d.paidOn as never, method, reference: d.reference ?? t.rsOwnRef, key: `decl:${d.id}` }).payment.id;
    await rs.confirm(d.id, id);
  }, t.rsConfirmed);
  return (
    <>
      <Field label={t.rsLink}>{(id) => <select id={id} value={pay} onChange={(e) => setPicked(e.target.value)}><option value="">{t.rsNewPayment}</option>{match.map((p) => <option key={p.id} value={p.id}>{p.id} · {day(p.date, c.locale)} · {p.reference}</option>)}</select>}</Field>
      {match.length > 0 && <p className="note">{t.rsDouble}</p>}
      {pay === "" && <Field label={t.method}>{(id) => <select id={id} value={method} onChange={(e) => setMethod(e.target.value as "bank" | "cash")}><option value="bank">{t.bank}</option><option value="cash">{t.cash}</option></select>}</Field>}
      <Field label={t.rsReasonNeeded}>{(id) => <input id={id} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />}</Field>
      <div className="actions">
        <button type="button" disabled={busy} onClick={() => void confirm()}>{t.rsConfirm}</button>
        <button type="button" disabled={busy || !reason.trim()} onClick={() => void act(() => rs.reject(d.id, reason.trim()), t.rsRejected)}>{t.rsReject}</button>
      </div>
    </>
  );
}
const RESIDENT = ["owner", "tenant"], BY_MANAGER = [...RESIDENT, "contractor", "committee_voter"], BY_ADMIN = [...BY_MANAGER, "auditor", "treasurer", "deputy", "manager"];
function Invites({ rs, c, admin, stamp }: { rs: Residents; c: Ctx; admin: boolean; stamp: number }) {
  const t = c.t, units = c.book.unitCodes();
  const { rows, busy, act, note } = useList(t, () => rs.invitations(), stamp);
  const [role, setRole] = useState("owner");
  const [unit, setUnit] = useState(units[0] ?? "");
  const [email, setEmail] = useState("");
  const [days, setDays] = useState("7");
  const [made, setMade] = useState<{ id: string; code: string; email: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const roleName = (r: string) => (t as unknown as Record<string, string>)[`role_${r}`] ?? r;
  const submit = (ev: FormEvent) => {
    ev.preventDefault(); setMade(null); setCopied(false);
    void act(async () => { const r = await rs.invite({ role, unit: RESIDENT.includes(role) ? unit : null, email: email.trim(), days: Number(days) }); setMade({ ...r, email: email.trim() }); setEmail(""); });
  };
  const open = rows?.find((r) => r.id === made?.id)?.status;
  return (
    <section aria-labelledby="h-inv">
      <h2 id="h-inv">{t.rsInvites}</h2>
      <p className="note">{t.rsInviteHelp}</p>
      <form onSubmit={submit} noValidate>
        <Field label={t.rsRole}>{(id) => <select id={id} value={role} onChange={(e) => setRole(e.target.value)}>{(admin ? BY_ADMIN : BY_MANAGER).map((r) => <option key={r} value={r}>{roleName(r)}</option>)}</select>}</Field>
        {RESIDENT.includes(role) && <Field label={t.unit}>{(id) => <select id={id} value={unit} onChange={(e) => setUnit(e.target.value)}>{units.map((u) => <option key={u} value={u}>{u}</option>)}</select>}</Field>}
        <Field label={t.rsEmail}>{(id) => <input id={id} type="email" autoComplete="off" autoCapitalize="none" spellCheck={false} value={email} onChange={(e) => setEmail(e.target.value)} required />}</Field>
        <Field label={t.rsDays}>{(id) => <input id={id} type="number" min={1} max={30} value={days} onChange={(e) => setDays(e.target.value)} />}</Field>
        <button type="submit" disabled={busy || !email.trim()}>{t.rsInvite}</button>
      </form>
      {note}
      {made && open !== "revoked" && <div role="status" className="okmsg"><p>{fmt(t.rsCodeOnce, { email: made.email })}</p><p><code>{made.code}</code></p><button type="button" onClick={() => { void navigator.clipboard?.writeText(made.code).then(() => setCopied(true), () => undefined); }}>{t.rsCopy}</button>{copied && <span> {t.rsCopied}</span>}</div>}
      {rows?.length === 0 && <p className="empty">{t.rsNoInvites}</p>}
      <ul className="plain">{rows?.map((i: Invitation) => (
        <li key={i.id} className="msg"><p><strong>{i.email}</strong> · {roleName(i.role)}{i.unit ? ` ${i.unit}` : ""} · {fmt(t[`rsI_${i.status}`], { date: day(i.expiresAt, c.locale) })}</p>
          {i.status === "open" && (admin || BY_MANAGER.includes(i.role)) && <button type="button" className="link" disabled={busy} onClick={() => void act(() => rs.revoke(i.id))}>{fmt(t.rsRevoke, { email: i.email })}</button>}</li>
      ))}</ul>
    </section>
  );
}

/** Management: answers declared payments and invites people. The server checks every step again. */
export function ResidentsScreen({ c, rs, stamp }: { c: Ctx; rs: Residents; stamp: number }) {
  const t = c.t;
  const { rows, busy, act, note } = useList(t, () => rs.declarations(), stamp);
  const used = new Set((rows ?? []).flatMap((d) => (d.paymentId ? [d.paymentId] : [])));
  const roles = c.store.personas().filter((p) => p.id === c.userId).map((p) => p.role);
  const admin = roles.includes("org_admin");
  return (
    <>
      <h1>{t.rsTitle}</h1>
      <section aria-labelledby="h-decls">
        <h2 id="h-decls">{t.rsDecls}</h2>
        <p className="note">{t.rsDeclHelp}</p>
        {note}
        {rows?.length === 0 && <p className="empty">{t.rsNone}</p>}
        <ul className="plain">{rows?.map((d) => (
          <li key={d.id} className="msg"><Line d={d} t={t} c={c} />{d.note && <p className="note">{d.note}</p>}
            {d.status === "pending" && c.can("payment:record") && <Decide d={d} used={used} rs={rs} c={c} busy={busy} act={act} />}</li>
        ))}</ul>
      </section>
      {(admin || roles.includes("manager")) && <Invites rs={rs} c={c} admin={admin} stamp={stamp} />}
    </>
  );
}
