import { useState } from "react";
import { SKIPPABLE, installmentPlan, normalizeIban, type RuleInput, type SetupStage, type StageStatus } from "@b360/domain";
import { parseEuroToMinor } from "./eur";
import { fmt } from "./i18n";
import { equalRule, mixedRule, sharesRule } from "./seed";
import { SetupWizard } from "./SetupWizard";
import { Feedback, Pill, Select, Table, TextField, eur, lbl, useRun, type Ctx } from "./ui";

type Run = ReturnType<typeof useRun>["run"];
interface P { c: Ctx; run: Run }
const nextMonth = (iso: string) => { const y = Number(iso.slice(0, 4)), m = Number(iso.slice(5, 7)); return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`; };
const money = (c: Ctx, v: string) => { const m = parseEuroToMinor(v); if (m === null) throw Object.assign(new Error(c.t.t5BadAmount), { code: "INVALID_AMOUNT" }); return m; };

/** Setup after the units exist. Every status comes from the saved records, so it continues on another device. */
export function SetupGuide({ c }: { c: Ctx }) {
  const { t } = c;
  const o = c.mods.onboarding;
  const { run, error, ok, clear } = useRun();
  const stages = o.stages(c.userId);
  const [open, setOpen] = useState<SetupStage>(stages.find((s) => s.state === "open")?.id ?? "units");
  const active = o.activation();
  const finished = stages.filter((s) => s.state !== "open").length;
  const name = (id: SetupStage) => t[`t5Sg_${id}`];
  const stateText = (s: StageStatus) => (s.state === "done" ? t.t5SgDone : s.state === "skipped" ? t.t5SgSkipped : t.t5SgOpen);
  const cur = stages.find((s) => s.id === open) as StageStatus;
  const still = stages.filter((s) => s.state === "open").map((s) => name(s.id));
  const empty = c.store.needsSetup(); // production: another building of this company that has no ledger yet
  const setupError = (e: unknown) => (t[`err${String((e as { code?: string } | null)?.code)}` as "errUNAVAILABLE"] as string | undefined) ?? t.errFORBIDDEN;
  return (
    <section aria-labelledby="h-sg">
      <h1 id="h-sg">{t.t5SgTitle}: {c.book.info().name}</h1>
      {empty && <details><summary>{t.t5WzTitle}: {empty.name}</summary><SetupWizard t={t} draftKey={empty.key ?? empty.name} onCreate={(rows) => c.store.initBuilding(rows)} errorText={setupError} /></details>}
      <p>{t.t5SgIntro}</p>
      <p><progress aria-label={t.t5WzProgress} max={stages.length} value={finished} /> {fmt(t.t5SgProgress, { n: String(finished), m: String(stages.length) })}</p>
      <ol className="stages">
        {stages.map((s) => (
          <li key={s.id}>
            <button type="button" aria-expanded={open === s.id} onClick={() => { clear(); setOpen(s.id); }}>{name(s.id)}</button>{" "}
            <Pill text={stateText(s)} tone={s.state === "done" ? "ok" : s.state === "open" ? "warn" : "neutral"} />
            {s.id === "owners" && <span className="note"> {fmt(t.t5SgCount, { n: String(s.count), m: String(s.total) })}</span>}
          </li>
        ))}
      </ol>
      <Feedback t={t} error={error} ok={ok} />
      <h2>{name(open)}</h2>
      {open === "units" && <Units c={c} />}
      {open === "owners" && <Owners c={c} run={run} />}
      {open === "opening" && <Opening c={c} run={run} done={cur.state === "done"} />}
      {open === "services" && <ServicesStage c={c} run={run} />}
      {open === "manager" && <ManagerStage c={c} run={run} />}
      {open === "account" && <Account c={c} run={run} />}
      {open === "reserve" && <Reserve c={c} run={run} />}
      {cur.reason && <p className="note">{fmt(t.t5SgSkippedWhy, { reason: cur.reason })}</p>}
      {cur.state === "open" && SKIPPABLE.includes(open) && <Skip key={open} c={c} run={run} stage={open} />}
      <h2>{t.t5SgFinish}</h2>
      {active ? <p className="okmsg">{fmt(t.t5SgActive, { date: active.at.slice(0, 10) })}</p> : (
        <>
          <p>{t.t5SgFinishText} {t.t5SgInvites}</p>
          {still.length > 0 && <p className="note">{fmt(t.t5SgStillOpen, { list: still.join(", ") })}</p>}
          <button type="button" disabled={still.length > 0} onClick={() => run(() => o.activate(c.userId), fmt(t.t5SgActive, { date: c.book.currentDate }))}>{t.t5SgFinish}</button>
        </>
      )}
    </section>
  );
}

function Skip({ c, run, stage }: P & { stage: SetupStage }) {
  const [why, setWhy] = useState("");
  return (
    <form className="form" onSubmit={(e) => { e.preventDefault(); run(() => c.mods.onboarding.skip(c.userId, stage, why), c.t.t5SgSkipped); }}>
      <TextField label={c.t.t5SgSkipReason} value={why} onChange={setWhy} />
      <button type="submit">{c.t.t5SgSkip}</button>
    </form>
  );
}
const milTotal = (c: Ctx) => c.book.viewConfig(c.userId).units.reduce((a, u) => a + (u.weights["mil"] ?? 0), 0);

function Units({ c }: { c: Ctx }) {
  const codes = c.book.unitCodes();
  return <><p>{fmt(c.t.t5SgUnitsText, { n: String(codes.length), mil: String(milTotal(c)) })}</p><p>{codes.join(", ")}</p></>;
}

function Owners({ c, run }: P) {
  const { t } = c;
  const today = c.book.currentDate;
  const missing = c.book.unitCodes().filter((u) => !c.mods.occupancy.hasOwners(u, today));
  const [names, setNames] = useState<Record<string, string>>({});
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`);
  const [ev, setEv] = useState("");
  if (missing.length === 0) return <p className="okmsg">{t.t5SgDone}</p>;
  return (
    <form className="form" onSubmit={(e) => {
      e.preventDefault();
      run(() => {
        const n = c.mods.onboarding.addOwners(c.userId, missing.filter((u) => names[u]?.trim()).map((unit) => ({ unit, holder: names[unit] as string })), from, ev);
        setNames({});
        return fmt(t.t5SgOwnersDone, { n: String(n) });
      });
    }}>
      <p>{t.t5SgOwnersText}</p>
      <div className="grid2">{missing.map((u) => <TextField key={u} label={fmt(t.t5SgOwnerOf, { unit: u })} value={names[u] ?? ""} onChange={(v) => setNames({ ...names, [u]: v })} />)}</div>
      <TextField label={t.t5SgFrom} value={from} onChange={setFrom} />
      <TextField label={t.t5SgEvidence} value={ev} onChange={setEv} />
      <button type="submit">{t.t5SgSaveOwners}</button>
    </form>
  );
}

