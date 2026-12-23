import { useState } from "react";
import { minorToInput, parseEuroToMinor } from "./eur";
import { fmt } from "./i18n";
import { Empty, Feedback, Pill, Select, Sub, Table, TextField, dayNextMonth, eur, monthsAround, useRun, type Ctx } from "./ui";
import { RemindersSent } from "./BookingsPanel";
import { BudgetForm, OptOutForm } from "./RecordForms";

export function ReportsScreen({ c }: { c: Ctx }) {
  const [tab, setTab] = useState(c.can("report:read") ? "budget" : "provider");
  const items = [
    ...(c.can("report:read") ? [{ id: "budget", label: c.t.subBudget }, { id: "alerts", label: c.t.rpAlerts }, { id: "compare", label: c.t.rpCompare }, { id: "fin", label: c.t.subFinStatements }] : []),
    ...(c.can("statement:read:any") ? [{ id: "aging", label: c.t.subAging }] : []),
    ...(annualUnits(c).length > 0 ? [{ id: "annual", label: c.t.rpAnnual }] : []),
    ...(c.can("bank:reconcile") ? [{ id: "bank", label: c.t.subBank }] : []),
    ...(c.can("arrangement:manage") ? [{ id: "arr", label: c.t.subArrangements }] : []),
    ...(c.can("statement:read:any") || c.can("statement:read:own") ? [{ id: "provider", label: c.t.subProvider }] : []),
    ...(c.can("period:close") ? [{ id: "close", label: c.t.subClose }] : []),
  ];
  const cur = items.some((i) => i.id === tab) ? tab : items[0]?.id;
  return (
    <section aria-labelledby="h-rep">
      <h1 id="h-rep">{c.t.reportsTitle}</h1>
      <Sub items={items} value={cur ?? ""} onChange={setTab} label={c.t.reportsTitle} />
      {cur === "budget" && <Budget c={c} />}
      {cur === "alerts" && <Alerts c={c} />}
      {cur === "compare" && <Compare c={c} />}
      {cur === "annual" && <Annual c={c} />}
      {cur === "fin" && <Fin c={c} />}
      {cur === "aging" && <Aging c={c} />}
      {cur === "bank" && <Bank c={c} />}
      {cur === "arr" && <Arrangements c={c} />}
      {cur === "provider" && <Provider c={c} />}
      {cur === "close" && <Close c={c} />}
    </section>
  );
}

const annualUnits = (c: Ctx): string[] => (c.can("statement:read:any") ? c.book.unitBalances(c.userId).map((u) => u.unit) : c.can("statement:read:own") ? c.ownUnits : []);
/** 1234 basis points as "12.3%", cut and not rounded up, so 99.99% never reads as 100%. */
const pct = (c: Ctx, bp: number) => { const n = Math.abs(bp), rest = n % 100; return `${bp < 0 ? "-" : ""}${(n - rest) / 100}${c.locale === "el" ? "," : "."}${(rest - (rest % 10)) / 10}%`; };
const serviceName = (c: Ctx, id: string) => { const s = c.mods.reports.serviceNames(c.userId)[id]; return s ? s[c.locale] : id; };

