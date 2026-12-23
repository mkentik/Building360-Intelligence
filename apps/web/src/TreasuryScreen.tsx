import { Fragment, useState } from "react";
import type { Expense } from "@b360/domain";
import { minorToInput, parseEuroToMinor } from "./eur";
import { fmt } from "./i18n";
import { Corrections } from "./RecordForms";
import { Empty, Feedback, Field, MonthSelect, Select, Table, TextField, eur, useRun, type Ctx } from "./ui";

/** Unique key for one submitted payment. A retry of the same click reuses it, so a double tap records one payment. */
const newKey = (p: string) => `${p}-${crypto.randomUUID()}`;

export function TreasuryScreen({ c }: { c: Ctx }) {
  const { t } = c;
  const { run, error, ok, clear } = useRun();
  const pay = c.can("supplier:pay");
  const approve = c.can("expense:approve");
  const pos = c.can("fund:read") ? c.mods.funds.position(c.userId) : null;
  return (
    <section aria-labelledby="h-tr">
      <h1 id="h-tr">{t.t5Title}</h1>
      <Feedback t={t} error={error} ok={ok} />
      {pos && (
        <>
          <dl className="sums wide">
            {([[t.t5Cash, pos.cashMinor], [t.t5Payable, pos.supplierPayableMinor], [t.t5Receivable, pos.receivablesMinor], [t.t5ManagerOwed, pos.managerOwedMinor], [t.t5ManagerFee, pos.managerFeePayableMinor], [t.t5Projected, pos.projectedLiquidityMinor]] as [string, number][])
              .map(([k, v]) => <Fragment key={k}><dt>{k}</dt><dd className="num">{eur(c, v)}</dd></Fragment>)}
          </dl>
          <p className="note">{t.t5ProjNote}</p>
        </>
      )}
      {pay && <PaySupplier c={c} run={run} clear={clear} />}
      {pay && <Reimburse c={c} run={run} clear={clear} owed={pos?.managerOwedMinor ?? c.book.accountBalance("payable:manager-advance", "credit")} />}
      {(approve || c.can("rule:approve")) && <Approvals c={c} run={run} />}
      <Corrections c={c} />
      {c.can("ledger:read") && <History c={c} />}
      {c.can("ledger:read") && c.store.serverCheck && <ServerCheckRow c={c} />}
    </section>
  );
}

type Run = ReturnType<typeof useRun>["run"];

function PaySupplier({ c, run, clear }: { c: Ctx; run: Run; clear: () => void }) {
  const { t } = c;
  const blank = { supplier: "", amount: "", source: "bank" as "bank" | "cash" | "manager", ref: "", date: c.book.currentDate, overdraft: false };
  const [f, setF] = useState(blank);
  const [key, setKey] = useState(() => newKey("ui-ps"));
  return (
    <form className="form" onSubmit={(e) => {
      e.preventDefault(); clear();
      run(() => {
        const m = parseEuroToMinor(f.amount);
        if (m === null) throw Object.assign(new Error(t.t5BadAmount), { code: "INVALID_AMOUNT" });
        c.book.paySupplier(c.userId, { amountMinor: m, source: f.source, date: f.date, reference: f.ref, ...(f.supplier.trim() ? { supplier: f.supplier.trim() } : {}), ...(f.overdraft ? { confirmOverdraft: true } : {}), key });
        setF(blank); setKey(newKey("ui-ps"));
        return t.t5Done;
      });
    }}>
      <h2>{t.t5PaySupplier}</h2>
      <TextField label={t.t5Supplier} value={f.supplier} onChange={(v) => setF({ ...f, supplier: v })} />
      <TextField label={t.t5Amount} value={f.amount} onChange={(v) => setF({ ...f, amount: v })} inputMode="decimal" />
      <Select label={t.t5Source} value={f.source} onChange={(v) => setF({ ...f, source: v as typeof f.source })} options={[{ value: "bank", label: t.t5SrcBank }, { value: "cash", label: t.t5SrcCash }, { value: "manager", label: t.t5SrcManager }]} />
      <TextField label={t.t5Date} value={f.date} onChange={(v) => setF({ ...f, date: v })} />
      <TextField label={t.t5Ref} value={f.ref} onChange={(v) => setF({ ...f, ref: v })} />
      {f.source === "bank" && (
        <label className="check"><input type="checkbox" checked={f.overdraft} onChange={(e) => setF({ ...f, overdraft: e.target.checked })} /> {t.t5Overdraft}</label>
      )}
      <button type="submit">{t.t5Pay}</button>
    </form>
  );
}

