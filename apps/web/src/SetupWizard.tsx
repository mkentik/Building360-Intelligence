import { useEffect, useRef, useState } from "react";
import { SETUP_TOTAL_MIL, checkSetupRows, emptyDraft, parseDraft, previewBulkUnits, upgradeToAdvanced, type SetupRow, type SetupStep, type WizardDraft } from "@b360/domain";
import { fmt, type Messages } from "./i18n";
import { Table, TextField, useDraft } from "./ui";

const STEPS: readonly SetupStep[] = ["mode", "units", "review"];
const int = (v: string) => (/^\d{1,6}$/.test(v.trim()) ? Number(v.trim()) : 0);

/**
 * Units of a new building in three steps. What the user types is a draft on this device: nothing is created before the last button.
 * `onCreate` runs once per press; the button stays off while it runs, and the draft is removed only after it succeeds.
 */
export function SetupWizard({ t, draftKey, onCreate, errorText }: { t: Messages; draftKey: string; onCreate: (rows: SetupRow[]) => Promise<void> | void; errorText: (e: unknown) => string }) {
  const [raw, setRaw] = useDraft(`setup-${draftKey}`);
  const d = parseDraft(raw) ?? emptyDraft();
  const save = (next: Partial<WizardDraft>) => setRaw(JSON.stringify({ ...d, ...next }));
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const head = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  useEffect(() => { if (moved.current) head.current?.focus(); }, [d.step]);
  const n = STEPS.indexOf(d.step);
  const go = (step: SetupStep, more: Partial<WizardDraft> = {}) => { moved.current = true; setErr(null); save({ ...more, step }); };

  let bulk: SetupRow[] = [];
  let bulkError: string | null = null;
  try { bulk = previewBulkUnits({ prefix: d.prefix, count: d.count, start: d.start }); } catch (e) { bulkError = e instanceof Error ? e.message : "ERROR"; }
  const quick = d.mode === "quick";
  const rows = quick ? bulk : d.rows;
  const check = checkSetupRows(rows);
  const setRow = (i: number, p: Partial<SetupRow>) => save({ rows: d.rows.map((r, j) => (j === i ? { ...r, ...p } : r)) });
  const blank: SetupRow = { code: "", ownerLabel: "", mil: 0 };
  const problems = quick && bulkError ? [bulkError] : check.problems;

  const create = async () => {
    if (running.current || !check.ok || problems.length > 0) return;
    running.current = true; setBusy(true); setErr(null);
    try { await onCreate(rows.map((r) => ({ code: r.code.trim(), ownerLabel: r.ownerLabel.trim() || r.code.trim(), mil: r.mil }))); setRaw(""); }
    catch (e) { setErr(errorText(e)); }
    finally { running.current = false; setBusy(false); }
  };
  const fillForm = (
    <>
      <TextField label={t.t5WzPrefix} value={d.prefix} onChange={(v) => save({ prefix: v.slice(0, 6) })} />
      <TextField label={t.t5WzCount} value={d.count ? String(d.count) : ""} onChange={(v) => save({ count: int(v) })} inputMode="numeric" />
      <TextField label={t.t5WzStart} value={String(d.start)} onChange={(v) => save({ start: int(v) })} inputMode="numeric" />
    </>
  );
  return (
    <div className="wizard form">
      <h2 ref={head} tabIndex={-1}>{t.t5WzTitle}: {fmt(t.t5WzStep, { n: String(n + 1), m: String(STEPS.length) })}</h2>
      <progress aria-label={t.t5WzProgress} max={STEPS.length} value={n + 1} />
      <p className="note">{t.t5WzDraft}</p>
      {d.step === "mode" && (
        <fieldset>
          <legend>{t.t5WzTitle}</legend>
          {([["quick", t.t5WzModeQ, t.t5WzModeQText], ["advanced", t.t5WzModeA, t.t5WzModeAText]] as const).map(([id, label, text]) => (
            <label key={id} className="choice"><input type="radio" name={`mode-${draftKey}`} checked={d.mode === id} onChange={() => save({ mode: id })} /> <span><strong>{label}</strong><br />{text}</span></label>
          ))}
        </fieldset>
      )}
      {d.step === "units" && quick && (
        <>
          {fillForm}
          <h3>{t.t5WzPreview}</h3>
          {bulk.length > 0 && <p aria-live="polite">{bulk[0]?.code} … {bulk[bulk.length - 1]?.code} · {fmt(t.t5WzUnitsCount, { n: String(bulk.length) })}</p>}
          <button type="button" disabled={bulkError !== null} onClick={() => save({ ...upgradeToAdvanced(d), rows: bulk })}>{t.t5WzUpgrade}</button>
        </>
      )}
      {d.step === "units" && !quick && (
        <>
          <details>
            <summary>{t.t5FillTitle}</summary>
            {fillForm}
            <button type="button" disabled={bulkError !== null} onClick={() => save({ rows: bulk })}>{t.t5Fill}</button>
          </details>
          {d.rows.map((r, i) => (
            <fieldset key={i} className="unitrow">
              <legend>{t.unit} {i + 1}</legend>
              <TextField label={t.prodUnitCode} value={r.code} onChange={(v) => setRow(i, { code: v.slice(0, 20) })} />
              <TextField label={t.prodUnitOwner} value={r.ownerLabel} onChange={(v) => setRow(i, { ownerLabel: v.slice(0, 120) })} />
              <TextField label={t.prodUnitMil} value={r.mil ? String(r.mil) : ""} onChange={(v) => setRow(i, { mil: int(v) })} inputMode="numeric" />
              <button type="button" onClick={() => save({ rows: d.rows.filter((_, j) => j !== i) })}>{t.remove}: {r.code || i + 1}</button>
            </fieldset>
          ))}
          <button type="button" disabled={d.rows.length >= 200} onClick={() => save({ rows: [...d.rows, blank] })}>{t.prodAddUnit}</button>
        </>
      )}
      {d.step === "review" && (
        <>
          <p>{fmt(t.t5WzUnitsCount, { n: String(rows.length) })}</p>
          <Table caption={t.t5WzUnits} head={[t.prodUnitCode, t.prodUnitOwner, t.t5WzShares]} rows={rows.map((r) => [r.code, r.ownerLabel || r.code, r.mil])} />
        </>
      )}
      {d.step !== "mode" && (
        <>
          <p>{fmt(t.t5WzMilTotal, { n: String(check.milTotal) })}</p>
          {check.ok && check.milTotal !== SETUP_TOTAL_MIL && <p className="note">{t.t5WzMilWarn}</p>}
          {problems.length > 0 && <p role="alert" className="alert">{fmt(t.t5WzProblem, { p: problems.slice(0, 5).join(", ") })}</p>}
        </>
      )}
      {err && <p role="alert" className="alert">{err}</p>}
      <div className="actions">
        {n > 0 && <button type="button" disabled={busy} onClick={() => go(STEPS[n - 1] as SetupStep)}>{t.t5WzBack}</button>}
        {d.step === "mode" && <button type="button" onClick={() => go("units", !quick && d.rows.length === 0 ? { rows: [blank] } : {})}>{t.t5WzNext}</button>}
        {d.step === "units" && <button type="button" disabled={problems.length > 0} onClick={() => go("review")}>{t.t5WzReview}</button>}
        {d.step === "review" && <button type="button" disabled={busy || problems.length > 0} onClick={() => void create()}>{t.t5WzCreate}</button>}
        {raw !== "" && <button type="button" disabled={busy} onClick={() => { setErr(null); setRaw(""); }}>{t.t5WzReset}</button>}
      </div>
    </div>
  );
}