function Annual({ c }: { c: Ctx }) {
  const units = annualUnits(c), now = Number(c.book.currentDate.slice(0, 4));
  const [unit, setUnit] = useState(units[0] ?? "");
  const [year, setYear] = useState(String(now));
  const s = c.mods.reports.annualStatement(c.userId, unit, Number(year));
  return (
    <section aria-labelledby="h-annual" className="printable">
      <h2 id="h-annual">{c.t.rpAnnual}</h2>
      <div className="noprint form">
        <Select label={c.t.unit} value={unit} onChange={setUnit} options={units.map((u) => ({ value: u, label: u }))} />
        <Select label={c.t.rpYear} value={year} onChange={setYear} options={[now, now - 1, now - 2].map((y) => ({ value: String(y), label: String(y) }))} />
      </div>
      <p><strong>{s.unit}</strong> · {s.year}</p>
      <p className="note">{fmt(c.t.rpPosted, { date: s.through })} {c.t.rpOwes}</p>
      <dl className="sums">
        <dt>{c.t.rpOpening}</dt><dd>{eur(c, s.openingMinor)}</dd>
        <dt>{c.t.rpCharged}</dt><dd>{eur(c, s.chargedMinor)}</dd>
        <dt>{c.t.paid}</dt><dd>{eur(c, s.paidMinor)}</dd>
        <dt>{c.t.rpCorrected}</dt><dd>{eur(c, s.correctedMinor)}</dd>
        <dt>{c.t.rpClosing}</dt><dd><strong>{eur(c, s.closingMinor)}</strong></dd>
      </dl>
      {s.movements.length === 0 ? <p>{c.t.rpEmpty}</p> : <Table head={[c.t.date, c.t.status, c.t.reference, c.t.amount, c.t.rpBalance]} rows={s.movements.map((m) => [m.date, c.t[`rpKind_${m.kind}` as const], m.reference, eur(c, m.amountMinor), eur(c, m.balanceMinor)])} />}
      <button type="button" className="noprint" onClick={() => window.print()}>{c.t.print}</button>
    </section>
  );
}
function Compare({ c }: { c: Ctx }) {
  const y = Number(c.book.currentDate.slice(0, 4)), mm = c.book.currentDate.slice(5, 7);
  const [f, setF] = useState({ a1: `${y - 1}-01`, a2: `${y - 1}-${mm}`, b1: `${y}-01`, b2: `${y}-${mm}` });
  const okMonth = (m: string) => /^20\d{2}-(0[1-9]|1[0-2])$/.test(m);
  const valid = Object.values(f).every(okMonth) && f.a1 <= f.a2 && f.b1 <= f.b2;
  const r = valid ? c.mods.reports.comparePeriods(c.userId, { from: f.a1, to: f.a2 }, { from: f.b1, to: f.b2 }) : null;
  const change = (x: { changeMinor: number; changeBp: number | null }) => `${eur(c, x.changeMinor)} (${x.changeBp === null ? c.t.rpNew : pct(c, x.changeBp)})`;
  const month = (k: keyof typeof f, label: string) => <TextField label={label} value={f[k]} onChange={(v) => setF({ ...f, [k]: v })} />;
  return (
    <>
      <div className="form">
        {month("a1", `${c.t.rpFirst}, ${c.t.rpFrom}`)}{month("a2", `${c.t.rpFirst}, ${c.t.rpTo}`)}
        {month("b1", `${c.t.rpSecond}, ${c.t.rpFrom}`)}{month("b2", `${c.t.rpSecond}, ${c.t.rpTo}`)}
      </div>
      <div aria-live="polite">
        {!r && <p className="error">{c.t.rpBadRange}</p>}
        {r && !r.sameLength && <p className="note">{c.t.rpLength}</p>}
      </div>
      {r && (r.rows.length === 0 ? <Empty c={c} /> : <Table head={[c.t.service, c.t.rpFirst, c.t.rpSecond, c.t.rpChange]} rows={[...r.rows.map((x) => [serviceName(c, x.serviceId), eur(c, x.aMinor), eur(c, x.bMinor), change(x)]), [<strong key="t">{c.t.rpTotal}</strong>, eur(c, r.total.aMinor), eur(c, r.total.bMinor), change(r.total)]]} />)}
    </>
  );
}
function Alerts({ c }: { c: Ctx }) {
  const rep = c.mods.reports, { run, error, ok } = useRun();
  const l = rep.limits(c.userId);
  const [warn, setWarn] = useState(String((l.warnBp - (l.warnBp % 100)) / 100));
  const [cash, setCash] = useState(minorToInput(l.minCashMinor));
  const list = rep.alerts(c.userId, Number(c.book.currentDate.slice(0, 4)));
  const say = (a: (typeof list)[number]): string => {
    switch (a.kind) {
      case "budget-near": case "budget-over": return fmt(a.kind === "budget-near" ? c.t.rpNear : c.t.rpOver, { service: serviceName(c, a.serviceId), used: pct(c, a.usedBp), actual: eur(c, a.actualMinor), budget: eur(c, a.budgetMinor) });
      case "unbudgeted": return fmt(c.t.rpUnbudgeted, { service: serviceName(c, a.serviceId), actual: eur(c, a.actualMinor) });
      case "cash-low": return fmt(c.t.rpCashLow, { cash: eur(c, a.cashMinor), limit: eur(c, a.limitMinor) });
      case "cash-below-payables": return fmt(c.t.rpCashPay, { cash: eur(c, a.cashMinor), payable: eur(c, a.payableMinor) });
    }
  };
  return (
    <>
      <Feedback t={c.t} error={error} ok={ok} />
      {list.length === 0 ? <p>{c.t.rpNoAlerts}</p> : <ul className="cards">{list.map((a) => <li key={`${a.kind}-${"serviceId" in a ? a.serviceId : ""}`} className="card">{say(a)}</li>)}</ul>}
      <p className="note">{c.t.rpCashNote}</p>
      {c.can("budget:manage") && (
        <form className="form" onSubmit={(e) => { e.preventDefault(); run(() => {
          const m = /^0+([.,]0{1,2})?$/.test(cash.trim()) ? 0 : parseEuroToMinor(cash); // zero turns this alert off
          if (!/^([1-9]\d?|100)$/.test(warn.trim()) || m === null) throw new Error(c.t.rpBadLimit);
          rep.setLimits(c.userId, { warnBp: Number(warn) * 100, minCashMinor: m });
        }, c.t.rpSaved); }}>
          <TextField label={c.t.rpWarn} value={warn} onChange={setWarn} inputMode="numeric" />
          <TextField label={c.t.rpMinCash} value={cash} onChange={setCash} inputMode="decimal" />
          <button type="submit">{c.t.rpSave}</button>
        </form>
      )}
    </>
  );
}
function Budget({ c }: { c: Ctx }) {
  const [sc, setSc] = useState("0");
  const bp = Number.isSafeInteger(Number(sc)) ? Number(sc) * 100 : 0;
  const rows = c.mods.treasury.budgetVsActual(c.userId, Number(c.book.currentDate.slice(0, 4)), bp);
  return (
    <>
      {c.can("budget:manage") && <BudgetForm c={c} />}
      <TextField label={c.t.scenario} value={sc} onChange={setSc} inputMode="numeric" />
      {rows.length === 0 ? <Empty c={c} /> : <Table head={[c.t.service, c.t.budget, c.t.actual, c.t.variance]} rows={rows.map((r) => [r.serviceId, eur(c, r.budgetMinor), eur(c, r.actualMinor), eur(c, r.varianceMinor)])} />}
    </>
  );
}
function Fin({ c }: { c: Ctx }) {
  const s = c.mods.treasury.statements(c.userId);
  return (
    <>
      <h2>{c.t.income}</h2>
      <dl className="sums"><dt>{c.t.billed}</dt><dd>{eur(c, s.income.contributionsMinor)}</dd><dt>{c.t.tabFunds}</dt><dd>{eur(c, s.income.fundContributionsMinor)}</dd></dl>
      <h2>{c.t.balanceSheet}</h2>
      <dl className="sums">
        <dt>{c.t.assetsLabel}</dt><dd>{eur(c, s.balance.assetsMinor)}</dd><dt>{c.t.creditLabel}</dt><dd>{eur(c, s.balance.unitCreditsMinor)}</dd>
        <dt>{c.t.tabFunds}</dt><dd>{eur(c, s.balance.fundsMinor)}</dd><dt>{c.t.supplierPayable}</dt><dd>{eur(c, s.balance.supplierPayableMinor)}</dd>
      </dl>
      <p><Pill text={s.balanced ? c.t.balanced : c.t.reconcileBad} tone={s.balanced ? "ok" : "bad"} /></p>
    </>
  );
}
function Aging({ c }: { c: Ctx }) {
  const t = c.mods.treasury;
  const { run, error, ok } = useRun();
  const rows = t.aging(c.userId, c.book.currentDate);
  const rs = c.store.residents?.() ?? null;
  const [sent, setSent] = useState(0);
  return (
    <>
      <p className="note">{c.t.staffOnly}</p>
      <Feedback t={c.t} error={error} ok={ok} />
      {rows.length === 0 ? <Empty c={c} /> : <Table head={[c.t.unit, c.t.current, "1-30", "31-60", "61-90", "90+", c.t.total]} rows={rows.map((r) => [r.unit, eur(c, r.current), eur(c, r.d30), eur(c, r.d60), eur(c, r.d90), eur(c, r.over90), eur(c, r.total)])} />}
      {c.can("reminder:send") && <OptOutForm c={c} />}
      {c.can("reminder:send") && <button type="button" onClick={() => { run(() => fmt(c.t.remindersSent, { n: String(t.sendReminders(c.userId, c.book.currentDate).length) })); setSent(sent + 1); }}>{c.t.sendReminders}</button>}
      {rs && <RemindersSent rs={rs} t={c.t} locale={c.locale} stamp={sent} />}
    </>
  );
}
function Bank({ c }: { c: Ctx }) {
  const t = c.mods.treasury;
  const { run, error, ok } = useRun();
  const [csv, setCsv] = useState(c.store.kind === "demo" ? "date,amount,reference\n2027-02-09,25.00,Payment U7 February\n2027-02-09,12.50,Transfer unknown" : "date,amount,reference\n");
  const lines = t.bankLines(c.userId);
  const [unit, setUnit] = useState<Record<string, string>>({});
  return (
    <>
      <Feedback t={c.t} error={error} ok={ok} />
      <label htmlFor="csv" className="label">{c.t.csvLabel}</label>
      <textarea id="csv" rows={4} value={csv} onChange={(e) => setCsv(e.target.value)} />
      <button type="button" onClick={() => run(() => { const r = t.importBank(c.userId, csv); return fmt(c.t.imported, { added: String(r.added), dup: String(r.duplicates) }); })}>{c.t.importCsv}</button>
      {lines.length > 0 && <Table head={[c.t.date, c.t.amount, c.t.reference, c.t.status, ""]} rows={lines.map((l) => [
        l.date, eur(c, l.amountMinor), l.reference, c.t[l.status as "matched"],
        l.status === "unmatched" ? (
          <span key="m" className="actions">
            <Select label={c.t.suggestion} value={unit[l.id] ?? l.suggestion?.unit ?? c.book.unitCodes()[0] ?? ""} onChange={(v) => setUnit({ ...unit, [l.id]: v })} options={c.book.unitCodes().map((u) => ({ value: u, label: u }))} />
            <button type="button" onClick={() => run(() => { t.confirmMatch(c.userId, l.id, unit[l.id] ?? l.suggestion?.unit ?? c.book.unitCodes()[0] ?? ""); }, c.t.recorded)}>{c.t.confirmMatch}</button>
          </span>
        ) : "",
      ])} />}
    </>
  );
}
function PlanActions({ c, id, leftMinor, run }: { c: Ctx; id: string; leftMinor: number; run: ReturnType<typeof useRun>["run"] }) {
  const t = c.mods.treasury;
  const [f, setF] = useState({ n: "3", first: "", ev: "", why: "", endEv: "" });
  return (
    <details>
      <summary>{c.t.o6PlanChange}</summary>
      <p>{fmt(c.t.o6PlanLeft, { amount: eur(c, leftMinor) })}. {c.t.o6PlanDebt}</p>
      <form className="form" onSubmit={(e) => { e.preventDefault(); run(() => { t.reallocate(c.userId, id, Number(f.n), f.first, f.ev); }, c.t.addedOk); }}>
        <TextField label={c.t.o6PlanNewN} value={f.n} onChange={(v) => setF({ ...f, n: v })} inputMode="numeric" />
        <TextField label={c.t.o6PlanNewFirst} value={f.first} onChange={(v) => setF({ ...f, first: v })} />
        <TextField label={c.t.o6PlanNewEv} value={f.ev} onChange={(v) => setF({ ...f, ev: v })} />
        <button type="submit">{c.t.o6PlanSave}</button>
      </form>
      <form className="form" onSubmit={(e) => { e.preventDefault(); run(() => { t.cancelArrangement(c.userId, id, f.why, f.endEv); }, c.t.addedOk); }}>
        <TextField label={c.t.o6PlanEndWhy} value={f.why} onChange={(v) => setF({ ...f, why: v })} />
        <TextField label={c.t.o6PlanEndEv} value={f.endEv} onChange={(v) => setF({ ...f, endEv: v })} />
        <button type="submit">{c.t.o6PlanEnd}</button>
      </form>
    </details>
  );
}
function Arrangements({ c }: { c: Ctx }) {
  const t = c.mods.treasury;
  const { run, error, ok } = useRun();
  const list = t.arrangements(c.userId);
  const [f, setF] = useState({ unit: c.book.unitCodes()[0] ?? "", n: "3", first: dayNextMonth(c.book.currentDate, "15"), ev: "" });
  return (
    <>
      <Feedback t={c.t} error={error} ok={ok} />
      {list.map((a) => {
        const s = t.arrangementStatus(c.userId, a.id, c.book.currentDate);
        return (
          <article key={a.id} className="card">
            <strong>{a.unit}: {eur(c, a.totalMinor)} · {c.t[`o6Ps_${s.status}`]}</strong>
            {a.ended && <span className="note">{a.ended.replacedBy ? fmt(c.t.o6ReplacedBy, { id: a.ended.replacedBy }) : a.ended.reason} · {a.ended.evidence} · {fmt(c.t.o6PlanLeft, { amount: eur(c, a.ended.remainingMinor) })}</span>}
            <span>{c.t.paid}: {eur(c, s.paidMinor)} · {c.t.behind}: {eur(c, s.behindMinor)}</span>
            <Table head={[c.t.dueDate, c.t.amount]} rows={a.installments.map((i) => [i.due, eur(c, i.amountMinor)])} />
            {s.status === "active" && <PlanActions c={c} id={a.id} leftMinor={a.totalMinor - s.paidMinor} run={run} />}
          </article>
        );
      })}
      <form className="form" onSubmit={(e) => { e.preventDefault(); run(() => { t.arrange(c.userId, f.unit, Number(f.n), f.first, f.ev); }, c.t.addedOk); }}>
        <Select label={c.t.unit} value={f.unit} onChange={(v) => setF({ ...f, unit: v })} options={c.book.unitCodes().map((u) => ({ value: u, label: u }))} />
        <TextField label={c.t.installments} value={f.n} onChange={(v) => setF({ ...f, n: v })} inputMode="numeric" />
        <TextField label={c.t.firstDue} value={f.first} onChange={(v) => setF({ ...f, first: v })} />
        <TextField label={c.t.evidence} value={f.ev} onChange={(v) => setF({ ...f, ev: v })} />
        <button type="submit">{c.t.arrange}</button>
      </form>
    </>
  );
}
function Provider({ c }: { c: Ctx }) {
  const t = c.mods.treasury;
  const { run, error, ok } = useRun();
  const units = c.can("statement:read:any") ? c.book.unitCodes() : c.ownUnits;
  const [unit, setUnit] = useState(units[0] ?? "");
  const [amount, setAmount] = useState("10.00");
  const intents = t.intents(c.userId);
  const simulate = (id: string, amountMinor: number) => {
    // Sandbox: the app signs its own simulated provider event, then verifies it like a real webhook.
    const ms = Date.parse(c.book.nowIso());
    const nowS = (ms - (ms % 1000)) / 1000;
    const body = JSON.stringify({ id: `evt_${id}`, type: "payment.succeeded", intentId: id, providerTxId: `sandbox_${id}`, amountMinor });
    const r = t.handleWebhook(body, t.signWebhook(body, nowS), nowS);
    return r.duplicate ? "duplicate" : `${c.t.recorded}. ${c.t.sandboxNote}`;
  };
  return (
    <>
      <p className="note"><Pill text={c.t.simulated} tone="warn" /> {c.t.sandboxNote}</p>
      <Feedback t={c.t} error={error} ok={ok} />
      {units.length > 0 && (
        <div className="form">
          <Select label={c.t.unit} value={unit} onChange={setUnit} options={units.map((u) => ({ value: u, label: u }))} />
          <TextField label={c.t.amount} value={amount} onChange={setAmount} inputMode="decimal" />
          <button type="button" onClick={() => run(() => { const a = parseEuroToMinor(amount); if (a === null) throw new Error(c.t.amountInvalid); const i = t.createIntent(c.userId, unit, a); return `${c.t.rfRef}: ${i.rf}`; })}>{c.t.createIntent}</button>
        </div>
      )}
      {intents.length > 0 && <Table head={[c.t.unit, c.t.amount, c.t.rfRef, c.t.status, ""]} rows={intents.map((i) => [
        i.unit, eur(c, i.amountMinor), <code key="rf">{i.rf}</code>, <Pill key="st" text={c.t[`ps_${i.status}` as "ps_created"]} tone={i.status === "succeeded" ? "ok" : i.status === "failed" ? "bad" : "neutral"} />,
        i.status === "created" ? <button key="s" type="button" onClick={() => run(() => simulate(i.id, i.amountMinor))}>{c.t.simulateWebhook}</button> : "",
      ])} />}
    </>
  );
}
function Close({ c }: { c: Ctx }) {
  const { run, error, ok } = useRun();
  const [m, setM] = useState(monthsAround(c.book.currentDate)[11] as string);
  return (
    <>
      <Feedback t={c.t} error={error} ok={ok} />
      <p>{c.t.closedThrough}: {c.book.closedThrough ?? c.t.none}</p>
      <TextField label={c.t.month} value={m} onChange={setM} />
      <div className="actions">
        <button type="button" onClick={() => run(() => { c.book.closeThrough(c.userId, m, "Month close in app"); }, c.t.addedOk)}>{c.t.closeThrough} {m}</button>
        <button type="button" onClick={() => run(() => { c.book.reopenTo(c.userId, null, "Reopen in app"); }, c.t.addedOk)}>{c.t.reopenTo}</button>
      </div>
    </>
  );
}