function Reimburse({ c, run, clear, owed }: { c: Ctx; run: Run; clear: () => void; owed: number }) {
  const { t } = c;
  const [f, setF] = useState({ amount: "", method: "bank" as "bank" | "cash", ref: "", date: c.book.currentDate });
  const [key, setKey] = useState(() => newKey("ui-rb"));
  if (owed <= 0) return null;
  return (
    <form className="form" onSubmit={(e) => {
      e.preventDefault(); clear();
      run(() => {
        const m = parseEuroToMinor(f.amount);
        if (m === null) throw Object.assign(new Error(t.t5BadAmount), { code: "INVALID_AMOUNT" });
        c.book.reimburseManager(c.userId, { amountMinor: m, method: f.method, date: f.date, reference: f.ref, key });
        setF({ ...f, amount: "", ref: "" }); setKey(newKey("ui-rb"));
        return t.t5Done;
      });
    }}>
      <h2>{t.t5Reimburse}</h2>
      <p>{t.t5ManagerOwed}: <strong className="num">{eur(c, owed)}</strong></p>
      <TextField label={t.t5Amount} value={f.amount} onChange={(v) => setF({ ...f, amount: v })} inputMode="decimal" />
      <Select label={t.t5Method} value={f.method} onChange={(v) => setF({ ...f, method: v as typeof f.method })} options={[{ value: "bank", label: t.t5SrcBank }, { value: "cash", label: t.t5SrcCash }]} />
      <TextField label={t.t5Date} value={f.date} onChange={(v) => setF({ ...f, date: v })} />
      <TextField label={t.t5Ref} value={f.ref} onChange={(v) => setF({ ...f, ref: v })} />
      <button type="submit">{t.t5Reimburse}</button>
    </form>
  );
}

function Approvals({ c, run }: { c: Ctx; run: Run }) {
  const { t } = c;
  const cur = c.book.approvalThreshold();
  const [amount, setAmount] = useState(cur === null ? "" : minorToInput(cur));
  const [ev, setEv] = useState("");
  const [month, setMonth] = useState(c.book.currentDate.slice(0, 7));
  const [notes, setNotes] = useState<Record<string, string>>({});
  const waiting: Expense[] = c.can("expense:approve") ? c.book.pendingApprovals(c.userId, month) : [];
  return (
    <>
      <h2>{t.t5ApprTitle}</h2>
      <p>{cur === null ? t.t5ApprOff : fmt(t.t5ApprOn, { amount: eur(c, cur) })}</p>
      {c.can("rule:approve") && (
        <form className="form" onSubmit={(e) => {
          e.preventDefault();
          run(() => {
            const m = amount.trim() === "" ? null : parseEuroToMinor(amount);
            if (amount.trim() !== "" && m === null) throw Object.assign(new Error(t.t5BadAmount), { code: "INVALID_AMOUNT" });
            c.book.setApprovalThreshold(c.userId, m, ev);
            setEv("");
            return t.t5ApprSaved;
          });
        }}>
          <TextField label={t.t5ApprThreshold} value={amount} onChange={setAmount} inputMode="decimal" />
          <TextField label={t.t5ApprEvidence} value={ev} onChange={setEv} />
          <button type="submit">{t.t5ApprSave}</button>
        </form>
      )}
      {c.can("expense:approve") && (
        <>
          <MonthSelect c={c} value={month} onChange={setMonth} />
          {waiting.length === 0 ? <p className="empty">{t.t5ApprNone}</p> : (
            <ul className="cards">
              {waiting.map((e) => (
                <li key={e.id} className="card">
                  <strong>{e.description}</strong>
                  <span className="num">{eur(c, e.amountMinor)}</span>
                  <span className="note">{e.evidence}</span>
                  {e.draftedBy === c.userId ? <span className="note">{t.t5ApprOwn}</span> : (
                    <>
                      <Field label={t.t5ApprNote}>{(id) => <input id={id} value={notes[e.id] ?? ""} onChange={(x) => setNotes({ ...notes, [e.id]: x.target.value })} />}</Field>
                      <button type="button" onClick={() => run(() => { c.book.approveExpense(c.userId, e.id, notes[e.id] ?? ""); }, t.t5Approved)}>{t.t5Approve}: {e.description}</button>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </>
  );
}

function History({ c }: { c: Ctx }) {
  const { t } = c;
  const list = c.book.disbursements(c.userId);
  const src = { bank: t.t5SrcBank, cash: t.t5SrcCash, manager: t.t5SrcManager };
  return (
    <>
      <h2>{t.t5History}</h2>
      {list.length === 0 ? <Empty c={c} /> : (
        <Table head={[t.date, t.t5ColKind, t.t5Source, t.amount, t.t5Ref]} rows={[...list].reverse().map((d) => [d.date, d.kind === "supplier" ? `${t.t5KindSupplier}${d.supplier ? `: ${d.supplier}` : ""}` : t.t5KindReimb, src[d.source], eur(c, d.amountMinor), d.reference])} />
      )}
    </>
  );
}

/** Production only. The database compares the saved ledger with the documents behind it. */
function ServerCheckRow({ c }: { c: Ctx }) {
  const { t } = c;
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const check = async () => {
    setBusy(true); setMsg(null);
    try {
      const r = await c.store.serverCheck?.();
      if (r) setMsg({ ok: r.ok, text: r.ok ? fmt(t.t5SrvOk, { v: String(r.version) }) : fmt(t.t5SrvBad, { v: String(r.version), list: r.differences.map((d) => `${d.account} ${eur(c, d.ledgerMinor)} / ${eur(c, d.documentsMinor)}`).join(", ") }) });
    } catch { setMsg({ ok: false, text: t.t5SrvFail }); } finally { setBusy(false); }
  };
  return (
    <p>
      <button type="button" disabled={busy} onClick={() => void check()}>{t.t5SrvCheck}</button>{" "}
      {msg && <span role={msg.ok ? "status" : "alert"} className={msg.ok ? "okmsg" : "alert"}>{msg.text}</span>}
    </p>
  );
}
