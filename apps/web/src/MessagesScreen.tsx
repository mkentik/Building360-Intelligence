import type { DeepLink } from "@b360/domain";
import { Connect } from "./ConnectScreen";
import type { ConnectClient, Notice } from "./connectClient";
import { useEffect, useRef, useState } from "react";
import type { Inbox, Residents } from "./appStore";
import { Bookings, Reminders } from "./BookingsPanel";
import { Announcements, DeclarePayments } from "./ResidentsScreen";
import type { Statement } from "@b360/domain";
import type { Ctx } from "./ui";
import { Pill, eur } from "./ui";
import { fmt, type Messages } from "./i18n";

const when = (iso: string, locale: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(locale); };

function Thread({ inbox, t, locale, own, connected = false }: { inbox: Inbox; t: Messages; locale: string; own: boolean; connected?: boolean }) {
  const [unit, setUnit] = useState<string>(own ? (inbox.units[0] ?? "") : "");
  const [body, setBody] = useState("");
  const [urgent, setUrgent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const shown = inbox.messages.filter((m) => (unit === "" ? m.unit === null : m.unit === unit || (own && m.unit === null)));
  const send = async () => {
    setBusy(true); setErr(null);
    try { await inbox.post(unit === "" ? null : unit, body, urgent); setBody(""); setUrgent(false); } catch (e) { setErr(e instanceof Error ? e.message : "ERROR"); } finally { setBusy(false); }
  };
  return (
    <section aria-labelledby="h-msg">
      <h2 id="h-msg">{t.msgTitle}</h2>
      <label>{t.msgTo}
        <select value={unit} onChange={(e) => setUnit(e.target.value)}>
          {!own && <option value="">{t.msgAnnouncement}</option>}
          {inbox.units.map((u) => <option key={u} value={u}>{u}</option>)}
        </select>
      </label>
      <ul aria-label={t.msgList}>
        {shown.length === 0 && <li>{t.msgNone}</li>}
        {shown.map((m) => <li key={m.id}><strong>{m.unit ?? t.msgAnnouncement}</strong> <span>{when(m.at, locale)}</span>{m.priority === "emergency" && <Pill text={t.cnUrgentTag} tone="bad" />}<p>{m.body}</p></li>)}
      </ul>
      <label>{t.msgBody}
        <textarea value={body} maxLength={4000} onChange={(e) => setBody(e.target.value)} />
      </label>
      {!own && connected && <label className="check"><input type="checkbox" checked={urgent} onChange={(e) => setUrgent(e.target.checked)} /> {t.cnUrgent}</label>}
      <button type="button" disabled={busy || body.trim() === ""} onClick={() => void send()}>{t.msgSend}</button>
      {(err ?? inbox.error) && <p role="alert">{fmt(t.msgError, { code: err ?? inbox.error ?? "" })}</p>}
    </section>
  );
}

function Statements({ inbox, t, c }: { inbox: Inbox; t: Messages; c: Pick<Ctx, "il" | "locale"> }) {
  const label = (x: unknown) => { const l = x as { el?: string; en?: string } | undefined; return (c.locale === "el" ? l?.el : l?.en) ?? ""; };
  return (
    <section aria-labelledby="h-stm">
      <h2 id="h-stm">{t.stmTitle}</h2>
      {inbox.statements.length === 0 && <p>{t.stmNone}</p>}
      {inbox.statements.map((s) => {
        const p = s.payload as unknown as Partial<Statement>;
        const lines = Array.isArray(p.lines) ? p.lines : [];
        const money = (n: unknown) => (typeof n === "number" && Number.isSafeInteger(n) ? eur(c as Ctx, n) : "-");
        return (
          <article key={`${s.unit}/${s.period}`} aria-label={`${s.unit} ${s.period}`}>
            <h3>{s.unit} · {s.period}</h3>
            <table>
              <thead><tr><th scope="col">{t.stmLine}</th><th scope="col">{t.stmAmount}</th><th scope="col">{t.stmPaid}</th></tr></thead>
              <tbody>{lines.map((l, i) => <tr key={i}><td>{label(l.label)}</td><td>{money(l.amountMinor)}</td><td>{money(l.paidMinor)}</td></tr>)}</tbody>
            </table>
            <p>{t.stmDue}: <strong>{money(p.totalDueMinor)}</strong></p>
          </article>
        );
      })}
    </section>
  );
}

/** Owner or tenant view. Shows only the own units. Never shows other units or debts. */
export function ResidentApp({ rs, stamp = 0, inbox, t, locale, il, onSignOut, cn, link, onPlace }: { rs?: Residents | null; stamp?: number; inbox: Inbox; t: Messages; locale: string; il: string; onSignOut: () => void; cn?: ConnectClient | null; link?: DeepLink | null; onPlace?: (orgId: string, buildingId: string) => void }) {
  const first = useRef(inbox);
  useEffect(() => { void first.current.refresh(); }, []);
  const c = { il, locale } as Pick<Ctx, "il" | "locale">;
  const [local, setLocal] = useState<DeepLink | null>(null);
  const [seen, setSeen] = useState(link ?? null);
  if (link && link !== seen) { setSeen(link); setLocal(null); }
  const target = local ?? link ?? null;
  const own = inbox.units.length > 0 ? <>{rs && <Reminders key={`r-${inbox.placeKey ?? ""}`} rs={rs} t={t} c={c} stamp={stamp} />}{rs && <Announcements key={`a-${inbox.placeKey ?? ""}`} rs={rs} t={t} c={c} stamp={stamp} />}<Statements inbox={inbox} t={t} c={c} />{rs && <Bookings key={`b-${inbox.placeKey ?? ""}`} rs={rs} units={inbox.units} t={t} locale={locale} stamp={stamp} />}{rs && <DeclarePayments key={`d-${inbox.placeKey ?? ""}`} rs={rs} units={inbox.units} t={t} c={c} stamp={stamp} />}<Thread key={inbox.placeKey} inbox={inbox} t={t} locale={locale} own /></> : null;
  return (
    <main id="main" className="main" tabIndex={-1}>
      <h1>{inbox.buildingName}</h1>
      {(inbox.places?.length ?? 0) > 1 && (
        <label>{t.building}{" "}
          <select value={inbox.placeKey} onChange={(e) => { const p = inbox.places?.find((x) => `${x.orgId}/${x.buildingId}` === e.target.value); if (p) onPlace?.(p.orgId, p.buildingId); }}>
            {inbox.places?.map((p) => <option key={`${p.orgId}/${p.buildingId}`} value={`${p.orgId}/${p.buildingId}`}>{p.name}</option>)}
          </select>
        </label>
      )}
      {inbox.units.length > 0 && <p>{fmt(t.resUnits, { units: inbox.units.join(", ") })}</p>}
      {!cn && own}
      {cn && <Connect key={inbox.placeKey} cn={cn} t={t} locale={locale} manage={false} link={target} extra={own} onGo={(n) => setLocal({ kind: n.kind, org: n.orgId, building: n.buildingId, thread: "" })} />}
      <p><button type="button" onClick={onSignOut}>{t.signOut}</button></p>
    </main>
  );
}

/** Management view: thread per unit, announcements and statement publishing. */
export function MessagesScreen({ c, inbox, link, onGo }: { c: Ctx; inbox: Inbox; link?: DeepLink | null; onGo?: (n: Notice) => void }) {
  const t = c.t;
  const [month, setMonth] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const first = useRef(inbox);
  useEffect(() => { void first.current.refresh(); }, []);
  const publish = async () => {
    setBusy(true); setNote(null);
    try {
      let n = 0;
      for (const u of inbox.units) {
        const st = c.book.statement(c.userId, u, month as Statement["month"]);
        await inbox.publish(u, month, JSON.parse(JSON.stringify(st)) as Record<string, unknown>);
        n += 1;
      }
      setNote(fmt(t.pubDone, { n: String(n) }));
    } catch (e) { setNote(fmt(t.msgError, { code: e instanceof Error ? e.message : "ERROR" })); } finally { setBusy(false); }
  };
  const cn = c.store.connect?.() ?? null;
  const units = (
    <>
      <Thread inbox={inbox} t={t} locale={c.locale} own={false} connected={cn !== null} />
      {c.can("period:preview") && (
        <section aria-labelledby="h-pub">
          <h2 id="h-pub">{t.pubTitle}</h2>
          <p>{t.pubHelp}</p>
          <label>{t.pubMonth}<input value={month} placeholder="2027-01" pattern="[0-9]{4}-[0-9]{2}" onChange={(e) => setMonth(e.target.value)} /></label>
          <button type="button" disabled={busy || !/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(month)} onClick={() => void publish()}>{t.pubBtn}</button>
          {note && <p role="status">{note}</p>}
        </section>
      )}
    </>
  );
  return cn ? <Connect cn={cn} t={t} locale={c.locale} manage={c.can("expense:draft")} link={link ?? null} extra={units} onGo={(n) => onGo?.(n)} /> : units;
}
