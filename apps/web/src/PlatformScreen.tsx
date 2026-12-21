import { useState } from "react";
import { fmt } from "./i18n";
import { Empty, Feedback, Pill, Table, TextField, useRun, type Ctx } from "./ui";

/** Platform operator: companies, their status and counts. No ledger, balance or resident data is shown. */
export function PlatformScreen({ c }: { c: Ctx }) {
  const pa = c.store.platform?.() ?? null;
  const { run, error, ok } = useRun();
  const t = c.t;
  const [n, setN] = useState({ id: "", name: "", admin: "" });
  const [reason, setReason] = useState("");
  if (!pa) return <Empty c={c} />;
  const orgs = pa.overview(c.userId);
  const audit = pa.auditTrail(c.userId);
  return (
    <section aria-labelledby="h-pl">
      <h1 id="h-pl">{t.plTitle}</h1>
      <p className="note">{t.plNote}</p>
      <Feedback t={t} error={error} ok={ok} />
      <h2>{t.plOrgs}</h2>
      <TextField label={t.plReason} value={reason} onChange={setReason} />
      <Table head={[t.plColName, t.plColStatus, t.plColBuildings, t.plColComplexes, t.plColStaff, ""]} rows={orgs.map((o) => [
        `${o.name} (${o.orgId})`, <Pill key="s" text={o.status === "active" ? t.plActive : t.plSuspended} tone={o.status === "active" ? "ok" : "bad"} />, o.buildings, o.complexes, o.staff,
        o.status === "active"
          ? <button key="b" type="button" onClick={() => run(() => { pa.suspendOrg(c.userId, o.orgId, reason); c.store.touch(); return t.plSuspended1; })}>{t.plSuspend}</button>
          : <button key="b" type="button" onClick={() => run(() => { pa.reactivateOrg(c.userId, o.orgId, reason); c.store.touch(); return t.plReactivated1; })}>{t.plReactivate}</button>,
      ])} />
      <form className="form" aria-labelledby="h-no" onSubmit={(e) => { e.preventDefault(); run(() => { c.store.createCompany?.(c.userId, { orgId: n.id.trim(), name: n.name, firstAdmin: n.admin.trim() }); const name = n.name; setN({ id: "", name: "", admin: "" }); return fmt(t.plOrgCreated, { name }); }); }}>
        <h2 id="h-no">{t.plNewOrg}</h2>
        <TextField label={t.plOrgId} value={n.id} onChange={(v) => setN({ ...n, id: v })} />
        <TextField label={t.plOrgName} value={n.name} onChange={(v) => setN({ ...n, name: v })} />
        <TextField label={t.plFirstAdmin} value={n.admin} onChange={(v) => setN({ ...n, admin: v })} />
        <button type="submit">{t.plCreateOrg}</button>
      </form>
      <h2>{t.plAudit}</h2>
      <Table head={[t.plAt, t.plBy, t.plAction, t.plColName]} rows={audit.map((a) => [a.at.slice(0, 16), a.by, a.action + (a.reason ? ` (${a.reason})` : ""), a.orgId])} />
    </section>
  );
}
