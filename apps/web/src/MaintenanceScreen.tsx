import { useState } from "react";
import { parseEuroToMinor } from "./eur";
import { personasFor } from "./workspaces";
import { Empty, Feedback, Pill, Select, Sub, Table, TextField, eur, useRun, type Ctx } from "./ui";

export function MaintenanceScreen({ c }: { c: Ctx }) {
  const staff = c.can("workorder:manage");
  const [tab, setTab] = useState("wo");
  const items = [
    { id: "wo", label: c.t.subWorkOrders },
    ...(c.can("asset:read") ? [{ id: "assets", label: c.t.subAssets }] : []),
    ...(staff ? [{ id: "plans", label: c.t.subPlans }, { id: "contracts", label: c.t.subContracts }] : []),
    ...(c.can("booking:create") || c.can("booking:manage") ? [{ id: "bookings", label: c.t.subBookings }] : []),
  ];
  return (
    <section aria-labelledby="h-mnt">
      <h1 id="h-mnt">{c.t.tabMaintenance}</h1>
      <Sub items={items} value={tab} onChange={setTab} label={c.t.tabMaintenance} />
      {tab === "wo" && <WorkOrders c={c} />}
      {tab === "assets" && <Assets c={c} />}
      {tab === "plans" && <Plans c={c} />}
      {tab === "contracts" && <Contracts c={c} />}
      {tab === "bookings" && <Bookings c={c} />}
    </section>
  );
}

function WorkOrders({ c }: { c: Ctx }) {
  const m = c.mods.maintenance;
  const { run, error, ok } = useRun();
  const staff = c.can("workorder:manage");
  const list = staff || c.can("workorder:read:assigned") ? m.myWorkOrders(c.userId) : [];
  const [sel, setSel] = useState(list[0]?.id ?? "");
  const [note, setNote] = useState("");
  const [evidence, setEvidence] = useState("");
  const [cost, setCost] = useState("");
  const [title, setTitle] = useState("");
  const contractors = personasFor(c.store.workspace()).filter((p) => p.role === "contractor");
  const [to, setTo] = useState(contractors[0]?.id ?? "");
  const w = list.find((x) => x.id === sel);
  const costMinor = () => { if (!cost) return undefined; const v = parseEuroToMinor(cost); if (v === null) throw new Error(c.t.amountInvalid); return v; };
  return (
    <>
      {!staff && <h2>{c.t.myWorkOrders}</h2>}
      <Feedback t={c.t} error={error} ok={ok} />
      {list.length === 0 ? <Empty c={c} /> : (
        <div className="split">
          <ul className="plain split-list" aria-label={c.t.subWorkOrders}>
            {list.map((x) => <li key={x.id}><button type="button" aria-pressed={sel === x.id} onClick={() => setSel(x.id)}>{x.title} · {c.t[`wo_${x.status}` as "wo_open"]}</button></li>)}
          </ul>
          {w && (
            <div className="split-detail">
              <h2>{w.title}</h2>
              <p><Pill text={c.t[`wo_${w.status}` as "wo_open"]} tone={w.status === "verified" ? "ok" : "neutral"} /> · {c.t[`p_${w.priority}` as "p_low"]}{w.due ? ` · ${c.t.dueDate} ${w.due}` : ""}{w.contractor ? ` · ${w.contractor}` : ""}</p>
              <p>{c.t.cost}: {eur(c, w.costMinor)}</p>
              <ol className="log">{w.log.map((l, i) => <li key={i}>{l.at.slice(0, 10)} · {l.by}: {l.note}</li>)}</ol>
              {staff && w.status === "open" && contractors.length > 0 && (
                <div className="actions">
                  <Select label={c.t.assign} value={to} onChange={setTo} options={contractors.map((p) => ({ value: p.id, label: `${c.t.role_contractor} (${p.id})` }))} />
                  <button type="button" onClick={() => run(() => { m.assign(c.userId, w.id, to); }, c.t.wo_assigned)}>{c.t.assign}</button>
                </div>
              )}
              {["assigned", "in_progress", "open"].includes(w.status) && (staff || w.contractor === c.userId) && (
                <div className="form">
                  <TextField label={c.t.note} value={note} onChange={setNote} />
                  <TextField label={c.t.evidenceId} value={evidence} onChange={setEvidence} />
                  <TextField label={c.t.cost} value={cost} onChange={setCost} inputMode="decimal" />
                  <div className="actions">
                    {w.status !== "in_progress" && <button type="button" onClick={() => run(() => { m.progress(c.userId, w.id, "in_progress", note || "started"); }, c.t.wo_in_progress)}>{c.t.startWork}</button>}
                    <button type="button" onClick={() => run(() => { const cm = costMinor(); m.progress(c.userId, w.id, "done", note || "done", evidence ? [evidence] : [], ...(cm === undefined ? [] : [cm])); }, c.t.wo_done)}>{c.t.markDone}</button>
                  </div>
                </div>
              )}
              {staff && w.status === "done" && <button type="button" onClick={() => run(() => { m.verify(c.userId, w.id); }, c.t.wo_verified)}>{c.t.verifyWork}</button>}
            </div>
          )}
        </div>
      )}
      {staff && (
        <form className="form" onSubmit={(e) => { e.preventDefault(); run(() => { const x = m.createWorkOrder(c.userId, { title }); setSel(x.id); setTitle(""); }, c.t.addedOk); }}>
          <TextField label={c.t.newWorkOrder} value={title} onChange={setTitle} />
          <button type="submit">{c.t.add}</button>
        </form>
      )}
    </>
  );
}