function Opening({ c, run, done }: P & { done: boolean }) {
  const { t } = c;
  const [v, setV] = useState<Record<string, string>>({});
  const [asOf, setAsOf] = useState(c.book.currentDate);
  if (done) return <p className="okmsg">{t.t5SgDone}</p>;
  return (
    <form className="form" onSubmit={(e) => {
      e.preventDefault();
      run(() => {
        const rows = Object.entries(v).filter(([, x]) => x.trim() !== "" && !/^0+([.,]0{1,2})?$/.test(x.trim())).map(([unit, x]) => ({ unit, amountMinor: money(c, x) }));
        if (rows.length === 0) throw Object.assign(new Error(t.t5SgNoAmounts), { code: "NO_AMOUNTS" });
        // One fixed key: a second session or a double tap cannot add the balances twice.
        c.book.importOpeningBalances(c.userId, rows, asOf, "setup-opening");
        return fmt(t.t5SgOpeningDone, { amount: eur(c, rows.reduce((a, r) => a + r.amountMinor, 0)) });
      });
    }}>
      <p>{t.t5SgOpeningText}</p>
      <div className="grid2">{c.book.unitCodes().map((u) => <TextField key={u} label={fmt(t.t5SgOwes, { unit: u })} value={v[u] ?? ""} onChange={(x) => setV({ ...v, [u]: x })} inputMode="decimal" />)}</div>
      <TextField label={t.t5SgAsOf} value={asOf} onChange={setAsOf} />
      <button type="submit">{t.t5SgSaveOpening}</button>
    </form>
  );
}

