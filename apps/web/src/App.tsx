import { Fragment, useEffect, useMemo, useState, useSyncExternalStore, useTransition, type CSSProperties } from "react";
import type { Action, DeepLink, ModuleKey, NoticeKind } from "@b360/domain";
import { LOCALES, detectLocale, fmt, intlLocale, messages, type Locale } from "./i18n";
import type { AppStore } from "./appStore";
import { WorkspacePicker, defaultStore, resetDemo, workspaceKey } from "@demo-ui";
import { SignIn } from "./SignIn";
import { SetupGuide, SetupScreen, Bills, More, FundsScreen, TreasuryScreen, RotationScreen, CommunityScreen, GovernanceScreen, MaintenanceScreen, ProcurementScreen, ReportsScreen, EnergyScreen, DocumentsScreen, InsightsScreen, AdminScreen, PlatformScreen, AdminOnlyApp, ProdCompanyScreen, ProdPlatformScreen, PortfolioScreen, StructureScreen, Connect, MessagesScreen, ResidentApp, ResidentsScreen, Wait } from "./screens";
import { Home } from "./HomeScreen";
import { clearLink, openLink, useLink } from "./deeplink";
import { ScreenBoundary, useNarrow, useOnline, type Ctx } from "./ui";

type Tab = "home" | "bills" | "treasury" | "setup" | "funds" | "community" | "governance" | "rotation" | "maintenance" | "procurement" | "reports" | "energy" | "documents" | "insights" | "portfolio" | "admin" | "platform" | "messages" | "residents" | "structure" | "more";
type Theme = "system" | "light" | "dark";
type Mode = "simple" | "pro";
/** Five groups: the bottom bar of a phone, and the headings of the side menu on wider screens. */
const GROUPS = [
  { id: "home", label: "tabHome", tabs: ["home"] },
  { id: "finance", label: "navFinance", tabs: ["bills", "treasury", "funds", "reports"] },
  { id: "property", label: "navProperty", tabs: ["structure", "setup", "maintenance", "procurement", "energy", "documents"] },
  { id: "tasks", label: "navTasks", tabs: ["community", "governance", "rotation", "messages", "residents"] },
  { id: "more", label: "navMore", tabs: ["portfolio", "admin", "platform", "insights", "more"] },
] as const satisfies readonly { id: string; label: string; tabs: readonly Tab[] }[];
const SIMPLE: Tab[] = ["home", "bills", "community", "messages", "documents", "maintenance", "more"];
/** The screen of each notification. A role without that screen sees the list of notifications in Messages. */
const SCREEN: Record<NoticeKind, Tab> = { message: "messages", emergency: "messages", expense: "bills", payment: "bills", approval: "treasury", meeting: "governance", vote: "governance", maintenance: "maintenance", announcement: "community", booking: "maintenance", reminder: "bills" };
const pref = <T extends string>(k: string, allowed: readonly T[], d: T): T => {
  try { const v = localStorage.getItem(k); return v && (allowed as readonly string[]).includes(v) ? (v as T) : d; } catch { return d; }
};
const keep = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* blocked */ } };
const FACILITY_MODULES: ModuleKey[] = ["elevator", "heating", "pool", "garden", "parking", "energy", "ev"];

/** A signed-in person without a role in the open building is signed out, after the draw. */
function Leave({ store }: { store: AppStore }) {
  useEffect(() => { store.signOut(); }, [store]);
  return null;
}

