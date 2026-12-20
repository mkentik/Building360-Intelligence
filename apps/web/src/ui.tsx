import { useId, useState, type ReactNode } from "react";
import type { Action, Book, Labels } from "@b360/domain";
import type { Locale, Messages } from "./i18n";
import { fmt } from "./i18n";
import { formatMinor } from "./money";

export interface Ctx { book: Book; userId: string; can: (a: Action) => boolean; ownUnit: string | undefined; t: Messages; il: string; locale: Locale }
export const MONTHS = ["2027-01", "2027-02", "2027-03", "2027-04", "2027-05", "2027-06"] as const;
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
  return <Field label={c.t.month}>{(id) => <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>{MONTHS.map((m) => <option key={m}>{m}</option>)}</select>}</Field>;
}
export function UnitSelect({ c, value, onChange, units }: { c: Ctx; value: string; onChange: (v: string) => void; units: string[] }) {
  return <Field label={c.t.unit}>{(id) => <select id={id} value={value} onChange={(e) => onChange(e.target.value)} disabled={units.length === 1}>{units.map((u) => <option key={u}>{u}</option>)}</select>}</Field>;
}
export const exemptText = (c: Ctx, e: { code: "manager" | "custom"; reason: string }) =>
  e.code === "manager" ? fmt(c.t.exemptManager, { id: e.reason.replace("manager term ", "") }) : e.reason;
