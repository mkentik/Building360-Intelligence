import { useId, useState, type FormEvent } from "react";
import type { Messages } from "./i18n";
import type { AppStore } from "./appStore";

/** First-run screen for a production building that has no ledger yet. Only a role that may write sees it (the server checks again). */
export function SetupScreen({ store, t, name }: { store: AppStore; t: Messages; name: string }) {
  const id = useId();
  const [rows, setRows] = useState([{ code: "", owner: "", mil: "" }]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (i: number, k: "code" | "owner" | "mil", v: string) => setRows((r) => r.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(null); setBusy(true);
    try {
      const units = rows.filter((r) => r.code.trim()).map((r) => ({ code: r.code.trim(), ownerLabel: r.owner.trim() || r.code.trim(), mil: Number(r.mil) }));
      if (units.length === 0 || units.some((u) => !Number.isInteger(u.mil) || u.mil <= 0)) { setErr("BAD_INPUT"); return; }
      await store.initBuilding(units);
    } catch (x) { setErr(x && typeof x === "object" && "code" in x ? String((x as { code: unknown }).code) : "UNAVAILABLE"); } finally { setBusy(false); }
  };
  const msg = (c: string) => (t[`err${c}` as "errUNAVAILABLE"] as string | undefined) ?? t.errFORBIDDEN;
  return (
    <main id="main" className="main" tabIndex={-1}>
      <h1>{t.prodSetupTitle}: {name}</h1>
      <p>{t.prodSetupText}</p>
      <form className="form" onSubmit={(e) => void submit(e)} noValidate>
        {rows.map((r, i) => (
          <fieldset key={i}>
            <legend>{i + 1}</legend>
            <div className="field"><label htmlFor={`${id}-c${i}`}>{t.prodUnitCode}</label><input id={`${id}-c${i}`} value={r.code} onChange={(e) => set(i, "code", e.target.value)} /></div>
            <div className="field"><label htmlFor={`${id}-o${i}`}>{t.prodUnitOwner}</label><input id={`${id}-o${i}`} value={r.owner} onChange={(e) => set(i, "owner", e.target.value)} /></div>
            <div className="field"><label htmlFor={`${id}-m${i}`}>{t.prodUnitMil}</label><input id={`${id}-m${i}`} inputMode="numeric" value={r.mil} onChange={(e) => set(i, "mil", e.target.value)} /></div>
          </fieldset>
        ))}
        <button type="button" onClick={() => setRows((r) => [...r, { code: "", owner: "", mil: "" }])}>{t.prodAddUnit}</button>{" "}
        <button type="submit" disabled={busy}>{t.prodSetupSave}</button>
      </form>
      <div aria-live="assertive">{err && <p role="alert" className="error">{msg(err)}</p>}</div>
    </main>
  );
}
