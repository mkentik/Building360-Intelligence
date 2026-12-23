import { useState } from "react";
import { Book, parseCoordinate, type RuleInput, type SetupRow, type SharedBasis } from "@b360/domain";
import { parseEuroToMinor } from "./eur";
import { SetupWizard } from "./SetupWizard";
import { fmt } from "./i18n";
import { Empty, Feedback, Pill, Table, TextField, Select, eur, useRun, type Ctx } from "./ui";

const EMPTY_ADDR = { street: "", number: "", postalCode: "", city: "", country: "GR" };
type Addr = typeof EMPTY_ADDR;

function AddressFields({ c, v, set }: { c: Ctx; v: Addr; set: (a: Addr) => void }) {
  const t = c.t;
  return (
    <>
      <TextField label={t.adStreet} value={v.street} onChange={(x) => set({ ...v, street: x })} />
      <TextField label={t.adNumber} value={v.number} onChange={(x) => set({ ...v, number: x })} />
      <TextField label={t.adPostal} value={v.postalCode} onChange={(x) => set({ ...v, postalCode: x })} />
      <TextField label={t.adCity} value={v.city} onChange={(x) => set({ ...v, city: x })} />
      <TextField label={t.adCountry} value={v.country} onChange={(x) => set({ ...v, country: x.toUpperCase() })} />
    </>
  );
}

