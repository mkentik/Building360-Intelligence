import { useEffect, useId, useRef, useState } from "react";
import { assertIsoDate } from "@b360/domain";
import { parseEuroToMinor } from "./eur";
import { Feedback, useRun, type Ctx } from "./ui";

export interface QField {
  k: string; label: string; init?: string;
  /** Without a kind the field is plain text. "area" keeps its lines. */
  kind?: "int" | "eur" | "date" | "month" | "check" | "area";
  options?: { value: string; label: string }[] | ((v: Record<string, string>) => { value: string; label: string }[]);
}
/** The checked values of a form. An empty optional field is `undefined`; the domain decides what is required. */
export interface QValues { s: (k: string) => string; opt: (k: string) => string | undefined; n: (k: string) => number; optN: (k: string) => number | undefined; on: (k: string) => boolean; rows: (k: string, parts: number) => string[][]; key: string }

/**
 * One small form for one record. Closed it is a button, so a screen stays short and labels are not repeated.
 * The key stays the same until the record is saved: a second press cannot record a payment twice.
 */
export function QuickForm({ c, title, fields, note, onSave }: { c: Ctx; title: string; fields: QField[]; note?: string; onSave: (v: QValues) => void }) {
  const { t } = c;
  const { run, error, ok, clear } = useRun();
  const blank = () => Object.fromEntries(fields.map((f) => [f.k, f.init ?? ""]));
  const [open, setOpen] = useState(false);
  const [vals, setVals] = useState<Record<string, string>>(blank);
  const [key, setKey] = useState(() => `ui-${crypto.randomUUID()}`);
  const box = useRef<HTMLDivElement>(null), used = useRef(false), base = useId();
  useEffect(() => { // the keyboard stays where the person works
    if (!used.current) return;
    box.current?.querySelector<HTMLElement>(open ? "input,select,textarea" : "button")?.focus();
  }, [open]);
  const toggle = (to: boolean) => { used.current = true; setOpen(to); };
  const opts = (f: QField) => (typeof f.options === "function" ? f.options(vals) : f.options);
  const raw = (f: QField): string => { const o = opts(f), v = vals[f.k] ?? ""; return o && !o.some((x) => x.value === v) ? (o[0]?.value ?? "") : v; };
  const submit = () => run(() => {
    const got: Record<string, string> = {};
    for (const f of fields) {
      const v = raw(f).trim(), bad = (m: string) => { throw Object.assign(new Error(`${f.label}: ${m}`), { code: "INPUT" }); };
      if (v && f.kind === "int" && !/^\d{1,9}$/.test(v)) bad(t.o8BadNumber);
      if (v && f.kind === "month" && !/^\d{4}-(0[1-9]|1[0-2])$/.test(v)) bad(t.o9BadMonth);
      if (v && f.kind === "date") try { assertIsoDate(v); } catch { bad(t.o9BadDate); }
      if (v && f.kind === "eur") { const m = parseEuroToMinor(v); if (m === null) bad(t.t5BadAmount); got[f.k] = String(m); } else got[f.k] = v;
    }
    const s = (k: string) => got[k] ?? "", optN = (k: string) => (s(k) ? Number(s(k)) : undefined);
    onSave({
      s, optN, key, opt: (k) => s(k) || undefined, on: (k) => s(k) === "1",
      n: (k) => { const x = optN(k); if (x === undefined) throw Object.assign(new Error(`${fields.find((f) => f.k === k)?.label ?? k}: ${t.o8BadNumber}`), { code: "INPUT" }); return x; },
      rows: (k, parts) => s(k).split("\n").filter((l) => l.trim()).map((l) => { const p = l.split(";").map((x) => x.trim()); if (p.length !== parts || p.some((x) => !x)) throw Object.assign(new Error(t.o9Lines), { code: "INPUT" }); return p; }),
    });
    setVals(blank()); setKey(`ui-${crypto.randomUUID()}`); toggle(false);
  }, t.o9Saved);
  if (!open) return <div ref={box} className="quick"><button type="button" onClick={() => { clear(); toggle(true); }}>{title}</button>{ok && <p role="status" className="okmsg">{ok}</p>}</div>;
  return (
    <div ref={box} className="quick">
      <form className="form" aria-label={title} onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <h3>{title}</h3>
        {note && <p className="note">{note}</p>}
        <Feedback t={t} error={error} ok={null} />
        {fields.map((f) => {
          const id = `${base}-${f.k}`, set = (v: string) => setVals((x) => ({ ...x, [f.k]: v })), o = opts(f);
          if (f.kind === "check") return <label key={f.k} className="check"><input type="checkbox" checked={vals[f.k] === "1"} onChange={(e) => set(e.target.checked ? "1" : "")} /> {f.label}</label>;
          return (
            <div key={f.k} className="field"><label htmlFor={id}>{f.label}</label>
              {o ? <select id={id} value={raw(f)} onChange={(e) => set(e.target.value)}>{o.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}</select>
                : f.kind === "area" ? <textarea id={id} rows={4} value={vals[f.k]} onChange={(e) => set(e.target.value)} />
                : <input id={id} value={vals[f.k]} onChange={(e) => set(e.target.value)} {...(f.kind === "int" ? { inputMode: "numeric" as const } : f.kind === "eur" ? { inputMode: "decimal" as const } : f.kind === "date" ? { placeholder: "2027-03-31" } : f.kind === "month" ? { placeholder: "2027-03" } : {})} />}
            </div>
          );
        })}
        <div className="actions"><button type="submit">{t.o9Save}</button><button type="button" onClick={() => toggle(false)}>{t.o9Close}: {title}</button></div>
      </form>
    </div>
  );
}
