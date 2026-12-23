import { useState } from "react";
import { monthIndex, monthFromIndex } from "@b360/domain";
import { parseEuroToMinor } from "./eur";
import { fmt } from "./i18n";
import { FundForms } from "./RecordForms";
import { Feedback, Money, Pill, Select, Table, Tag, TextField, eur, lbl, useRun, type Ctx } from "./ui";

const nextIssue = (start: string, issued: string[], deadline: string): string | null => {
  for (let i = monthIndex(start); i <= monthIndex(deadline); i++) { const m = monthFromIndex(i); if (!issued.includes(m)) return m; }
  return null;
};

export function FundsScreen({ c }: { c: Ctx }) {
  const f = c.mods.funds;
  const { run, error, ok } = useRun();
  const funds = f.list(c.userId);
  const pos = f.position(c.userId);
  const projects = f.projects(c.userId);
  const transfers = f.transfers(c.userId);
  const capex = Object.entries(f.capexByYear(c.userId));
  const manage = c.can("fund:manage");
  const [evidence, setEvidence] = useState("");
  const [tr, setTr] = useState({ from: funds[0]?.id ?? "", to: funds[1]?.id ?? "", amount: "", reason: "" });
  const name = (id: string) => { const x = funds.find((y) => y.id === id); return x ? lbl(c, x.labels) : id; };
  return (
    <section aria-labelledby="h-funds">
      <h1 id="h-funds">{c.t.fundsTitle}</h1>
      <Feedback t={c.t} error={error} ok={ok} />
      <ul className="cards">
        {funds.map((x) => {
          const col = f.collections(c.userId, x.id);
          const pct = col.targetMinor > 0 ? Number((BigInt(Math.min(col.balanceMinor, col.targetMinor)) * 100n) / BigInt(col.targetMinor)) : 0;
          const next = nextIssue(x.startMonth, x.issuedMonths, x.deadline);
          const fc = f.forecast(c.userId, x.id, Math.max(1, monthIndex(x.deadline) - monthIndex(c.book.currentDate.slice(0, 7)) + 1));
          return (
            <li key={x.id} className="card">
              <strong>{lbl(c, x.labels)} <Pill text={c.t[`fs_${x.status}` as "fs_active"]} tone={x.status === "reached" ? "ok" : "neutral"} /></strong>
              <span>{c.t.fundBalance}: <Money c={c} minor={col.balanceMinor} /></span>
              <span>{c.t.fundAdjusted}: <Money c={c} minor={col.targetMinor} /></span>
              <progress max={100} value={pct} aria-label={`${lbl(c, x.labels)} ${pct}%`}>{pct}%</progress>
              <span className="note">{x.startMonth} {c.t.to} {x.deadline}</span>
              <span>{c.t.forecastTitle} <Tag c={c} label="Estimate" />: {c.t.reachesTarget} {fc.reachesTarget ?? c.t.notReached}{fc.shortfallAtDeadlineMinor > 0 ? `, ${c.t.shortfall} ${eur(c, fc.shortfallAtDeadlineMinor)}` : ""}</span>
              {manage && next && (
                <button type="button" onClick={() => run(() => { const r = f.issue(c.userId, x.id, next, `${next}-28`, `ui-fund-${x.id}-${next}`); return `${c.t.issued}: ${eur(c, r.amountMinor)}`; })}>
                  {fmt(c.t.issueContribution, { month: next })}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {manage && <FundForms c={c} />}
      <h2>{c.t.positionTitle}</h2>
      <dl className="sums">
        <dt>{c.t.cashTotal}</dt><dd>{eur(c, pos.cashMinor)}</dd>
        <dt>{c.t.restrictedCash}</dt><dd>{eur(c, pos.restrictedCashMinor)}</dd>
        <dt>{c.t.operatingCash}</dt><dd>{eur(c, pos.operatingCashMinor)}</dd>
        <dt>{c.t.receivables}</dt><dd>{eur(c, pos.receivablesMinor)}</dd>
        <dt>{c.t.supplierPayable}</dt><dd>{eur(c, pos.supplierPayableMinor)}</dd>
      </dl>
      <h2>{c.t.projectsTitle}</h2>
      {projects.map((p) => (
        <article key={p.id} className="form">
          <h3>{p.name}</h3>
          <p>{c.t.budget}: {eur(c, p.budgetMinor)} · {c.t.contractor}: {p.contractor} · {name(p.fundId)}</p>
          {manage && <TextField label={c.t.evidence} value={evidence} onChange={setEvidence} />}
          <Table head={[c.t.description, c.t.amount, c.t.dueDate, c.t.status, ""]} rows={p.milestones.map((m) => [
            m.name, eur(c, m.amountMinor), m.due, c.t[`ms_${m.status}` as "ms_paid"],
            manage && c.can("project:manage") && m.status === "planned"
              ? <button type="button" onClick={() => run(() => { f.payMilestone(c.userId, p.id, m.id, evidence); }, c.t.addedOk)}>{c.t.payMilestone}</button> : "",
          ])} />
        </article>
      ))}
      {capex.length > 0 && (<><h2>{c.t.capexTitle}</h2><Table head={[c.t.year, c.t.amount]} rows={capex.map(([y, v]) => [y, eur(c, v)])} /></>)}
      <h2>{c.t.transfersTitle}</h2>
      <p className="note">{c.t.differentApprover}</p>
      {transfers.length > 0 && <Table head={[c.t.fromFund, c.t.toFund, c.t.amount, c.t.reason, c.t.status, ""]} rows={transfers.map((x) => [
        name(x.from), name(x.to), eur(c, x.amountMinor), x.reason, c.t[`tr_${x.status}` as "tr_pending"],
        x.status === "pending" && c.can("fund:approve") && x.requestedBy !== c.userId
          ? <span className="actions"><button type="button" onClick={() => run(() => { f.approveTransfer(c.userId, x.id); }, c.t.tr_executed)}>{c.t.approve}</button><button type="button" onClick={() => run(() => { f.rejectTransfer(c.userId, x.id, "Rejected in review"); }, c.t.tr_rejected)}>{c.t.reject}</button></span> : "",
      ])} />}
      {manage && funds.length > 1 && (
        <form className="form" onSubmit={(e) => { e.preventDefault(); run(() => { const a = parseEuroToMinor(tr.amount); if (a === null) throw new Error(c.t.amountInvalid); f.requestTransfer(c.userId, { from: tr.from, to: tr.to, amountMinor: a, reason: tr.reason }); }, c.t.tr_pending); }}>
          <h3>{c.t.requestTransfer}</h3>
          <Select label={c.t.fromFund} value={tr.from} onChange={(v) => setTr({ ...tr, from: v })} options={funds.map((x) => ({ value: x.id, label: lbl(c, x.labels) }))} />
          <Select label={c.t.toFund} value={tr.to} onChange={(v) => setTr({ ...tr, to: v })} options={funds.map((x) => ({ value: x.id, label: lbl(c, x.labels) }))} />
          <TextField label={c.t.amount} value={tr.amount} onChange={(v) => setTr({ ...tr, amount: v })} inputMode="decimal" />
          <TextField label={c.t.reason} value={tr.reason} onChange={(v) => setTr({ ...tr, reason: v })} />
          <button type="submit">{c.t.requestTransfer}</button>
        </form>
      )}
    </section>
  );
}
