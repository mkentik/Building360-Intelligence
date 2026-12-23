import { useState } from "react";
import type { Method, RuleInput, RuleVersion, Service } from "@b360/domain";
import { Feedback, Field, Select, Sub, TextField, eur, lbl, useRun, type Ctx } from "./ui";
import { fmt } from "./i18n";
import { equalRule, mixedRule, sharesRule } from "./seed";
import { ConfigPanel, PlanPanel } from "./SettingsScreens";
import { OccupancyPanel } from "./RecordForms";
import { AutomationPanel } from "./AutomationScreen";
import { SecurityPanel } from "./SecurityScreen";

type Kind = "equal" | "shares" | "weight" | "mixed" | "same";
const isWeighted = (m: Method, w?: string) => m.kind === "weighted" && (w === undefined || m.weight === w);
/** "same" is a rule that this form cannot describe (fixed part, amounts per unit, other mixes). It is shown as it is and never renamed to "equal". */
const kindOf = (r: Pick<RuleVersion, "split">): Kind => {
  const s = r.split;
  if (s.kind === "single") return s.method.kind === "equal" ? "equal" : isWeighted(s.method, "mil") ? "shares" : "weight";
  if (s.kind === "mixed" && s.components.length === 2 && s.components.every((x) => x.parts === s.components[0]?.parts) && s.components.some((x) => x.method.kind === "equal") && s.components.some((x) => isWeighted(x.method, "mil"))) return "mixed";
  return "same";
};
const weightOf = (r: RuleVersion): string => (r.split.kind === "single" && r.split.method.kind === "weighted" ? r.split.method.weight : "");
const latest = (s: Service): RuleVersion => [...s.rules].sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? -1 : 1)).at(-1) as RuleVersion;
const weightLabel = (c: Ctx, w: string) => (w.startsWith("measured:") ? fmt(c.t.o6Meter, { name: w.slice(9) }) : w);
const kindLabel = (c: Ctx, r: RuleVersion): string => {
  const k = kindOf(r);
  return k === "weight" ? `${c.t.o6Weight}: ${weightLabel(c, weightOf(r))}` : k === "same" ? c.t.o6Special : c.t[`split_${k}`];
};

