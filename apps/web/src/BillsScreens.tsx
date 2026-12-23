import { useState } from "react";
import type { PeriodPreview, Statement } from "@b360/domain";
import { parseEuroToMinor } from "./eur";
import { fmt } from "./i18n";
import { RecurringForm } from "./RecordForms";
import { Select, Feedback, Field, MonthSelect, Sub, TextField, UnitSelect, eur, exemptText, lbl, useRun, type Ctx } from "./ui";

const unitCodes = (c: Ctx): string[] => (c.can("statement:read:any") ? c.book.unitBalances(c.userId).map((u) => u.unit) : c.ownUnits);

export function Expenses({ c, month, setMonth }: { c: Ctx; month: string; setMonth: (m: string) => void }) {
  const { error, ok, run } = useRun();
  const cfg = c.book.viewConfig(c.userId);
  const [service, setService] = useState("cleaning");
  const [amount, setAmount] = useState("");
  const [desc, setDesc] = useState("");
  const [evidence, setEvidence] = useState("");
  const [date, setDate] = useState(c.book.currentDate);
  const list = c.book.expenses(c.userId, month);
  const svcName = (id: string) => { const s = cfg.services.find((x) => x.id === id); return s ? lbl(c, s.labels) : id; };
  return (
    <section aria-labelledby="h-exp">
      <h2 id="h-exp">{c.t.subExpenses}</h2>
      <MonthSelect c={c} value={month} onChange={setMonth} />
      <button type="button" onClick={() => run(() => `${c.t.generated}: ${c.book.generateRecurring(c.userId, month).length}`)}>{c.t.genRecurring}</button>
      <Feedback t={c.t} error={error} ok={ok} />
      <ul className="cards">
        {list.length === 0 && <li className="card">{c.t.draftsEmpty}</li>}
        {list.map((e) => (
          <li className="card" key={e.id}>
            <strong>{svcName(e.serviceId)}</strong>
            <span>{e.description}</span>
            <span className="note">{e.evidence}</span>
            <span className="amount">{eur(c, e.amountMinor)} · {e.status === "draft" ? c.t.statusDraft : c.t.statusPublished}</span>
            {e.status === "draft" && <button type="button" onClick={() => run(() => c.book.deleteDraftExpense(c.userId, e.id))}>{c.t.remove}</button>}
          </li>
        ))}
      </ul>
      <form className="form" onSubmit={(ev) => {
        ev.preventDefault();
        const minor = parseEuroToMinor(amount);
        if (minor === null) { run(() => { throw new Error(c.t.amountInvalid); }); return; }
        run(() => { c.book.draftExpense(c.userId, { serviceId: service, month, amountMinor: minor, description: desc, evidence, date }); setAmount(""); setDesc(""); setEvidence(""); });
      }}>
        <h3>{c.t.newExpense}</h3>
        <Field label={c.t.service}>{(id) => <select id={id} value={service} onChange={(e) => setService(e.target.value)}>{cfg.services.map((s) => <option key={s.id} value={s.id}>{lbl(c, s.labels)}</option>)}</select>}</Field>
        <Field label={c.t.amount}>{(id) => <input id={id} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} required />}</Field>
        <Field label={c.t.description}>{(id) => <input id={id} value={desc} onChange={(e) => setDesc(e.target.value)} required />}</Field>
        <Field label={c.t.evidence}>{(id) => <input id={id} value={evidence} onChange={(e) => setEvidence(e.target.value)} required />}</Field>
        <Field label={c.t.expenseDate}>{(id) => <input id={id} type="date" value={date} onChange={(e) => setDate(e.target.value)} required />}</Field>
        <button type="submit">{c.t.addDraft}</button>
      </form>
      <RecurringForm c={c} />
      {cfg.services.length > 1 && <SplitInvoice c={c} month={month} services={cfg.services.map((x) => ({ id: x.id, name: lbl(c, x.labels) }))} />}
    </section>
  );
}

