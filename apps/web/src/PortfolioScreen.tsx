import { useState } from "react";
import { Empty, Feedback, Pill, Table, TextField, eur, useRun, type Ctx } from "./ui";

export function PortfolioScreen({ c }: { c: Ctx }) {
  const pf = c.store.portfolio();
  const { run, error, ok } = useRun();
  const [brand, setBrand] = useState({ name: pf?.state.branding.displayName ?? "", primary: pf?.state.branding.primary ?? "#1f5f8b" });
  const [tokName, setTokName] = useState("Reporting tool");
  const [secret, setSecret] = useState<string | null>(null);
  if (!pf) return <Empty c={c} />;
  const cons = pf.consolidated(c.userId);
  const admin = c.can("org:portfolio");
  const books = c.store.books();
  return (
    <section aria-labelledby="h-pf">
      <h1 id="h-pf">{c.t.portfolioTitle}: {pf.state.branding.displayName}</h1>
      <Feedback t={c.t} error={error} ok={ok} />
      <ul className="cards">
        <li className="card"><span className="label">{c.t.buildings}</span><strong>{cons.buildings}</strong></li>
        <li className="card"><span className="label">{c.t.units}</span><strong>{cons.units}</strong></li>
        <li className="card"><span className="label">{c.t.billed}</span><strong>{eur(c, cons.billedMinor)}</strong></li>
        <li className="card"><span className="label">{c.t.outstanding}</span><strong>{eur(c, cons.outstandingMinor)}</strong></li>
      </ul>
      <Table head={[c.t.building, c.t.units, c.t.billed, c.t.collected, c.t.outstanding, ""]} rows={cons.rows.map((r) => [
        r.name, r.units, eur(c, r.billedMinor), eur(c, r.collectedMinor), eur(c, r.outstandingMinor),
        <button key="o" type="button" onClick={() => c.store.setBuilding(books.findIndex((b) => b.info().buildingId === r.buildingId))}>{c.t.switchTo}</button>,
      ])} />
      {admin && (
        <>
          <button type="button" onClick={() => run(() => { const j = pf.bulk(c.userId, "reconcile-check", (b) => (b.reconcile(c.userId).ok ? "reconciled" : "problems")); c.store.touch(); return `${c.t.jobDone}: ${j.items.map((i) => `${i.buildingId} ${i.status}`).join(", ")}`; })}>{c.t.bulkRun}</button>
          <h2>{c.t.staff}</h2>
          <Table head={[c.t.name, c.t.title, c.t.buildings]} rows={pf.state.staff.map((s) => [s.userId, s.title, s.buildingIds.join(", ")])} />
          <h2>{c.t.branding}</h2>
          <form className="form" onSubmit={(e) => { e.preventDefault(); run(() => { pf.setBranding(c.userId, { ...pf.state.branding, displayName: brand.name, primary: brand.primary }); c.store.touch(); }, c.t.addedOk); }}>
            <TextField label={c.t.displayName} value={brand.name} onChange={(v) => setBrand({ ...brand, name: v })} />
            <TextField label={c.t.primaryColor} value={brand.primary} onChange={(v) => setBrand({ ...brand, primary: v })} />
            <button type="submit">{c.t.save}</button>
          </form>
          <h2>{c.t.apiTokens}</h2>
          <Table head={[c.t.name, "Prefix", c.t.status, ""]} rows={pf.state.tokens.map((t) => [t.name, `${t.prefix}…`, t.revoked ? <Pill key="r" text={c.t.revoked} tone="bad" /> : t.expires.slice(0, 10),
            t.revoked ? "" : <button key="v" type="button" onClick={() => run(() => { pf.revokeToken(c.userId, t.id); c.store.touch(); }, c.t.revoked)}>{c.t.revoke}</button>])} />
          <div className="form">
            <TextField label={c.t.tokenName} value={tokName} onChange={setTokName} />
            <button type="button" onClick={() => run(() => { const r = pf.createToken(c.userId, tokName, ["read:summary"], pf.buildingIds(), 30); setSecret(r.token); c.store.touch(); }, c.t.addedOk)}>{c.t.createToken}</button>
            {secret && <p role="status"><strong>{c.t.tokenOnce}</strong> <code>{secret}</code></p>}
          </div>
        </>
      )}
    </section>
  );
}
