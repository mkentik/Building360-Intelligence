import { useState } from "react";
import { FACILITY_KINDS, type FacilityKind, type Meter, type Rfq } from "@b360/domain";
import { parseEuroToMinor } from "./eur";
import { fmt } from "./i18n";
import { QuickForm, type QField } from "./QuickForm";
import { Feedback, Select, Table, eur, lbl, useRun, type Ctx } from "./ui";

/** Forms for the records of a building. The rules are in the shared domain; a form only collects and passes on. */
const units = (c: Ctx, extra?: string) => [...(extra ? [{ value: "", label: extra }] : []), ...c.book.unitCodes().map((u) => ({ value: u, label: u }))];
const services = (c: Ctx) => c.book.viewConfig(c.userId).services.map((s) => ({ value: s.id, label: lbl(c, s.labels) }));
const put = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as { [K in keyof T]: Exclude<T[K], undefined> };
const list = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);

const money = (c: Ctx, s: string): number => { const m = parseEuroToMinor(s); if (m === null) throw new Error(c.t.t5BadAmount); return m; };

// ---------- Maintenance ----------
export function AddAsset({ c }: { c: Ctx }) {
  const { t } = c;
  return <QuickForm c={c} title={t.o9AddAsset} fields={[
    { k: "name", label: t.name }, { k: "type", label: t.o9Type }, { k: "location", label: t.location }, { k: "installed", label: t.o9InstalledOpt, kind: "date" }, { k: "warrantyUntil", label: t.o9WarrantyOpt, kind: "date" },
    { k: "life", label: t.o9LifeOpt, kind: "int" }, { k: "manufacturer", label: t.o9MakerOpt }, { k: "model", label: t.o9ModelOpt }, { k: "serial", label: t.o9SerialOpt },
  ]} onSave={(v) => { c.mods.maintenance.addAsset(c.userId, { name: v.s("name"), type: v.s("type"), location: v.s("location"), ...put({ installed: v.opt("installed"), warrantyUntil: v.opt("warrantyUntil"), lifecycleYears: v.optN("life"), manufacturer: v.opt("manufacturer"), model: v.opt("model"), serial: v.opt("serial") }) }); }} />;
}
export function AddPlan({ c }: { c: Ctx }) {
  const { t } = c;
  const assets = c.mods.maintenance.assets(c.userId).filter((a) => a.status !== "retired");
  if (assets.length === 0) return null;
  return <QuickForm c={c} title={t.o9AddPlan} fields={[
    { k: "asset", label: t.o9Asset, options: assets.map((a) => ({ value: a.id, label: a.name })) }, { k: "task", label: t.o9Task },
    { k: "by", label: t.o9By, options: [{ value: "calendar", label: t.o9ByMonths }, { value: "runtime", label: t.o9ByHours }, { value: "meter", label: t.o9ByUnits }] },
    { k: "every", label: t.o9Every, kind: "int" }, { k: "last", label: t.o9LastOpt, kind: "date" }, { k: "law", label: t.o9Law, kind: "check" },
  ]} onSave={(v) => {
    const n = v.n("every"), by = v.s("by");
    c.mods.maintenance.addPlan(c.userId, { assetId: v.s("asset"), task: v.s("task"), compliance: v.on("law"), ...put({ lastDone: v.opt("last") }), trigger: by === "calendar" ? { kind: "calendar", everyMonths: n } : by === "runtime" ? { kind: "runtime", everyHours: n } : { kind: "meter", everyUnits: n } });
  }} />;
}
export function PartForms({ c }: { c: Ctx }) {
  const { t } = c;
  const m = c.mods.maintenance, parts = m.parts(c.userId).filter((p) => p.qty > 0);
  return (<>
    {c.can("asset:manage") && <QuickForm c={c} title={t.o9AddPart} fields={[{ k: "name", label: t.name }, { k: "type", label: t.o9ForType }, { k: "qty", label: t.o9Qty, kind: "int" }, { k: "min", label: t.o9Min, kind: "int" }]}
      onSave={(v) => { m.addPart(c.userId, { name: v.s("name"), assetType: v.s("type"), qty: v.n("qty"), minQty: v.n("min") }); }} />}
    {parts.length > 0 && <QuickForm c={c} title={t.o9UsePart} fields={[{ k: "part", label: t.o9Part, options: parts.map((p) => ({ value: p.id, label: `${p.name} (${p.qty})` })) }, { k: "qty", label: t.o9Quantity, kind: "int" }]}
      onSave={(v) => { m.useParts(c.userId, v.s("part"), v.n("qty")); }} />}
  </>);
}
export function CancelWorkOrder({ c, id }: { c: Ctx; id: string }) {
  return <QuickForm c={c} title={c.t.o9CancelWo} fields={[{ k: "why", label: c.t.reason }]} onSave={(v) => { c.mods.maintenance.cancelWorkOrder(c.userId, id, v.s("why")); }} />;
}
export function BookingForms({ c }: { c: Ctx }) {
  const { t } = c;
  const m = c.mods.maintenance, fac = c.mods.config.view().facilities.filter((f) => f.bookable);
  return (<>
    {fac.length > 0 && <QuickForm c={c} title={t.o9Hours} fields={[{ k: "f", label: t.facility, options: fac.map((f) => ({ value: f.id, label: f.name })) }, { k: "from", label: t.o9Opens, kind: "int", init: "9" }, { k: "to", label: t.o9Closes, kind: "int", init: "21" }, { k: "max", label: t.o9Longest, kind: "int", init: "2" }, { k: "week", label: t.o9Weekly, kind: "int", init: "3" }]}
      onSave={(v) => { m.setBookingRule(c.userId, v.s("f"), { openHour: v.n("from"), closeHour: v.n("to"), maxHours: v.n("max"), maxPerUnitPerWeek: v.n("week") }); }} />}
    <QuickForm c={c} title={t.o9AddSpot} fields={[{ k: "name", label: t.name }, { k: "unit", label: t.unit, options: units(c, t.o9NoUnit) }]} onSave={(v) => { m.addSpot(c.userId, v.s("name"), v.opt("unit")); }} />
  </>);
}
export function ConfigForms({ c }: { c: Ctx }) {
  const { t } = c;
  const g = c.mods.config, codes = c.book.unitCodes();
  return (<>
    <QuickForm c={c} title={t.o9AddFacility} fields={[{ k: "name", label: t.name }, { k: "kind", label: t.kind, options: FACILITY_KINDS.map((k) => ({ value: k, label: k })) }, { k: "book", label: t.o9Bookable, kind: "check" }]}
      onSave={(v) => { g.addFacility(c.userId, { name: v.s("name"), kind: v.s("kind") as FacilityKind, active: true, optional: true, bookable: v.on("book") }); }} />
    <h3>{t.o9Groups}</h3>
    <ul>{g.view().groups.map((x) => <li key={x.id}>{x.name}: {x.units.join(", ")}</li>)}</ul>
    <QuickForm c={c} title={t.o9AddGroup} fields={[{ k: "name", label: t.name }, ...codes.map((u): QField => ({ k: `u:${u}`, label: u, kind: "check" }))]} onSave={(v) => { g.defineGroup(c.userId, v.s("name"), codes.filter((u) => v.on(`u:${u}`))); }} />
  </>);
}

