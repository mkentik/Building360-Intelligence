import { useEffect, useState } from "react";
import type { AppStore, ProdAdmin } from "./appStore";
import type { Company, OpenShare, OrgRow, PlatformLogRow, ReconRow } from "./backend";
import { parseEuroToMinor } from "./eur";
import { fmt, type Messages } from "./i18n";
import { formatMinor } from "./money";
import { Feedback, Pill, Select, Table, TextField } from "./ui";

interface Props { api: ProdAdmin; store: AppStore; t: Messages; il: string; userId: string }

/** Runs a server call and shows a refusal as a visible alert. The server message is shown as sent. */
function useArun() {
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<string | void>): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try { const r = await fn(); setError(null); setOk(typeof r === "string" ? r : null); }
    catch (e) { setOk(null); setError(e instanceof Error ? `${(e as { code?: string }).code ?? "ERROR"}: ${e.message}` : "ERROR"); }
    finally { setBusy(false); }
  };
  return { error, ok, run, busy };
}
const EMPTY_ADDR = { street: "", number: "", postalCode: "", city: "", country: "GR" };
const eur = (il: string, m: number) => formatMinor(m, il);
const slug = (x: string) => x.replace(/[^A-Za-z0-9_-]/g, "");

/** Company administration against the real server: buildings with a mandatory address, complexes, shared expenses and their posting. */
export function ProdCompanyScreen({ api, t, il }: Props) {
  const { run, error, ok, busy } = useArun();
  const [org, setOrg] = useState(api.orgs[0]?.orgId ?? "");
  const [co, setCo] = useState<Company | null>(null);
  const [tick, setTick] = useState(0);
  const [b, setB] = useState({ id: "", name: "", lat: "", lon: "", ...EMPTY_ADDR });
  const [cx, setCx] = useState({ id: "", name: "", members: "" });
  const [sh, setSh] = useState({ cx: "", month: new Date().toISOString().slice(0, 7), amount: "", description: "", key: "" });
  const [recon, setRecon] = useState<ReconRow[] | null>(null);
  const [open, setOpen] = useState<{ building: string; rows: OpenShare[] } | null>(null);
  const [post, setPost] = useState({ building: "", service: "" });
  const isAdmin = api.orgs.find((o) => o.orgId === org)?.admin === true;
  const mine = api.buildings.filter((x) => x.orgId === org);
  useEffect(() => {
    let live = true;
    if (!org) return;
    api.listCompany(org).then((r) => { if (live) setCo(r); }).catch(() => { if (live) setCo(null); });
    return () => { live = false; };
  }, [org, tick, api]);
  const refresh = () => setTick((n) => n + 1);
  if (api.orgs.length === 0) return <section><p role="alert">{t.paNoAccess}</p></section>;
  const suspended = co?.status === "suspended";
  const parseMicro = (v: string, lim: number): number | null => {
    if (!v.trim()) return null;
    if (!/^-?\d{1,3}(\.\d{1,6})?$/.test(v.trim())) throw new Error(t.adLat);
    const n = Math.trunc(Number(v.trim()) * 1_000_000 + (Number(v.trim()) < 0 ? -0.5 : 0.5));
    if (Math.abs(n) > lim * 1_000_000) throw new Error(t.adLat);
    return n;
  };
  return (
    <section aria-labelledby="h-pa">
      <h1 id="h-pa">{t.paTitle}</h1>
      <p className="note">{t.paNote}</p>
      <Feedback t={t} error={error} ok={ok} />
      {api.orgs.length > 1 && <Select label={t.paCompanyPick} value={org} onChange={(v) => { setOrg(v); setCo(null); }} options={api.orgs.map((o) => ({ value: o.orgId, label: o.orgId }))} />}
      {suspended && <p role="alert">{t.plSuspendedNote}</p>}
      <h2>{t.paBuildings}</h2>
      {!co || co.buildings.length === 0 ? <p>{t.paNoBuildings}</p> : (
        <Table head={[t.adId, t.name, t.paAddress, t.paColUnits, t.paColVersion]} rows={co.buildings.map((x) => [
          x.id, x.name, x.address ? `${x.address.street} ${x.address.number}, ${x.address.postalCode} ${x.address.city}, ${x.address.country}` : "-", x.members, x.version])} />
      )}
      {isAdmin && !suspended && (
        <form className="form" aria-labelledby="h-pnb" onSubmit={(e) => { e.preventDefault(); void run(async () => {
          const lat = parseMicro(b.lat, 90); const lon = parseMicro(b.lon, 180);
          await api.createBuilding(org, b.id.trim(), b.name.trim(), { street: b.street, number: b.number, postalCode: b.postalCode, city: b.city, country: b.country }, lat, lon);
          const name = b.name; setB({ id: "", name: "", lat: "", lon: "", ...EMPTY_ADDR }); refresh();
          return fmt(t.adCreated, { name });
        }); }}>
          <h2 id="h-pnb">{t.adNewBuilding}</h2>
          <TextField label={t.adBuildingId} value={b.id} onChange={(v) => setB({ ...b, id: v })} />
          <TextField label={t.adBuildingName} value={b.name} onChange={(v) => setB({ ...b, name: v })} />
          <TextField label={t.adStreet} value={b.street} onChange={(v) => setB({ ...b, street: v })} />
          <TextField label={t.adNumber} value={b.number} onChange={(v) => setB({ ...b, number: v })} />
          <TextField label={t.adPostal} value={b.postalCode} onChange={(v) => setB({ ...b, postalCode: v })} />
          <TextField label={t.adCity} value={b.city} onChange={(v) => setB({ ...b, city: v })} />
          <TextField label={t.adCountry} value={b.country} onChange={(v) => setB({ ...b, country: v.toUpperCase() })} />
          <TextField label={t.adLat} value={b.lat} onChange={(v) => setB({ ...b, lat: v })} inputMode="decimal" />
          <TextField label={t.adLon} value={b.lon} onChange={(v) => setB({ ...b, lon: v })} inputMode="decimal" />
          <button type="submit" disabled={busy}>{t.adCreate}</button>
        </form>
      )}
      <h2>{t.paComplexes}</h2>
      {!co || co.complexes.length === 0 ? <p>{t.paNoComplexes}</p> : <Table head={[t.paComplexId, t.name, t.buildings]} rows={co.complexes.map((x) => [x.id, x.name, x.members.map((m) => `${m.building}:${m.weight}`).join(", ")])} />}
      {isAdmin && !suspended && (
        <form className="form" aria-labelledby="h-pnc" onSubmit={(e) => { e.preventDefault(); void run(async () => {
          const members = cx.members.split(",").map((x) => x.trim()).filter(Boolean).map((x) => {
            const [building, w] = x.split(":");
            if (!building || !w || !/^[1-9]\d{0,8}$/.test(w)) throw new Error(t.paMembersHelp);
            return { building: building.trim(), weight: Number(w) };
          });
          await api.createComplex(org, cx.id.trim(), cx.name.trim(), members);
          const name = cx.name; setCx({ id: "", name: "", members: "" }); refresh();
          return fmt(t.adComplexCreated, { name });
        }); }}>
          <h3 id="h-pnc">{t.adNewComplex}</h3>
          <TextField label={t.paComplexId} value={cx.id} onChange={(v) => setCx({ ...cx, id: v })} />
          <TextField label={t.adComplexName} value={cx.name} onChange={(v) => setCx({ ...cx, name: v })} />
          <p className="note">{t.paMembersHelp}</p>
          <TextField label={t.paMembers} value={cx.members} onChange={(v) => setCx({ ...cx, members: v })} />
          <button type="submit" disabled={busy}>{t.adCreateComplex}</button>
        </form>
      )}
      {co && co.complexes.length > 0 && (
        <form className="form" aria-labelledby="h-psx" onSubmit={(e) => { e.preventDefault(); void run(async () => {
          const minor = parseEuroToMinor(sh.amount); if (minor === null || minor < 1) throw new Error(t.amountInvalid);
          const cxId = sh.cx || (co.complexes[0] as { id: string }).id;
          const key = sh.key.trim() || `sx-${sh.month}-${slug(cxId)}-${minor}`;
          const r = await api.recordSharedExpense(org, cxId, key, sh.month, minor, sh.description);
          const parts = Object.entries(r.shares).map(([k, v]) => `${k} ${eur(il, v)}`).join(", ");
          return fmt(r.repeat ? t.paRepeat : t.paRecorded, { id: r.id, parts });
        }); }}>
          <h3 id="h-psx">{t.paSharedTitle}</h3>
          <p className="note">{t.paSharedHelp}</p>
          <Select label={t.paComplexes} value={sh.cx || (co.complexes[0] as { id: string }).id} onChange={(v) => setSh({ ...sh, cx: v })} options={co.complexes.map((x) => ({ value: x.id, label: x.name }))} />
          <TextField label={t.adMonth} value={sh.month} onChange={(v) => setSh({ ...sh, month: v })} />
          <TextField label={t.adAmount} value={sh.amount} onChange={(v) => setSh({ ...sh, amount: v })} inputMode="decimal" />
          <TextField label={t.adDescription} value={sh.description} onChange={(v) => setSh({ ...sh, description: v })} />
          <TextField label={t.paKey} value={sh.key} onChange={(v) => setSh({ ...sh, key: v })} />
          <button type="submit" disabled={busy}>{t.adRecord}</button>
          <button type="button" disabled={busy} onClick={() => void run(async () => { setRecon(await api.reconcileComplex(org, sh.cx || (co.complexes[0] as { id: string }).id)); })}>{t.paReconcile}</button>
        </form>
      )}
      {recon && (recon.length === 0 ? <p>{t.paNoOpen}</p> : (
        <>
          <h3>{t.paReconTitle}</h3>
          <Table head={[t.paColMonth, t.paColAmount, t.paColShares, t.paColPosted, t.paColBalanced]} rows={recon.map((r) => [r.month, eur(il, r.amountMinor), eur(il, r.sharesMinor), `${r.posted}/${r.buildings}`, <Pill key={r.id} text={r.balanced ? t.paYes : t.paNo} tone={r.balanced ? "ok" : "bad"} />])} />
        </>
      ))}
      <h2>{t.paOpenTitle}</h2>
      {mine.length === 0 ? <p>{t.paNoOpen}</p> : (
        <>
          <Select label={t.paBuildingPick} value={post.building || (mine[0] as { buildingId: string }).buildingId} onChange={(v) => { setPost({ ...post, building: v }); setOpen(null); }} options={mine.map((x) => ({ value: x.buildingId, label: x.name }))} />
          <button type="button" disabled={busy} onClick={() => void run(async () => { const bid = post.building || (mine[0] as { buildingId: string }).buildingId; setOpen({ building: bid, rows: await api.openShares(org, bid) }); })}>{t.paShowOpen}</button>
          {open && (open.rows.length === 0 ? <p>{t.paNoOpen}</p> : (
            <>
              <Table head={[t.paColMonth, t.adDescription, t.paColAmount, ""]} rows={open.rows.map((r) => [r.month, r.description, eur(il, r.amountMinor), (
                <button key={r.sharedId} type="button" disabled={busy || !(mine.find((x) => x.buildingId === open.building)?.writable)} onClick={() => void run(async () => {
                  await api.postShare(org, open.building, { sharedId: r.sharedId, amountMinor: r.amountMinor, month: r.month, description: r.description, serviceId: post.service.trim() });
                  setOpen({ building: open.building, rows: await api.openShares(org, open.building) });
                  return fmt(t.paPosted, { name: mine.find((x) => x.buildingId === open.building)?.name ?? open.building });
                })}>{t.paPost}</button>)])} />
              <TextField label={t.paServiceId} value={post.service} onChange={(v) => setPost({ ...post, service: v })} />
            </>
          ))}
        </>
      )}
    </section>
  );
}