const PRESETS = [
  { id: "cleaning", el: "Καθαριότητα", en: "Cleaning", category: "operations" },
  { id: "common-power", el: "Ρεύμα κοινοχρήστων", en: "Common electricity", category: "operations" },
  { id: "elevator", el: "Ανελκυστήρας", en: "Elevator", category: "operations" },
  { id: "garden", el: "Κήπος", en: "Garden", category: "operations" },
  { id: "insurance", el: "Ασφάλεια κτιρίου", en: "Building insurance", category: "operations" },
  { id: "repairs", el: "Επισκευές", en: "Repairs", category: "repair" },
  { id: "manager-fee", el: "Αμοιβή διαχειριστή", en: "Manager fee", category: "management" },
] as const;

function ServicesStage({ c, run }: P) {
  const { t } = c;
  const have = c.book.viewConfig(c.userId).services;
  const left = PRESETS.filter((p) => !have.some((s) => s.id === p.id));
  const [pick, setPick] = useState("");
  const [how, setHow] = useState("equal");
  const [noMgr, setNoMgr] = useState(false);
  const sel = left.find((p) => p.id === pick) ?? left[0];
  const mgr = noMgr || sel?.id === "manager-fee";
  const [amt, setAmt] = useState<Record<string, string>>({});
  const [res, setRes] = useState<ReturnType<Ctx["mods"]["onboarding"]["dryRun"]> | null>(null);
  const month = nextMonth(c.book.currentDate);
  const total = milTotal(c);
  const may = c.can("service:manage") && c.can("rule:approve");
  return (
    <>
      <p>{t.t5SgServicesText}</p>
      {have.length > 0 && <ul>{have.map((s) => <li key={s.id}>{lbl(c, s.labels)}</li>)}</ul>}
      {may && sel && (
        <form className="form" onSubmit={(e) => {
          e.preventDefault();
          run(() => {
            const over: Partial<RuleInput> = { effectiveFrom: `${c.book.currentDate.slice(0, 7)}-01`, evidence: "Building setup", ...(mgr ? { excludeManagerUnits: true } : {}) };
            const rule = how === "mil" ? sharesRule(total, over) : how === "mix" ? mixedRule(total, over) : equalRule(over);
            c.book.defineService(c.userId, { id: sel.id, labels: { el: sel.el, en: sel.en }, category: sel.category, payer: "owner", payableTo: sel.id === "manager-fee" ? "manager" : "supplier", rule });
            setRes(null); setPick("");
          }, t.addedOk);
        }}>
          <Select label={t.t5SgPreset} value={sel.id} onChange={setPick} options={left.map((p) => ({ value: p.id, label: p[c.locale] }))} />
          <Select label={t.t5SgHow} value={how} onChange={setHow} options={[{ value: "equal", label: t.t5SgEqual }, { value: "mil", label: t.t5SgMil }, { value: "mix", label: t.t5SgMix }]} />
          <label className="check"><input type="checkbox" checked={mgr} disabled={sel.id === "manager-fee"} onChange={(e) => setNoMgr(e.target.checked)} /> {t.t5SgNoManager}</label>
          <button type="submit">{t.t5SgAddService}</button>
        </form>
      )}
      {have.length > 0 && c.can("period:preview") && c.can("expense:draft") && (
        <form className="form" onSubmit={(e) => {
          e.preventDefault(); setRes(null);
          run(() => { setRes(c.mods.onboarding.dryRun(c.userId, month, Object.entries(amt).filter(([, v]) => v.trim()).map(([serviceId, v]) => ({ serviceId, amountMinor: money(c, v) })))); });
        }}>
          <h3>{t.t5SgDry} ({month})</h3>
          <p className="note">{t.t5SgDryText}</p>
          {have.map((s) => <TextField key={s.id} label={`${lbl(c, s.labels)} (EUR)`} value={amt[s.id] ?? ""} onChange={(v) => setAmt({ ...amt, [s.id]: v })} inputMode="decimal" />)}
          <button type="submit">{t.t5SgDryRun}</button>
          {res && (
            <>
              <Table head={[t.unit, t.amount]} rows={c.book.unitCodes().map((u) => [u, eur(c, res.byUnit[u] ?? 0)])} />
              {res.exemptions.map((x, i) => <p key={i} className="note">{fmt(t.t5SgExempt, { unit: x.unit, reason: x.reason })}</p>)}
              <p role="status" className={res.conserved ? "okmsg" : "alert"}>{res.conserved ? fmt(t.t5SgDryOk, { total: eur(c, res.totalMinor) }) : t.t5SgDryBad}</p>
            </>
          )}
        </form>
      )}
    </>
  );
}