/** Company administration: building identity and creation, complexes, shared expenses, reserve funds by building. */
export function AdminScreen({ c }: { c: Ctx }) {
  const pf = c.store.portfolio();
  const { run, error, ok } = useRun();
  const t = c.t;
  const [addr, setAddr] = useState<Addr>({ ...EMPTY_ADDR });
  const [b, setB] = useState({ id: "", name: "", lat: "", lon: "", units: "", managers: "" });
  const [cx, setCx] = useState({ name: "", picks: [] as string[] });
  const [cxAddr, setCxAddr] = useState<Addr>({ ...EMPTY_ADDR });
  const [sh, setSh] = useState({ cx: "", service: "shared-service", label: "Shared service", month: c.book.currentDate.slice(0, 7), amount: "", description: "", evidence: "", date: "2027-02-10", basis: "equal", fixed: "", key: "" });
  const [month, setMonth] = useState(c.book.currentDate.slice(0, 7));
  if (!pf) return <Empty c={c} />;
  const admin = c.can("org:portfolio");
  const manager = c.can("expense:draft");
  const userId = c.userId;
  const complexes = pf.complexes(userId);
  const ids = pf.identities(userId);
  const gaps = admin ? pf.identityGaps(userId) : [];
  const suspended = pf.state.status === "suspended";
  const typedUnits = (): SetupRow[] => b.units.trim() === "" ? [] : b.units.split(",").map((x) => {
    const [code, mil] = x.trim().split(":");
    if (!code || !mil || !/^\d+$/.test(mil)) throw new Error(t.adUnitsHelp);
    return { code: code.trim(), ownerLabel: `Owner ${code.trim()}`, mil: Number(mil) };
  });
  const createBuilding = (rows: SetupRow[]) => {
    const units = rows.map((r) => ({ code: r.code, ownerLabel: r.ownerLabel, weights: { mil: r.mil } }));
    const geo = b.lat.trim() || b.lon.trim() ? { latMicro: parseCoordinate(b.lat, 90), lonMicro: parseCoordinate(b.lon, 180) } : {};
    const managers = b.managers.split(",").map((x) => x.trim()).filter(Boolean);
    const book = pf.createBuilding(userId, { buildingId: b.id.trim(), name: b.name, address: addr, ...geo, units, managers });
    c.store.addBuilding?.(book);
    c.store.touch();
    return fmt(t.adCreated, { name: b.name });
  };
  const addBuilding = () => run(() => createBuilding(typedUnits()));
  const mapBuildings = (sel: string[]) => sel.map((x) => x);
  const basisOf = (): SharedBasis => {
    if (sh.basis === "equal") return { kind: "equal" };
    if (sh.basis === "weight") return { kind: "weight", weight: "mil" };
    const shares: Record<string, number> = {};
    for (const p of sh.fixed.split(",")) { const [k, v] = p.trim().split(":"); if (k && v && /^\d+$/.test(v)) shares[k.trim()] = Number(v); }
    return { kind: "fixed", shares };
  };
  const rep = complexes[0] && month ? safeReport(() => pf.complexReport(userId, sh.cx || (complexes[0] as { id: string }).id, month)) : null;
  return (
    <section aria-labelledby="h-ad">
      <h1 id="h-ad">{t.adTitle}</h1>
      <Feedback t={t} error={error} ok={ok} />
      {suspended && <p role="alert">{t.plSuspendedNote}</p>}
      <h2>{t.adIdentityTitle}</h2>
      <Table head={[t.adId, t.name, t.adAddress, t.adCoords]} rows={ids.map((i) => [i.buildingId, i.name, `${i.address.street} ${i.address.number}, ${i.address.postalCode} ${i.address.city}, ${i.address.country}`, i.latMicro !== undefined ? `${i.latMicro / 1_000_000}, ${(i.lonMicro ?? 0) / 1_000_000}` : "-"])} />
      {admin && (gaps.length === 0 ? <p role="status">{t.adNoGaps}</p> : (<><h3>{t.adGapsTitle}</h3><div role="alert"><ul>{gaps.map((g) => <li key={g.buildingId}>{fmt(t.adGapMsg, { name: g.name, problem: g.problem })}</li>)}</ul></div></>))}
      {admin && !suspended && (
        <form className="form" aria-labelledby="h-nb" onSubmit={(e) => { e.preventDefault(); addBuilding(); }}>
          <h2 id="h-nb">{t.adNewBuilding}</h2>
          <TextField label={t.adBuildingId} value={b.id} onChange={(v) => setB({ ...b, id: v })} />
          <TextField label={t.adBuildingName} value={b.name} onChange={(v) => setB({ ...b, name: v })} />
          <AddressFields c={c} v={addr} set={setAddr} />
          <TextField label={t.adLat} value={b.lat} onChange={(v) => setB({ ...b, lat: v })} inputMode="decimal" />
          <TextField label={t.adLon} value={b.lon} onChange={(v) => setB({ ...b, lon: v })} inputMode="decimal" />
          <p className="note">{t.adUnitsHelp}</p>
          <TextField label={t.adUnitsField} value={b.units} onChange={(v) => setB({ ...b, units: v })} />
          <TextField label={t.adManagers} value={b.managers} onChange={(v) => setB({ ...b, managers: v })} />
          <button type="submit">{t.adCreate}</button>
        </form>
      )}
      {admin && !suspended && (
        <details>
          <summary>{t.t5WzTitle}: {t.t5WzModeQ} / {t.t5WzModeA}</summary>
          <p className="note">{t.t5WzIdentity}</p>
          <SetupWizard t={t} draftKey={`demo-${userId}`} onCreate={(rows) => { const msg = createBuilding(rows); run(() => msg); }} errorText={(e) => (e instanceof Error ? e.message : "ERROR")} />
        </details>
      )}
      <h2>{t.adComplexTitle}</h2>
      {complexes.length === 0 ? <p>{t.adNoComplex}</p> : <Table head={[t.adId, t.name, t.adAddress, t.buildings]} rows={complexes.map((x) => [x.id, x.name, `${x.address.street} ${x.address.number}, ${x.address.city}`, x.buildingIds.join(", ")])} />}
      {admin && !suspended && (
        <form className="form" aria-labelledby="h-nc" onSubmit={(e) => { e.preventDefault(); run(() => { pf.createComplex(userId, { name: cx.name, address: cxAddr, buildingIds: mapBuildings(cx.picks) }); c.store.touch(); setCx({ name: "", picks: [] }); return fmt(t.adComplexCreated, { name: cx.name }); }); }}>
          <h3 id="h-nc">{t.adNewComplex}</h3>
          <TextField label={t.adComplexName} value={cx.name} onChange={(v) => setCx({ ...cx, name: v })} />
          <AddressFields c={c} v={cxAddr} set={setCxAddr} />
          <fieldset>
            <legend>{t.adPickBuildings}</legend>
            {ids.map((i) => (
              <label key={i.buildingId} className="check"><input type="checkbox" checked={cx.picks.includes(i.buildingId)} onChange={(e) => setCx({ ...cx, picks: e.target.checked ? [...cx.picks, i.buildingId] : cx.picks.filter((p) => p !== i.buildingId) })} /> {i.name}</label>
            ))}
          </fieldset>
          <button type="submit">{t.adCreateComplex}</button>
        </form>
      )}
      {complexes.length > 0 && (
        manager ? (
          <form className="form" aria-labelledby="h-sx" onSubmit={(e) => { e.preventDefault(); run(() => {
            const a = parseEuroToMinor(sh.amount); if (a === null) throw new Error(t.amountInvalid);
            const cxId = sh.cx || (complexes[0] as { id: string }).id;
            const r = pf.recordSharedExpense(userId, cxId, { serviceId: sh.service, month: sh.month, amountMinor: a, description: sh.description, evidence: sh.evidence, date: sh.date, basis: basisOf(), key: sh.key || `sx-${sh.month}-${sh.service.replace(/[^A-Za-z0-9_-]/g, "")}-${a}` });
            c.store.touch();
            return fmt(t.adRecorded, { id: r.id, parts: r.allocations.map((x) => `${x.buildingId} ${eur(c, x.amountMinor)}`).join(", ") });
          }); }}>
            <h3 id="h-sx">{t.adSharedTitle}</h3>
            <p className="note">{t.adSharedHelp}</p>
            <Select label={t.adComplexTitle} value={sh.cx || (complexes[0] as { id: string }).id} onChange={(v) => setSh({ ...sh, cx: v })} options={complexes.map((x) => ({ value: x.id, label: x.name }))} />
            <TextField label={t.adService} value={sh.service} onChange={(v) => setSh({ ...sh, service: v })} />
            <TextField label={t.adServiceLabel} value={sh.label} onChange={(v) => setSh({ ...sh, label: v })} />
            <button type="button" onClick={() => run(() => {
              const cxId = sh.cx || (complexes[0] as { id: string }).id;
              const rule: RuleInput = { effectiveFrom: `${c.book.currentDate.slice(0, 4)}-01-01`, split: { kind: "single", method: { kind: "equal" } }, denominator: { kind: "eligible" }, exclusions: [], excludeManagerUnits: false, midPeriod: "reject", rotateRemainder: true, evidence: sh.evidence || "Owners' decision (synthetic)" };
              pf.defineSharedService(userId, cxId, { id: sh.service, labels: { el: sh.label, en: sh.label }, category: "operations", payer: "owner", rule });
              c.store.touch();
              return fmt(t.adServiceDone, { n: String(complexes.find((x) => x.id === cxId)?.buildingIds.length ?? 0) });
            })}>{t.adDefineService}</button>
            <TextField label={t.adMonth} value={sh.month} onChange={(v) => setSh({ ...sh, month: v })} />
            <TextField label={t.adAmount} value={sh.amount} onChange={(v) => setSh({ ...sh, amount: v })} inputMode="decimal" />
            <TextField label={t.adDescription} value={sh.description} onChange={(v) => setSh({ ...sh, description: v })} />
            <TextField label={t.adEvidence} value={sh.evidence} onChange={(v) => setSh({ ...sh, evidence: v })} />
            <TextField label={t.adDate} value={sh.date} onChange={(v) => setSh({ ...sh, date: v })} />
            <Select label={t.adBasis} value={sh.basis} onChange={(v) => setSh({ ...sh, basis: v })} options={[{ value: "equal", label: t.adBasisEqual }, { value: "weight", label: t.adBasisMil }, { value: "fixed", label: t.adBasisFixed }]} />
            {sh.basis === "fixed" && <TextField label={t.adShares} value={sh.fixed} onChange={(v) => setSh({ ...sh, fixed: v })} />}
            <button type="submit">{t.adRecord}</button>
            <button type="button" onClick={() => run(() => { const r = pf.reconcileComplex(userId, sh.cx || (complexes[0] as { id: string }).id); return r.ok ? fmt(t.adReconcileOk, { total: eur(c, r.sharedTotalMinor) }) : (() => { throw new Error(fmt(t.adReconcileBad, { list: r.problems.join("; ") })); })(); })}>{t.adReconcile}</button>
          </form>
        ) : <p className="note">{t.adNeedManager}</p>
      )}
      {rep && (
        <>
          <h3>{t.adReport}</h3>
          <TextField label={t.adReportMonth} value={month} onChange={setMonth} />
          <Table head={[t.building, t.adColDirect, t.adColShared, t.adColExpenses, t.adColBilled]} rows={rep.rows.map((r) => [r.name, eur(c, r.directMinor), eur(c, r.sharedPartMinor), eur(c, r.directMinor + r.sharedPartMinor), eur(c, r.billedMinor)])} />
          <p role="status">{fmt(t.adTotals, { direct: eur(c, rep.directMinor), shared: eur(c, rep.sharedMinor), total: eur(c, rep.expensesMinor) })}</p>
        </>
      )}
      <h2>{t.adFundsTitle}</h2>
      <p className="note">{t.adFundsNote}</p>
      {(() => {
        const rows = pf.fundsByBuilding(userId).flatMap((x) => x.funds.map((f) => [x.name, f.name, eur(c, f.targetMinor), eur(c, f.balanceMinor), <Pill key={f.id} text={f.status} />]));
        return rows.length === 0 ? <p>{t.adNoFunds}</p> : <Table head={[t.building, t.adFund, t.adTarget, t.adBalance, t.status]} rows={rows} />;
      })()}
    </section>
  );
}
function safeReport<T>(fn: () => T): T | null { try { return fn(); } catch { return null; } }
export type { Book };