/** Platform operator against the real server: companies with counts, status changes with a reason, and the operator log. */
export function ProdPlatformScreen({ api, t }: Props) {
  const { run, error, ok, busy } = useArun();
  const [orgs, setOrgs] = useState<OrgRow[]>([]);
  const [log, setLog] = useState<PlatformLogRow[]>([]);
  const [tick, setTick] = useState(0);
  const [n, setN] = useState({ name: "", email: "" });
  const [reason, setReason] = useState("");
  useEffect(() => {
    let live = true;
    void (async () => { try { const [o, l] = await Promise.all([api.platformListOrgs(), api.platformLog()]); if (live) { setOrgs(o); setLog(l); } } catch { if (live) { setOrgs([]); setLog([]); } } })();
    return () => { live = false; };
  }, [api, tick]);
  const refresh = () => setTick((x) => x + 1);
  const needReason = (): void => { if (reason.trim().length < 5) throw new Error(t.paReasonShort); };
  return (
    <section aria-labelledby="h-ppl">
      <h1 id="h-ppl">{t.paPlatformTitle}</h1>
      <p className="note">{t.paPlatformNote}</p>
      <Feedback t={t} error={error} ok={ok} />
      <h2>{t.plOrgs}</h2>
      <TextField label={t.plReason} value={reason} onChange={setReason} />
      <Table head={[t.plColName, t.plColStatus, t.plColBuildings, t.plColStaff, ""]} rows={orgs.map((o) => [
        `${o.name} (${o.orgId})`, <Pill key="s" text={o.status === "active" ? t.plActive : t.plSuspended} tone={o.status === "active" ? "ok" : "bad"} />, o.buildings, o.members,
        <button key="b" type="button" disabled={busy} onClick={() => void run(async () => { needReason(); await api.platformSetOrgStatus(o.orgId, o.status === "active" ? "suspended" : "active", reason.trim()); refresh(); return o.status === "active" ? t.plSuspended1 : t.plReactivated1; })}>{o.status === "active" ? t.plSuspend : t.plReactivate}</button>,
      ])} />
      <form className="form" aria-labelledby="h-pno" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api.platformCreateOrg(n.name.trim(), n.email.trim()); const name = n.name; setN({ name: "", email: "" }); refresh(); return fmt(t.plOrgCreated, { name }); }); }}>
        <h2 id="h-pno">{t.plNewOrg}</h2>
        <TextField label={t.plOrgName} value={n.name} onChange={(v) => setN({ ...n, name: v })} />
        <TextField label={t.paAdminEmail} value={n.email} onChange={(v) => setN({ ...n, email: v })} type="email" />
        <button type="submit" disabled={busy}>{t.plCreateOrg}</button>
      </form>
      <h2>{t.plAudit}</h2>
      <Table head={[t.plAt, t.plBy, t.plAction, t.plReason]} rows={log.map((l) => [l.at, l.actor.slice(0, 8), l.action, l.reason ?? ""])} />
    </section>
  );
}

