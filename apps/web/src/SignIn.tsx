import { useId, useState, type FormEvent } from "react";
import type { Messages } from "./i18n";
import type { AppStore } from "./appStore";
import { DemoAccounts } from "@demo-ui";
import { useLink } from "./deeplink";

type Err = keyof Messages & `err${string}`;
const codeOf = (e: unknown): string => (e && typeof e === "object" && "code" in e && typeof (e as { code: unknown }).code === "string" ? (e as { code: string }).code : "BAD_CREDENTIALS");

/** Sign-in screen. The demo build adds labelled demo account shortcuts; the production build has none. */
export function SignIn({ store, t, idle }: { store: AppStore; t: Messages; idle: boolean }) {
  const id = useId();
  const link = useLink();
  const [user, setUser] = useState("");
  const [pw, setPw] = useState("");
  const [code, setCode] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [done, setDone] = useState(false);
  const [joining, setJoining] = useState(false);
  const [joined, setJoined] = useState<"CREATED" | "EXISTS" | null>(null);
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
      {link && <p role="status" className="note">{t.cnLinkWaits}</p>}
      {idle && <p role="status" className="note">{t.idleNotice}</p>}
      {joined && <p role="status" className="note">{joined === "CREATED" ? t.rsJoined : t.rsJoinExists}</p>}
      {joining ? <JoinForm store={store} t={t} message={message} onCancel={() => setJoining(false)} onDone={(r, mail) => { setJoining(false); setJoined(r); setUser(mail); setPw(""); setErr(null); }} /> : <form onSubmit={(e) => void submit(e)} aria-describedby={`${id}-note`} noValidate>
        <div className="field"><label htmlFor={`${id}-u`}>{store.kind === "production" ? t.prodEmail : t.userName}</label>
          <input id={`${id}-u`} value={user} autoComplete="username" type={store.kind === "production" ? "email" : "text"} autoCapitalize="none" spellCheck={false} onChange={(e) => setUser(e.target.value)} required /></div>
        <div className="field"><label htmlFor={`${id}-p`}>{t.password}</label>
          <input id={`${id}-p`} type="password" value={pw} autoComplete="current-password" onChange={(e) => setPw(e.target.value)} required /></div>
        <div className="field"><label htmlFor={`${id}-c`}>{t.authCode}</label>
          <input id={`${id}-c`} value={code} inputMode="numeric" autoComplete="one-time-code" maxLength={6} onChange={(e) => setCode(e.target.value)} /></div>
        <button type="submit" disabled={busy || !user || !pw}>{busy ? t.signingIn : t.signInBtn}</button>
        <p id={`${id}-note`} className="note">{t.sessionNote}</p>
        {store.join && <button type="button" className="link" onClick={() => { setJoining(true); setSetup(null); setErr(null); }}>{t.rsHaveInvite}</button>}
      </form>}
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

/** An invited person makes an account. The email must be the one that was invited. */
function JoinForm({ store, t, message, onCancel, onDone }: { store: AppStore; t: Messages; message: (code: string) => string; onCancel: () => void; onDone: (r: "CREATED" | "EXISTS", email: string) => void }) {
  const id = useId();
  const [code, setCode] = useState("");
  const [mail, setMail] = useState("");
  const [pw, setPw] = useState("");
  const [again, setAgain] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    if (pw !== again) { setErr("PASSWORDS_DIFFER"); return; }
    if (pw.length < 12) { setErr("WEAK_PASSWORD"); return; }
    setBusy(true); setErr(null);
    try { onDone(await (store.join as NonNullable<AppStore["join"]>)(code, mail, pw), mail.trim().toLowerCase()); } catch (e) { setErr(codeOf(e)); setBusy(false); }
  };
  return (
    <form onSubmit={(e) => void submit(e)} aria-labelledby={`${id}-h`} noValidate>
      <h2 id={`${id}-h`}>{t.rsJoinTitle}</h2>
      <p className="note" id={`${id}-n`}>{t.rsJoinHelp}</p>
      <div className="field"><label htmlFor={`${id}-c`}>{t.rsCode}</label><input id={`${id}-c`} value={code} autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={40} aria-describedby={`${id}-n`} onChange={(e) => setCode(e.target.value)} required /></div>
      <div className="field"><label htmlFor={`${id}-m`}>{t.prodEmail}</label><input id={`${id}-m`} type="email" value={mail} autoComplete="username" autoCapitalize="none" spellCheck={false} onChange={(e) => setMail(e.target.value)} required /></div>
      <div className="field"><label htmlFor={`${id}-p`}>{t.rsNewPassword}</label><input id={`${id}-p`} type="password" value={pw} autoComplete="new-password" maxLength={72} onChange={(e) => setPw(e.target.value)} required /></div>
      <div className="field"><label htmlFor={`${id}-a`}>{t.rsAgain}</label><input id={`${id}-a`} type="password" value={again} autoComplete="new-password" maxLength={72} onChange={(e) => setAgain(e.target.value)} required /></div>
      <div className="actions"><button type="submit" disabled={busy || !code.trim() || !mail.trim() || !pw}>{t.rsJoinBtn}</button><button type="button" onClick={onCancel}>{t.cancel}</button></div>
      <div aria-live="assertive">{err && <p role="alert" className="error">{message(err)}</p>}</div>
    </form>
  );
}
