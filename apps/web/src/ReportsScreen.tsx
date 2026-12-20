import { useState } from "react";
import { parseEuroToMinor } from "./eur";
import { fmt } from "./i18n";
import { Empty, Feedback, Pill, Select, Sub, Table, TextField, eur, useRun, type Ctx } from "./ui";

export function ReportsScreen({ c }: { c: Ctx }) {
  const [tab, setTab] = useState(c.can("report:read") ? "budget" : "provider");
  const items = [
    ...(c.can("report:read") ? [{ id: "budget", label: c.t.subBudget }, { id: "fin", label: c.t.subFinStatements }] : []),
    ...(c.can("statement:read:any") ? [{ id: "aging", label: c.t.subAging }] : []),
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
      {cur === "fin" && <Fin c={c} />}
      {cur === "aging" && <Aging c={c} />}
      {cur === "bank" && <Bank c={c} />}
      {cur === "arr" && <Arrangements c={c} />}
      {cur === "provider" && <Provider c={c} />}
      {cur === "close" && <Close c={c} />}
    </section>
  );
}

function Budget({ c }: { c: Ctx }) {
  const [sc, setSc] = useState("0");
  const bp = Number.isSafeInteger(Number(sc)) ? Number(sc) * 100 : 0;
  const rows = c.mods.treasury.budgetVsActual(c.userId, Number(c.book.currentDate.slice(0, 4)), bp);
  return (
    <>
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
  return (
    <>
      <p className="note">{c.t.staffOnly}</p>
      <Feedback t={c.t} error={error} ok={ok} />
      {rows.length === 0 ? <Empty c={c} /> : <Table head={[c.t.unit, c.t.current, "1-30", "31-60", "61-90", "90+", c.t.total]} rows={rows.map((r) => [r.unit, eur(c, r.current), eur(c, r.d30), eur(c, r.d60), eur(c, r.d90), eur(c, r.over90), eur(c, r.total)])} />}
      {c.can("reminder:send") && <button type="button" onClick={() => run(() => fmt(c.t.remindersSent, { n: String(t.sendReminders(c.userId, c.book.currentDate).length) }))}>{c.t.sendReminders}</button>}
    </>
  );
}
function Bank({ c }: { c: Ctx }) {
  const t = c.mods.treasury;
  const { run, error, ok } = useRun();
  const [csv, setCsv] = useState("date,amount,reference\n2027-02-09,25.00,Payment U7 February\n2027-02-09,12.50,Transfer unknown");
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
function Arrangements({ c }: { c: Ctx }) {
  const t = c.mods.treasury;
  const { run, error, ok } = useRun();
  const list = t.arrangements(c.userId);
  const [f, setF] = useState({ unit: c.book.unitCodes()[0] ?? "", n: "3", first: "2027-03-15", ev: "" });
  return (
    <>
      <Feedback t={c.t} error={error} ok={ok} />
      {list.map((a) => {
        const s = t.arrangementStatus(c.userId, a.id, c.book.currentDate);
        return (
          <article key={a.id} className="card">
            <strong>{a.unit}: {eur(c, a.totalMinor)} · {s.status}</strong>
            <span>{c.t.paid}: {eur(c, s.paidMinor)} · {c.t.behind}: {eur(c, s.behindMinor)}</span>
            <Table head={[c.t.dueDate, c.t.amount]} rows={a.installments.map((i) => [i.due, eur(c, i.amountMinor)])} />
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
  const units = c.can("statement:read:any") ? c.book.unitCodes() : c.ownUnit ? [c.ownUnit] : [];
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
  const [m, setM] = useState("2027-01");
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
