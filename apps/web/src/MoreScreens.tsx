import { useState } from "react";
import type { RuleInput, RuleVersion, Service } from "@b360/domain";
import { Feedback, Field, Sub, eur, lbl, useRun, type Ctx } from "./ui";
import { equalRule, mixedRule, sharesRule } from "./seed";
import { ConfigPanel, PlanPanel } from "./SettingsScreens";
import { SecurityPanel } from "./SecurityScreen";

type Kind = "equal" | "shares" | "mixed";
const kindOf = (r: RuleVersion): Kind => (r.split.kind === "mixed" ? "mixed" : r.split.kind === "single" && r.split.method.kind === "weighted" ? "shares" : "equal");

function RuleForm({ c, base, onDone, serviceId }: { c: Ctx; base?: Service; onDone: () => void; serviceId?: string }) {
  const { error, ok, run } = useRun();
  const cfg = c.book.viewConfig(c.userId);
  const total = cfg.units.reduce((a, u) => a + (u.weights["mil"] ?? 0), 0);
  const [id, setId] = useState("");
  const [el, setEl] = useState("");
  const [en, setEn] = useState("");
  const [category, setCategory] = useState("operations");
  const [payableTo, setPayableTo] = useState<"supplier" | "manager">("supplier");
  const [kind, setKind] = useState<Kind>("equal");
  const [from, setFrom] = useState(base ? "" : "2027-01-01");
  const [excludeMgr, setExcludeMgr] = useState(false);
  const [ex, setEx] = useState<string[]>([]);
  const [exReason, setExReason] = useState("");
  const [evidence, setEvidence] = useState("");
  const build = (): RuleInput => {
    const over = { effectiveFrom: from, evidence, excludeManagerUnits: excludeMgr, exclusions: ex.map((unit) => ({ unit, reason: exReason })) };
    return kind === "equal" ? equalRule(over) : kind === "shares" ? sharesRule(total, over) : mixedRule(total, over);
  };
  return (
    <form className="form" onSubmit={(e) => {
      e.preventDefault();
      run(() => {
        if (base) c.book.addRuleVersion(c.userId, base.id, build());
        else c.book.defineService(c.userId, { id: serviceId ?? id, labels: { el, en }, category, payer: "owner", payableTo, rule: build() });
        onDone();
      }, c.t.addedOk);
    }}>
      <h3>{base ? `${c.t.addRule}: ${lbl(c, base.labels)}` : c.t.addService}</h3>
      {!base && <>
        <Field label={c.t.serviceId}>{(i) => <input id={i} value={id} onChange={(e) => setId(e.target.value)} required />}</Field>
        <Field label={c.t.labelEl}>{(i) => <input id={i} value={el} onChange={(e) => setEl(e.target.value)} required lang="el" />}</Field>
        <Field label={c.t.labelEn}>{(i) => <input id={i} value={en} onChange={(e) => setEn(e.target.value)} required lang="en" />}</Field>
        <Field label={c.t.category}>{(i) => <input id={i} value={category} onChange={(e) => setCategory(e.target.value)} required />}</Field>
        <Field label={c.t.payableTo}>{(i) => <select id={i} value={payableTo} onChange={(e) => setPayableTo(e.target.value as "supplier" | "manager")}><option value="supplier">{c.t.to_supplier}</option><option value="manager">{c.t.to_manager}</option></select>}</Field>
      </>}
      <Field label={c.t.method}>{(i) => (
        <select id={i} value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
          <option value="equal">{c.t.split_equal}</option><option value="shares">{c.t.split_shares}</option><option value="mixed">{c.t.split_mixed}</option>
        </select>)}</Field>
      <Field label={c.t.effectiveFrom}>{(i) => <input id={i} value={from} onChange={(e) => setFrom(e.target.value)} placeholder="2027-03-01" required />}</Field>
      <Field label={c.t.evidence}>{(i) => <input id={i} value={evidence} onChange={(e) => setEvidence(e.target.value)} required />}</Field>
      <label className="check"><input type="checkbox" checked={excludeMgr} onChange={(e) => setExcludeMgr(e.target.checked)} /> {c.t.excludeManager}</label>
      <fieldset><legend>{c.t.exclusionUnits}</legend>
        {cfg.units.map((u) => (
          <label className="check" key={u.code}><input type="checkbox" checked={ex.includes(u.code)} onChange={(e) => setEx(e.target.checked ? [...ex, u.code] : ex.filter((x) => x !== u.code))} /> {u.code}</label>
        ))}
      </fieldset>
      {ex.length > 0 && <Field label={c.t.exclusionReason}>{(i) => <input id={i} value={exReason} onChange={(e) => setExReason(e.target.value)} required />}</Field>}
      <Feedback t={c.t} error={error} ok={ok} />
      <button type="submit">{base ? c.t.addRule : c.t.addService}</button>
    </form>
  );
}

