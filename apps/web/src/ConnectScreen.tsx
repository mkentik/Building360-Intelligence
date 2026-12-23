import { useEffect, useRef, useState, type ReactNode } from "react";
import { NOTICE_KINDS, receiptOf, type ConnectChannel, type ConnectFile, type ConnectMessage, type DeepLink, type NoticeKind } from "@b360/domain";
import type { ConnectClient, ConnectStats, Notice, Prefs, ReportRow, Retention } from "./connectClient";
import { fmt, type Messages } from "./i18n";
import { claimDevice, keepsPush, pushState, setKeepsPush, tidy, turnOff, turnOn, type PushState } from "./push";
import { Pill, Sub, useDraft } from "./ui";

interface P { cn: ConnectClient; t: Messages; locale: string }
const when = (iso: string, l: string) => new Date(iso).toLocaleString(l, { dateStyle: "short", timeStyle: "short" });
const size = (n: number) => (n > 0 && n < 1024 ? "1 KB" : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const why = (t: Messages, code: string) => { const m = (t as unknown as Record<string, string>)[`cnE_${code}`]; return m ?? fmt(t.cnE_OTHER, { code }); };
const codeOf = (e: unknown) => (e as { code?: string }).code ?? (e instanceof Error ? e.message : "ERROR");
export const noticeText = (t: Messages, k: NoticeKind) => t[`cnK_${k}`];
const personName = (cn: ConnectClient, t: Messages, id: string, fallback?: string | null) => {
  if (id === cn.me) return t.cnYou;
  const p = cn.people.find((x) => x.userId === id);
  const name = p?.name ?? fallback;
  if (name) return name;
  const roles = (p?.roles ?? []).map((r) => (t as unknown as Record<string, string>)[`role_${r}`] ?? r).join(", ");
  return roles ? `${roles}${p?.units.length ? ` ${p.units.join(", ")}` : ""}` : t.cnUnknown;
};
const channelName = (cn: ConnectClient, t: Messages, c: ConnectChannel) => c.name ?? (c.kind === "direct" ? personName(cn, t, c.members.find((m) => m.userId !== cn.me)?.userId ?? "") : t.cnBuildingName);
/** Runs a server action. A refusal is shown as text; it is never silent. */
function useAct(t: Messages) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const act = async (fn: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true); setErr(null);
    try { await fn(); return true; } catch (e) { setErr(why(t, codeOf(e))); return false; } finally { setBusy(false); }
  };
  return { busy, err, act, alert: err ? <p role="alert" className="alert">{err}</p> : null };
}

