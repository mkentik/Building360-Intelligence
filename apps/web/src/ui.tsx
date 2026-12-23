import { Component, useEffect, useId, useState, type ReactNode } from "react";
import { monthFromIndex, monthIndex, type Action, type Book, type Labels } from "@b360/domain";
import type { Locale, Messages } from "./i18n";
import { fmt } from "./i18n";
import { formatMinor } from "./money";
import { secureStorage } from "./secureStorage";
import type { AppStore } from "./appStore";
import type { Mods } from "./workspaces";

export interface Ctx {
  book: Book; userId: string; can: (a: Action) => boolean; ownUnit: string | undefined; /** Every unit of this person: one owner can have several. */ ownUnits: string[]; t: Messages; il: string; locale: Locale;
  /** RC1: module views over the active building, the store, and the UI density mode. */
  mods: Mods; store: AppStore; mode: "simple" | "pro";
}
/** One year back to half a year ahead, seen from the date of the building. */
export const monthsAround = (today: string): string[] => { const n = monthIndex(today.slice(0, 7)); return Array.from({ length: 19 }, (_, i) => monthFromIndex(n - 12 + i)); };
export const dayNextMonth = (today: string, day: string): string => `${monthFromIndex(monthIndex(today.slice(0, 7)) + 1)}-${day}`;
export const eur = (c: Ctx, minor: number) => formatMinor(minor, c.il);
export const lbl = (c: Ctx, l: Labels) => l[c.locale];