// ---------- Suppliers and quotes ----------
export function VendorForms({ c }: { c: Ctx }) {
  const { t } = c;
  const p = c.mods.procurement, vendors = p.vendors(c.userId).map((x) => ({ value: x.id, label: x.name }));
  return (<>
    <QuickForm c={c} title={t.o9AddVendor} fields={[{ k: "name", label: t.name }, { k: "cats", label: t.o9Cats }]} onSave={(v) => { p.addVendor(c.userId, { name: v.s("name"), categories: list(v.s("cats")), source: "manual" }); }} />
    {vendors.length > 0 && (<>
      <QuickForm c={c} title={t.o9AddCert} fields={[{ k: "v", label: t.o9Vendor, options: vendors }, { k: "kind", label: t.o9CertKind }, { k: "ref", label: t.reference }, { k: "until", label: t.o9ValidUntil, kind: "date" }, { k: "ok", label: t.o9Checked, kind: "check" }]}
        onSave={(v) => { p.addQualification(c.userId, v.s("v"), { kind: v.s("kind"), ref: v.s("ref"), validUntil: v.s("until") }, v.on("ok")); }} />
      <QuickForm c={c} title={t.o9VendorState} fields={[{ k: "v", label: t.o9Vendor, options: vendors }, { k: "to", label: t.o9Decision, options: (["approved", "suspended", "candidate"] as const).map((x) => ({ value: x, label: t[`vs_${x}`] })) }]}
        onSave={(v) => { p.setVendorStatus(c.userId, v.s("v"), v.s("to") as "approved"); }} />
    </>)}
  </>);
}
export function NewRfq({ c }: { c: Ctx }) {
  const { t } = c;
  return <QuickForm c={c} title={t.o9NewRfq} fields={[{ k: "title", label: t.title }, { k: "cat", label: t.category }, { k: "items", label: t.o9Items, kind: "area" }, { k: "last", label: t.o9LastDay, kind: "date" }, { k: "base", label: t.o9BaseOpt, kind: "eur" }, { k: "ev", label: t.o9BaseEv }]}
    onSave={(v) => { c.mods.procurement.createRfq(c.userId, { title: v.s("title"), category: v.s("cat"), deadline: v.s("last"), items: v.rows("items", 3).map(([d, q, u]) => ({ description: d as string, qty: Number(q), unit: u as string })), ...put({ baselineMinor: v.optN("base"), baselineEvidence: v.opt("ev") }) }); }} />;
}
export function RfqForms({ c, r }: { c: Ctx; r: Rfq }) {
  const { t } = c;
  const p = c.mods.procurement, all = p.vendors(c.userId);
  const pick = (f: (id: string) => boolean) => all.filter((v) => v.status !== "suspended" && f(v.id)).map((v) => ({ value: v.id, label: v.name }));
  const free = pick((id) => !r.invited.includes(id)), asked = pick((id) => r.invited.includes(id));
  return (<>
    {(r.status === "draft" || r.status === "open") && free.length > 0 && <QuickForm c={c} title={t.o9Invite} note={t.o9InviteNote} fields={[{ k: "v", label: t.o9Vendor, options: free }]} onSave={(v) => { p.invite(c.userId, r.id, [v.s("v")]); }} />}
    {r.status === "open" && asked.length > 0 && <QuickForm c={c} title={t.o9Quote} fields={[
      { k: "v", label: t.o9Vendor, options: asked }, ...r.items.map((i): QField => ({ k: `i:${i.id}`, label: fmt(t.o9PriceFor, { item: i.description }), kind: "eur" })),
      { k: "care", label: t.o9YearlyCare, kind: "eur" }, { k: "war", label: t.o9WarrantyM, kind: "int" }, { k: "days", label: t.o9StartD, kind: "int" }, { k: "doc", label: t.o9DocRef },
    ]} onSave={(v) => {
      const lines = r.items.flatMap((i) => { const x = v.optN(`i:${i.id}`); return x === undefined ? [] : [{ itemId: i.id, priceMinor: x }]; });
      p.submitQuote(c.userId, r.id, { vendorId: v.s("v"), lines, annualMaintenanceMinor: v.optN("care") ?? 0, warrantyMonths: v.optN("war") ?? 0, contractMonths: 0, startDays: v.optN("days") ?? 0, notes: "", sourceDoc: v.s("doc") });
    }} />}
    {r.status === "awarded" && c.can("review:write") && <QuickForm c={c} title={t.o9Review} fields={[{ k: "n", label: t.o9Score, kind: "int" }, { k: "body", label: t.o9Comment, kind: "area" }]} onSave={(v) => { p.review(c.userId, r.id, v.n("n"), v.s("body")); }} />}
  </>);
}