/** The Connect part of the Messages screens. `extra` holds the unit threads and statements that existed before. */
export function Connect({ cn, t, locale, manage, link, extra, onGo }: P & { manage: boolean; link: DeepLink | null; extra: ReactNode; onGo: (n: Notice) => void }) {
  const [tab, setTab] = useState<string>(manage ? "units" : "chats");
  const [sel, setSel] = useState<string | null>(null);
  const [seen, setSeen] = useState<DeepLink | null>(null);
  if (link && link !== seen) {
    // A tapped notification: open its conversation, or the threads, or the list of notifications.
    setSeen(link);
    if (link.channel) { setTab("chats"); setSel(link.channel); } else setTab(link.kind === "emergency" || link.thread !== undefined || link.kind === "expense" || link.kind === "announcement" || link.kind === "booking" || link.kind === "reminder" ? "units" : "notices");
  }
  const unreadIds = cn.notices.filter((n) => !n.read).map((n) => n.id).join(",");
  const total = cn.unread();
  const ready = cn.state === "ready";
  useEffect(() => { if (ready) void tidy(new Set(unreadIds.split(",").map(Number)), total).catch(() => undefined); }, [ready, unreadIds, total]);
  useEffect(() => { if (ready) void claimDevice(cn).catch(() => undefined); }, [ready, cn]);
  const n = cn.notices.filter((x) => !x.read).length;
  const chats = cn.channels.reduce((s, c) => s + c.unread, 0);
  const items = [
    { id: "chats", label: chats ? `${t.cnChats} (${chats})` : t.cnChats },
    ...(extra ? [{ id: "units", label: t.cnUnits }] : []),
    { id: "notices", label: n ? `${t.cnNotices} (${n})` : t.cnNotices },
    { id: "settings", label: t.cnSettings },
    ...(manage ? [{ id: "manage", label: t.cnManage }] : []),
  ];
  const cur = items.some((x) => x.id === tab) ? tab : "chats";
  return (
    <section aria-labelledby="h-connect">
      <h1 id="h-connect">{t.cnTitle}</h1>
      <p className={cn.state === "offline" ? "offline" : "note"} role="status">{cn.state === "loading" ? t.cnLoading : cn.state === "offline" ? t.cnOffline : cn.live() ? t.cnLive : t.cnPoll}</p>
      <Sub items={items} value={cur} onChange={setTab} label={t.cnTitle} />
      {cur === "chats" && <Chats cn={cn} t={t} locale={locale} manage={manage} sel={sel} onSel={setSel} />}
      {cur === "units" && extra}
      {cur === "notices" && <Notices cn={cn} t={t} locale={locale} onOpen={(x) => {
        if (!x.read) void cn.readNotice(x.id).catch(() => undefined);
        const ch = x.ref["channel"];
        if (typeof ch === "string") { setSel(ch); setTab("chats"); } else onGo(x);
      }} />}
      {cur === "settings" && <Settings cn={cn} t={t} />}
      {cur === "manage" && <Manage cn={cn} t={t} locale={locale} />}
    </section>
  );
}

function Chats({ cn, t, locale, manage, sel, onSel }: P & { manage: boolean; sel: string | null; onSel: (id: string | null) => void }) {
  const [making, setMaking] = useState(false);
  const [q, setQ] = useState("");
  const [found, setFound] = useState<ConnectMessage[] | null>(null);
  const { busy, act, alert } = useAct(t);
  const c = cn.channels.find((x) => x.id === sel);
  return (
    <div className="split">
      <div className="split-list">
        <form className="cn-search" role="search" onSubmit={(e) => { e.preventDefault(); void act(async () => { setFound(await cn.search(q.trim())); }); }}>
          <label>{t.cnSearch}<input type="search" value={q} minLength={2} maxLength={100} placeholder={t.cnSearchHelp} onChange={(e) => { setQ(e.target.value); if (!e.target.value) setFound(null); }} /></label>
          <button type="submit" disabled={busy || q.trim().length < 2}>{t.cnSearchGo}</button>
        </form>
        {alert}
        {found && (
          <div>
            <p role="status">{fmt(t.cnFound, { n: String(found.length) })} <button type="button" className="link" onClick={() => { setFound(null); setQ(""); }}>{t.cnClose}</button></p>
            <ul className="plain">{found.map((m) => <li key={m.id}><button type="button" onClick={() => { onSel(m.channel); setFound(null); setQ(""); }}><span className="note">{personName(cn, t, m.author, m.authorName)} · {when(m.at, locale)}</span><span className="cn-cut">{m.body}</span></button></li>)}</ul>
          </div>
        )}
        <nav aria-label={t.cnChats}>
          {cn.channels.length === 0 && cn.state === "ready" && <p className="empty">{t.cnNone}</p>}
          <ul className="plain">
            {cn.channels.map((x) => (
              <li key={x.id}>
                <button type="button" aria-pressed={x.id === sel} onClick={() => { setMaking(false); onSel(x.id); }}>
                  <strong>{channelName(cn, t, x)}</strong> <span className="cn-kind">{t[`cnKind_${x.kind}`]}{x.mutedUntil ? ` · ${t.cnMuted}` : ""}</span>
                  {x.unread > 0 && <span className="cn-count" aria-label={fmt(t.cnUnread, { n: String(x.unread) })}>{x.unread}</span>}
                  {x.last && <span className="cn-cut">{x.last.hidden ? t.cnHidden : x.last.body}</span>}
                </button>
              </li>
            ))}
          </ul>
        </nav>
        <button type="button" aria-expanded={making} onClick={() => setMaking(!making)}>{t.cnNew}</button>
      </div>
      <div className="split-detail">
        {making ? <NewChat cn={cn} t={t} manage={manage} onDone={(id) => { setMaking(false); onSel(id); }} />
          : c ? <Chat key={c.id} cn={cn} t={t} locale={locale} c={c} manage={manage} onLeft={() => onSel(null)} /> : <p className="empty">{sel && cn.state === "loading" ? t.cnLoading : t.cnPick}</p>}
      </div>
    </div>
  );
}