/** Shown when the account has no building: a platform operator, or a new company administrator before the first building exists. */
export function AdminOnlyApp({ api, store, t, il, userId, banner, locale }: Props & { banner: string; locale: string }) {
  const [tab, setTab] = useState<"company" | "platform">(api.orgs.length > 0 ? "company" : "platform");
  const tabs = [
    ...(api.orgs.length > 0 ? [{ id: "company" as const, label: t.tabAdmin }] : []),
    ...(api.isOperator ? [{ id: "platform" as const, label: t.tabPlatform }] : []),
  ];
  return (
    <div className="shell" lang={locale}>
      <div className="demo-banner" role="status">{banner}</div>
      <main id="main" className="main" tabIndex={-1}>
        <p className="note">{t.paOpsOnly}</p>
        <nav aria-label={t.tabAdmin} className="tabs">
          {tabs.map((x) => <button key={x.id} type="button" aria-current={tab === x.id ? "page" : undefined} onClick={() => setTab(x.id)}>{x.label}</button>)}
          <button type="button" onClick={() => store.signOut()}>{t.signOut}</button>
        </nav>
        {tab === "company" && api.orgs.length > 0 && <ProdCompanyScreen api={api} store={store} t={t} il={il} userId={userId} />}
        {tab === "platform" && api.isOperator && <ProdPlatformScreen api={api} store={store} t={t} il={il} userId={userId} />}
      </main>
    </div>
  );
}