// ---------- Money ----------
export function RecurringForm({ c }: { c: Ctx }) {
  const { t } = c;
  const cfg = c.book.viewConfig(c.userId), name = (id: string) => services(c).find((s) => s.value === id)?.label ?? id;
  return (<>
    <h3>{t.o9Recs}</h3>
    <ul>{cfg.recurring.map((r) => <li key={r.id}>{name(r.serviceId)}, {r.description}: {eur(c, r.amountMinor)}, {r.startsMonth}{r.endsMonth ? ` – ${r.endsMonth}` : ""}</li>)}</ul>
    <QuickForm c={c} title={t.o9AddRec} fields={[{ k: "s", label: t.service, options: services(c) }, { k: "a", label: t.amount, kind: "eur" }, { k: "d", label: t.description }, { k: "from", label: t.o9FirstMonth, kind: "month", init: c.book.currentDate.slice(0, 7) }, { k: "to", label: t.o9LastMonthOpt, kind: "month" }]}
      onSave={(v) => { c.book.addRecurring(c.userId, { serviceId: v.s("s"), amountMinor: v.n("a"), description: v.s("d"), startsMonth: v.s("from"), ...put({ endsMonth: v.opt("to") }) }); }} />
  </>);
}
export function BudgetForm({ c }: { c: Ctx }) {
  const { t } = c;
  const sv = services(c);
  return <QuickForm c={c} title={t.o9Budget} note={t.o9BudgetNote} fields={[{ k: "y", label: t.year, kind: "int", init: c.book.currentDate.slice(0, 4) }, ...sv.map((s): QField => ({ k: `s:${s.value}`, label: s.label, kind: "eur" })), { k: "ev", label: t.o9DecisionRef }]}
    onSave={(v) => { c.mods.treasury.setBudget(c.userId, v.n("y"), Object.fromEntries(sv.flatMap((s) => { const x = v.optN(`s:${s.value}`); return x === undefined ? [] : [[s.value, x]]; })), v.s("ev")); }} />;
}
export function Corrections({ c }: { c: Ctx }) {
  const { t } = c;
  const b = c.book, u = units(c);
  const charges = (unit: string) => b.charges(c.userId, unit || (u[0]?.value ?? "")).filter((x) => x.outstandingMinor > 0).map((x) => ({ value: x.id, label: `${x.periodMonth ?? x.dueDate} · ${x.serviceId ?? x.kind} · ${eur(c, x.outstandingMinor)}` }));
  if (!["charge:adjust", "charge:reverse", "refund:issue"].some((a) => c.can(a as "charge:adjust"))) return null;
  return (
    <section aria-labelledby="h-fix">
      <h2 id="h-fix">{t.o9Fixes}</h2>
      <p className="note">{t.o9FixNote}</p>
      {c.can("charge:adjust") && <QuickForm c={c} title={t.o9Extra} fields={[{ k: "u", label: t.unit, options: u }, { k: "a", label: t.amount, kind: "eur" }, { k: "why", label: t.reason }]} onSave={(v) => { b.postAdjustment(c.userId, { unit: v.s("u"), amountMinor: v.n("a"), reason: v.s("why"), key: v.key }); }} />}
      {c.can("charge:reverse") && c.can("statement:read:any") && <QuickForm c={c} title={t.o9CancelCharge} fields={[{ k: "u", label: t.unit, options: u }, { k: "ch", label: t.o9Charge, options: (v) => charges(v["u"] ?? "") }, { k: "why", label: t.reason }]} onSave={(v) => { b.reverseCharge(c.userId, v.s("ch"), v.s("why"), v.key); }} />}
      {c.can("refund:issue") && <QuickForm c={c} title={t.o9PayBack} note={t.o9PayBackNote} fields={[{ k: "u", label: t.unit, options: u }, { k: "a", label: t.amount, kind: "eur" }, { k: "by", label: t.o9Method, options: [{ value: "bank", label: t.t5SrcBank }, { value: "cash", label: t.t5SrcCash }] }, { k: "why", label: t.reason }]}
        onSave={(v) => { b.refundCredit(c.userId, { unit: v.s("u"), amountMinor: v.n("a"), method: v.s("by") as "bank", reason: v.s("why"), key: v.key }); }} />}
    </section>
  );
}
export function OptOutForm({ c }: { c: Ctx }) {
  const { t } = c;
  return <QuickForm c={c} title={t.o9OptOut} fields={[{ k: "u", label: t.unit, options: units(c) }, { k: "to", label: t.o9Decision, options: [{ value: "off", label: t.o9OptOff }, { value: "on", label: t.o9OptOn }] }]} onSave={(v) => { c.mods.treasury.setReminderOptOut(c.userId, v.s("u"), v.s("to") === "off"); }} />;
}
export function FundForms({ c }: { c: Ctx }) {
  const { t } = c;
  const f = c.mods.funds, funds = f.list(c.userId).filter((x) => x.status !== "closed").map((x) => ({ value: x.id, label: lbl(c, x.labels) }));
  const weights = Object.values(c.book.unitWeights()), keys = Object.keys(weights[0] ?? {}).filter((k) => weights.every((w) => Number.isSafeInteger(w[k])));
  return (<>
    <QuickForm c={c} title={t.o9NewFund} fields={[{ k: "el", label: t.o9ElName }, { k: "en", label: t.o9EnName }, { k: "a", label: t.o9Target, kind: "eur" }, { k: "by", label: t.o9SplitBy, options: [{ value: "", label: t.o9Equal }, ...keys.map((k) => ({ value: k, label: k }))] }, { k: "from", label: t.o9FirstMonth, kind: "month" }, { k: "to", label: t.o9LastMonth, kind: "month" }, { k: "ev", label: t.o9DecisionRef }]}
      onSave={(v) => { f.create(c.userId, { labels: { el: v.s("el"), en: v.s("en") }, purpose: "general", targetMinor: v.n("a"), startMonth: v.s("from"), deadline: v.s("to"), contingencyBp: 0, inflationBpPerYear: 0, weighting: v.s("by") ? { kind: "weighted", weight: v.s("by") } : { kind: "equal" }, exemptions: [], autoStopAtTarget: true, evidence: v.s("ev") }); }} />
    {c.can("project:manage") && funds.length > 0 && <QuickForm c={c} title={t.o9NewProject} fields={[{ k: "name", label: t.name }, { k: "f", label: t.o9Fund, options: funds }, { k: "by", label: t.contractor }, { k: "ms", label: t.o9Milestones, kind: "area" }]} onSave={(v) => {
      const milestones = v.rows("ms", 3).map(([name, a, due]) => ({ name: name as string, amountMinor: money(c, a as string), due: due as string }));
      f.createProject(c.userId, { name: v.s("name"), fundId: v.s("f"), contractor: v.s("by"), budgetMinor: milestones.reduce((n, x) => n + x.amountMinor, 0), milestones });
    }} />}
    {c.can("project:manage") && <QuickForm c={c} title={t.o9AddCapex} fields={[{ k: "name", label: t.name }, { k: "y", label: t.year, kind: "int" }, { k: "a", label: t.o9Cost, kind: "eur" }]} onSave={(v) => { f.addCapex(c.userId, { name: v.s("name"), year: v.n("y"), estimateMinor: v.n("a") }); }} />}
  </>);
}

