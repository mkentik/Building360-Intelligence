import { useState } from "react";
import type { Asset, Contract } from "@b360/domain";
import type { Residents } from "./appStore";
import { Bookings as BookingsPanel } from "./BookingsPanel";
import { minorToInput, parseEuroToMinor } from "./eur";
import { fmt } from "./i18n";
import { AddAsset, AddPlan, BookingForms, CancelWorkOrder, PartForms } from "./RecordForms";
import { Empty, Feedback, Field, Pill, Select, Sub, Table, TextField, eur, useRun, type Ctx } from "./ui";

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
      {tab === "bookings" && (c.store.residents?.() ? <ServerBookings c={c} rs={c.store.residents() as Residents} /> : <Bookings c={c} />)}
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
  const contractors = c.store.personas().filter((p) => p.role === "contractor");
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
              {staff && !["done", "verified", "cancelled"].includes(w.status) && <CancelWorkOrder key={`x-${w.id}`} c={c} id={w.id} />}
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
  const { run, error, ok } = useRun();
  return (<>
    {c.can("asset:manage") && <AddAsset c={c} />}
    {assets.length === 0 && <Empty c={c} />}
    <Feedback t={c.t} error={error} ok={ok} />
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
            {a.retired ? <Pill text={fmt(c.t.o8Retired, { date: a.retired.at.slice(0, 10), reason: a.retired.reason })} tone="warn" /> : c.can("asset:manage") && <AssetForms c={c} a={a} run={run} />}
          </li>
        );
      })}
    </ul>
  </>);
}

