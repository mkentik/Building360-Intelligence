import { useRef, useState, type FormEvent } from "react";
import type { BookingSlot, Residents } from "./appStore";
import { fmt, type Messages } from "./i18n";
import { Field, eur, type Ctx } from "./ui";
import { day as date, useList } from "./useList";

const hh = (n: number) => `${String(n).padStart(2, "0")}:00`;
const plus = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/**
 * Production: bookings live on the server, for residents and for the management, so an hour is never given twice.
 * `cancelInBook` cancels an older booking that is only in the book (management).
 */
export function Bookings({ rs, units, t, locale, stamp, staff = false, cancelInBook }: { rs: Residents; units: string[]; t: Messages; locale: string; stamp: number; staff?: boolean; cancelInBook?: (id: string) => void }) {
  const { rows, busy, act, note } = useList(t, async () => [await rs.bookings()], stamp);
  const v = rows?.[0];
  const [f, setF] = useState<{ facility?: string; unit?: string; day?: string; from?: number; hours?: number }>({});
  const [reason, setReason] = useState("");
  // The same key until the server has the booking, so a second press after a lost answer books nothing twice.
  const key = useRef<{ of: string; key: string } | null>(null);
  if (!v) return <section aria-labelledby="h-bk"><h2 id="h-bk">{t.bkTitle}</h2>{note}</section>;
  const fac = v.facilities.find((x) => x.id === f.facility) ?? v.facilities[0];
  const day = f.day ?? v.today, unit = f.unit ?? units[0] ?? "";
  const starts = fac ? Array.from({ length: fac.close - fac.open }, (_, i) => fac.open + i) : [];
  const from = f.from !== undefined && starts.includes(f.from) ? f.from : starts[0] ?? 0;
  const longest = fac ? Math.min(fac.maxHours, fac.close - from) : 1, hours = Math.min(f.hours ?? 1, longest);
  const name = (id: string) => v.facilities.find((x) => x.id === id)?.name ?? id;
  const time = (b: { from: number; to: number }) => `${hh(b.from)}-${hh(b.to)}`;
  const what = (b: { facility: string; day: string; from: number; to: number }) => `${name(b.facility)}, ${date(b.day, locale)}, ${time(b)}`;
  const taken = v.bookings.filter((b) => b.facility === fac?.id && b.day === day), mine = v.bookings.filter((b) => b.mine);
  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    if (!fac) return;
    const b = { facility: fac.id, unit, day, from, to: from + hours }, of = JSON.stringify(b);
    if (key.current?.of !== of) key.current = { of, key: crypto.randomUUID() };
    const k = key.current.key;
    if (await act(() => rs.book({ ...b, key: k }), t.bkDone)) key.current = null;
  };
  const cancel = (b: BookingSlot) => (
    <button type="button" className="link" disabled={busy || (!b.mine && !b.inBook && !reason.trim())} aria-label={fmt(t.bkCancel, { what: what(b) })}
      onClick={() => void act(async () => { if (b.inBook) cancelInBook?.(b.id); else await rs.cancelBooking(b.id, b.mine ? "" : reason); if (!b.mine) setReason(""); }, t.bkCancelled)}>{t.bkCancelShort}</button>
  );
  return (
    <section aria-labelledby="h-bk">
      <h2 id="h-bk">{t.bkTitle}</h2>
      {note}
      {!fac ? <p className="empty">{t.bkNone}</p> : (
        <>
          {!staff && <p className="note">{t.bkHelp}</p>}
          <form onSubmit={(e) => void submit(e)} noValidate>
            {units.length > 1 && <Field label={t.unit}>{(id) => <select id={id} value={unit} onChange={(e) => setF({ ...f, unit: e.target.value })}>{units.map((u) => <option key={u} value={u}>{u}</option>)}</select>}</Field>}
            {v.facilities.length > 1 && <Field label={t.bkFacility}>{(id) => <select id={id} value={fac.id} onChange={(e) => setF({ ...f, facility: e.target.value })}>{v.facilities.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>}</Field>}
            <Field label={t.bkDate}>{(id) => <input id={id} type="date" value={day} min={v.today} max={plus(v.today, 90)} onChange={(e) => setF({ ...f, day: e.target.value })} required />}</Field>
            <Field label={t.bkFrom}>{(id) => <select id={id} value={from} onChange={(e) => setF({ ...f, from: Number(e.target.value) })}>{starts.map((h) => <option key={h} value={h}>{hh(h)}</option>)}</select>}</Field>
            <Field label={t.bkHours}>{(id) => <select id={id} value={hours} onChange={(e) => setF({ ...f, hours: Number(e.target.value) })}>{Array.from({ length: longest }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}</select>}</Field>
            <button type="submit" disabled={busy || !day || !unit}>{t.bkBook}</button>
          </form>
          <p className="note">{fac.name}. {fmt(t.bkRule, { open: String(fac.open), close: String(fac.close), max: String(fac.maxHours), week: String(fac.perWeek) })}</p>
          <h3 id="h-bkt">{t.bkTaken}</h3>
          {staff && <Field label={t.bkReason}>{(id) => <><input id={id} value={reason} maxLength={300} aria-describedby={`${id}-h`} onChange={(e) => setReason(e.target.value)} /><span id={`${id}-h`} className="note">{t.bkReasonHelp}</span></>}</Field>}
          {(staff ? v.bookings : taken).length === 0 ? <p className="empty">{t.bkFree}</p>
            : <ul className="plain" aria-labelledby="h-bkt">{(staff ? v.bookings : taken).map((b) => <li key={b.id}>{staff ? what(b) : time(b)}{b.unit ? ` · ${b.unit}` : ""} {staff && (!b.inBook || cancelInBook) && cancel(b)}</li>)}</ul>}
        </>
      )}
      {!staff && mine.length > 0 && <><h3 id="h-bkm">{t.bkMine}</h3><ul className="plain" aria-labelledby="h-bkm">{mine.map((b) => <li key={b.id}>{what(b)} · {b.unit} {cancel(b)}</li>)}</ul></>}
      {v.cancelled.length > 0 && <><h3 id="h-bkc">{t.bkByMgmt}</h3><ul className="plain" aria-labelledby="h-bkc">{v.cancelled.map((b) => <li key={b.id}>{what(b)}{b.note ? ` · ${b.note}` : ""}</li>)}</ul></>}
    </section>
  );
}

/** Resident: only the own debt, and only after the management sent a reminder. */
export function Reminders({ rs, t, c, stamp }: { rs: Residents; t: Messages; c: Pick<Ctx, "il" | "locale">; stamp: number }) {
  const { rows, note } = useList(t, () => rs.reminders(), stamp);
  if (!rows?.length) return note;
  return (
    <section aria-labelledby="h-rm" className="card">
      <h2 id="h-rm">{t.rmTitle}</h2>
      {rows.map((r) => <p key={r.unit}>{fmt(t.rmText, { unit: r.unit, amount: eur(c as Ctx, r.overdueMinor), since: date(r.since, c.locale), date: date(r.at, c.locale) })}</p>)}
      <p className="note">{t.rmPrivate}</p>
    </section>
  );
}
/** Management: what became of the reminders. No names. */
export function RemindersSent({ rs, t, locale, stamp }: { rs: Residents; t: Messages; locale: string; stamp: number }) {
  const { rows, note } = useList(t, () => rs.remindersSent(), stamp);
  return (
    <>
      {note}
      {rows && rows.length > 0 && <><h2 id="h-rms">{t.rmSent}</h2><ul className="plain" aria-labelledby="h-rms">{rows.map((r) => <li key={r.id}>{r.unit} · {date(r.at, locale)} · {r.people === 0 ? t.rmZero : r.people === 1 ? t.rmOne : fmt(t.rmPeople, { n: String(r.people) })}</li>)}</ul></>}
    </>
  );
}