function NewChat({ cn, t, manage, onDone }: Omit<P, "locale"> & { manage: boolean; onDone: (id: string) => void }) {
  const [kind, setKind] = useState<"direct" | "group" | "service">("direct");
  const [name, setName] = useState("");
  const [who, setWho] = useState<string[]>([]);
  const [ro, setRo] = useState(false);
  const { busy, act, alert } = useAct(t);
  const people = cn.people.filter((p) => p.userId !== cn.me && !p.blocked);
  const pick = (id: string, on: boolean) => setWho(kind === "direct" ? (on ? [id] : []) : on ? [...who, id] : who.filter((x) => x !== id));
  return (
    <form className="form" onSubmit={(e) => { e.preventDefault(); void act(async () => { onDone(kind === "direct" ? await cn.direct(who[0] as string) : await cn.create(kind, name.trim(), who, ro)); }); }}>
      <h2>{t.cnNew}</h2>
      <label>{t.cnNewKind}{" "}
        <select value={kind} onChange={(e) => { setKind(e.target.value as "direct"); setWho([]); }}>
          <option value="direct">{t.cnKind_direct}</option><option value="group">{t.cnKind_group}</option>{manage && <option value="service">{t.cnKind_service}</option>}
        </select>
      </label>
      {kind !== "direct" && <label className="field">{t.cnName}<input value={name} maxLength={80} required onChange={(e) => setName(e.target.value)} /></label>}
      <fieldset><legend>{t.cnMembers}</legend>
        {people.length === 0 && <p>{t.cnPeopleNone}</p>}
        {people.map((p) => <label key={p.userId} className="check"><input type={kind === "direct" ? "radio" : "checkbox"} name="cn-who" checked={who.includes(p.userId)} onChange={(e) => pick(p.userId, e.target.checked)} /> {personName(cn, t, p.userId)}</label>)}
      </fieldset>
      {manage && kind !== "direct" && <label className="check"><input type="checkbox" checked={ro} onChange={(e) => setRo(e.target.checked)} /> {t.cnReadOnlyNew}</label>}
      {alert}
      <button type="submit" disabled={busy || who.length === 0 || (kind !== "direct" && !name.trim())}>{t.cnCreate}</button>
    </form>
  );
}

