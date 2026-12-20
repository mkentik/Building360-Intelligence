import { useState } from "react";
import { fmt } from "./i18n";
import { Empty, Feedback, Pill, Table, TextField, eur, useRun, type Ctx } from "./ui";

export function ProcurementScreen({ c }: { c: Ctx }) {
  const p = c.mods.procurement;
  const { run, error, ok } = useRun();
  const vendors = p.vendors(c.userId);
  const rfqs = p.rfqs(c.userId);
  const [sel, setSel] = useState(rfqs[0]?.id ?? "");
  const [just, setJust] = useState("");
  const r = rfqs.find((x) => x.id === sel);
  const sealed = r && r.status === "open" && c.book.currentDate <= r.deadline;
  const cmp = r && ["closed", "award_pending", "awarded"].includes(r.status) ? p.compare(c.userId, r.id) : null;
  const sav = r && r.status === "awarded" ? p.savings(c.userId, r.id) : null;
  const manage = c.can("rfq:manage");
  return (
    <section aria-labelledby="h-proc">
      <h1 id="h-proc">{c.t.procurementTitle}</h1>
      <p className="note">{c.t.noAutoContact}</p>
      <Feedback t={c.t} error={error} ok={ok} />
      <h2>{c.t.vendors}</h2>
      {vendors.length === 0 ? <Empty c={c} /> : <Table head={[c.t.name, c.t.category, c.t.status]} rows={vendors.map((v) => [v.name, v.categories.join(", "), c.t[`vs_${v.status}` as "vs_approved"]])} />}
      <h2>{c.t.rfqs}</h2>
      {rfqs.length === 0 ? <Empty c={c} /> : (
        <div className="split">
          <ul className="plain split-list" aria-label={c.t.rfqs}>
            {rfqs.map((x) => <li key={x.id}><button type="button" aria-pressed={sel === x.id} onClick={() => setSel(x.id)}>{x.title} · {c.t[`rfq_${x.status}` as "rfq_open"]}</button></li>)}
          </ul>
          {r && (
            <div className="split-detail">
              <h3>{r.title} <Pill text={c.t[`rfq_${r.status}` as "rfq_open"]} /></h3>
              <ul>{r.items.map((i) => <li key={i.id}>{i.description}: {i.qty} {i.unit}</li>)}</ul>
              {sealed && <p>{fmt(c.t.sealedUntil, { date: r.deadline })}</p>}
              {manage && r.status === "open" && <button type="button" onClick={() => run(() => { p.close(c.userId, r.id); }, c.t.rfq_closed)}>{c.t.closeRfq}</button>}
              {cmp && (
                <>
                  <h4>{c.t.compare}</h4>
                  <p className="note">{c.t.notAutoAward}</p>
                  <Table head={[c.t.rank, c.t.vendors, c.t.amount, fmt(c.t.totalCost, { years: String(cmp.years) }), c.t.warranty, c.t.startDays, c.t.flags, ""]} rows={cmp.rows.map((x) => [
                    x.rank || "-", x.vendor, eur(c, x.priceMinor), eur(c, x.totalCostMinor), `${x.warrantyMonths}m`, x.startDays, x.flags.join("; "),
                    manage && r.status === "closed" ? <button key="a" type="button" onClick={() => run(() => { p.requestAward(c.userId, r.id, x.quoteId, just); }, c.t.rfq_award_pending)}>{c.t.requestAward}</button> : "",
                  ])} />
                  {manage && r.status === "closed" && <TextField label={c.t.justification} value={just} onChange={setJust} />}
                </>
              )}
              {r.status === "award_pending" && c.can("award:approve") && r.award?.requestedBy !== c.userId && (
                <button type="button" onClick={() => run(() => { p.approveAward(c.userId, r.id); }, c.t.rfq_awarded)}>{c.t.approveAward}</button>
              )}
              {sav && <p>{c.t.savings}: {sav.verified ? `${eur(c, sav.savingsMinor)} (${sav.evidence ?? ""})` : c.t.notClaimed}</p>}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