export function Publish({ c, month, setMonth }: { c: Ctx; month: string; setMonth: (m: string) => void }) {
  const { error, ok, run } = useRun();
  const [pv, setPv] = useState<PeriodPreview | null>(null);
  const [confirming, setConfirming] = useState(false);
  const cfg = c.book.viewConfig(c.userId);
  const svcName = (id: string) => { const s = cfg.services.find((x) => x.id === id); return s ? lbl(c, s.labels) : id; };
  const locked = c.book.periods(c.userId).some((p) => p.month === month);
  const canPublish = c.can("period:publish");
  return (
    <section aria-labelledby="h-pub">
      <h2 id="h-pub">{c.t.subPublish}</h2>
      <MonthSelect c={c} value={month} onChange={(m) => { setMonth(m); setPv(null); setConfirming(false); }} />
      {locked && <p className="note">{c.t.monthLocked}</p>}
      <button type="button" disabled={locked} onClick={() => run(() => { setPv(c.book.previewPeriod(c.userId, month)); setConfirming(false); })}>{c.t.preview}</button>
      <Feedback t={c.t} error={error} ok={ok} />
      {pv && (
        <div aria-live="polite">
          <h3>{c.t.previewTitle}: {month} ({c.t.dueDate} {pv.dueDate})</h3>
          {pv.expenses.map((x) => <p key={x.expenseId} className="note">{svcName(x.serviceId)}: {eur(c, x.amountMinor)}</p>)}
          <h4>{c.t.perUnit}</h4>
          <ul className="cards">
            {Object.entries(pv.totalsByUnit).map(([u, a]) => <li className="card row" key={u}><strong>{u}</strong><span className="amount">{eur(c, a)}</span></li>)}
            <li className="card row total"><strong>{c.t.total}</strong><span className="amount">{eur(c, pv.totalMinor)}</span></li>
          </ul>
          {pv.exemptions.length > 0 && (
            <>
              <h4>{c.t.exemptions}</h4>
              <ul>{pv.exemptions.map((x, i) => <li key={i}>{x.unit}: {exemptText(c, x)} ({eur(c, 0)})</li>)}</ul>
            </>
          )}
          {canPublish && !confirming && <button type="button" onClick={() => setConfirming(true)}>{c.t.publish}</button>}
          {canPublish && confirming && (
            <div role="group" aria-label={c.t.publish} className="confirm">
              <p>{c.t.confirmPublish}</p>
              <button type="button" onClick={() => run(() => { c.book.publishPeriod(c.userId, month, pv.token, `ui-publish-${month}-${pv.token}`, pv.dueDate); setPv(null); setConfirming(false); }, c.t.publishedOk)}>{c.t.confirm}</button>
              <button type="button" onClick={() => setConfirming(false)}>{c.t.cancel}</button>
            </div>
          )}
        </div>
      )}
      {!pv && !locked && <p className="note">{c.t.previewFirst}</p>}
    </section>
  );
}

/** One supplier invoice for several services. The parts must add up to the total, or nothing is saved. */
function SplitInvoice({ c, month, services }: { c: Ctx; month: string; services: { id: string; name: string }[] }) {
  const { t } = c;
  const { error, ok, run } = useRun();
  const blank = { total: "", supplier: "", inv: "", desc: "", ev: "", date: c.book.currentDate };
  const [f, setF] = useState(blank);
  const [parts, setParts] = useState<Record<string, string>>({});
  const [open, setOpen] = useState(false);
  const amount = (v: string) => { const m = parseEuroToMinor(v); if (m === null) throw new Error(t.t5BadAmount); return m; };
  return (
    <div role="group" aria-label={t.t5SplitTitle}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>{t.t5SplitTitle}</button>
      <Feedback t={t} error={error} ok={ok} />
      {open && <form className="form" onSubmit={(e) => {
        e.preventDefault();
        run(() => {
          const made = c.book.draftSplitExpense(c.userId, {
            month, totalMinor: amount(f.total), date: f.date, description: f.desc, evidence: f.ev, ...(f.supplier.trim() ? { supplier: f.supplier.trim() } : {}), ...(f.inv.trim() ? { invoiceRef: f.inv.trim() } : {}),
            parts: Object.entries(parts).filter(([, v]) => v.trim()).map(([serviceId, v]) => ({ serviceId, amountMinor: amount(v) })),
          });
          setF(blank); setParts({});
          return fmt(t.t5SplitDone, { n: String(made.length) });
        });
      }}>
        <TextField label={t.t5SplitTotal} value={f.total} onChange={(v) => setF({ ...f, total: v })} inputMode="decimal" />
        <TextField label={t.t5Supplier} value={f.supplier} onChange={(v) => setF({ ...f, supplier: v })} />
        <TextField label={t.t5SplitInv} value={f.inv} onChange={(v) => setF({ ...f, inv: v })} />
        <TextField label={t.description} value={f.desc} onChange={(v) => setF({ ...f, desc: v })} />
        <TextField label={t.evidence} value={f.ev} onChange={(v) => setF({ ...f, ev: v })} />
        <TextField label={t.expenseDate} type="date" value={f.date} onChange={(v) => setF({ ...f, date: v })} />
        {services.map((s) => <TextField key={s.id} label={fmt(t.t5SplitPart, { service: s.name })} value={parts[s.id] ?? ""} onChange={(v) => setParts({ ...parts, [s.id]: v })} inputMode="decimal" />)}
        <button type="submit">{t.t5SplitSave}</button>
      </form>}
    </div>
  );
}