function Chat({ cn, t, locale, c, manage, onLeft }: P & { c: ConnectChannel; manage: boolean; onLeft: () => void }) {
  const [body, setBody] = useDraft(`connect-${cn.me}-${c.id}`);
  const [files, setFiles] = useState<ConnectFile[]>([]);
  const [report, setReport] = useState<{ id: number; reason: string } | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [details, setDetails] = useState(false);
  const { busy, act, alert } = useAct(t);
  const end = useRef<HTMLLIElement>(null);
  const msgs = cn.messages(c.id);
  const waiting = cn.waiting(c.id);
  const last = msgs.at(-1)?.id ?? 0;
  useEffect(() => { void cn.open(c.id).catch(() => undefined); }, [cn, c.id, cn.state]);
  useEffect(() => {
    // Read means: the conversation is open and the window is visible.
    const mark = () => { if (document.visibilityState === "visible") void cn.markRead(c.id).catch(() => undefined); };
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => document.removeEventListener("visibilitychange", mark);
  }, [cn, c.id, last, c.unread]);
  useEffect(() => { end.current?.scrollIntoView?.({ block: "nearest" }); }, [last, waiting.length]);
  const canWrite = !c.readOnly || manage;
  const other = c.kind === "direct" ? cn.people.find((p) => p.userId === c.members.find((m) => m.userId !== cn.me)?.userId) : undefined;
  const send = () => { if (!body.trim()) return; try { cn.send(c.id, body.trim(), files); setBody(""); setFiles([]); setDone(null); } catch (e) { void act(() => Promise.reject(e instanceof Error ? e : new Error("ERROR"))); } };
  const attach = (list: FileList | null) => { const all = [...(list ?? [])].slice(0, 5 - files.length); void act(async () => { for (const f of all) { const x = await cn.attach(c.id, f); setFiles((o) => [...o, x]); } }); };
  const outside = cn.people.filter((p) => p.userId !== cn.me && !c.members.some((m) => m.userId === p.userId));
  return (
    <section aria-labelledby="h-chat">
      <h2 id="h-chat">{channelName(cn, t, c)} <Pill text={t[`cnKind_${c.kind}`]} /></h2>
      <div className="actions">
        {c.mutedUntil
          ? <button type="button" onClick={() => void act(() => cn.mute(c.id, null))}>{t.cnUnmute}</button>
          : <><button type="button" onClick={() => void act(() => cn.mute(c.id, new Date(Date.now() + 8 * 3600000).toISOString()))}>{t.cnMute8}</button>
            <button type="button" onClick={() => void act(() => cn.mute(c.id, "2100-01-01T00:00:00Z"))}>{t.cnMuteAlways}</button></>}
        {other && <button type="button" onClick={() => void act(() => cn.block(other.userId, !other.blocked))}>{other.blocked ? t.cnUnblock : t.cnBlock}</button>}
        {(c.kind === "group" || c.kind === "service") && <button type="button" aria-expanded={details} onClick={() => setDetails(!details)}>{t.cnMembers} ({c.members.length})</button>}
      </div>
      {other && <p className="note">{t.cnBlockHelp}</p>}
      {details && (
        <div className="card">
          <ul className="plain">{c.members.map((m) => <li key={m.userId}>{personName(cn, t, m.userId)} {m.userId === cn.me
            ? c.kind === "group" && <button type="button" className="link" onClick={() => void act(async () => { await cn.removeMember(c.id, m.userId); onLeft(); })}>{t.cnLeave}</button>
            : (c.mine || manage) && <button type="button" className="link" aria-label={`${t.cnRemove} ${personName(cn, t, m.userId)}`} onClick={() => void act(() => cn.removeMember(c.id, m.userId))}>{t.cnRemove}</button>}</li>)}</ul>
          {(c.mine || manage) && outside.length > 0 && <AddMember key={outside.length} people={outside.map((p) => ({ id: p.userId, name: personName(cn, t, p.userId) }))} t={t} onAdd={(id) => void act(() => cn.addMember(c.id, id))} />}
        </div>
      )}
      {cn.hasOlder(c.id) && msgs.length > 0 && <button type="button" onClick={() => void act(() => cn.older(c.id))}>{t.cnOlder}</button>}
      <ul className="plain thread cn-thread" aria-live="polite" aria-label={channelName(cn, t, c)}>
        {msgs.map((m) => {
          const mine = m.author === cn.me;
          const r = mine ? receiptOf(c, cn.me, m.id) : null;
          return (
            <li key={m.id} className={mine ? "msg cn-mine" : "msg"}>
              <span className="label">{personName(cn, t, m.author, m.authorName)} · {when(m.at, locale)}</span>
              <p>{m.hidden ? <em>{t.cnHidden}</em> : m.body}</p>
              {!m.hidden && m.attachments.map((f) => <Attachment key={f.id} cn={cn} t={t} f={f} />)}
              {r && <span className="note">{r.state === "read" ? (r.of === null ? fmt(t.cnReadCount, { n: String(r.read) }) : r.of > 1 ? fmt(t.cnReadBy, { n: String(r.read), of: String(r.of) }) : t.cnRead)
                : r.of !== null && r.of > 1 && r.read > 0 ? fmt(t.cnReadBy, { n: String(r.read), of: String(r.of) }) : r.state === "delivered" ? t.cnDelivered : t.cnSent}</span>}
              {!mine && !m.hidden && report?.id !== m.id && <button type="button" className="link" onClick={() => { setDone(null); setReport({ id: m.id, reason: "" }); }}>{t.cnReport}</button>}
              {report?.id === m.id && (
                <form onSubmit={(e) => { e.preventDefault(); void act(async () => { await cn.report(m.id, report.reason.trim()); setReport(null); setDone(t.cnReported); }); }}>
                  <label>{t.cnReportWhy}<input value={report.reason} maxLength={500} required onChange={(e) => setReport({ id: m.id, reason: e.target.value })} /></label>
                  <div className="actions"><button type="submit" disabled={busy || !report.reason.trim()}>{t.cnReportSend}</button><button type="button" onClick={() => setReport(null)}>{t.cnCancel}</button></div>
                </form>
              )}
            </li>
          );
        })}
        {waiting.map((w) => (
          <li key={w.key} className="msg cn-mine cn-wait">
            <span className="label">{t.cnYou} · {when(w.at, locale)}</span><p>{w.body}</p>{w.files.map((f) => <span key={f.id} className="note">{f.name}</span>)}
            <span className="note">{w.state === "waiting" ? t.cnWaiting : fmt(t.cnRefused, { why: why(t, w.code ?? "") })}</span>
            {w.state === "refused" && <span className="actions"><button type="button" onClick={() => cn.retry(w.key)}>{t.cnRetry}</button><button type="button" onClick={() => cn.discard(w.key)}>{t.cnDiscard}</button></span>}
          </li>
        ))}
        <li ref={end} aria-hidden="true" className="cn-end" />
      </ul>
      {done && <p role="status" className="okmsg">{done}</p>}
      {alert}
      {!canWrite ? <p className="note">{t.cnReadOnly}</p> : (
        <form className="cn-compose" onSubmit={(e) => { e.preventDefault(); send(); }}>
          <label>{t.cnWrite}<textarea value={body} maxLength={4000} rows={2} onChange={(e) => setBody(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } }} /></label>
          {files.length > 0 && <ul className="inline-list">{files.map((f) => <li key={f.id}>{f.name} ({size(f.bytes)}) <button type="button" className="link" aria-label={fmt(t.cnRemoveFile, { name: f.name })} onClick={() => setFiles(files.filter((x) => x.id !== f.id))}>×</button></li>)}</ul>}
          <label className="cn-file">{t.cnAttach}<input type="file" multiple accept="image/jpeg,image/png,image/webp,application/pdf" disabled={busy || files.length >= 5 || cn.state === "offline"} onChange={(e) => { attach(e.target.files); e.target.value = ""; }} /></label>
          <p className="note">{busy ? t.cnUploading : t.cnAttachHelp}</p>
          {!cn.durable && waiting.length > 0 && <p className="note">{t.cnMemory}</p>}
          <button type="submit" disabled={busy || !body.trim()}>{t.cnSend}</button>
        </form>
      )}
    </section>
  );
}
function AddMember({ people, t, onAdd }: { people: { id: string; name: string }[]; t: Messages; onAdd: (id: string) => void }) {
  const [id, setId] = useState(people[0]?.id ?? "");
  return <div className="actions"><label>{t.cnPerson}{" "}<select value={id} onChange={(e) => setId(e.target.value)}>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label><button type="button" onClick={() => onAdd(id)}>{t.cnAdd}</button></div>;
}
/** A file is loaded only when somebody asks for it. Images are shown; a PDF is saved, never run inside the page. */
function Attachment({ cn, t, f }: Omit<P, "locale"> & { f: ConnectFile }) {
  const [url, setUrl] = useState<string | null>(null);
  const { busy, act, alert } = useAct(t);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  const image = f.mime.startsWith("image/");
  const open = () => act(async () => {
    const u = URL.createObjectURL(await cn.file(f));
    if (image) { setUrl(u); return; }
    const a = document.createElement("a"); a.href = u; a.download = f.name; a.click();
    setTimeout(() => URL.revokeObjectURL(u), 10000);
  });
  return (
    <div>
      {f.gone ? <span className="note">{fmt(t.cnGone, { name: f.name })}</span> : url ? <img className="cn-img" src={url} alt={f.name} /> : <button type="button" className="link" disabled={busy} onClick={() => void open()}>{fmt(image ? t.cnImage : t.cnDownload, { name: f.name })} ({size(f.bytes)})</button>}
      {alert}
    </div>
  );
}

