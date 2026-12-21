import { useId, useState, type FormEvent } from "react";
import type { Messages } from "./i18n";
import type { AppStore } from "./appStore";
import { DemoAccounts } from "@demo-ui";

type Err = keyof Messages & `err${string}`;
const codeOf = (e: unknown): string => (e && typeof e === "object" && "code" in e && typeof (e as { code: unknown }).code === "string" ? (e as { code: string }).code : "BAD_CREDENTIALS");

/** Sign-in screen. The demo build adds labelled demo account shortcuts; the production build has none. */
export function SignIn({ store, t, idle }: { store: AppStore; t: Messages; idle: boolean }) {
  const id = useId();
  const [user, setUser] = useState("");
  const [pw, setPw] = useState("");
  const [code, setCode] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [done, setDone] = useState(false);
  const message = (c: string) => (t[`err${c}` as Err] as string | undefined) ?? t.errBAD_CREDENTIALS;

  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    setBusy(true); setErr(null); setDone(false);
    try { await store.signIn(user, pw, code); setPw(""); setCode(""); } catch (e) {
      const c = codeOf(e);
      setErr(c);
      if (c === "MFA_SETUP_REQUIRED") { try { setSetup(await store.beginMfa(user, pw)); } catch (e2) { setErr(codeOf(e2)); } }
    } finally { setBusy(false); }
  };
  const confirm = async () => {
    try { await store.confirmMfa(user, code); setSetup(null); setCode(""); setPw(""); setErr(null); setDone(true); } catch (e) { setErr(codeOf(e)); }
  };
  return (
    <main id="main" className="main signin" tabIndex={-1}>
      <h1>{t.signInTitle}</h1>
      {idle && <p role="status" className="note">{t.idleNotice}</p>}
      <form onSubmit={(e) => void submit(e)} aria-describedby={`${id}-note`} noValidate>
        <div className="field"><label htmlFor={`${id}-u`}>{store.kind === "production" ? t.prodEmail : t.userName}</label>
          <input id={`${id}-u`} value={user} autoComplete="username" type={store.kind === "production" ? "email" : "text"} autoCapitalize="none" spellCheck={false} onChange={(e) => setUser(e.target.value)} required /></div>
        <div className="field"><label htmlFor={`${id}-p`}>{t.password}</label>
          <input id={`${id}-p`} type="password" value={pw} autoComplete="current-password" onChange={(e) => setPw(e.target.value)} required /></div>
        <div className="field"><label htmlFor={`${id}-c`}>{t.authCode}</label>
          <input id={`${id}-c`} value={code} inputMode="numeric" autoComplete="one-time-code" maxLength={6} onChange={(e) => setCode(e.target.value)} /></div>
        <button type="submit" disabled={busy || !user || !pw}>{busy ? t.signingIn : t.signInBtn}</button>
        <p id={`${id}-note`} className="note">{t.sessionNote}</p>
      </form>
      <div aria-live="assertive">{err && <p role="alert" className="error">{message(err)}</p>}{done && <p role="status">{t.mfaDone}</p>}</div>
      {setup && (
        <section aria-labelledby={`${id}-mfa`}>
          <h2 id={`${id}-mfa`}>{t.mfaSetupTitle}</h2>
          <p>{t.mfaSetupText}</p>
          <dl className="sums wide"><dt>{t.mfaSecret}</dt><dd><code>{setup.secret}</code></dd><dt>{t.mfaUri}</dt><dd><code>{setup.uri}</code></dd></dl>
          <button type="button" onClick={() => void confirm()} disabled={code.length !== 6}>{t.mfaConfirm}</button>
        </section>
      )}
      <DemoAccounts store={store} t={t} onPick={(u, p, c) => { setUser(u); setPw(p); setCode(c); setErr(null); }} />
    </main>
  );
}
