import { useState } from "react";
import { UNIT_TYPES, parseCoordinate, planImport, parseDelimited, readXlsx, type ChangeInput, type ImportPlan, type NodeKind, type StructNode, type UnitOnboarding, type UnitType } from "@b360/domain";
import { Feedback, Pill, Select, Table, TextField, useRun, type Ctx } from "./ui";
import { fmt } from "./i18n";

const KINDS: NodeKind[] = ["complex", "building", "entrance", "floor"];
const PARENT: Record<NodeKind, NodeKind[]> = { complex: [], building: ["complex"], entrance: ["building"], floor: ["building", "entrance"] };
const firstOfNextMonth = (d: string) => { const [y, m] = d.split("-").map(Number) as [number, number]; return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`; };
const num = (s: string) => (/^\d{1,12}$/.test(s.trim()) ? Number(s.trim()) : NaN);
const pathOf = (nodes: StructNode[], id: string): string => { const n = nodes.find((x) => x.id === id); return n ? (n.parentId ? `${pathOf(nodes, n.parentId)} / ` : "") + n.name : id; };

export function StructureScreen({ c }: { c: Ctx }) {
  const st = c.mods.structure;
  const t = c.t;
  const manage = c.can("structure:manage");
  const approve = c.can("structure:approve");
  const [tab, setTab] = useState<"overview" | "wizard" | "changes" | "import" | "approvals">("overview");
  const [, bump] = useState(0);
  const refresh = () => bump((n) => n + 1);
  const { run, error, ok, clear } = useRun();
  const view = st.view(c.userId);
  const nodes = view.nodes;
  const defaultFrom = firstOfNextMonth(c.book.currentDate);
  const [from, setFrom] = useState(defaultFrom);
  const keys = [...new Set(c.book.unitRegistry().flatMap((u) => Object.keys(u.weights)))].sort();
  const tabs: [typeof tab, string][] = [["overview", t.stOverview], ...(manage ? [["wizard", t.stWizard], ["changes", t.stChanges], ["import", t.stImport]] as [typeof tab, string][] : []), ["approvals", t.stApprovals]];
  return (
    <section aria-labelledby="h-st">
      <h1 id="h-st">{t.stTitle}</h1>
      {!manage && <p className="note">{t.stNoRight}</p>}
      <p className="note">{t.stHistoryNote}</p>
      <div role="group" aria-label={t.stTitle} className="lang">
        {tabs.map(([id, label]) => <button key={id} type="button" aria-pressed={tab === id} onClick={() => { clear(); setTab(id); }}>{label}</button>)}
      </div>
      <Feedback t={t} error={error} ok={ok} />
      {tab === "overview" && <Overview c={c} nodes={nodes} />}
      {tab === "wizard" && manage && <Wizard c={c} nodes={nodes} keys={keys} from={from} setFrom={setFrom} run={run} refresh={refresh} />}
      {tab === "changes" && manage && <Changes c={c} keys={keys} from={from} setFrom={setFrom} run={run} refresh={refresh} />}
      {tab === "import" && manage && <ImportTab c={c} from={from} setFrom={setFrom} run={run} refresh={refresh} />}
      {tab === "approvals" && <Approvals c={c} approve={approve} manage={manage} run={run} refresh={refresh} />}
    </section>
  );
}

type Run = ReturnType<typeof useRun>["run"];

function Overview({ c, nodes }: { c: Ctx; nodes: StructNode[] }) {
  const t = c.t, st = c.mods.structure;
  const [q, setQ] = useState("");
  const [type, setType] = useState("");
  const [state, setState] = useState("");
  const [date, setDate] = useState(c.book.currentDate);
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(date);
  const rows = valid ? st.search(c.userId, date, { ...(q ? { query: q } : {}), ...(type ? { type: type as UnitType } : {}), ...(state ? { active: state === "active" } : {}) }) : [];
  const sums = valid ? st.summaryByNode(c.userId, date) : [];
  const noOwner = valid ? st.onboardingGaps(c.userId, date) : [];
  return (
    <>
      <h2>{t.onGapsTitle}</h2>
      {noOwner.length === 0 ? <p role="status">{t.onNoGaps}</p> : <div role="alert"><ul>{noOwner.slice(0, 50).map((u) => <li key={u}>{fmt(t.onUnitMsg, { unit: u, date })}</li>)}</ul></div>}
      <h2>{t.stNodes}</h2>
      {nodes.length === 0 ? <p>{t.stNoUnits}</p> : (
        <ul aria-label={t.stNodes}>
          {sums.map((s) => <li key={s.id}>{t[`stKind_${s.kind}` as "stKind_complex"]}: <strong>{pathOf(nodes, s.id)}</strong> ({s.id}) · {fmt(t.stUnitsCount, { n: String(s.units) })} {Object.entries(s.byType).map(([k, n]) => `${t[`stType_${k}` as "stType_shop"] ?? k} ${n}`).join(", ")}</li>)}
        </ul>
      )}
      <div className="form">
        <TextField label={t.stSearch} value={q} onChange={setQ} />
        <Select label={t.stFilterType} value={type} onChange={setType} options={[{ value: "", label: t.stAnyType }, ...UNIT_TYPES.map((x) => ({ value: x, label: t[`stType_${x}` as "stType_shop"] }))]} />
        <Select label={t.stFilterState} value={state} onChange={setState} options={[{ value: "", label: t.stAny }, { value: "active", label: t.stActive }, { value: "archived", label: t.stInactive }]} />
        <TextField label={t.stOnDate} value={date} onChange={setDate} />
      </div>
      {rows.length === 0 ? <p>{t.stNoUnits}</p> : (
        <Table caption={t.stTitle} head={[t.stUnit, t.stType, t.stPath, t.stOwner, t.stState]} rows={rows.map((r) => [r.code, t[`stType_${r.type}` as "stType_shop"], r.path.join(" / "), r.ownerLabel, <Pill key="s" text={r.active ? t.stActive : t.stInactive} tone={r.active ? "ok" : "neutral"} />])} />
      )}
    </>
  );
}

function Wizard({ c, nodes, keys, from, setFrom, run, refresh }: { c: Ctx; nodes: StructNode[]; keys: string[]; from: string; setFrom: (v: string) => void; run: Run; refresh: () => void }) {
  const t = c.t, st = c.mods.structure;
  const [step, setStep] = useState(1);
  const [kind, setKind] = useState<NodeKind>("building");
  const [name, setName] = useState("");
  const [parent, setParent] = useState("");
  const [level, setLevel] = useState("0");
  const [addr, setAddr] = useState({ street: "", number: "", postalCode: "", city: "", country: "GR" });
  const [lat, setLat] = useState("");
  const [lon, setLon] = useState("");
  const [place, setPlace] = useState("");
  const [utype, setUtype] = useState<UnitType>("apartment");
  const [count, setCount] = useState("1");
  const [prefix, setPrefix] = useState("A");
  const [features, setFeatures] = useState("");
  const [own, setOwn] = useState(""), [ev, setEv] = useState(""), [ten, setTen] = useState(""), [pays, setPays] = useState("");
  const wkeys = keys.length ? keys : ["mil"];
  const [w, setW] = useState<Record<string, string>>({});
  const [extra, setExtra] = useState("");
  const allKeys = extra.trim() && /^[a-z0-9_]{1,30}$/.test(extra.trim()) && !wkeys.includes(extra.trim()) && keys.length === 0 ? [...wkeys, extra.trim()] : wkeys;
  const [reason, setReason] = useState("");
  const [impact, setImpact] = useState<string>("");
  const parents = nodes.filter((n) => PARENT[kind].includes(n.kind) && n.status === "active");
  const placeable = nodes.filter((n) => n.kind !== "complex" && n.status === "active");
  const input = (): ChangeInput => {
    const n = num(count);
    if (!(n >= 1 && n <= 500)) throw new Error("1-500");
    const ws = Object.fromEntries(allKeys.map((k) => [k, num(w[k] ?? "")]));
    const used = new Set(c.book.unitRegistry().map((u) => u.code));
    const units = [];
    for (let i = 1, made = 0; made < n; i++) { const code = `${prefix}${i}`; if (!used.has(code)) { units.push({ code, type: utype, nodeId: place, ownerLabel: code, weights: ws, features: features.split(",").map((x) => x.trim()).filter(Boolean) }); made++; } }
    const ob = n === 1 ? onboardingOf(own, ev, ten, pays) : undefined;
    if (!ob && own.trim() && n !== 1) throw new Error(t.onSeveral);
    return { kind: "addUnits", from, units: ob ? units.map((u) => ({ ...u, onboarding: ob })) : units };
  };
  const stepName = [t.stStepNodes, t.stStepUnits, t.stStepReview][step - 1] ?? "";
  return (
    <>
      <h2>{fmt(t.stStep, { n: String(step), total: "3", name: stepName })}</h2>
      {step === 1 && (
        <div className="form">
          <Select label={t.stKind} value={kind} onChange={(v) => { setKind(v as NodeKind); setParent(""); }} options={KINDS.map((k) => ({ value: k, label: t[`stKind_${k}` as "stKind_complex"] }))} />
          <TextField label={t.stName} value={name} onChange={setName} />
          {kind !== "complex" && <Select label={t.stParent} value={parent} onChange={setParent} options={[{ value: "", label: t.stNoParent }, ...parents.map((p) => ({ value: p.id, label: pathOf(nodes, p.id) }))]} />}
          {kind === "floor" && <TextField label={t.stLevel} value={level} onChange={setLevel} inputMode="numeric" />}
          {kind === "building" && (<>
            <TextField label={t.stStreet} value={addr.street} onChange={(v) => setAddr({ ...addr, street: v })} />
            <TextField label={t.stNumber} value={addr.number} onChange={(v) => setAddr({ ...addr, number: v })} />
            <TextField label={t.stPostal} value={addr.postalCode} onChange={(v) => setAddr({ ...addr, postalCode: v })} />
            <TextField label={t.stCity} value={addr.city} onChange={(v) => setAddr({ ...addr, city: v })} />
            <TextField label={t.stCountry} value={addr.country} onChange={(v) => setAddr({ ...addr, country: v.toUpperCase() })} />
            <TextField label={t.stLat} value={lat} onChange={setLat} inputMode="decimal" />
            <TextField label={t.stLon} value={lon} onChange={setLon} inputMode="decimal" />
            <p className="note">{t.stPhotoNote}</p>
          </>)}
          <button type="button" onClick={() => run(() => {
            const n = st.addNode(c.userId, { kind, name, ...(parent ? { parentId: parent } : {}), ...(kind === "floor" ? { level: Number(level) } : {}), ...(kind === "building" && addr.street ? { address: addr } : {}), ...(kind === "building" && lat && lon ? { latMicro: parseCoordinate(lat, 90), lonMicro: parseCoordinate(lon, 180) } : {}) });
            setName(""); refresh();
            return fmt(t.stNodeAdded, { name: n.name, id: n.id });
          })}>{t.stAddNode}</button>
        </div>
      )}
      {step === 2 && (
        <div className="form">
          <Select label={t.stPlace} value={place} onChange={setPlace} options={[{ value: "", label: "-" }, ...placeable.map((p) => ({ value: p.id, label: pathOf(nodes, p.id) }))]} />
          <Select label={t.stType} value={utype} onChange={(v) => setUtype(v as UnitType)} options={UNIT_TYPES.map((x) => ({ value: x, label: t[`stType_${x}` as "stType_shop"] }))} />
          <TextField label={t.stCount} value={count} onChange={setCount} inputMode="numeric" />
          <TextField label={t.stPrefix} value={prefix} onChange={setPrefix} />
          <TextField label={t.stFeatures} value={features} onChange={setFeatures} />
          <OnboardingFields c={c} owners={own} setOwners={setOwn} evidence={ev} setEvidence={setEv} tenant={ten} setTenant={setTen} pays={pays} setPays={setPays} />
          <fieldset><legend>{t.stWeights}</legend>
            {allKeys.map((k) => <TextField key={k} label={fmt(t.stWeightKey, { key: k })} value={w[k] ?? ""} onChange={(v) => setW({ ...w, [k]: v })} inputMode="numeric" />)}
            {keys.length === 0 && <TextField label={t.stNewWeight} value={extra} onChange={setExtra} />}
          </fieldset>
          <TextField label={t.stFrom} value={from} onChange={setFrom} />
        </div>
      )}
      {step === 3 && (
        <div className="form">
          <TextField label={t.stReason} value={reason} onChange={setReason} />
          <button type="button" onClick={() => run(() => { const i = st.preview(c.userId, input()); setImpact(fmt(t.stImpact, { a: String(i.activeBefore), b: String(i.activeAfter), w: JSON.stringify(i.weightTotalsAfter) })); })}>{t.stPreview}</button>
          {impact && <p role="status">{impact}</p>}
          <button type="button" onClick={() => run(() => { const r = st.propose(c.userId, input(), reason || "wizard"); refresh(); return r.status === "pending" ? fmt(t.stPendingMsg, { id: r.id }) : t.stApplied; })}>{t.stApply}</button>
        </div>
      )}
      <div className="actions">
        <button type="button" disabled={step === 1} onClick={() => setStep(step - 1)}>{t.stBack}</button>
        <button type="button" disabled={step === 3} onClick={() => setStep(step + 1)}>{t.stNext}</button>
      </div>
    </>
  );
}


/** "Maria:1/2,Nikos:1/2" -> owners with exact fractions. Text only, no floating point. */
function parseOwners(text: string, evidence: string): { holder: string; num: number; den: number; evidence: string }[] {
  return text.split(",").map((x) => x.trim()).filter(Boolean).map((x) => {
    const m = /^(.+):(\d{1,6})\/(\d{1,6})$/.exec(x);
    if (!m) throw new Error(x);
    return { holder: (m[1] as string).trim(), num: Number(m[2]), den: Number(m[3]), evidence };
  });
}
function onboardingOf(ownersText: string, evidence: string, tenant: string, pays: string): UnitOnboarding | undefined {
  const owners = parseOwners(ownersText, evidence || "Owners' declaration (not yet verified against a deed)");
  if (owners.length === 0) return undefined;
  return { owners, ...(tenant.trim() ? { tenant: { tenant: tenant.trim(), paysServices: pays.split(",").map((x) => x.trim()).filter(Boolean) } } : {}) };
}
function OnboardingFields({ c, owners, setOwners, evidence, setEvidence, tenant, setTenant, pays, setPays }: { c: Ctx; owners: string; setOwners: (v: string) => void; evidence: string; setEvidence: (v: string) => void; tenant: string; setTenant: (v: string) => void; pays: string; setPays: (v: string) => void }) {
  const t = c.t;
  return (
    <fieldset>
      <legend>{t.onTitle}</legend>
      <p className="note">{t.onHelp}</p>
      <TextField label={t.onOwners} value={owners} onChange={setOwners} />
      <TextField label={t.onEvidence} value={evidence} onChange={setEvidence} />
      <TextField label={t.onTenant} value={tenant} onChange={setTenant} />
      <TextField label={t.onTenantPays} value={pays} onChange={setPays} />
    </fieldset>
  );
}

function Changes({ c, keys, from, setFrom, run, refresh }: { c: Ctx; keys: string[]; from: string; setFrom: (v: string) => void; run: Run; refresh: () => void }) {
  const t = c.t, st = c.mods.structure;
  const [act, setAct] = useState<"archiveUnit" | "activateUnit" | "setWeights" | "relocate" | "merge" | "split">("archiveUnit");
  const [unit, setUnit] = useState("");
  const [reason, setReason] = useState("");
  const [text, setText] = useState("");
  const [code, setCode] = useState("");
  const [place, setPlace] = useState("");
  const [own, setOwn] = useState(""), [ev, setEv] = useState(""), [ten, setTen] = useState(""), [pays, setPays] = useState("");
  const nodes = st.view(c.userId).nodes.filter((n) => n.kind !== "complex" && n.status === "active");
  const parse = (s: string) => Object.fromEntries(s.split(",").map((x) => x.trim()).filter(Boolean).map((x) => { const [k, v] = x.split("="); return [k?.trim() ?? "", num(v ?? "")]; }));
  const input = (): ChangeInput => {
    if (act === "archiveUnit") return { kind: act, from, unit, reason };
    if (act === "activateUnit") return { kind: act, from, unit };
    if (act === "setWeights") return { kind: act, from, unit, weights: parse(text) };
    if (act === "relocate") return { kind: act, from, unit, nodeId: place };
    if (act === "merge") return { kind: act, from, sources: text.split(",").map((x) => x.trim()).filter(Boolean), into: { code, type: "apartment", nodeId: place, ownerLabel: code, ...(onb(own) ? { onboarding: onb(own) as UnitOnboarding } : {}) } };
    const groups = own.split(";");
    const parts = text.split(",").map((x) => x.trim()).filter(Boolean).map((p, pi) => { const [pc, ...vals] = p.split(":"); const ob = onb(groups[pi] ?? ""); return { code: pc?.trim() ?? "", type: "apartment" as UnitType, nodeId: place, ownerLabel: pc?.trim() ?? "", ...(ob ? { onboarding: ob } : {}), weights: Object.fromEntries(keys.map((k, i) => [k, num(vals[i] ?? "")])) }; });
    return { kind: "split", from, source: unit, into: parts };
  };
  const onb = (o: string) => onboardingOf(o, ev, ten, pays);
  const acts = ["archiveUnit", "activateUnit", "setWeights", "relocate", "merge", "split"] as const;
  return (
    <div className="form">
      <Select label={t.stAction} value={act} onChange={(v) => setAct(v as typeof act)} options={acts.map((a) => ({ value: a, label: t[`stAct_${a}` as "stAct_merge"] }))} />
      {act !== "merge" && <Select label={t.stUnit} value={unit} onChange={setUnit} options={[{ value: "", label: "-" }, ...c.book.unitRegistry().map((u) => ({ value: u.code, label: u.code }))]} />}
      {act === "archiveUnit" && <TextField label={t.stReason} value={reason} onChange={setReason} />}
      {act === "setWeights" && <TextField label={t.stWeightsInput} value={text} onChange={setText} />}
      {act === "merge" && (<><TextField label={t.stSources} value={text} onChange={setText} /><TextField label={t.stNewCode} value={code} onChange={setCode} /></>)}
      {act === "split" && (<><TextField label={fmt(t.stParts, { w1: keys[0] ?? "", w2: keys[1] ?? "" })} value={text} onChange={setText} /><p className="note">{t.stPartsHelp}</p></>)}
      {(act === "relocate" || act === "merge" || act === "split") && <Select label={t.stPlace} value={place} onChange={setPlace} options={[{ value: "", label: "-" }, ...nodes.map((n) => ({ value: n.id, label: pathOf(nodes, n.id) }))]} />}
      {(act === "merge" || act === "split") && <OnboardingFields c={c} owners={own} setOwners={setOwn} evidence={ev} setEvidence={setEv} tenant={ten} setTenant={setTen} pays={pays} setPays={setPays} />}
      {act === "split" && <p className="note">{t.onSplitHelp}</p>}
      <TextField label={t.stFrom} value={from} onChange={setFrom} />
      <button type="button" onClick={() => run(() => { const i = st.preview(c.userId, input()); return fmt(t.stImpact, { a: String(i.activeBefore), b: String(i.activeAfter), w: JSON.stringify(i.weightTotalsAfter) }); })}>{t.stPreview}</button>
      <button type="button" onClick={() => run(() => { const r = st.propose(c.userId, input(), reason || act); refresh(); return r.status === "pending" ? fmt(t.stPendingMsg, { id: r.id }) : t.stApplied; })}>{t.stApply}</button>
    </div>
  );
}

function ImportTab({ c, from, setFrom, run, refresh }: { c: Ctx; from: string; setFrom: (v: string) => void; run: Run; refresh: () => void }) {
  const t = c.t, st = c.mods.structure;
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const load = async (f: File | undefined) => {
    if (!f) return;
    run(() => { setPlan(null); });
    try {
      const table = /\.xlsx$/i.test(f.name) ? await readXlsx(new Uint8Array(await f.arrayBuffer())) : parseDelimited(await f.text());
      setPlan(planImport(table, { from, existingCodes: c.book.unitRegistry().map((u) => u.code) }));
    } catch (e) { run(() => { throw e; }); }
  };
  const apply = () => run(() => {
    if (!plan) return;
    const ids = new Map<string, string>();
    const existing = st.view(c.userId).nodes;
    const key = (p: string[]) => p.join("/");
    for (const n of plan.nodes) {
      const parentPath = n.path.slice(0, -1);
      const parent = parentPath.length ? ids.get(key(parentPath)) : undefined;
      const have = existing.find((e) => e.kind === n.kind && e.name === n.path.at(-1) && (e.parentId ?? "") === (parent ?? ""));
      if (have) { ids.set(key(n.path), have.id); continue; }
      const made = st.addNode(c.userId, { kind: n.kind, ...(parent ? { parentId: parent } : {}), name: n.path.at(-1) as string, ...(n.level !== undefined ? { level: n.level } : {}), ...(n.address ? { address: n.address } : {}), ...(n.latMicro !== undefined && n.lonMicro !== undefined ? { latMicro: n.latMicro, lonMicro: n.lonMicro } : {}) });
      ids.set(key(n.path), made.id);
    }
    const r = st.propose(c.userId, { kind: "addUnits", from: plan.from, units: plan.units.map((u) => ({ code: u.code, type: u.type, nodeId: ids.get(key(u.nodePath)) as string, ownerLabel: u.ownerLabel, weights: u.weights, features: u.features, ...(u.onboarding ? { onboarding: u.onboarding } : {}) })) }, "import");
    setPlan(null); refresh();
    return r.status === "pending" ? fmt(t.stPendingMsg, { id: r.id }) : t.stApplied;
  });
  return (
    <div className="form">
      <p>{t.stImportHelp}</p>
      <TextField label={t.stFrom} value={from} onChange={setFrom} />
      <label>{t.stImportFile}<input type="file" accept=".csv,.tsv,.txt,.xlsx" onChange={(e) => void load(e.target.files?.[0])} /></label>
      {plan && (<>
        <p role="status">{fmt(t.stImportPlan, { u: String(plan.units.length), n: String(plan.nodes.length), e: String(plan.errors.length) })}</p>
        {plan.errors.length > 0 && <ul role="alert">{plan.errors.slice(0, 50).map((e, i) => <li key={i}>{fmt(t.stImportRow, { row: String(e.row), message: e.message })}</li>)}</ul>}
        {plan.errors.length > 0 ? <p className="note">{t.stImportBlocked}</p> : <button type="button" onClick={apply}>{t.stImportApply}</button>}
      </>)}
    </div>
  );
}

function Approvals({ c, approve, manage, run, refresh }: { c: Ctx; approve: boolean; manage: boolean; run: Run; refresh: () => void }) {
  const t = c.t, st = c.mods.structure;
  const [note, setNote] = useState("");
  const all = st.changes(c.userId);
  const pending = all.filter((x) => x.status === "pending");
  return (
    <>
      <h2>{t.stPendingList}</h2>
      {pending.length === 0 ? <p>{t.stNoPending}</p> : (
        <Table head={[t.stKindCol, t.stReason, t.stImpact.split(".")[0] ?? "", ""]} rows={pending.map((p) => [`${p.kind} ${p.input.from}`, p.reason, `${p.impact.activeBefore} → ${p.impact.activeAfter}`,
          <span key="a" className="actions">
            {approve && <button type="button" onClick={() => run(() => { st.approve(c.userId, p.id, note); refresh(); return t.stApplied; })}>{t.stApprove}</button>}
            {approve && <button type="button" onClick={() => run(() => { st.reject(c.userId, p.id, note || "-"); refresh(); })}>{t.stReject}</button>}
            {manage && p.proposedBy === c.userId && <button type="button" onClick={() => run(() => { st.withdraw(c.userId, p.id); refresh(); })}>{t.stWithdraw}</button>}
          </span>])} />
      )}
      {approve && pending.length > 0 && <TextField label={t.stReason} value={note} onChange={setNote} />}
      <h2>{t.stHistory}</h2>
      <Table head={[t.stKindCol, t.stFrom, t.stStatus, t.stBy]} rows={all.map((x) => [x.kind, x.input.from, <Pill key="s" text={t[`stStatus_${x.status}` as "stStatus_applied"]} tone={x.status === "applied" ? "ok" : x.status === "pending" ? "warn" : "neutral"} />, `${x.proposedBy}${x.decidedBy && x.decidedBy !== x.proposedBy ? ` → ${x.decidedBy}` : ""}`])} />
    </>
  );
}
