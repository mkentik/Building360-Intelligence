import { useEffect, useMemo, useState, useSyncExternalStore, useTransition, type CSSProperties } from "react";
import type { Action, ModuleKey } from "@b360/domain";
import { LOCALES, detectLocale, fmt, intlLocale, messages, type Locale } from "./i18n";
import type { AppStore } from "./appStore";
import { WorkspacePicker, defaultStore, resetDemo, workspaceKey } from "@demo-ui";
import { SignIn } from "./SignIn";
import { SetupScreen } from "./SetupScreen";
import { Bills } from "./BillsScreens";
import { Home } from "./HomeScreen";
import { More } from "./MoreScreens";
import { FundsScreen } from "./FundsScreen";
import { RotationScreen } from "./RotationScreen";
import { CommunityScreen } from "./CommunityScreen";
import { GovernanceScreen } from "./GovernanceScreen";
import { MaintenanceScreen } from "./MaintenanceScreen";
import { ProcurementScreen } from "./ProcurementScreen";
import { ReportsScreen } from "./ReportsScreen";
import { EnergyScreen } from "./EnergyScreen";
import { DocumentsScreen } from "./DocumentsScreen";
import { InsightsScreen } from "./InsightsScreen";
import { AdminScreen } from "./AdminScreen";
import { PlatformScreen } from "./PlatformScreen";
import { AdminOnlyApp, ProdCompanyScreen, ProdPlatformScreen } from "./ProdAdminScreen";
import { PortfolioScreen } from "./PortfolioScreen";
import { StructureScreen } from "./StructureScreen";
import { MessagesScreen, ResidentApp } from "./MessagesScreen";
import { ScreenBoundary, useOnline, type Ctx } from "./ui";