export function App({ initialLocale, store: given }: { initialLocale?: Locale; store?: AppStore }) {
  const store = useMemo(() => given ?? defaultStore(), [given]);
  useSyncExternalStore(store.subscribe, store.version);
  const [locale, setLocale] = useState<Locale>(initialLocale ?? detectLocale(navigator.languages ?? [navigator.language]));
  const ws = workspaceKey(store);
  const personas = store.personas();
  const t0 = messages[locale];
  const [, setTick] = useState(0);
  const [tab, setTab] = useState<Tab>("home");
  const [theme, setTheme] = useState<Theme>(() => pref("b360-theme", ["system", "light", "dark"] as const, "system"));
  const [mode, setMode] = useState<Mode>(() => pref("b360-mode", ["simple", "pro"] as const, "pro"));
  const [pending, startTransition] = useTransition();
  const online = useOnline();
  const narrow = useNarrow();
  const [tools, setTools] = useState(false);
  const t = t0;
  const banner = store.kind === "demo" ? t.demoBanner : t.prodBanner;
  const sess = store.session();
  useEffect(() => {
    // Watches the idle limit and records user activity. State is set only inside callbacks.
    const poll = setInterval(() => {
      store.session(); // notices an expired session and records that it timed out
      setTick((n) => n + 1);
    }, 5000);
    let last = 0;
    const seen = () => { const n = Date.now(); if (n - last > 10000) { last = n; store.activity(); } };
    const evs = ["pointerdown", "keydown"] as const;
    for (const e of evs) window.addEventListener(e, seen, { passive: true });
    return () => { clearInterval(poll); for (const e of evs) window.removeEventListener(e, seen); };
  }, [store]);
  useEffect(() => { document.documentElement.lang = locale; }, [locale]);
  // A tapped notification waits until the person has signed in. Then it opens its building and its screen.
  const link = useLink();
  const [target, setTarget] = useState<DeepLink | null>(null);
  if (link && link !== target && sess && store.status() === "ready") { setTarget(link); setTab(SCREEN[link.kind]); }
  const n = target?.n;
  const cnow = sess ? store.connect?.() ?? null : null;
  const cready = cnow?.state === "ready";
  useEffect(() => { if (target) { store.openBuilding?.(target.org, target.building); clearLink(); } }, [store, target]);
  useEffect(() => { if (cready && n !== undefined && cnow?.notices.some((x) => x.id === n && !x.read)) void cnow.readNotice(n).catch(() => undefined); }, [cready, cnow, n]);
  // "Approval needed" also comes for a declared payment. Its details are in the list of notifications, which loads after the sign-in.
  const about = n === undefined ? undefined : cnow?.notices.find((x) => x.id === n);
  const [routed, setRouted] = useState<number | null>(null);
  if (about && about.id !== routed) { setRouted(about.id); if (about.kind === "approval" && typeof about.ref["declaration"] === "string") setTab("residents"); }
  if (store.status() !== "ready") {
    return (
      <div className="shell" lang={locale} data-theme={theme}>
        <a className="skip" href="#main">{t.skip}</a>
        <div className="demo-banner" role="status">{banner}</div>
        <main id="main" className="main" tabIndex={-1}>
          {store.status() === "loading" && !cnow ? <p role="status">{t.loading}</p> : (
            <section role="alert" aria-labelledby="h-unavail">
              <h1 id="h-unavail">{t.appName}</h1>
              <p>{t.prodUnavailable}</p>
              <button type="button" onClick={() => void store.retry()}>{t.prodRetry}</button>
            </section>
          )}
          {cnow && <ScreenBoundary t={t} resetKey="offline"><Wait text={t.loading}><Connect cn={cnow} t={t} locale={locale} manage={false} link={null} extra={null} onGo={() => undefined} /></Wait></ScreenBoundary>}
        </main>
      </div>
    );
  }
  if (!sess) {
    return (
      <div className="shell" lang={locale} data-theme={theme}>
        <a className="skip" href="#main">{t.skip}</a>
        <div className="demo-banner" role="status">{banner}</div>
        <header className="topbar">
          <strong>{t.appName}</strong>
          <div className="tools">
            <WorkspacePicker store={store} t={t} />
            <div role="group" aria-label={t.language} className="lang">
              {LOCALES.map((l) => <button key={l} type="button" aria-pressed={locale === l} onClick={() => setLocale(l)}>{l.toUpperCase()}</button>)}
            </div>
          </div>
        </header>
        <SignIn store={store} t={t} idle={store.endedByTimeout()} />
      </div>
    );
  }
  const setup = store.needsSetup();
  if (setup && store.books().length === 0) {
    return (<div className="shell" lang={locale} data-theme={theme}><div className="demo-banner" role="status">{banner}</div><ScreenBoundary t={t} resetKey="setup"><Wait text={t.loading}><SetupScreen store={store} t={t} name={setup.name} {...(setup.key ? { draftKey: setup.key } : {})} /></Wait></ScreenBoundary></div>);
  }
  const inbox = store.inbox();
  const rs = store.residents?.() ?? null;
  const stamp = cnow?.notices[0]?.id ?? 0;
  if (store.books().length === 0 && inbox && inbox.mode === "resident") {
    return (<div className="shell" lang={locale} data-theme={theme}><div className="demo-banner" role="status">{banner}</div><ScreenBoundary t={t} resetKey="resident"><Wait text={t.loading}><ResidentApp rs={rs} stamp={stamp} inbox={inbox} t={t} locale={locale} il={intlLocale[locale]} onSignOut={() => store.signOut()} cn={cnow} link={target} onPlace={(o, b) => { store.openBuilding?.(o, b); }} /></Wait></ScreenBoundary></div>);
  }
  const adm = store.adminApi?.() ?? null;
  if (store.books().length === 0 && adm && (adm.isOperator || adm.orgs.length > 0)) {
    return <ScreenBoundary t={t} resetKey="admin"><Wait text={t.loading}><AdminOnlyApp api={adm} store={store} t={t} il={intlLocale[locale]} userId={sess.userId} banner={banner} locale={locale} /></Wait></ScreenBoundary>;
  }
  if (store.books().length === 0) {
    return (<div className="shell" lang={locale} data-theme={theme}><div className="demo-banner" role="status">{banner}</div><main id="main" className="main" tabIndex={-1}><p role="alert">{t.prodNoAccess}</p><button type="button" onClick={() => { setTools(false); store.signOut(); }}>{t.signOut}</button></main></div>);
  }
  const persona = personas.find((p) => p.id === sess.userId);
  if (!persona) return <Leave store={store} />;
  const book = store.book();
  const mods = store.mods();
  const can = (a: Action) => book.can(persona.id, a, persona.unit);
  const c: Ctx = { book, userId: persona.id, can, ownUnit: persona.unit, ownUnits: [...new Set([...(persona.unit ? [persona.unit] : []), ...book.unitsOf(persona.id)])], t, il: intlLocale[locale], locale, mods, store, mode };
  const enabled = mods.config.enabledModules();
  const sub = store.sub();
  const on = (k: ModuleKey) => enabled.includes(k);
  const plan = (f: string) => sub.entitled(f);
  const hasBills = can("expense:draft") || can("period:preview") || can("statement:read:any") || can("statement:read:own") || can("receipt:read:any") || can("receipt:read:own") || can("payment:record");
  const all: { id: Tab; label: string; show: boolean }[] = [
    { id: "home", label: t.tabHome, show: true },
    { id: "bills", label: t.tabBills, show: on("finance") && hasBills },
    { id: "treasury", label: t.tabTreasury, show: on("finance") && (can("supplier:pay") || can("expense:approve") || can("ledger:read")) },
    { id: "funds", label: t.tabFunds, show: on("funds") && can("fund:read") },
    { id: "community", label: t.tabCommunity, show: on("community") },
    { id: "governance", label: t.tabGovernance, show: on("governance") && can("announcement:read") },
    { id: "rotation", label: t.tabRotation, show: on("rotation") && (can("rotation:manage") || can("rotation:respond")) && mods.config.view().propertyType === "house_complex" },
    { id: "maintenance", label: t.tabMaintenance, show: on("maintenance") && (can("asset:read") || can("workorder:manage") || can("workorder:read:assigned") || can("booking:create")) },
    { id: "procurement", label: t.tabProcurement, show: on("procurement") && can("quote:read") && plan("procurement") },
    { id: "reports", label: t.tabReports, show: on("reports") && plan("treasury") && (can("report:read") || can("statement:read:any") || can("statement:read:own")) },
    { id: "energy", label: t.tabEnergy, show: (on("energy") || on("heating")) && plan("energy") && (can("meter:manage") || can("meter:submit:own")) },
    { id: "documents", label: t.tabDocuments, show: on("documents") && (can("document:read") || can("document:read:own")) },
    { id: "insights", label: t.tabInsights, show: (can("ai:use") || (can("summary:read") && can("expense:draft"))) },
    { id: "portfolio", label: t.tabPortfolio, show: store.portfolio() !== null && can("summary:read") },
    { id: "admin", label: t.tabAdmin, show: store.kind === "production" ? (adm?.orgs.length ?? 0) > 0 : store.portfolio() !== null && (can("org:portfolio") || can("expense:draft")) },
    { id: "platform", label: t.tabPlatform, show: store.kind === "production" ? adm?.isOperator === true : store.platform?.()?.state.operators.includes(persona.id) === true },
    { id: "messages", label: (cnow?.unread() ?? 0) > 0 ? `${t.tabMessages} (${cnow?.unread()})` : t.tabMessages, show: inbox !== null && inbox.mode === "management" },
    { id: "residents", label: t.tabResidents, show: rs !== null && can("ledger:read") },
    { id: "setup", label: t.tabSetup, show: can("building:configure") },
    { id: "structure", label: t.tabStructure, show: can("structure:manage") || can("summary:read") },
    { id: "more", label: t.tabMore, show: true },
  ];
  const tabs = all.filter((x) => x.show && (mode === "pro" || SIMPLE.includes(x.id)));
  const current = tabs.some((x) => x.id === tab) ? tab : target && SCREEN[target.kind] === tab && tabs.some((x) => x.id === "messages") ? "messages" : "home";
  const hidden = FACILITY_MODULES.filter((k) => !on(k) && ["elevator", "heating", "pool"].includes(k));
  const brand = store.portfolio()?.state.branding;
  const style = { ["--tabs" as string]: String(tabs.length), ...(brand ? { ["--accent" as string]: brand.primary } : {}) } as CSSProperties;
  const go = (fn: () => void) => startTransition(fn);
  const groups = GROUPS.map((g) => ({ id: g.id, label: t[g.label], items: tabs.filter((x) => (g.tabs as readonly Tab[]).includes(x.id)) })).filter((g) => g.items.length > 0);
  const group = groups.find((g) => g.items.some((x) => x.id === current));

  return (
    <div className="shell" lang={locale} data-theme={theme} style={style}>
      <a className="skip" href="#main">{t.skip}</a>
      <div className="demo-banner" role="status">{banner}</div>
      {!online && <div className="offline" role="status">{t.offline}</div>}
      {store.notice() && <div className="offline" role="alert">{(t[`prod${store.notice()?.code === "VERSION_CONFLICT" ? "Conflict" : "SaveFailed"}` as "prodConflict"])} <button type="button" onClick={() => store.dismiss()}>{t.prodDismiss}</button></div>}
      <header className="topbar">
        <strong>{brand?.displayName ?? t.appName}</strong>
        {narrow && <button type="button" className="toolsbtn" aria-expanded={tools} aria-controls="tools" onClick={() => setTools(!tools)}>{t.navAccount}</button>}
        <div className="tools" id="tools" hidden={narrow && !tools}>
          <WorkspacePicker store={store} t={t} onChange={() => { setTab("home"); setTools(false); }} />
          {store.books().length > 1 && (
            <label>
              <span className="label">{t.building}</span>{" "}
              <select value={store.buildingIndex()} onChange={(e) => go(() => store.setBuilding(Number(e.target.value)))}>
                {store.books().map((b, i) => <option key={b.info().buildingId} value={i}>{b.info().name}</option>)}
              </select>
            </label>
          )}
          <span className="account">{fmt(t.signedInAs, { user: `${store.displayName(persona.id)} (${t[`role_${persona.role}` as "role_manager"]}${persona.unit ? ` ${persona.unit}` : ""})` })}</span>
          <button type="button" onClick={() => { setTools(false); store.signOut(); }}>{t.signOut}</button>
          <div role="group" aria-label={t.language} className="lang">
            {LOCALES.map((l) => <button key={l} type="button" aria-pressed={locale === l} onClick={() => setLocale(l)}>{l.toUpperCase()}</button>)}
          </div>
          <label>
            <span className="label">{t.theme}</span>{" "}
            <select value={theme} onChange={(e) => { const v = e.target.value as Theme; setTheme(v); keep("b360-theme", v); }}>
              {(["system", "light", "dark"] as const).map((x) => <option key={x} value={x}>{t[`theme_${x}`]}</option>)}
            </select>
          </label>
          <div role="group" aria-label={t.uiMode} className="lang">
            {(["simple", "pro"] as const).map((m) => <button key={m} type="button" aria-pressed={mode === m} onClick={() => { setMode(m); keep("b360-mode", m); }}>{t[`mode_${m}`]}</button>)}
          </div>
        </div>
      </header>
      <nav className={narrow ? "nav nav-phone" : "nav"} aria-label={t.nav}>
        {narrow
          ? groups.map((g) => <button key={g.id} type="button" aria-current={g === group ? "page" : undefined} onClick={() => setTab((g.items[0] as { id: Tab }).id)}>{g.label}</button>)
          : groups.map((g) => (
            <Fragment key={g.id}>
              {g.id !== "home" && <span className="navgroup" aria-hidden="true">{g.label}</span>}
              {g.items.map((x) => <button key={x.id} type="button" aria-current={current === x.id ? "page" : undefined} onClick={() => setTab(x.id)}>{x.label}</button>)}
            </Fragment>
          ))}
      </nav>
      <main id="main" className="main" tabIndex={-1} aria-busy={pending}>
        {narrow && group && group.items.length > 1 && (
          <nav className="subnav screens" aria-label={group.label}>
            {group.items.map((x) => <button key={x.id} type="button" aria-current={current === x.id ? "page" : undefined} onClick={() => setTab(x.id)}>{x.id === "more" ? t.navSettings : x.label}</button>)}
          </nav>
        )}
        {pending ? <p role="status">{t.loading}</p> : (
          <ScreenBoundary t={t} resetKey={`${ws}-${store.buildingIndex()}-${persona.id}-${current}`}><Wait text={t.loading}>
            {current === "home" && (<>
              <Home c={c} />
              {can("building:configure") && hidden.length > 0 && <p className="note">{fmt(t.hiddenModules, { list: hidden.join(", ") })}</p>}
            </>)}
            {current === "bills" && <Bills key={`${ws}-${persona.id}`} c={c} />}
            {current === "treasury" && <TreasuryScreen key={`${ws}-${persona.id}`} c={c} />}
            {current === "funds" && <FundsScreen c={c} />}
            {current === "community" && <CommunityScreen key={`${ws}-${persona.id}`} c={c} />}
            {current === "governance" && <GovernanceScreen c={c} />}
            {current === "rotation" && <RotationScreen key={persona.id} c={c} />}
            {current === "maintenance" && <MaintenanceScreen key={`${ws}-${persona.id}`} c={c} />}
            {current === "procurement" && <ProcurementScreen key={persona.id} c={c} />}
            {current === "reports" && <ReportsScreen key={persona.id} c={c} />}
            {current === "energy" && <EnergyScreen c={c} />}
            {current === "documents" && <DocumentsScreen c={c} />}
            {current === "insights" && <InsightsScreen c={c} />}
            {current === "portfolio" && <PortfolioScreen c={c} />}
            {current === "admin" && (store.kind === "production" && adm ? <ProdCompanyScreen api={adm} store={store} t={t} il={intlLocale[locale]} userId={persona.id} /> : <AdminScreen c={c} />)}
            {current === "platform" && (store.kind === "production" && adm ? <ProdPlatformScreen api={adm} store={store} t={t} il={intlLocale[locale]} userId={persona.id} /> : <PlatformScreen c={c} />)}
            {current === "messages" && inbox && <MessagesScreen key={persona.id} c={c} inbox={inbox} link={target} onGo={(x) => openLink(`#go?${new URLSearchParams({ kind: x.kind, org: x.orgId, building: x.buildingId, n: String(x.id) }).toString()}`)} />}
            {current === "residents" && rs && <ResidentsScreen key={`${ws}-${persona.id}-${store.buildingIndex()}`} c={c} rs={rs} stamp={stamp} />}
            {current === "setup" && <SetupGuide key={`${ws}-${persona.id}-${store.buildingIndex()}`} c={c} />}
            {current === "structure" && <StructureScreen key={`${ws}-${persona.id}`} c={c} />}
            {current === "more" && <More key={`${ws}-${persona.id}`} c={c} onReset={store.kind === "demo" ? () => resetDemo(store) : undefined} />}
          </Wait></ScreenBoundary>
        )}
      </main>
    </div>
  );
}