// ---------- Energy ----------
const UOM: Record<Meter["kind"], Meter["uom"]> = { electricity: "kWh", water: "m3", gas: "m3", heat: "kWh", pv: "kWh", ev: "kWh" };
export function EnergyForms({ c }: { c: Ctx }) {
  const { t } = c;
  const e = c.mods.energy, ev = e.meters(c.userId).filter((m) => m.kind === "ev").map((m) => ({ value: m.id, label: m.name })), y = c.book.currentDate.slice(0, 4);
  const used = Object.entries(e.evByUnit(`${y}-01-01`, `${Number(y) + 1}-01-01`));
  return (<>
    <QuickForm c={c} title={t.o9AddMeter} fields={[{ k: "name", label: t.name }, { k: "kind", label: t.kind, options: (Object.keys(UOM) as Meter["kind"][]).map((k) => ({ value: k, label: t[`o9K_${k}`] })) }, { k: "u", label: t.unit, options: units(c, t.o9AllUnits) }]}
      onSave={(v) => { const kind = v.s("kind") as Meter["kind"]; e.addMeter(c.userId, { name: v.s("name"), kind, uom: UOM[kind], source: "manual", ...put({ unit: v.opt("u") }) }); }} />
    {ev.length > 0 && <QuickForm c={c} title={t.o9AddEv} fields={[{ k: "m", label: t.o9Meter, options: ev }, { k: "u", label: t.unit, options: units(c) }, { k: "kwh", label: "kWh", kind: "int" }, { k: "at", label: t.date, kind: "date", init: c.book.currentDate }]} onSave={(v) => { e.logEv(c.userId, v.s("u"), v.s("m"), v.n("kwh"), v.s("at")); }} />}
    {used.length > 0 && <><h3>{t.o9Sessions}</h3><ul>{used.map(([u, k]) => <li key={u}>{u}: {k} kWh</li>)}</ul></>}
  </>);
}