export function Services({ c }: { c: Ctx }) {
  const { error, run } = useRun();
  const [adding, setAdding] = useState<string | null>(null);
  const cfg = c.book.viewConfig(c.userId);
  const canEdit = c.can("service:manage");
  return (
    <section aria-labelledby="h-svc">
      <h2 id="h-svc">{c.t.servicesTitle}</h2>
      <Feedback t={c.t} error={error} ok={null} />
      <ul className="cards">
        {cfg.services.map((s) => {
          const r = [...s.rules].sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? -1 : 1)).at(-1) as RuleVersion;
          return (
            <li className="card" key={s.id}>
              <strong>{lbl(c, s.labels)} <span className="note">({s.id})</span></strong>
              <span>{s.enabled ? c.t.enabled : c.t.disabled} · {c.t[`to_${s.payableTo}` as "to_supplier"]}</span>
              <span className="note">{c.t.currentRule}: {c.t[`split_${kindOf(r)}` as "split_equal"]} · {c.t.from} {r.effectiveFrom}{r.excludeManagerUnits ? ` · ${c.t.excludeManager}` : ""}</span>
              {canEdit && (
                <span className="actions">
                  <button type="button" onClick={() => run(() => c.book.setServiceEnabled(c.userId, s.id, !s.enabled))}>{s.enabled ? c.t.disable : c.t.enable}</button>
                  {c.can("rule:approve") && <button type="button" onClick={() => setAdding(adding === s.id ? null : s.id)}>{c.t.addRule}</button>}
                </span>
              )}
              {adding === s.id && <RuleForm c={c} base={s} onDone={() => setAdding(null)} />}
            </li>
          );
        })}
      </ul>
      {canEdit && c.can("rule:approve") && <RuleForm c={c} onDone={() => undefined} />}
    </section>
  );
}

export function LedgerAudit({ c }: { c: Ctx }) {
  const canLedger = c.can("ledger:read");
  const canAudit = c.can("audit:read");
  const tb = canLedger ? c.book.trialBalance(c.userId) : null;
  const rec = canLedger ? c.book.reconcile(c.userId) : null;
  const audit = canAudit ? [...c.book.auditLog(c.userId)].slice(-15).reverse() : [];
  return (
    <section aria-labelledby="h-led">
      <h2 id="h-led">{c.t.ledgerTitle}</h2>
      {rec && <p role="status">{rec.ok ? c.t.reconcileOk : `${c.t.reconcileBad}: ${rec.problems.join("; ")}`}</p>}
      {tb && (
        <>
          <p>{c.t.journalCount}: {c.book.journals(c.userId).length} · {c.t.trial}: {tb.balanced ? c.t.balanced : "!"}</p>
          <div className="tablewrap"><table>
            <caption>{c.t.trial}</caption>
            <thead><tr><th scope="col">{c.t.account}</th><th scope="col">{c.t.debit}</th><th scope="col">{c.t.creditCol}</th></tr></thead>
            <tbody>{tb.accounts.map((a) => <tr key={a.account}><th scope="row">{a.account}</th><td>{eur(c, a.debit)}</td><td>{eur(c, a.credit)}</td></tr>)}</tbody>
          </table></div>
        </>
      )}
      {canAudit && (
        <>
          <h3>{c.t.auditTitle}</h3>
          <ul className="cards">
            {audit.map((a) => (
              <li className="card" key={a.seq}>
                <strong>#{a.seq} {a.action}</strong>
                <span>{a.userId} · {a.outcome === "denied" ? c.t.denied : c.t.okOutcome}{a.entity ? ` · ${a.entity}` : ""}</span>
                {a.detail && <span className="note">{Object.entries(a.detail).map(([k, v]) => `${k}=${v}`).join(", ")}</span>}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

export function More({ c, onReset }: { c: Ctx; onReset?: (() => void) | undefined }) {
  const can = c.can;
  const items = [
    ...(can("service:manage") || can("period:preview") ? [{ id: "services", label: c.t.servicesTitle }] : []),
    ...(can("ledger:read") || can("audit:read") ? [{ id: "ledger", label: c.t.ledgerTitle }] : []),
    ...(can("building:configure") ? [{ id: "config", label: c.t.configTitle }] : []),
    ...(can("subscription:manage") || can("usage:read") ? [{ id: "plan", label: c.t.planTitle }] : []),
    { id: "security", label: c.t.securityTitle },
    { id: "status", label: c.t.statusTitle },
  ];
  const [sub, setSub] = useState(items[0]?.id ?? "status");
  const [confirm, setConfirm] = useState(false);
  const active = items.some((i) => i.id === sub) ? sub : "status";
  return (
    <section aria-labelledby="h-more">
      <h1 id="h-more">{c.t.tabMore}</h1>
      <Sub items={items} value={active} onChange={setSub} label={c.t.tabMore} />
      {active === "services" && <Services c={c} />}
      {active === "ledger" && <LedgerAudit c={c} />}
      {active === "config" && <ConfigPanel c={c} />}
      {active === "plan" && <PlanPanel c={c} />}
      {active === "security" && <SecurityPanel c={c} />}
      {active === "status" && (
        <section aria-labelledby="h-status">
          <h2 id="h-status">{c.t.statusTitle}</h2>
          <p>{c.t.statusText}</p>
          <h3>{c.t.gapsTitle}</h3>
          <ul><li>{c.t.gap1}</li><li>{c.t.gap2}</li><li>{c.t.gap3}</li><li>{c.t.gap4}</li></ul>
          {onReset && !confirm && <button type="button" onClick={() => setConfirm(true)}>{c.t.resetDemo}</button>}
          {onReset && confirm && (
            <div role="group" aria-label={c.t.resetDemo} className="confirm">
              <p>{c.t.resetConfirm}</p>
              <button type="button" onClick={() => { setConfirm(false); onReset?.(); }}>{c.t.confirm}</button>
              <button type="button" onClick={() => setConfirm(false)}>{c.t.cancel}</button>
            </div>
          )}
        </section>
      )}
    </section>
  );
}
