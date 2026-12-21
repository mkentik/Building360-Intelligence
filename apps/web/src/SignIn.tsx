import { useId, useState, type FormEvent } from "react";
import { fmt, type Messages } from "./i18n";
import type { DemoStore } from "./store";
import { DEMO_PASSWORD } from "./store";
import { personasFor, type WorkspaceId } from "./workspaces";

type Err = keyof Messages & `err${string}`;
const codeOf = (e: unknown): string => (e && typeof e === "object" && "code" in e && typeof (e as { code: unknown }).code === "string" ? (e as { code: string }).code : "BAD_CREDENTIALS");

/** Sign-in screen. Shows demo account shortcuts that are labelled as demo only. */
export function SignIn({ store, t, ws, idle }: { store: DemoStore; t: Messages; ws: WorkspaceId; idle: boolean }) {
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
  const confirm = () => {
    try { store.confirmMfa(user, code); setSetup(null); setCode(""); setErr(null); setDone(true); } catch (e) { setErr(codeOf(e)); }
  };
  const fill = async (uid: string) => {
    setUser(uid); setPw(DEMO_PASSWORD); setErr(null); setBusy(true);
    try { await store.ready(); setCode(store.demoCode(uid) ?? ""); } finally { setBusy(false); } // the demo accounts are created on first use
  };

  return (
    <main id="main" className="main signin" tabIndex={-1}>
      <h1>{t.signInTitle}</h1>
      {idle && <p role="status" className="note">{t.idleNotice}</p>}
      <form onSubmit={(e) => void submit(e)} aria-describedby={`${id}-note`} noValidate>
        <div className="field"><label htmlFor={`${id}-u`}>{t.userName}</label>
          <input id={`${id}-u`} value={user} autoComplete="username" autoCapitalize="none" spellCheck={false} onChange={(e) => setUser(e.target.value)} required /></div>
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
          <button type="button" onClick={confirm} disabled={code.length !== 6}>{t.mfaConfirm}</button>
        </section>
      )}
      <section aria-labelledby={`${id}-demo`}>
        <h2 id={`${id}-demo`}>{t.demoAccounts}</h2>
        <p className="note">{t.demoAccountsNote}</p>
        <ul className="demo-accounts">
          {personasFor(ws).map((p) => (
            <li key={p.id}>
              <button type="button" onClick={() => void fill(p.id)} aria-label={`${t.demoUse}: ${p.id} (${t[`role_${p.role}` as "role_manager"]}${p.unit ? ` ${p.unit}` : ""})`}>
                <code>{p.id}</code> {t[`role_${p.role}` as "role_manager"]}{p.unit ? ` ${p.unit}` : ""}
              </button>
            </li>
          ))}
        </ul>
        <p className="note">{fmt(t.demoPasswordLabel + ": {pw}", { pw: DEMO_PASSWORD })}</p>
      </section>
    </main>
  );
}