export function Statements({ c, month, setMonth }: { c: Ctx; month: string; setMonth: (m: string) => void }) {
  const units = unitCodes(c);
  const [unit, setUnit] = useState(units[0] ?? "");
  const st: Statement | null = unit ? c.book.statement(c.userId, unit, month) : null;
  const account = c.mods.onboarding.accountForBill(month);
  const last = unit && c.ownUnits.includes(unit) && c.can("statement:read:own") ? c.mods.treasury.myReminders(c.userId, unit).at(-1) : undefined;
  const statusLabel = (s: string) => c.t[`st_${s}` as "st_open"];
  return (
    <section aria-labelledby="h-st" className="printable">
      <h2 id="h-st">{c.t.statementTitle}</h2>
      <div className="noprint"><UnitSelect c={c} value={unit} onChange={setUnit} units={units} /><MonthSelect c={c} value={month} onChange={setMonth} /></div>
      {st && (
        <>
          {last && st.previousBalanceMinor + st.totalDueMinor > 0 && <p className="note" role="note">{fmt(c.t.o9Reminder, { date: last.at.slice(0, 10) })}</p>}
          <p><strong>{st.unit}</strong> · {st.month} · {c.t.dueDate} {st.dueDate}</p>
          <ul className="cards">
            {st.lines.length === 0 && <li className="card">{c.t.noLines}</li>}
            {st.lines.map((l, i) => (
              <li className="card row" key={l.chargeId ?? `${l.expenseId}-x${i}`}>
                <strong>{lbl(c, l.label)}</strong>
                <span>{l.exempt ? exemptText(c, l.exempt) : statusLabel(l.status)}{l.roundingAdjustmentMinor ? ` · ${fmt(c.t.rounding, { amount: eur(c, l.roundingAdjustmentMinor) })}` : ""}</span>
                <span className="amount">{eur(c, l.amountMinor)}</span>
              </li>
            ))}
          </ul>
          <dl className="sums">
            <dt>{c.t.periodTotal}</dt><dd>{eur(c, st.periodTotalMinor)}</dd>
            <dt>{c.t.paid}</dt><dd>{eur(c, st.periodPaidMinor)}</dd>
            <dt>{c.t.previousBalance}</dt><dd>{eur(c, st.previousBalanceMinor)}</dd>
            <dt>{c.t.totalDue}</dt><dd><strong>{eur(c, st.totalDueMinor)}</strong></dd>
            <dt>{c.t.creditLabel}</dt><dd>{eur(c, st.creditMinor)}</dd>
          </dl>
          {account && <p>{c.t.t5Account}: <strong>{account.iban.replace(/(.{4})(?=.)/g, "$1 ")}</strong> ({account.holder})</p>}
          <button type="button" className="noprint" onClick={() => window.print()}>{c.t.print}</button>
        </>
      )}
    </section>
  );
}