function ManagerStage({ c, run }: P) {
  const { t } = c;
  const terms = c.book.viewConfig(c.userId).managerTerms;
  const last = terms[terms.length - 1];
  const start = `${c.book.currentDate.slice(0, 7)}-01`;
  const [f, setF] = useState({ holder: "", unit: "", from: last ? last.endsExclusive : start, to: `${Number((last ? last.endsExclusive : start).slice(0, 4)) + 1}${(last ? last.endsExclusive : start).slice(4)}` });
  return (
    <>
      {terms.length > 0 && <Table head={[t.t5SgHolder, t.t5SgFrom, t.t5SgTo, t.t5SgMgrUnit]} rows={terms.map((x) => [x.holder, x.startsInclusive, x.endsExclusive, x.excludedUnits.join(", ") || t.t5SgNoUnit])} />}
      <form className="form" onSubmit={(e) => {
        e.preventDefault();
        run(() => {
          if (!f.holder.trim()) throw Object.assign(new Error(t.t5SgHolder), { code: "REQUIRED" });
          c.book.setManagerTerms(c.userId, [...terms.map((x) => ({ holder: x.holder, excludedUnits: x.excludedUnits, startsInclusive: x.startsInclusive, endsExclusive: x.endsExclusive })), { holder: f.holder.trim(), excludedUnits: f.unit ? [f.unit] : [], startsInclusive: f.from, endsExclusive: f.to }]);
          setF({ holder: "", unit: "", from: f.to, to: `${Number(f.to.slice(0, 4)) + 1}${f.to.slice(4)}` });
        }, t.addedOk);
      }}>
        <TextField label={t.t5SgHolder} value={f.holder} onChange={(v) => setF({ ...f, holder: v })} />
        <Select label={t.t5SgMgrUnit} value={f.unit} onChange={(v) => setF({ ...f, unit: v })} options={[{ value: "", label: t.t5SgNoUnit }, ...c.book.unitCodes().map((u) => ({ value: u, label: u }))]} />
        <TextField label={t.t5SgFrom} value={f.from} onChange={(v) => setF({ ...f, from: v })} />
        <TextField label={t.t5SgTo} value={f.to} onChange={(v) => setF({ ...f, to: v })} />
        <button type="submit">{t.t5SgSaveManager}</button>
      </form>
    </>
  );
}