type Tab = "home" | "bills" | "funds" | "community" | "governance" | "rotation" | "maintenance" | "procurement" | "reports" | "energy" | "documents" | "insights" | "portfolio" | "admin" | "platform" | "messages" | "structure" | "more";
type Theme = "system" | "light" | "dark";
type Mode = "simple" | "pro";
const SIMPLE: Tab[] = ["home", "bills", "community", "documents", "maintenance", "more"];
const pref = <T extends string>(k: string, allowed: readonly T[], d: T): T => {
  try { const v = localStorage.getItem(k); return v && (allowed as readonly string[]).includes(v) ? (v as T) : d; } catch { return d; }
};
const keep = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* blocked */ } };
const FACILITY_MODULES: ModuleKey[] = ["elevator", "heating", "pool", "garden", "parking", "energy", "ev"];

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
  if (store.status() !== "ready") {
    return (
      <div className="shell" lang={locale} data-theme={theme}>
        <a className="skip" href="#main">{t.skip}</a>
        <div className="demo-banner" role="status">{banner}</div>
        <main id="main" className="main" tabIndex={-1}>
          {store.status() === "loading" ? <p role="status">{t.loading}</p> : (
            <section role="alert" aria-labelledby="h-unavail">
              <h1 id="h-unavail">{t.appName}</h1>
              <p>{t.prodUnavailable}</p>
              <button type="button" onClick={() => void store.retry()}>{t.prodRetry}</button>
            </section>
          )}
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
    return (<div className="shell" lang={locale} data-theme={theme}><div className="demo-banner" role="status">{banner}</div><SetupScreen store={store} t={t} name={setup.name} /></div>);
  }
  const inbox = store.inbox();
  if (store.books().length === 0 && inbox && inbox.mode === "resident") {
    return (<div className="shell" lang={locale} data-theme={theme}><div className="demo-banner" role="status">{banner}</div><ResidentApp inbox={inbox} t={t} locale={locale} il={intlLocale[locale]} onSignOut={() => store.signOut()} /></div>);
  }
  const adm = store.adminApi?.() ?? null;
  if (store.books().length === 0 && adm && (adm.isOperator || adm.orgs.length > 0)) {
    return <AdminOnlyApp api={adm} store={store} t={t} il={intlLocale[locale]} userId={sess.userId} banner={banner} locale={locale} />;
  }
  if (store.books().length === 0) {
    return (<div className="shell" lang={locale} data-theme={theme}><div className="demo-banner" role="status">{banner}</div><main id="main" className="main" tabIndex={-1}><p role="alert">{t.prodNoAccess}</p><button type="button" onClick={() => store.signOut()}>{t.signOut}</button></main></div>);
  }
  const persona = personas.find((p) => p.id === sess.userId);
  if (!persona) { store.signOut(); return null; }
  const book = store.book();
  const mods = store.mods();
  const can = (a: Action) => book.can(persona.id, a, persona.unit);
  const c: Ctx = { book, userId: persona.id, can, ownUnit: persona.unit, t, il: intlLocale[locale], locale, mods, store, mode };
  const enabled = mods.config.enabledModules();
  const sub = store.sub();
  const on = (k: ModuleKey) => enabled.includes(k);
  const plan = (f: string) => sub.entitled(f);
  const hasBills = can("expense:draft") || can("period:preview") || can("statement:read:any") || can("statement:read:own") || can("receipt:read:any") || can("receipt:read:own") || can("payment:record");
  const all: { id: Tab; label: string; show: boolean }[] = [
    { id: "home", label: t.tabHome, show: true },
    { id: "bills", label: t.tabBills, show: on("finance") && hasBills },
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
    { id: "messages", label: t.tabMessages, show: inbox !== null && inbox.mode === "management" },
    { id: "structure", label: t.tabStructure, show: can("structure:manage") || can("summary:read") },
    { id: "more", label: t.tabMore, show: true },
  ];
  const tabs = all.filter((x) => x.show && (mode === "pro" || SIMPLE.includes(x.id)));
  const current = tabs.some((x) => x.id === tab) ? tab : "home";
  const hidden = FACILITY_MODULES.filter((k) => !on(k) && ["elevator", "heating", "pool"].includes(k));
  const brand = store.portfolio()?.state.branding;
  const style = { ["--tabs" as string]: String(tabs.length), ...(brand ? { ["--accent" as string]: brand.primary } : {}) } as CSSProperties;
  const go = (fn: () => void) => startTransition(fn);

  return (
    <div className="shell" lang={locale} data-theme={theme} style={style}>
      <a className="skip" href="#main">{t.skip}</a>
      <div className="demo-banner" role="status">{banner}</div>
      {!online && <div className="offline" role="status">{t.offline}</div>}
      {store.notice() && <div className="offline" role="alert">{(t[`prod${store.notice()?.code === "VERSION_CONFLICT" ? "Conflict" : "SaveFailed"}` as "prodConflict"])} <button type="button" onClick={() => store.dismiss()}>{t.prodDismiss}</button></div>}
      <header className="topbar">
        <strong>{brand?.displayName ?? t.appName}</strong>
        <div className="tools">
          <WorkspacePicker store={store} t={t} onChange={() => setTab("home")} />
          {store.books().length > 1 && (
            <label>
              <span className="label">{t.building}</span>{" "}
              <select value={store.buildingIndex()} onChange={(e) => go(() => store.setBuilding(Number(e.target.value)))}>
                {store.books().map((b, i) => <option key={b.info().buildingId} value={i}>{b.info().name}</option>)}
              </select>
            </label>
          )}
          <span className="account">{fmt(t.signedInAs, { user: `${store.displayName(persona.id)} (${t[`role_${persona.role}` as "role_manager"]}${persona.unit ? ` ${persona.unit}` : ""})` })}</span>
          <button type="button" onClick={() => store.signOut()}>{t.signOut}</button>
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
      <nav className="nav" aria-label={t.nav}>
        {tabs.map((x) => <button key={x.id} type="button" aria-current={current === x.id ? "page" : undefined} onClick={() => setTab(x.id)}>{x.label}</button>)}
      </nav>
      <main id="main" className="main" tabIndex={-1} aria-busy={pending}>
        {pending ? <p role="status">{t.loading}</p> : (
          <ScreenBoundary t={t} resetKey={`${ws}-${store.buildingIndex()}-${persona.id}-${current}`}>
            {current === "home" && (<>
              <Home c={c} />
              {can("building:configure") && hidden.length > 0 && <p className="note">{fmt(t.hiddenModules, { list: hidden.join(", ") })}</p>}
            </>)}
            {current === "bills" && <Bills key={`${ws}-${persona.id}`} c={c} />}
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
            {current === "messages" && inbox && <MessagesScreen key={persona.id} c={c} inbox={inbox} />}
            {current === "structure" && <StructureScreen key={`${ws}-${persona.id}`} c={c} />}
            {current === "more" && <More key={`${ws}-${persona.id}`} c={c} onReset={store.kind === "demo" ? () => resetDemo(store) : undefined} />}
          </ScreenBoundary>
        )}
      </main>
    </div>
  );
}