function Notices({ cn, t, locale, onOpen }: P & { onOpen: (n: Notice) => void }) {
  const { act, alert } = useAct(t);
  return (
    <section aria-labelledby="h-ntc">
      <h2 id="h-ntc">{t.cnNotices}</h2>
      {alert}
      {cn.notices.some((n) => !n.read) && <button type="button" onClick={() => void act(() => cn.readAll())}>{t.cnAllRead}</button>}
      {cn.notices.length === 0 && <p className="empty">{t.cnNoNotices}</p>}
      <ul className="plain">
        {cn.notices.map((n) => {
          const d = typeof n.ref["date"] === "string" ? ` · ${n.ref["date"]}` : typeof n.ref["period"] === "string" ? ` · ${n.ref["period"]}` : "";
          return <li key={n.id} className={n.read ? "msg" : "msg cn-new"}><span className="label">{when(n.at, locale)}</span><p>{n.read ? null : <span className="cn-count" aria-hidden="true">•</span>} {n.read ? noticeText(t, n.kind) : <strong>{noticeText(t, n.kind)}</strong>}{d}</p>
            <button type="button" aria-label={`${t.cnOpen}: ${noticeText(t, n.kind)}${d}`} onClick={() => onOpen(n)}>{t.cnOpen}</button></li>;
        })}
      </ul>
    </section>
  );
}