/** Running hours with their history, and the end of an asset. Closed by default so the card stays short. */
function AssetForms({ c, a, run }: { c: Ctx; a: Asset; run: ReturnType<typeof useRun>["run"] }) {
  const { t } = c;
  const m = c.mods.maintenance;
  const [f, setF] = useState({ hours: String(a.runtimeHours), meter: String(a.meter), why: "" });
  const whole = (v: string) => { if (!/^\d{1,9}$/.test(v)) throw new Error(t.o8BadNumber); return Number(v); };
  const past = m.readings(c.userId, a.id), work = m.assetHistory(c.userId, a.id);
  return (
    <details>
      <summary>{fmt(t.o8AssetMore, { name: a.name })}</summary>
      <p>{fmt(t.o9History, { n: String(work.workOrders.length), cost: eur(c, work.totalCostMinor) })}</p>
      <form className="form" onSubmit={(e) => { e.preventDefault(); run(() => { m.recordReading(c.userId, a.id, whole(f.hours), whole(f.meter)); }, t.addedOk); }}>
        <TextField label={t.o8Hours} value={f.hours} onChange={(v) => setF({ ...f, hours: v })} inputMode="numeric" />
        <TextField label={t.o8Meter} value={f.meter} onChange={(v) => setF({ ...f, meter: v })} inputMode="numeric" />
        <button type="submit">{t.o8SaveReading}</button>
      </form>
      {past.length > 0 && <><h3>{t.o8History}</h3><ul>{past.slice(-12).reverse().map((r, i) => <li key={i}>{r.at.slice(0, 10)}: {r.runtimeHours} h (+{r.addedHours})</li>)}</ul></>}
      <form className="form" onSubmit={(e) => { e.preventDefault(); run(() => { m.retireAsset(c.userId, a.id, f.why); }, t.addedOk); }}>
        <TextField label={t.o8RetireWhy} value={f.why} onChange={(v) => setF({ ...f, why: v })} />
        <button type="submit">{t.o8Retire}</button>
      </form>
    </details>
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
      {c.can("asset:manage") && <AddPlan c={c} />}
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
  const { t } = c;
  const m = c.mods.maintenance;
  const { run, error, ok } = useRun();
  const st = { contracts: m.contracts(c.userId), parts: m.parts(c.userId) };
  const manage = c.can("asset:manage");
  const today = c.book.currentDate;
  const blank = { vendor: "", subject: "", starts: today, ends: "", notice: "30", amount: "", auto: false };
  const [f, setF] = useState(blank);
  return (
    <>
      <h2>{t.contracts}</h2>
      <Feedback t={t} error={error} ok={ok} />
      {st.contracts.length === 0 && <Empty c={c} />}
      <ul className="cards">
        {st.contracts.map((x) => {
          const p = m.scopeProgress(x.id);
          return (
            <li key={x.id} className="card">
              <strong>{x.subject}</strong>
              <span>{x.vendor} · {x.starts} / {x.ends} · {t.notice}: {x.noticeDays}</span>
              <Pill text={x.termination ? fmt(t.t5CtrTerminated, { date: x.termination.at.slice(0, 10), reason: x.termination.reason }) : t.t5Active} tone={x.termination ? "bad" : "ok"} />
              <span>{t.amount}: {eur(c, x.amountMinor)}{x.escalator && x.starts <= today && !x.termination ? ` · ${t.t5CtrPrice}: ${eur(c, m.priceOn(x.id, today))}` : ""}</span>
              {x.escalator && <span className="note">{fmt(t.t5CtrEscShown, { pct: minorToInput(x.escalator.bpPerYear), clause: x.escalator.clause })}</span>}
              {x.warranty && <span className="note">{fmt(t.t5CtrWarranty, { date: x.warranty.until, terms: x.warranty.terms })}</span>}
              {p.total > 0 && (
                <>
                  <span>{fmt(t.t5CtrProgress, { done: String(p.done), total: String(p.total) })}</span>
                  <ul>{(x.scope ?? []).map((i) => <li key={i.item}>{i.item} {i.doneAt ? <Pill text={i.doneAt.slice(0, 10)} tone="ok" /> : manage && !x.termination && <button type="button" onClick={() => run(() => { m.tickScope(c.userId, x.id, i.item); }, t.addedOk)}>{t.t5CtrTick}: {i.item}</button>}</li>)}</ul>
                </>
              )}
              {manage && !x.termination && <ContractForms c={c} x={x} run={run} />}
            </li>
          );
        })}
      </ul>
      {manage && (
        <form className="form" onSubmit={(e) => {
          e.preventDefault();
          run(() => {
            const amountMinor = parseEuroToMinor(f.amount);
            if (amountMinor === null) throw new Error(t.t5BadAmount);
            m.addContract(c.userId, { vendor: f.vendor, subject: f.subject, starts: f.starts, ends: f.ends, noticeDays: /^\d{1,3}$/.test(f.notice) ? Number(f.notice) : -1, amountMinor, autoRenew: f.auto });
            setF(blank);
          }, t.addedOk);
        }}>
          <h3>{t.t5CtrNew}</h3>
          <TextField label={t.t5Supplier} value={f.vendor} onChange={(v) => setF({ ...f, vendor: v })} />
          <TextField label={t.t5CtrSubject} value={f.subject} onChange={(v) => setF({ ...f, subject: v })} />
          <TextField label={t.t5CtrStart} value={f.starts} onChange={(v) => setF({ ...f, starts: v })} />
          <TextField label={t.t5CtrEnd} value={f.ends} onChange={(v) => setF({ ...f, ends: v })} />
          <TextField label={t.t5CtrNotice} value={f.notice} onChange={(v) => setF({ ...f, notice: v })} inputMode="numeric" />
          <TextField label={t.t5Amount} value={f.amount} onChange={(v) => setF({ ...f, amount: v })} inputMode="decimal" />
          <label className="check"><input type="checkbox" checked={f.auto} onChange={(e) => setF({ ...f, auto: e.target.checked })} /> {t.t5CtrAuto}</label>
          <button type="submit">{t.t5CtrNew}</button>
        </form>
      )}
      <h2>{t.parts}</h2>
      <PartForms c={c} />
      {st.parts.length === 0 ? <Empty c={c} /> : <Table head={[t.name, t.stock, ""]} rows={st.parts.map((p) => [p.name, `${p.qty} / ${p.minQty}`, p.qty <= p.minQty ? <Pill key="l" text={t.overdue} tone="warn" /> : ""])} />}
    </>
  );
}

/** Price rise, scope, warranty and the end of one contract. Closed by default so the card stays short. */
function ContractForms({ c, x, run }: { c: Ctx; x: Contract; run: ReturnType<typeof useRun>["run"] }) {
  const { t } = c;
  const m = c.mods.maintenance;
  const [f, setF] = useState({ pct: "", clause: "", scope: "", until: "", terms: "", reason: "", ev: "" });
  const set = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  return (
    <details>
      <summary>{fmt(t.t5CtrManage, { name: x.subject })}</summary>
      <form className="form" onSubmit={(e) => { e.preventDefault(); run(() => { const bp = parseEuroToMinor(f.pct); if (bp === null || bp > 5000) throw new Error(t.t5BadPercent); m.setEscalator(c.userId, x.id, bp, f.clause); }, t.addedOk); }}>
        <TextField label={t.t5CtrEsc} value={f.pct} onChange={set("pct")} inputMode="decimal" />
        <TextField label={t.t5CtrClause} value={f.clause} onChange={set("clause")} />
        <button type="submit">{t.t5Save}</button>
      </form>
      {!x.scope?.some((i) => i.doneAt) && (
        <form className="form" onSubmit={(e) => { e.preventDefault(); run(() => { m.setScope(c.userId, x.id, f.scope.split("\n").map((i) => i.trim()).filter(Boolean)); }, t.addedOk); }}>
          <Field label={t.t5CtrScope}>{(id) => <textarea id={id} rows={3} value={f.scope} onChange={(e) => set("scope")(e.target.value)} />}</Field>
          <button type="submit">{t.t5Save}</button>
        </form>
      )}
      <form className="form" onSubmit={(e) => { e.preventDefault(); run(() => { m.setWarranty(c.userId, x.id, f.until, f.terms); }, t.addedOk); }}>
        <TextField label={t.t5CtrWar} value={f.until} onChange={set("until")} />
        <TextField label={t.t5CtrWarTerms} value={f.terms} onChange={set("terms")} />
        <button type="submit">{t.t5Save}</button>
      </form>
      <form className="form" onSubmit={(e) => { e.preventDefault(); run(() => { m.terminateContract(c.userId, x.id, f.reason, f.ev); }, t.addedOk); }}>
        <TextField label={t.t5CtrReason} value={f.reason} onChange={set("reason")} />
        <TextField label={t.t5CtrEvidence} value={f.ev} onChange={set("ev")} />
        <button type="submit">{t.t5CtrTerm}</button>
      </form>
    </details>
  );
}

function Spots({ c }: { c: Ctx }) {
  const spots = c.can("asset:read") ? c.mods.maintenance.spots(c.userId) : [];
  return spots.length === 0 ? null : <><h2>{c.t.parking}</h2><Table head={[c.t.spot, c.t.unit]} rows={spots.map((s) => [s.label, s.unit ?? c.t.free])} /></>;
}
/** Production: hours and parking stay in the book, the bookings themselves are on the server. */
function ServerBookings({ c, rs }: { c: Ctx; rs: Residents }) {
  const staff = c.can("booking:manage");
  return (
    <>
      {staff && <BookingForms c={c} />}
      <BookingsPanel rs={rs} t={c.t} locale={c.locale} staff={staff} units={staff ? c.book.unitCodes() : c.ownUnits} stamp={c.book.snapshot().audit.length} {...(staff ? { cancelInBook: (id: string) => { c.mods.maintenance.cancelBooking(c.userId, id); } } : {})} />
      <Spots c={c} />
    </>
  );
}
function Bookings({ c }: { c: Ctx }) {
  const m = c.mods.maintenance;
  const { run, error, ok } = useRun();
  const fac = c.mods.config.view().facilities.filter((f) => f.active && f.bookable);
  const [fid, setFid] = useState(fac[0]?.id ?? "");
  const [day, setDay] = useState(c.book.currentDate);
  const [hour, setHour] = useState("10");
  const [unit, setUnit] = useState(c.ownUnit ?? c.ownUnits[0] ?? c.book.unitCodes()[0] ?? "");
  const h = (n: number) => String(n).padStart(2, "0");
  return (
    <>
      <Feedback t={c.t} error={error} ok={ok} />
      {c.can("booking:manage") && <BookingForms c={c} />}
      {fac.length === 0 ? <p>{c.t.noBookable}</p> : (
        <div className="form">
          {c.ownUnits.length > 1 && <Select label={c.t.unit} value={unit} onChange={setUnit} options={c.ownUnits.map((u) => ({ value: u, label: u }))} />}
          <Select label={c.t.facility} value={fid} onChange={setFid} options={fac.map((f) => ({ value: f.id, label: f.name }))} />
          <TextField label={c.t.date} value={day} onChange={setDay} />
          <Select label={c.t.hour} value={hour} onChange={setHour} options={Array.from({ length: 12 }, (_, i) => ({ value: String(i + 9), label: `${h(i + 9)}:00` }))} />
          <button type="button" onClick={() => run(() => { const n = Number(hour); m.reserve(c.userId, fid, unit, `${day}T${h(n)}:00:00Z`, `${day}T${h(n + 1)}:00:00Z`); }, c.t.addedOk)}>{c.t.reserve} ({unit})</button>
          <ul>{m.bookings(c.userId, fid).map((b) => <li key={b.id}>{b.from.slice(0, 16).replace("T", " ")} {c.t.to} {b.to.slice(11, 16)} {b.unit || "•"}{b.unit && b.from.slice(0, 10) >= c.book.currentDate && (c.can("booking:manage") || b.by === c.userId) && <> <button type="button" onClick={() => run(() => { m.cancelBooking(c.userId, b.id); }, c.t.o8Cancelled)}>{fmt(c.t.o8Cancel, { date: b.from.slice(0, 16).replace("T", " ") })}</button></>}</li>)}</ul>
        </div>
      )}
      <Spots c={c} />
    </>
  );
}