const spaced = (iban: string) => iban.replace(/(.{4})(?=.)/g, "$1 ");
function Account({ c, run }: P) {
  const { t } = c;
  const o = c.mods.onboarding;
  const [f, setF] = useState({ iban: "", holder: "" });
  if (!c.can("ledger:read")) return <p>{t.noAccess}</p>;
  const a = o.accounts(c.userId);
  return (
    <>
      <p>{t.t5SgAccText}</p>
      {a.current && <p>{fmt(t.t5SgAccNow, { iban: spaced(a.current.iban), holder: a.current.holder })}</p>}
      {a.pending && (
        <div className="card">
          <p>{fmt(t.t5SgAccWait, { iban: spaced(a.pending.iban), holder: a.pending.holder })}</p>
          {c.can("expense:approve") && (
            <span className="actions">
              {a.pending.requestedBy !== c.userId && <button type="button" onClick={() => run(() => o.decideAccount(c.userId, true), t.t5Approved)}>{t.t5Approve}</button>}
              <button type="button" onClick={() => run(() => o.decideAccount(c.userId, false), t.t5SgReject)}>{t.t5SgReject}</button>
            </span>
          )}
        </div>
      )}
      <form className="form" onSubmit={(e) => {
        e.preventDefault();
        run(() => { const r = o.setAccount(c.userId, normalizeIban(f.iban), f.holder); setF({ iban: "", holder: "" }); return r === "pending" ? t.t5SgAccPending : t.t5SgAccDone; });
      }}>
        <TextField label="IBAN" value={f.iban} onChange={(v) => setF({ ...f, iban: v })} />
        <TextField label={t.t5SgHolderName} value={f.holder} onChange={(v) => setF({ ...f, holder: v })} />
        <button type="submit">{t.t5SgSaveAcc}</button>
      </form>
    </>
  );
}

const monthsIn = (a: string, b: string) => (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + Number(b.slice(5, 7)) - Number(a.slice(5, 7)) + 1;
function Reserve({ c, run }: P) {
  const { t } = c;
  const start = nextMonth(c.book.currentDate);
  const [f, setF] = useState({ name: "", target: "", start, end: `${Number(start.slice(0, 4)) + 1}${start.slice(4)}`, ev: "" });
  if (!c.can("fund:manage")) return <p>{t.noAccess}</p>;
  const target = parseEuroToMinor(f.target);
  const ok = target !== null && /^\d{4}-(0[1-9]|1[0-2])$/.test(f.start) && /^\d{4}-(0[1-9]|1[0-2])$/.test(f.end) && monthsIn(f.start, f.end) >= 1 && monthsIn(f.start, f.end) <= 240;
  const plan = ok ? installmentPlan(target, monthsIn(f.start, f.end)) : null;
  const units = c.book.unitCodes().length;
  return (
    <form className="form" onSubmit={(e) => {
      e.preventDefault();
      run(() => {
        c.mods.funds.create(c.userId, { labels: { el: f.name, en: f.name }, purpose: "project", targetMinor: money(c, f.target), startMonth: f.start, deadline: f.end, contingencyBp: 0, inflationBpPerYear: 0, weighting: { kind: "equal" }, exemptions: [], autoStopAtTarget: true, evidence: f.ev });
        setF({ ...f, name: "", target: "", ev: "" });
      }, t.addedOk);
    }}>
      <p>{t.t5SgResText}</p>
      <TextField label={t.t5SgResName} value={f.name} onChange={(v) => setF({ ...f, name: v })} />
      <TextField label={t.t5SgResTarget} value={f.target} onChange={(v) => setF({ ...f, target: v })} inputMode="decimal" />
      <TextField label={t.t5SgResStart} value={f.start} onChange={(v) => setF({ ...f, start: v })} />
      <TextField label={t.t5SgResEnd} value={f.end} onChange={(v) => setF({ ...f, end: v })} />
      <TextField label={t.t5SgEvidence} value={f.ev} onChange={(v) => setF({ ...f, ev: v })} />
      {plan && plan[0] !== undefined && plan[0] >= units && <p aria-live="polite">{fmt(t.t5SgResPlan, { n: String(plan.length), first: eur(c, plan[0]), last: eur(c, plan[plan.length - 1] as number), unit: eur(c, installmentPlan(plan[0], units)[0] as number) })}</p>}
      <button type="submit">{t.t5SgResSave}</button>
    </form>
  );
}
