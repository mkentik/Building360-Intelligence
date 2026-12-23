import type { Action } from "@b360/domain";
import { eur, type Ctx } from "./ui";

const CFG: Action[] = ["service:manage", "expense:draft", "period:preview", "building:configure", "ledger:read", "statement:read:any"];

export function Home({ c }: { c: Ctx }) {
  const can = c.can;
  const cfg = CFG.some(can) ? c.book.viewConfig(c.userId) : null;
  const today = c.book.currentDate;
  const terms = cfg?.managerTerms ?? [];
  const now = terms.find((x) => x.startsInclusive <= today && today < x.endsExclusive);
  const next = [...terms].filter((x) => x.startsInclusive > today).sort((a, b) => (a.startsInclusive < b.startsInclusive ? -1 : 1))[0];
  const summary = can("summary:read") ? c.book.summary(c.userId) : null;
  const balances = can("statement:read:any") ? c.book.unitBalances(c.userId) : [];
  const own = can("statement:read:own") || can("statement:read:any") ? c.ownUnits.map((unit) => ({ unit, ...c.book.unitBalanceFor(c.userId, unit) })) : [];
  const drafts = can("expense:draft") ? c.book.expenses(c.userId).filter((e) => e.status === "draft").length : null;
  const nothing = !summary && own.length === 0 && balances.length === 0;
  return (
    <section aria-labelledby="h-home">
      <h1 id="h-home">{c.t.homeTitle}</h1>
      {own.map((b) => (
        <div className="card" role="group" key={b.unit} aria-label={own.length > 1 ? `${c.t.yourBalance} (${b.unit})` : c.t.yourBalance}>
          <span className="label">{c.t.yourBalance} ({b.unit})</span>
          <strong className="big">{b.outstandingMinor === 0 ? c.t.settled : `${c.t.owed}: ${eur(c, b.outstandingMinor)}`}</strong>
          {b.creditMinor > 0 && <span>{c.t.credit}: {eur(c, b.creditMinor)}</span>}
        </div>
      ))}
      {cfg && (
        <ul className="cards">
          <li className="card"><span className="label">{c.t.managerNow}</span><strong>{now?.holder ?? "-"}</strong></li>
          <li className="card"><span className="label">{c.t.managerNext}</span><strong>{next ? `${next.holder} (${next.startsInclusive})` : "-"}</strong></li>
          {drafts !== null && <li className="card"><span className="label">{c.t.draftsWaiting}</span><strong>{drafts}</strong></li>}
        </ul>
      )}
      {summary && (
        <>
          <ul className="cards">
            <li className="card"><span className="label">{c.t.billed}</span><strong>{eur(c, summary.billedMinor)}</strong></li>
            <li className="card"><span className="label">{c.t.collected}</span><strong>{eur(c, summary.collectedMinor)}</strong></li>
            <li className="card"><span className="label">{c.t.outstanding}</span><strong>{eur(c, summary.outstandingMinor)}</strong></li>
            <li className="card"><span className="label">{c.t.periods}</span><strong>{summary.publishedPeriods}</strong></li>
          </ul>
          {balances.length === 0 && <p className="note">{c.t.aggregateOnly}</p>}
        </>
      )}
      {balances.length > 0 && (
        <>
          <h2>{c.t.unitBalances}</h2>
          <ul className="cards">
            {balances.map((b) => (
              <li className="card row" key={b.unit}>
                <strong>{b.unit}</strong>
                <span>{b.creditMinor > 0 ? `${c.t.credit} ${eur(c, b.creditMinor)}` : ""}</span>
                <span className="amount">{eur(c, b.outstandingMinor)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {nothing && <p>{c.userId === "con" ? c.t.contractorNote : c.userId === "ops" ? c.t.opsNote : c.t.noAccess}</p>}
    </section>
  );
}