/** Runs a domain action and shows a rejected action as a visible alert instead of failing silently. */
export function useRun() {
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const run = (fn: () => string | void, success?: string) => {
    try { const r = fn(); setError(null); setOk(typeof r === "string" ? r : (success ?? null)); }
    catch (e) { setOk(null); setError(e instanceof Error ? `${(e as { code?: string }).code ?? "ERROR"}: ${e.message}` : "ERROR"); }
  };
  return { error, ok, run, clear: () => { setError(null); setOk(null); } };
}
export function Feedback({ t, error, ok }: { t: Messages; error: string | null; ok: string | null }) {
  return (
    <>
      {error && <p role="alert" className="alert"><strong>{t.error}.</strong> {error}</p>}
      {ok && <p role="status" className="okmsg">{ok}</p>}
    </>
  );
}
export function Field({ label, children }: { label: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return <div className="field"><label htmlFor={id}>{label}</label>{children(id)}</div>;
}
export function Sub({ items, value, onChange, label }: { items: { id: string; label: string }[]; value: string; onChange: (v: string) => void; label: string }) {
  return (
    <div role="group" aria-label={label} className="subnav">
      {items.map((i) => <button key={i.id} type="button" aria-pressed={value === i.id} onClick={() => onChange(i.id)}>{i.label}</button>)}
    </div>
  );
}
export function MonthSelect({ c, value, onChange }: { c: Ctx; value: string; onChange: (v: string) => void }) {
  return <Field label={c.t.month}>{(id) => <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>{[...new Set([...monthsAround(c.book.currentDate), value])].sort().map((m) => <option key={m}>{m}</option>)}</select>}</Field>;
}
export function UnitSelect({ c, value, onChange, units }: { c: Ctx; value: string; onChange: (v: string) => void; units: string[] }) {
  return <Field label={c.t.unit}>{(id) => <select id={id} value={value} onChange={(e) => onChange(e.target.value)} disabled={units.length === 1}>{units.map((u) => <option key={u}>{u}</option>)}</select>}</Field>;
}
export const exemptText = (c: Ctx, e: { code: "manager" | "custom"; reason: string }) =>
  e.code === "manager" ? fmt(c.t.exemptManager, { id: e.reason.replace("manager term ", "") }) : e.reason;

/** Label for non-authoritative output (Simulated, Rule-based, Estimate). */
export function Tag({ c, label }: { c: Ctx; label: "Simulated" | "Rule-based" | "Estimate" | string }) {
  const text = label === "Simulated" ? c.t.simulated : label === "Rule-based" ? c.t.ruleBased : label.startsWith("Estimate") ? c.t.estimate : label;
  return <span className={`tag tag-${label === "Simulated" ? "sim" : "info"}`}>{text}</span>;
}
export function Empty({ c, text }: { c: Ctx; text?: string }) {
  return <p className="empty">{text ?? c.t.empty}</p>;
}
export function Pill({ text, tone = "neutral" }: { text: string; tone?: "neutral" | "ok" | "warn" | "bad" }) {
  return <span className={`pill pill-${tone}`}>{text}</span>;
}
export function Money({ c, minor }: { c: Ctx; minor: number }) {
  return <span className="num">{eur(c, minor)}</span>;
}
export function Table({ head, rows, caption }: { head: ReactNode[]; rows: ReactNode[][]; caption?: string }) {
  return (
    <div className="tablewrap">
      <table>
        {caption && <caption>{caption}</caption>}
        {/* An empty header (an actions column) is a td: an empty th is an accessibility error. */}
        <thead><tr>{head.map((h, i) => (h === "" ? <td key={i} /> : <th key={i} scope="col">{h}</th>))}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}>{r.map((x, j) => <td key={j}>{x}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}
export function TextField({ label, value, onChange, type = "text", ...rest }: { label: string; value: string; onChange: (v: string) => void; type?: string; inputMode?: "decimal" | "numeric" | "text"; placeholder?: string }) {
  return <Field label={label}>{(id) => <input id={id} type={type} value={value} onChange={(e) => onChange(e.target.value)} {...rest} />}</Field>;
}
export function Select({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: { value: string; label: string }[] }) {
  return <Field label={label}>{(id) => <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>{options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>}</Field>;
}
/** Draft text kept in this device's encrypted storage so it survives reloads and offline periods. */
export function useDraft(key: string): [string, (v: string) => void] {
  const k = `b360-draft-${key}`;
  const read = (key: string) => { try { return secureStorage().getItem(key) ?? ""; } catch { return ""; } };
  // State is tagged with its key, so a key change reads the stored draft for the new key during render.
  const [st, setSt] = useState(() => ({ k, v: read(k) }));
  const v = st.k === k ? st.v : read(k);
  const set = (x: string) => { setSt({ k, v: x }); try { if (x) secureStorage().setItem(k, x); else secureStorage().removeItem(k); } catch { /* storage blocked */ } };
  return [v, set];
}
export function useOnline(): boolean {
  const [on, setOn] = useState(typeof navigator === "undefined" ? true : navigator.onLine !== false);
  useEffect(() => {
    const up = () => setOn(true), down = () => setOn(false);
    window.addEventListener("online", up); window.addEventListener("offline", down);
    return () => { window.removeEventListener("online", up); window.removeEventListener("offline", down); };
  }, []);
  return on;
}
const PHONE = "(max-width: 767px)";
/** True on a phone-width window. Follows rotation and window resizing. */
export function useNarrow(): boolean {
  const q = () => (typeof window.matchMedia === "function" ? window.matchMedia(PHONE) : null);
  const [narrow, setNarrow] = useState(() => q()?.matches ?? false);
  useEffect(() => {
    const m = q();
    if (!m) return;
    const on = () => setNarrow(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return narrow;
}
/** Contains a failing screen so the rest of the app keeps working. */
export class ScreenBoundary extends Component<{ t: Messages; children: ReactNode; resetKey: string }, { failed: boolean; key: string }> {
  override state = { failed: false, key: this.props.resetKey };
  static getDerivedStateFromError() { return { failed: true }; }
  static getDerivedStateFromProps(p: { resetKey: string }, s: { failed: boolean; key: string }) { return p.resetKey !== s.key ? { failed: false, key: p.resetKey } : null; }
  override render() {
    if (this.state.failed) return <div role="alert" className="alert"><p>{this.props.t.screenError}</p><button type="button" onClick={() => this.setState({ failed: false })}>{this.props.t.retry}</button></div>;
    return this.props.children;
  }
}
