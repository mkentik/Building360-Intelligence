import { useState } from "react";
import { MockAiProvider, analyzeInvoiceText, findAnomalies, findDuplicates, forecastExpenses, healthScore, help, recommendations, runAi, type Finding } from "@b360/domain";
import { Empty, Feedback, Pill, Table, Tag, eur, useRun, type Ctx } from "./ui";

const provider = new MockAiProvider();

export function InsightsScreen({ c }: { c: Ctx }) {
  const { run, error, ok } = useRun();
  const [q, setQ] = useState("");
  const [answer, setAnswer] = useState<{ answer: string; label: string } | null>(null);
  const [text, setText] = useState("");
  const [ai, setAi] = useState<{ text: string; label: string; injectionFlagged: boolean; invoice: ReturnType<typeof analyzeInvoiceText> } | null>(null);
  const staff = c.can("expense:draft") || c.can("ledger:read");
  const sub = c.store.sub();
  const aiAllowed = c.can("ai:use") && sub.entitled("ai");

  let health: ReturnType<typeof healthScore> | null = null;
  let findings: Finding[] = [];
  let forecast: ReturnType<typeof forecastExpenses> = [];
  if (staff && c.can("summary:read")) {
    const s = c.book.summary(c.userId);
    const funds = c.can("fund:read") ? c.mods.funds.list(c.userId) : [];
    const reserve = funds.reduce((a, f) => a + c.book.fundBalance(f.id), 0);
    const target = funds.reduce((a, f) => a + c.mods.funds.adjustedTarget(f), 0);
    const due = c.mods.maintenance.due(c.book.currentDate);
    const balances = c.can("statement:read:any") ? c.book.unitBalances(c.userId) : [];
    const incidents = c.mods.community.incidents(c.userId).filter((i) => i.status === "open" || i.status === "in_progress").length;
    health = healthScore({ collectedMinor: s.collectedMinor, billedMinor: s.billedMinor, overdueUnits: balances.filter((b) => b.outstandingMinor > 0).length, units: c.book.unitCodes().length, reserveMinor: reserve, reserveTargetMinor: target, overdueMaintenance: due.filter((d) => d.overdue).length, openIncidents: incidents });
    const rfqs = c.can("quote:read") ? c.mods.procurement.rfqs(c.userId) : [];
    findings = [
      ...(c.can("expense:draft") ? [...findDuplicates(c.book, c.userId), ...findAnomalies(c.book, c.userId)] : []),
      ...recommendations({ overduePlans: due.filter((d) => d.overdue).map((d) => d.plan.task), expiringContracts: c.mods.maintenance.alerts(c.book.currentDate).filter((a) => a.kind === "contract-expiry").map((a) => a.text), rfqsWithOneQuote: rfqs.filter((r) => r.status === "closed" && ((q) => (Array.isArray(q) ? q.length : q.count))(c.mods.procurement.quotes(c.userId, r.id)) === 1).map((r) => r.title) }),
    ];
    forecast = c.can("expense:draft") ? forecastExpenses(c.book, c.userId) : [];
  }
  return (
    <section aria-labelledby="h-ins">
      <h1 id="h-ins">{c.t.insightsTitle}</h1>
      <Feedback t={c.t} error={error} ok={ok} />
      {health && (
        <>
          <h2>{c.t.healthScore}: {health.score}/100 <Tag c={c} label={health.label} /></h2>
          <Table head={[c.t.kind, "%", "w"]} rows={health.factors.map((f) => [c.t[`f_${f.name}` as "f_collection"], f.score, f.weight])} />
          <h2>{c.t.findings}</h2>
          {findings.length === 0 ? <Empty c={c} text={c.t.noFindings} /> : <ul className="plain">{findings.map((f, i) => <li key={i} className="card"><span><Pill text={f.severity} tone={f.severity === "high" ? "bad" : f.severity === "warning" ? "warn" : "neutral"} /> <Tag c={c} label={f.label} /></span>{f.text}</li>)}</ul>}
          {forecast.length > 0 && (<><h2>{c.t.forecastNext} <Tag c={c} label="Estimate" /></h2><Table head={[c.t.service, c.t.amount]} rows={forecast.map((f) => [f.serviceId, eur(c, f.nextMonthMinor)])} /></>)}
        </>
      )}
      <h2>{c.t.helpTitle} <Tag c={c} label="Rule-based" /></h2>
      <form className="actions" onSubmit={(e) => { e.preventDefault(); setAnswer(help(q, c.locale)); }}>
        <label htmlFor="helpq" className="sr-only">{c.t.ask}</label>
        <input id="helpq" value={q} onChange={(e) => setQ(e.target.value)} placeholder={c.t.ask} />
        <button type="submit">{c.t.ask}</button>
      </form>
      {answer && <p role="status">{answer.answer}</p>}
      <h2>{c.t.aiTitle} <Tag c={c} label="Simulated" /></h2>
      <p className="note">{c.t.aiNoAuthority}</p>
      {!aiAllowed ? <p>{c.t.aiOff}</p> : (
        <>
          <label htmlFor="aiin" className="label">{c.t.aiInput}</label>
          <textarea id="aiin" rows={5} value={text} onChange={(e) => setText(e.target.value)} />
          <button type="button" onClick={() => run(() => {
            const r = runAi(sub, provider, `ui-${c.book.newId("AI")}`, "summary", text);
            setAi({ ...r, invoice: analyzeInvoiceText(text) });
            c.store.touch();
          })}>{c.t.runAi}</button>
          {ai && (
            <div className="card" role="status">
              <span><Tag c={c} label={ai.label} /></span>
              <p>{ai.text}</p>
              {ai.injectionFlagged && <p className="alert">{c.t.injectionFlagged}</p>}
              <strong>{c.t.invoiceFields} <Tag c={c} label={ai.invoice.label} /></strong>
              <dl className="sums">
                <dt>{c.t.total}</dt><dd>{ai.invoice.totalMinor === null ? "-" : eur(c, ai.invoice.totalMinor)}</dd>
                <dt>VAT %</dt><dd>{ai.invoice.vatPercent ?? "-"}</dd>
                <dt>{c.t.date}</dt><dd>{ai.invoice.date ?? "-"}</dd>
                <dt>{c.t.reference}</dt><dd>{ai.invoice.invoiceRef ?? "-"}</dd>
              </dl>
            </div>
          )}
        </>
      )}
    </section>
  );
}
