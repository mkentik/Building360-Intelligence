import { useState } from "react";
import { PROPERTY_TYPES, TIERS, TIER_DEFS, createBackup, exportMyData, planErasure, restoreBackup, type PropertyType, type Tier } from "@b360/domain";
import { fmt } from "./i18n";
import { Feedback, Pill, Select, Table, eur, useRun, type Ctx } from "./ui";

export function ConfigPanel({ c }: { c: Ctx }) {
  const cfg = c.mods.config;
  const { run, error, ok } = useRun();
  const v = cfg.view();
  return (
    <section aria-labelledby="h-cfg">
      <h2 id="h-cfg">{c.t.configTitle}</h2>
      <Feedback t={c.t} error={error} ok={ok} />
      <Select label={c.t.propertyType} value={v.propertyType} onChange={(x) => run(() => { cfg.setPropertyType(c.userId, x as PropertyType); }, c.t.addedOk)}
        options={PROPERTY_TYPES.map((p) => ({ value: p, label: c.t[`pt_${p}` as "pt_house_complex"] }))} />
      <h3>{c.t.facilities}</h3>
      <Table head={[c.t.name, c.t.kind, c.t.status, ""]} rows={v.facilities.map((f) => [
        f.name, f.kind, <Pill key="s" text={f.active ? c.t.enabled : c.t.disabled} tone={f.active ? "ok" : "neutral"} />,
        <button key="t" type="button" onClick={() => run(() => { cfg.setFacilityActive(c.userId, f.id, !f.active); }, c.t.addedOk)}>{f.active ? c.t.turnOff : c.t.turnOn} {f.name}</button>,
      ])} />
    </section>
  );
}

export function PlanPanel({ c }: { c: Ctx }) {
  const sub = c.store.sub();
  const { run, error, ok } = useRun();
  const d = sub.dashboard();
  const manage = c.can("subscription:manage");
  return (
    <section aria-labelledby="h-plan">
      <h2 id="h-plan">{c.t.planTitle}</h2>
      <p className="note">{c.t.priceNote}</p>
      <Feedback t={c.t} error={error} ok={ok} />
      <dl className="sums">
        <dt>{c.t.tier}</dt><dd>{d.tier}</dd>
        <dt>{c.t.aiCredits}</dt><dd>{d.aiCredits.used} / {d.aiCredits.included}</dd>
        <dt>{c.t.storage}</dt><dd>{d.storage.usedBytes} / {d.storage.quotaBytes}</dd>
        <dt>{c.t.hardCap}</dt><dd>{eur(c, d.hardCapMinor)}</dd>
        <dt>{c.t.emergencyOff}</dt><dd>{d.emergencyOff ? c.t.enabled : c.t.disabled}</dd>
      </dl>
      <Table head={[c.t.tier, c.t.amount, c.t.units, c.t.aiCredits, ""]} rows={TIERS.map((t: Tier) => [
        t, `${eur(c, sub.price(t).monthlyMinor)} / ${c.t.month}`, TIER_DEFS[t].maxUnits, TIER_DEFS[t].aiCreditsMonthly,
        manage ? <button key="r" type="button" onClick={() => run(() => { const r = sub.requestPlan(t); c.store.touch(); return r.note; })}>{c.t.requestPlan}</button> : "",
      ])} />
      {manage && (
        <button type="button" onClick={() => run(() => { sub.setEmergencyOff(!d.emergencyOff); c.store.touch(); }, c.t.addedOk)}>{c.t.emergencyOff}</button>
      )}
    </section>
  );
}

const DEMO_BACKUP_KEY = "demo-backup-key-not-secret";

export function SecurityPanel({ c }: { c: Ctx }) {
  const { run, error, ok } = useRun();
  const [out, setOut] = useState<string | null>(null);
  return (
    <section aria-labelledby="h-sec">
      <h2 id="h-sec">{c.t.securityTitle}</h2>
      <Feedback t={c.t} error={error} ok={ok} />
      <div className="actions">
        {c.can("backup:manage") && (
          <button type="button" onClick={() => run(() => {
            const b = createBackup(c.book, c.userId, DEMO_BACKUP_KEY, c.book.nowIso());
            const info = c.book.info();
            restoreBackup(b, DEMO_BACKUP_KEY, () => c.book.nowIso(), { orgId: info.orgId, buildingId: info.buildingId }); // verify, then discard
            return fmt(c.t.backupOk, { bytes: String(b.payload.length), hash: b.sha256.slice(0, 16) });
          })}>{c.t.createBackup}</button>
        )}
        <button type="button" onClick={() => run(() => { setOut(JSON.stringify(exportMyData(c.book, c.userId), null, 1)); })}>{c.t.exportMyData}</button>
        <button type="button" onClick={() => run(() => { const r = planErasure(c.book, c.userId); setOut(JSON.stringify(r, null, 1)); }, c.t.erasureNote)}>{c.t.erasure}</button>
      </div>
      {out && <textarea className="pre" readOnly rows={14} aria-label={c.t.securityTitle} value={out.slice(0, 6000)} />}
    </section>
  );
}
