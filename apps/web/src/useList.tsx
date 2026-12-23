import { useCallback, useEffect, useRef, useState } from "react";
import { fmt, type Messages } from "./i18n";

export const day = (iso: string, locale: string) => new Date(iso).toLocaleDateString(locale, { dateStyle: "short" });
export const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const why = (t: Messages, e: unknown) => {
  const x = e as { code?: string; message?: string }, code = x.code ?? "ERROR";
  return (t as unknown as Record<string, string>)[`rsE_${code}`] ?? fmt(t.rsE_OTHER, { code: x.message && x.message !== code ? `${code}: ${x.message}` : code });
};

/** Loads a list, runs one action at a time and shows a refusal as text. `stamp` changes when a new notification arrived. */
export function useList<T>(t: Messages, load: () => Promise<T[]>, stamp: number) {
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