function Settings({ cn, t }: Omit<P, "locale">) {
  return <>{cn.prefs ? <PrefForm key={cn.me} cn={cn} t={t} start={cn.prefs} /> : <p role="status">{t.cnLoading}</p>}<PushCard cn={cn} t={t} /></>;
}
function PrefForm({ cn, t, start }: Omit<P, "locale"> & { start: Prefs }) {
  const [p, setP] = useState(start);
  const [ok, setOk] = useState(false);
  const { busy, act, alert } = useAct(t);
  const set = (x: Partial<Prefs>) => { setOk(false); setP({ ...p, ...x }); };
  return (
    <form className="form" onSubmit={(e) => { e.preventDefault(); void act(() => cn.savePrefs({ ...p, tz: Intl.DateTimeFormat().resolvedOptions().timeZone || p.tz, lang: document.documentElement.lang === "en" ? "en" : "el" })).then(setOk); }}>
      <h2>{t.cnSettings}</h2>
      <fieldset><legend>{t.cnPrefOn}</legend>
        {NOTICE_KINDS.filter((k) => k !== "emergency").map((k) => <label key={k} className="check"><input type="checkbox" checked={!p.off.includes(k)} onChange={(e) => set({ off: e.target.checked ? p.off.filter((x) => x !== k) : [...p.off, k] })} /> {noticeText(t, k)}</label>)}
        <p className="note">{t.cnPrefEmergency}</p>
      </fieldset>
      <fieldset><legend>{t.cnQuiet}</legend>
        <label className="check"><input type="checkbox" checked={p.quietFrom !== null} onChange={(e) => set(e.target.checked ? { quietFrom: "22:00", quietTo: "07:30" } : { quietFrom: null, quietTo: null })} /> {t.cnQuiet}</label>
        {p.quietFrom !== null && <><label>{t.cnFrom} <input type="time" required value={p.quietFrom.slice(0, 5)} onChange={(e) => set({ quietFrom: e.target.value })} /></label> <label>{t.cnTo} <input type="time" required value={(p.quietTo ?? "").slice(0, 5)} onChange={(e) => set({ quietTo: e.target.value })} /></label></>}
        <p className="note">{t.cnQuietHelp}</p>
      </fieldset>
      <label className="check"><input type="checkbox" checked={p.preview} onChange={(e) => set({ preview: e.target.checked })} /> {t.cnPreview}</label><p className="note">{t.cnPreviewHelp}</p>
      <label className="check"><input type="checkbox" checked={p.visible} onChange={(e) => set({ visible: e.target.checked })} /> {t.cnVisible}</label>
      <label className="field">{t.cnDisplay}<input value={p.name ?? ""} maxLength={60} autoComplete="nickname" onChange={(e) => set({ name: e.target.value || null })} /></label>
      {alert}{ok && <p role="status" className="okmsg">{t.cnSaved}</p>}
      <button type="submit" disabled={busy}>{t.cnSave}</button>
    </form>
  );
}
function PushCard({ cn, t }: Omit<P, "locale">) {
  const [st, setSt] = useState<PushState | null>(null);
  const [keep, setKeep] = useState(keepsPush);
  const { busy, act, alert } = useAct(t);
  useEffect(() => { void pushState().then(setSt, () => setSt("unsupported")); }, []);
  const text = { unsupported: t.cnPushUnsupported, native: t.cnPushNative, install: t.cnPushInstall, denied: t.cnPushDenied, off: t.cnPushOff, on: t.cnPushOn };
  return (
    <section className="form" aria-labelledby="h-push">
      <h2 id="h-push">{t.cnPush}</h2>
      {st && <p role="status">{text[st]}</p>}
      {st === "off" && <button type="button" disabled={busy} onClick={() => void act(async () => setSt(await turnOn(cn)))}>{t.cnTurnOn}</button>}
      {st === "on" && <><label className="check"><input type="checkbox" checked={keep} onChange={(e) => { setKeep(e.target.checked); setKeepsPush(e.target.checked); }} /> {t.cnPushKeep}</label><p className="note">{keep ? t.cnPushKeepOn : t.cnPushShared}</p><button type="button" disabled={busy} onClick={() => void act(async () => setSt(await turnOff(cn)))}>{t.cnTurnOff}</button></>}
      {alert}
    </section>
  );
}

