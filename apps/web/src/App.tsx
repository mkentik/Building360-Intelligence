import { useMemo, useState, useSyncExternalStore } from "react";
import { LOCALES, detectLocale, intlLocale, messages, type Locale } from "./i18n";
import { PERSONAS } from "./seed";
import { createDemoStore, type DemoStore } from "./store";
import { Bills } from "./BillsScreens";
import { Home } from "./HomeScreen";
import { More } from "./MoreScreens";
import type { Ctx } from "./ui";

type Tab = "home" | "bills" | "community" | "more";

export function App({ initialLocale, store: given }: { initialLocale?: Locale; store?: DemoStore }) {
  const store = useMemo(() => given ?? createDemoStore(typeof localStorage === "undefined" ? null : localStorage), [given]);
  useSyncExternalStore(store.subscribe, store.version);
  const [locale, setLocale] = useState<Locale>(initialLocale ?? detectLocale(navigator.languages ?? [navigator.language]));
  const [userId, setUserId] = useState("mgr");
  const [tab, setTab] = useState<Tab>("home");
  const t = messages[locale];
  const persona = PERSONAS.find((p) => p.id === userId) ?? PERSONAS[0]!;
  const book = store.book();
  const c: Ctx = { book, userId, can: (a) => book.can(userId, a, persona.unit), ownUnit: persona.unit, t, il: intlLocale[locale], locale };
  const can = c.can;
  const hasBills = can("expense:draft") || can("period:preview") || can("statement:read:any") || can("statement:read:own") || can("receipt:read:any") || can("receipt:read:own") || can("payment:record");
  const tabs: { id: Tab; label: string }[] = [
    { id: "home", label: t.tabHome },
    ...(hasBills ? [{ id: "bills" as const, label: t.tabBills }] : []),
    { id: "community", label: t.tabCommunity },
    { id: "more", label: t.tabMore },
  ];
  const current = tabs.some((x) => x.id === tab) ? tab : "home";

  return (
    <div className="shell" lang={locale}>
      <a className="skip" href="#main">{t.skip}</a>
      <div className="demo-banner" role="status">{t.demoBanner}</div>
      <header className="topbar">
        <strong>{t.appName}</strong>
        <div className="tools">
          <label>
            <span className="label">{t.persona}</span>{" "}
            <select value={userId} onChange={(e) => setUserId(e.target.value)} aria-describedby="persona-note">
              {PERSONAS.map((p) => <option key={p.id} value={p.id}>{t[`role_${p.role}` as "role_manager"]}{p.unit ? ` ${p.unit}` : ""}</option>)}
            </select>
          </label>
          <div role="group" aria-label={t.language} className="lang">
            {LOCALES.map((l) => <button key={l} type="button" aria-pressed={locale === l} onClick={() => setLocale(l)}>{l.toUpperCase()}</button>)}
          </div>
        </div>
        <span id="persona-note" className="note">{t.personaNote}</span>
      </header>
      <nav className="nav" aria-label={t.nav} style={{ ["--tabs" as string]: String(tabs.length) }}>
        {tabs.map((x) => <button key={x.id} type="button" aria-current={current === x.id ? "page" : undefined} onClick={() => setTab(x.id)}>{x.label}</button>)}
      </nav>
      <main id="main" className="main" tabIndex={-1}>
        {current === "home" && <Home c={c} />}
        {current === "bills" && <Bills key={userId} c={c} />}
        {current === "community" && (
          <section aria-labelledby="h-community">
            <h1 id="h-community">{t.communityTitle}</h1>
            <p>{t.communityEmpty}</p>
            <p className="note">{t.communityNext}</p>
          </section>
        )}
        {current === "more" && <More key={userId} c={c} onReset={() => store.reset()} />}
      </main>
    </div>
  );
}