export function Payments({ c }: { c: Ctx }) {
  const { error, ok, run } = useRun();
  const units = unitCodes(c);
  const [unit, setUnit] = useState(units[0] ?? "");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(c.book.currentDate);
  const [method, setMethod] = useState<"bank" | "cash">("bank");
  const [ref, setRef] = useState("");
  const [target, setTarget] = useState("");
  const [reversing, setReversing] = useState<string | null>(null);
  const [why, setWhy] = useState("");
  const canRecord = c.can("payment:record");
  const canReverse = c.can("payment:reverse");
  const canCredit = c.can("credit:apply");
  const receipts = unit ? c.book.receipts(c.userId, unit) : [];
  const openCharges = unit && canRecord ? c.book.charges(c.userId, unit).filter((x) => x.outstandingMinor > 0) : [];
  const bal = unit ? c.book.unitBalanceFor(c.userId, unit) : { outstandingMinor: 0, creditMinor: 0 };
  return (
    <section aria-labelledby="h-pay">
      <h2 id="h-pay">{c.t.subPayments}</h2>
      <UnitSelect c={c} value={unit} onChange={(u) => { setUnit(u); setTarget(""); }} units={units} />
      <p>{c.t.owed}: <strong>{eur(c, bal.outstandingMinor)}</strong> · {c.t.credit}: {eur(c, bal.creditMinor)}</p>
      <Feedback t={c.t} error={error} ok={ok} />
      {canRecord && (
        <form className="form" onSubmit={(ev) => {
          ev.preventDefault();
          const minor = parseEuroToMinor(amount);
          if (minor === null) { run(() => { throw new Error(c.t.amountInvalid); }); return; }
          const key = `ui-pay-${unit}-${date}-${minor}-${c.book.snapshot().payments.length}`;
          run(() => { c.book.recordPayment(c.userId, { unit, amountMinor: minor, date, method, reference: ref, key, ...(target ? { targetChargeIds: [target] } : {}) }); setAmount(""); setRef(""); setTarget(""); }, c.t.recorded);
        }}>
          <h3>{c.t.recordPayment}</h3>
          <Field label={c.t.amount}>{(id) => <input id={id} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} required />}</Field>
          <Field label={c.t.date}>{(id) => <input id={id} type="date" value={date} onChange={(e) => setDate(e.target.value)} required />}</Field>
          <Field label={c.t.method}>{(id) => <select id={id} value={method} onChange={(e) => setMethod(e.target.value as "bank" | "cash")}><option value="bank">{c.t.bank}</option><option value="cash">{c.t.cash}</option></select>}</Field>
          <Select label={c.t.o6Charge} value={target} onChange={setTarget} options={[{ value: "", label: c.t.o6Oldest }, ...openCharges.map((x) => ({ value: x.id, label: `${lbl(c, x.label)} · ${x.dueDate} · ${eur(c, x.outstandingMinor)}` }))]} />
          <Field label={c.t.reference}>{(id) => <input id={id} value={ref} onChange={(e) => setRef(e.target.value)} required />}</Field>
          <button type="submit">{c.t.recordPayment}</button>
        </form>
      )}
      {canCredit && bal.creditMinor > 0 && bal.outstandingMinor > 0 && (
        <button type="button" onClick={() => run(() => { c.book.applyCredit(c.userId, unit, `ui-credit-${unit}-${c.book.snapshot().payments.length}`); })}>{c.t.applyCredit}</button>
      )}
      <h3>{c.t.receipts}</h3>
      <ul className="cards">
        {receipts.length === 0 && <li className="card">{c.t.noPayments}</li>}
        {receipts.map((r) => (
          <li className="card printable" key={r.id}>
            <strong>{c.t.receiptTitle} {r.id}{r.voided ? ` · ${c.t.voided}` : ""}</strong>
            <span>{r.date} · {r.method === "bank" ? c.t.bank : r.method === "cash" ? c.t.cash : c.t.credit_method} · {r.reference}</span>
            <span className="amount">{eur(c, r.amountMinor)}</span>
            <span>{c.t[`settle_${r.settlement}` as "settle_full"]} · {c.t.balanceAfter}: {eur(c, r.balanceAfterMinor)}</span>
            {r.allocations.length > 0 && <span className="note">{c.t.allocatedTo}: {r.allocations.map((a) => `${lbl(c, a.label)} ${eur(c, a.amountMinor)}`).join("; ")}</span>}
            {r.unappliedMinor > 0 && <span className="note">{c.t.unapplied}: {eur(c, r.unappliedMinor)}</span>}
            <span className="note not-fiscal" data-testid="not-fiscal">{c.t.notFiscal}</span>
            <button type="button" className="noprint" onClick={() => window.print()}>{c.t.print}</button>
            {canReverse && !r.voided && r.method !== "credit" && reversing !== r.paymentId && <button type="button" className="noprint" onClick={() => { setReversing(r.paymentId); setWhy(""); }}>{c.t.reversePayment}</button>}
            {reversing === r.paymentId && (
              <div role="group" aria-label={c.t.reversePayment} className="confirm noprint">
                <Field label={c.t.reason}>{(id) => <input id={id} value={why} onChange={(e) => setWhy(e.target.value)} />}</Field>
                <button type="button" onClick={() => run(() => { c.book.reversePayment(c.userId, r.paymentId, why, `ui-rev-${r.paymentId}`); setReversing(null); })}>{c.t.confirm}</button>
                <button type="button" onClick={() => setReversing(null)}>{c.t.cancel}</button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Bills({ c }: { c: Ctx }) {
  const can = c.can;
  const items = [
    ...(can("expense:draft") ? [{ id: "expenses", label: c.t.subExpenses }] : []),
    ...(can("period:preview") ? [{ id: "publish", label: c.t.subPublish }] : []),
    ...(can("statement:read:any") || can("statement:read:own") ? [{ id: "statements", label: c.t.subStatements }] : []),
    ...(can("receipt:read:any") || can("receipt:read:own") || can("payment:record") ? [{ id: "payments", label: c.t.subPayments }] : []),
  ];
  const [sub, setSub] = useState(items[0]?.id ?? "");
  const [month, setMonth] = useState(c.book.currentDate.slice(0, 7));
  const active = items.some((i) => i.id === sub) ? sub : (items[0]?.id ?? "");
  return (
    <section aria-labelledby="h-bills">
      <h1 id="h-bills">{c.t.billsTitle}</h1>
      {items.length === 0 ? <p>{c.t.noAccess}</p> : <Sub items={items} value={active} onChange={setSub} label={c.t.billsTitle} />}
      {active === "expenses" && <Expenses c={c} month={month} setMonth={setMonth} />}
      {active === "publish" && <Publish c={c} month={month} setMonth={setMonth} />}
      {active === "statements" && <Statements c={c} month={month} setMonth={setMonth} />}
      {active === "payments" && <Payments c={c} />}
    </section>
  );
}