function RuleForm({ c, base, onDone, serviceId }: { c: Ctx; base?: Service; onDone: () => void; serviceId?: string }) {
  const { error, ok, run } = useRun();
  const cfg = c.book.viewConfig(c.userId);
  const codes = cfg.units.map((u) => u.code);
  const start = base ? latest(base) : undefined;
  // Shares that every unit has, plus measurements that an existing rule already uses.
  const names = [...new Set(cfg.units.flatMap((u) => Object.keys(u.weights)))].filter((w) => w !== "mil" && cfg.units.every((u) => Number.isSafeInteger(u.weights[w]) && (u.weights[w] as number) >= 0));
  const weights = [...new Set([...names, ...cfg.services.flatMap((s) => s.rules.map(weightOf)).filter((w) => w.startsWith("measured:"))])];
  const [id, setId] = useState("");
  const [el, setEl] = useState("");
  const [en, setEn] = useState("");
  const [category, setCategory] = useState("operations");
  const [payableTo, setPayableTo] = useState<"supplier" | "manager">("supplier");
  const [payer, setPayer] = useState<"owner" | "tenant">("owner");
  const [copied, setCopied] = useState("");
  const [src, setSrc] = useState<RuleVersion | undefined>(start);
  const [from, setFrom] = useState(base ? "" : `${c.book.currentDate.slice(0, 4)}-01-01`);
  const [evidence, setEvidence] = useState("");
  const fields = (r?: RuleVersion) => ({
    kind: r ? kindOf(r) : ("equal" as Kind), weight: r && kindOf(r) === "weight" ? weightOf(r) : (weights[0] ?? ""),
    part: r?.participants ?? codes, ex: r?.exclusions.map((x) => x.unit) ?? [], exReason: [...new Set(r?.exclusions.map((x) => x.reason) ?? [])].join("; "),
    excludeMgr: r?.excludeManagerUnits ?? false,
    total: null as string | null, // null = the form works it out
  });
  const [f, setF] = useState(() => fields(start));
  const inRule = f.part.filter((u) => !f.ex.includes(u));
  // The manager's unit changes with each term, so a rule that leaves it out has no fixed total.
  const autoTotal = (f.kind === "shares" || f.kind === "mixed") && !f.excludeMgr ? String(cfg.units.filter((u) => inRule.includes(u.code)).reduce((a, u) => a + (u.weights["mil"] ?? 0), 0)) : "";
  const total = f.total ?? autoTotal;
  const usesShares = f.kind === "shares" || f.kind === "mixed" || f.kind === "weight";
  const build = (): RuleInput => {
    if (usesShares && total !== "" && !/^[0-9]{1,9}$/.test(total)) throw new Error(c.t.o6BadTotal);
    const over: Partial<RuleInput> = {
      effectiveFrom: from, evidence, excludeManagerUnits: f.excludeMgr, exclusions: f.ex.map((unit) => ({ unit, reason: f.exReason })),
      ...(f.part.length < codes.length ? { participants: codes.filter((u) => f.part.includes(u)) } : {}),
      ...(src ? { midPeriod: src.midPeriod, rotateRemainder: src.rotateRemainder } : {}),
    };
    if (f.kind === "equal") return equalRule(over);
    if (f.kind === "same" && src) return equalRule({ ...over, split: src.split, denominator: src.denominator });
    const denominator = total === "" ? { kind: "eligible" as const } : { kind: "fixedTotal" as const, total: Number(total) };
    if (f.kind === "weight") return equalRule({ ...over, split: { kind: "single", method: { kind: "weighted", weight: f.weight } }, denominator });
    return (f.kind === "shares" ? sharesRule : mixedRule)(0, { ...over, denominator });
  };
  const copy = (sid: string) => {
    setCopied(sid);
    const s = cfg.services.find((x) => x.id === sid);
    const r = s && latest(s);
    setSrc(r); setF(fields(r));
    if (s) { setCategory(s.category); setPayableTo(s.payableTo); setPayer(s.payer); }
  };
  const toggle = (list: string[], u: string, on: boolean) => (on ? [...list, u] : list.filter((x) => x !== u));
  return (
    <form className="form" onSubmit={(e) => {
      e.preventDefault();
      run(() => {
        if (base) c.book.addRuleVersion(c.userId, base.id, build());
        else c.book.defineService(c.userId, { id: serviceId ?? id, labels: { el, en }, category, payer, payableTo, rule: build() });
        onDone();
      }, c.t.addedOk);
    }}>
      <h3>{base ? `${c.t.addRule}: ${lbl(c, base.labels)}` : c.t.addService}</h3>
      {!base && <>
        {cfg.services.length > 0 && <Select label={c.t.o6Copy} value={copied} onChange={copy} options={[{ value: "", label: c.t.o6None }, ...cfg.services.map((s) => ({ value: s.id, label: lbl(c, s.labels) }))]} />}
        <Field label={c.t.serviceId}>{(i) => <input id={i} value={id} onChange={(e) => setId(e.target.value)} required />}</Field>
        <Field label={c.t.labelEl}>{(i) => <input id={i} value={el} onChange={(e) => setEl(e.target.value)} required lang="el" />}</Field>
        <Field label={c.t.labelEn}>{(i) => <input id={i} value={en} onChange={(e) => setEn(e.target.value)} required lang="en" />}</Field>
        <Field label={c.t.category}>{(i) => <input id={i} value={category} onChange={(e) => setCategory(e.target.value)} required />}</Field>
        <Select label={c.t.payer} value={payer} onChange={(v) => setPayer(v as "owner" | "tenant")} options={[{ value: "owner", label: c.t.payer_owner }, { value: "tenant", label: c.t.payer_tenant }]} />
        <Field label={c.t.payableTo}>{(i) => <select id={i} value={payableTo} onChange={(e) => setPayableTo(e.target.value as "supplier" | "manager")}><option value="supplier">{c.t.to_supplier}</option><option value="manager">{c.t.to_manager}</option></select>}</Field>
      </>}
      <Select label={c.t.method} value={f.kind} onChange={(v) => setF({ ...f, kind: v as Kind, total: null })} options={[
        { value: "equal", label: c.t.split_equal }, { value: "shares", label: c.t.split_shares }, { value: "mixed", label: c.t.split_mixed },
        ...(weights.length > 0 ? [{ value: "weight", label: c.t.o6Weight }] : []), ...(src && kindOf(src) === "same" ? [{ value: "same", label: c.t.o6Same }] : []),
      ]} />
      {f.kind === "weight" && <Select label={c.t.o6WeightPick} value={f.weight} onChange={(v) => setF({ ...f, weight: v })} options={weights.map((w) => ({ value: w, label: weightLabel(c, w) }))} />}
      <Field label={c.t.effectiveFrom}>{(i) => <input id={i} value={from} onChange={(e) => setFrom(e.target.value)} placeholder="2027-03-01" required />}</Field>
      <Field label={c.t.evidence}>{(i) => <input id={i} value={evidence} onChange={(e) => setEvidence(e.target.value)} required />}</Field>
      <fieldset><legend>{c.t.o6Participants}</legend>
        {codes.map((u) => <label className="check" key={u}><input type="checkbox" checked={f.part.includes(u)} onChange={(e) => setF({ ...f, part: toggle(f.part, u, e.target.checked) })} /> {u}</label>)}
      </fieldset>
      <label className="check"><input type="checkbox" checked={f.excludeMgr} onChange={(e) => setF({ ...f, excludeMgr: e.target.checked })} /> {c.t.excludeManager}</label>
      <fieldset><legend>{c.t.exclusionUnits}</legend>
        {codes.map((u) => <label className="check" key={u}><input type="checkbox" checked={f.ex.includes(u)} onChange={(e) => setF({ ...f, ex: toggle(f.ex, u, e.target.checked) })} /> {u}</label>)}
      </fieldset>
      {f.ex.length > 0 && <Field label={c.t.exclusionReason}>{(i) => <input id={i} value={f.exReason} onChange={(e) => setF({ ...f, exReason: e.target.value })} required />}</Field>}
      <p className="note">{fmt(c.t.o6Count, { n: String(inRule.length), total: String(codes.length) })}</p>
      {usesShares && <>
        <TextField label={c.t.o6Total} value={total} onChange={(v) => setF({ ...f, total: v.trim() })} inputMode="numeric" />
        <p className="note">{c.t.o6TotalHelp}</p>
      </>}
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
          const r = latest(s);
          return (
            <li className="card" key={s.id}>
              <strong>{lbl(c, s.labels)} <span className="note">({s.id})</span></strong>
              <span>{s.enabled ? c.t.enabled : c.t.disabled} · {c.t.payer}: {c.t[`payer_${s.payer}`]} · {c.t.payableTo}: {c.t[`to_${s.payableTo}`]}</span>
              <span className="note">{c.t.currentRule}: {kindLabel(c, r)}{r.participants ? ` · ${r.participants.join(", ")}` : ""} · {c.t.from} {r.effectiveFrom}{r.excludeManagerUnits ? ` · ${c.t.excludeManager}` : ""}</span>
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
    ...(can("occupancy:manage") ? [{ id: "occ", label: c.t.o9Occ }] : []),
    ...(can("automation:manage") ? [{ id: "auto", label: c.t.o8Auto }] : []),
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
      {active === "occ" && <OccupancyPanel c={c} />}
      {active === "auto" && <AutomationPanel c={c} />}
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
