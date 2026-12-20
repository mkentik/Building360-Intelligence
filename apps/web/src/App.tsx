import { useState } from "react";
import { building, managerFee, managerTerm, units, UNIT_CODES } from "@b360/mock-data";
import { LOCALES, detectLocale, intlLocale, messages, type Locale } from "./i18n";
import { formatDate, formatMinor } from "./money";

type Tab = "home" | "bills" | "community" | "more";
const TABS: readonly Tab[] = ["home", "bills", "community", "more"];

export function App({ initialLocale }: { initialLocale?: Locale }) {
  const [locale, setLocale] = useState<Locale>(initialLocale ?? detectLocale(navigator.languages ?? [navigator.language]));
  const [tab, setTab] = useState<Tab>("home");
  const t = messages[locale];
  const il = intlLocale[locale];
  const tabLabel: Record<Tab, string> = { home: t.tabHome, bills: t.tabBills, community: t.tabCommunity, more: t.tabMore };
  const date = (d: string) => formatDate(d, il, building.timezone);

  return (
    <div className="shell" lang={locale}>
      <a className="skip" href="#main">{t.skip}</a>
      <div className="demo-banner" role="status">{t.demoBanner}</div>
      <header className="topbar">
        <strong>{t.appName}</strong>
        <div role="group" aria-label={t.language} className="lang">
          {LOCALES.map((l) => (
            <button key={l} type="button" aria-pressed={locale === l} onClick={() => setLocale(l)}>{l.toUpperCase()}</button>
          ))}
        </div>
      </header>
      <nav className="nav" aria-label={t.nav}>
        {TABS.map((id) => (
          <button key={id} type="button" aria-current={tab === id ? "page" : undefined} onClick={() => setTab(id)}>
            {tabLabel[id]}
          </button>
        ))}
      </nav>
      <main id="main" className="main" tabIndex={-1}>
        {tab === "home" && (
          <section aria-labelledby="h-home">
            <h1 id="h-home">{t.homeTitle}</h1>
            <ul className="cards">
              <li className="card">
                <span className="label">{t.managerNow}</span>
                <strong>{managerTerm.unit}</strong>
                <span>{t.term}: {date(managerTerm.startsInclusive)} {t.until} {date(managerTerm.endsExclusive)} {t.exclusive}</span>
              </li>
              <li className="card">
                <span className="label">{t.managerNext}</span>
                <strong>{managerTerm.nextCandidate}</strong>
              </li>
            </ul>
            <h2>{t.unitsTitle}</h2>
            <ul className="cards">
              {units.map((u) => (
                <li className="card" key={u.code}><strong>{u.code}</strong><span>{u.ownerLabel}</span></li>
              ))}
            </ul>
          </section>
        )}
        {tab === "bills" && (
          <section aria-labelledby="h-bills">
            <h1 id="h-bills">{t.billsTitle} ({formatMinor(managerFee.amountMinor, il)})</h1>
            <p className="note">{t.billsNote}</p>
            <ul className="cards">
              {UNIT_CODES.map((code) => (
                <li className="card row" key={code}>
                  <strong>{code}</strong>
                  <span>{managerFee.excludedUnits.includes(code) ? t.exempt : ""}</span>
                  <span className="amount">{formatMinor(managerFee.golden[code], il)}</span>
                </li>
              ))}
              <li className="card row total">
                <strong>{t.total}</strong><span />
                <span className="amount">{formatMinor(UNIT_CODES.reduce((s, c) => s + managerFee.golden[c], 0), il)}</span>
              </li>
            </ul>
          </section>
        )}
        {tab === "community" && (
          <section aria-labelledby="h-community">
            <h1 id="h-community">{t.communityTitle}</h1>
            <p>{t.communityEmpty}</p>
            <p className="note">{t.communityNext}</p>
          </section>
        )}
        {tab === "more" && (
          <section aria-labelledby="h-more">
            <h1 id="h-more">{t.moreTitle}</h1>
            <p>{t.moreStatus}</p>
            <p className="note">{t.moreNotDone}</p>
          </section>
        )}
      </main>
    </div>
  );
}