function Assets({ c }: { c: Ctx }) {
  const m = c.mods.maintenance;
  const assets = m.assets(c.userId);
  const life = m.lifecycle(c.book.currentDate);
  if (assets.length === 0) return <Empty c={c} />;
  return (
    <ul className="cards">
      {assets.map((a) => {
        const l = life.find((x) => x.assetId === a.id);
        return (
          <li key={a.id} className="card">
            <strong>{a.name}</strong>
            <span>{c.t.location}: {a.location}</span>
            {a.installed && <span>{c.t.installed}: {a.installed}</span>}
            {a.warrantyUntil && <span>{c.t.warranty}: {a.warrantyUntil}</span>}
            {l && <span>{c.t.lifecycle}: {l.expectedReplacementYear} ({l.yearsLeft} {c.t.yearsLeft}) · {c.t.estimate}</span>}
            <code className="note">{c.t.qr}: {m.qrPayload(a.id)}</code>
          </li>
        );
      })}
    </ul>
  );
}

function Plans({ c }: { c: Ctx }) {
  const m = c.mods.maintenance;
  const { run, error, ok } = useRun();
  const due = m.due(c.book.currentDate);
  const alerts = m.alerts(c.book.currentDate);
  return (
    <>
      <Feedback t={c.t} error={error} ok={ok} />
      <h2>{c.t.dueTitle}</h2>
      {due.length === 0 ? <Empty c={c} /> : <Table head={[c.t.description, c.t.reason, c.t.status, ""]} rows={due.map((d) => [
        d.plan.task, d.reason, <span key="s">{d.overdue && <Pill text={c.t.overdue} tone="bad" />} {d.compliance && <Pill text={c.t.compliance} tone="warn" />}</span>,
        <button key="b" type="button" onClick={() => run(() => { m.createWorkOrder(c.userId, { title: d.plan.task, planId: d.plan.id, assetId: d.plan.assetId, priority: d.overdue ? "high" : "normal" }); }, c.t.addedOk)}>{c.t.newWorkOrder}</button>,
      ])} />}
      <h2>{c.t.alertsTitle}</h2>
      {alerts.length === 0 ? <Empty c={c} /> : <ul>{alerts.map((a) => <li key={a.kind + a.ref}>{a.text}</li>)}</ul>}
    </>
  );
}

function Contracts({ c }: { c: Ctx }) {
  const st = { contracts: c.mods.maintenance.contracts(c.userId), parts: c.mods.maintenance.parts(c.userId) };
  return (
    <>
      <h2>{c.t.contracts}</h2>
      {st.contracts.length === 0 ? <Empty c={c} /> : <Table head={[c.t.description, c.t.vendors, c.t.ends, c.t.notice, c.t.amount]} rows={st.contracts.map((x) => [x.subject, x.vendor, x.ends, x.noticeDays, eur(c, x.amountMinor)])} />}
      <h2>{c.t.parts}</h2>
      {st.parts.length === 0 ? <Empty c={c} /> : <Table head={[c.t.name, c.t.stock, ""]} rows={st.parts.map((p) => [p.name, `${p.qty} / ${p.minQty}`, p.qty <= p.minQty ? <Pill key="l" text={c.t.overdue} tone="warn" /> : ""])} />}
    </>
  );
}

function Bookings({ c }: { c: Ctx }) {
  const m = c.mods.maintenance;
  const { run, error, ok } = useRun();
  const fac = c.mods.config.view().facilities.filter((f) => f.active && f.bookable);
  const [fid, setFid] = useState(fac[0]?.id ?? "");
  const [day, setDay] = useState("2027-02-14");
  const [hour, setHour] = useState("10");
  const unit = c.ownUnit ?? c.book.unitCodes()[0] ?? "";
  const spots = c.can("asset:read") ? m.spots(c.userId) : [];
  const h = (n: number) => String(n).padStart(2, "0");
  return (
    <>
      <Feedback t={c.t} error={error} ok={ok} />
      {fac.length === 0 ? <p>{c.t.noBookable}</p> : (
        <div className="form">
          <Select label={c.t.facility} value={fid} onChange={setFid} options={fac.map((f) => ({ value: f.id, label: f.name }))} />
          <TextField label={c.t.date} value={day} onChange={setDay} />
          <Select label={c.t.hour} value={hour} onChange={setHour} options={Array.from({ length: 12 }, (_, i) => ({ value: String(i + 9), label: `${h(i + 9)}:00` }))} />
          <button type="button" onClick={() => run(() => { const n = Number(hour); m.reserve(c.userId, fid, unit, `${day}T${h(n)}:00:00Z`, `${day}T${h(n + 1)}:00:00Z`); }, c.t.addedOk)}>{c.t.reserve} ({unit})</button>
          <ul>{m.bookings(c.userId, fid).map((b) => <li key={b.id}>{b.from.slice(0, 16).replace("T", " ")} {c.t.to} {b.to.slice(11, 16)} {b.unit || "•"}</li>)}</ul>
        </div>
      )}
      {spots.length > 0 && (<><h2>{c.t.parking}</h2><Table head={[c.t.spot, c.t.unit]} rows={spots.map((s) => [s.label, s.unit ?? c.t.free])} /></>)}
    </>
  );
}