// ---------- Managers in turn ----------
export function RotationForms({ c }: { c: Ctx }) {
  const { t } = c;
  const r = c.mods.rotation, v0 = r.view(c.userId), cur = r.current();
  const { run, error, ok } = useRun();
  return (<>
    <Feedback t={t} error={error} ok={ok} />
    <button type="button" onClick={() => run(() => { const x = r.reconcileSequence(c.userId, c.book.currentDate); return fmt(t.o9Reconciled, { out: x.removed.join(", ") || "-", in: x.added.join(", ") || "-" }); })}>{t.o9Reconcile}</button>
    <QuickForm c={c} title={t.o9Order} fields={[{ k: "seq", label: t.o9OrderList, init: v0.policy.sequence.join(", ") }, { k: "n", label: t.o9Term, kind: "int", init: String(v0.policy.termMonths) }, { k: "ev", label: t.o9DecisionRef }]}
      onSave={(v) => { if (!v.s("ev")) throw new Error(t.o9DecisionRef); r.setPolicy(c.userId, { ...v0.policy, sequence: list(v.s("seq")), termMonths: v.n("n") }); }} />
    {!cur && <QuickForm c={c} title={t.o9SetTerm} fields={[{ k: "name", label: t.name }, { k: "u", label: t.unit, options: units(c, "-") }, { k: "from", label: t.o6From, kind: "date" }]} onSave={(v) => { r.recordCurrentTerm(c.userId, { userId: c.userId, holder: v.s("name"), from: v.s("from"), kind: v0.policy.mode, ...put({ unit: v.opt("u") }) }); }} />}
    <QuickForm c={c} title={t.o9Swap} fields={[{ k: "a", label: t.o9First, options: units(c) }, { k: "b", label: t.o9Second, options: units(c) }, { k: "ev", label: t.o9DecisionRef }]} onSave={(v) => { r.swap(c.userId, v.s("a"), v.s("b"), v.s("ev")); }} />
    <QuickForm c={c} title={t.o9Free} fields={[{ k: "u", label: t.unit, options: units(c) }, { k: "why", label: t.reason }, { k: "to", label: t.o9Until, kind: "date" }, { k: "ever", label: t.o9ForGood, kind: "check" }]} onSave={(v) => { r.setExemption(c.userId, v.s("u"), v.s("why"), v.on("ever"), v.opt("to")); }} />
    <QuickForm c={c} title={t.o9Later} fields={[{ k: "u", label: t.unit, options: units(c) }, { k: "to", label: t.o9NotBefore, kind: "date" }, { k: "why", label: t.reason }]} onSave={(v) => { r.postpone(c.userId, v.s("u"), v.s("to"), v.s("why")); }} />
    {v0.exemptions.length > 0 && <><h2>{t.o9FreeList}</h2><ul>{v0.exemptions.map((x) => <li key={x.unit}>{x.unit}: {x.reason}, {x.permanent ? t.o9ForGood : x.until}</li>)}</ul></>}
    {v0.postponed.length > 0 && <><h2>{t.o9LaterList}</h2><ul>{v0.postponed.map((x, i) => <li key={i}>{x.unit}: {x.reason}, {t.o9NotBefore} {x.until}</li>)}</ul></>}
    {cur?.userId === c.userId && c.can("rotation:respond") && <QuickForm c={c} title={t.o9Resign} fields={[{ k: "at", label: t.date, kind: "date", init: c.book.currentDate }, { k: "why", label: t.reason }]} onSave={(v) => { r.resign(c.userId, v.s("at"), v.s("why")); }} />}
  </>);
}