function Manage({ cn, t, locale }: P) {
  const [reports, setReports] = useState<ReportRow[] | null>(null);
  const [stats, setStats] = useState<ConnectStats | null>(null);
  const [note, setNote] = useState<Record<number, string>>({});
  const { busy, act, alert } = useAct(t);
  const load = async () => { setReports(await cn.reports()); setStats(await cn.stats()); };
  const first = useRef(load);
  useEffect(() => { void first.current().catch(() => undefined); }, []);
  const decide = (id: number, up: boolean) => void act(async () => { await cn.decide(id, up, (note[id] ?? "").trim()); await load(); });
  return (
    <>
      <section aria-labelledby="h-rep">
        <h2 id="h-rep">{t.cnReports}</h2>
        {alert}
        {reports?.length === 0 && <p className="empty">{t.cnNoReports}</p>}
        <ul className="plain">{reports?.map((r) => (
          <li key={r.id} className="msg"><span className="label">{personName(cn, t, r.author)} · {when(r.at, locale)} · {t[`cnRep_${r.status}`]}</span><p>{r.body}</p><p className="note">{r.reason}</p>
            {r.status === "open" && <><label>{t.cnNote}<input value={note[r.id] ?? ""} maxLength={500} onChange={(e) => setNote({ ...note, [r.id]: e.target.value })} /></label>
              <div className="actions"><button type="button" disabled={busy || !note[r.id]?.trim()} onClick={() => decide(r.id, true)}>{t.cnHide}</button><button type="button" disabled={busy || !note[r.id]?.trim()} onClick={() => decide(r.id, false)}>{t.cnKeep}</button></div></>}
          </li>))}</ul>
      </section>
      {stats && (
        <section aria-labelledby="h-use">
          <h2 id="h-use">{t.cnUsage}</h2>
          <dl className="sums"><dt>{t.cnMsgs}</dt><dd>{stats.messagesToday} / {stats.messagesLimit}</dd><dt>{t.cnPushes}</dt><dd>{stats.pushesToday} / {stats.pushesLimit}</dd><dt>{t.cnStorage}</dt><dd>{size(stats.storageBytes)} / {size(stats.storageLimit)}</dd></dl>
          <h3>{t.cnPushStates}</h3>
          <dl className="sums">{Object.entries(stats.push).map(([k, v]) => [<dt key={k}>{(t as unknown as Record<string, string>)[`cnP_${k}`] ?? k}</dt>, <dd key={`${k}-v`}>{v}</dd>])}</dl>
        </section>
      )}
      <Keep cn={cn} t={t} />
    </>
  );
}
/** How long messages and files stay. Only a company administrator changes it. Nothing is deleted until a period is set. */
function Keep({ cn, t }: Omit<P, "locale">) {
  const [r, setR] = useState<Retention | null>(null);
  const [form, setForm] = useState({ m: "", f: "", hold: false, sure: false });
  const [ok, setOk] = useState(false);
  const { busy, act, alert } = useAct(t);
  const show = (x: Retention) => { setR(x); setForm({ m: x.messageDays === null ? "" : String(x.messageDays), f: x.fileDays === null ? "" : String(x.fileDays), hold: x.hold, sure: false }); };
  const first = useRef(async () => { show(await cn.retention()); });
  useEffect(() => { void first.current().catch(() => undefined); }, []);
  if (!r) return null;
  const num = (s: string) => (s.trim() === "" ? null : Number(s));
  const valid = [form.m, form.f].every((s) => { const n = num(s); return n === null || (Number.isInteger(n) && n >= 30 && n <= 3650); });
  const deletes = !form.hold && (form.m.trim() !== "" || form.f.trim() !== "");
  const days = (n: number | null) => (n === null ? t.cnRetKeep : fmt(t.cnRetDays, { n: String(n) }));
  const set = (p: Partial<typeof form>) => { setOk(false); setForm({ ...form, ...p }); };
  return (
    <section aria-labelledby="h-keep">
      <h2 id="h-keep">{t.cnRetention}</h2>
      <p>{r.hold ? t.cnRetHeld : r.messageDays === null && r.fileDays === null ? t.cnRetNone : fmt(t.cnRetNow, { m: days(r.messageDays), f: days(r.fileDays) })}</p>
      {r.canChange && <form onSubmit={(e) => { e.preventDefault(); void act(async () => { await cn.saveRetention({ messageDays: num(form.m), fileDays: num(form.f), hold: form.hold }); show(await cn.retention()); setOk(true); }); }} noValidate>
        <p className="note">{t.cnRetHelp}</p>
        <label>{t.cnRetMsg}<input inputMode="numeric" value={form.m} onChange={(e) => set({ m: e.target.value })} /></label>
        <label>{t.cnRetFile}<input inputMode="numeric" value={form.f} onChange={(e) => set({ f: e.target.value })} /></label>
        <label className="check"><input type="checkbox" checked={form.hold} onChange={(e) => set({ hold: e.target.checked })} /> {t.cnRetHold}</label>
        {deletes && <label className="check"><input type="checkbox" checked={form.sure} onChange={(e) => set({ sure: e.target.checked })} /> {t.cnRetSure}</label>}
        <button type="submit" disabled={busy || !valid || (deletes && !form.sure)}>{t.cnRetSave}</button>
        {ok && <p role="status">{t.cnRetSaved}</p>}
      </form>}
      {alert}
    </section>
  );
}