// ---------- Owners and tenants ----------
/** "1/2" or "50%" as an exact fraction. */
const share = (c: Ctx, s: string): { num: number; den: number } => {
  const m = /^(\d{1,6})(?:\/(\d{1,6})|%)$/.exec(s.replace(/\s/g, ""));
  if (!m) throw new Error(c.t.o9BadShare);
  return { num: Number(m[1]), den: m[2] ? Number(m[2]) : 100 };
};
export function OccupancyPanel({ c }: { c: Ctx }) {
  const { t } = c;
  const o = c.mods.occupancy, day = c.book.currentDate;
  const [unit, setUnit] = useState(c.book.unitCodes()[0] ?? "");
  if (!unit) return null;
  const h = o.history(c.userId, unit), sv = services(c), open = h.tenancies.filter((x) => !x.to || x.to > day), gaps = o.coverageGaps(c.userId, day);
  return (
    <section aria-labelledby="h-occ">
      <h2 id="h-occ">{t.o9Occ}</h2>
      <p className="note">{t.o9OccNote}</p>
      {gaps.length > 0 && <p className="note">{t.o9Gap}: {gaps.join(", ")}</p>}
      <Select label={t.unit} value={unit} onChange={setUnit} options={units(c)} />
      {h.ownerships.length > 0 && <Table caption={t.o9Owners} head={[t.name, t.o9Share, t.o6From, t.o6To]} rows={h.ownerships.map((x) => [x.holder, `${x.num}/${x.den}`, x.from, x.to ?? "-"])} />}
      {h.tenancies.length > 0 && <Table caption={t.o9Tenants} head={[t.name, t.o6From, t.o6To]} rows={h.tenancies.map((x) => [x.tenant, x.from, x.to ?? "-"])} />}
      <QuickForm key={`o-${unit}`} c={c} title={t.o9NewOwner} fields={[{ k: "from", label: t.o9FromDay, kind: "date" }, { k: "rows", label: t.o9OwnerRows, kind: "area" }, { k: "ev", label: t.o9Deed }]}
        onSave={(v) => { if (!v.s("from")) throw new Error(t.o9BadDate); o.transfer(c.userId, unit, v.s("from"), v.rows("rows", 2).map(([holder, x]) => ({ holder: holder as string, ...share(c, x as string) })), v.s("ev")); }} />
      <QuickForm key={`t-${unit}`} c={c} title={t.o9NewTenant} note={t.o9PaysNote} fields={[{ k: "name", label: t.o9Tenant }, { k: "from", label: t.o9FromDay, kind: "date" }, ...sv.map((x): QField => ({ k: `s:${x.value}`, label: x.label, kind: "check" }))]}
        onSave={(v) => { if (!v.s("from")) throw new Error(t.o9BadDate); o.addTenancy(c.userId, { unit, tenant: v.s("name"), from: v.s("from"), paysServices: sv.filter((x) => v.on(`s:${x.value}`)).map((x) => x.value) }); }} />
      {open.length > 0 && <QuickForm key={`e-${unit}`} c={c} title={t.o9EndTenant} fields={[{ k: "id", label: t.o9Tenant, options: open.map((x) => ({ value: x.id, label: `${x.tenant} (${x.from})` })) }, { k: "to", label: t.o9EndDay, kind: "date" }]}
        onSave={(v) => { if (!v.s("to")) throw new Error(t.o9BadDate); o.endTenancy(c.userId, v.s("id"), v.s("to")); }} />}
    </section>
  );
}
