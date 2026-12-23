import { useId, useState, type FormEvent } from "react";
import { BACKUP_PASSPHRASE_MIN, describeBackup, exportMyData, generateRecoveryKey, openSealedBackup, parseSealedBackup, planErasure, recoveryKeyId, rewrapBackup, sealBackup, type BackupSecret } from "@b360/domain";
import { fmt } from "./i18n";
import { secureHandle } from "./secureStorage";
import { Feedback, useRun, type Ctx } from "./ui";

const codeOf = (e: unknown): string => (e && typeof e === "object" && "code" in e && typeof (e as { code: unknown }).code === "string" ? (e as { code: string }).code : "");

const readText = (f: File) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(r.error); r.readAsText(f); });

function download(name: string, text: string, type = "application/json"): boolean {
  if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return false;
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url; a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

/** Security and data: storage status, key rotation, password, encrypted backup and recovery, privacy requests. */
export function SecurityPanel({ c }: { c: Ctx }) {
  const id = useId();
  const { run, error, ok } = useRun();
  const [out, setOut] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [pw, setPw] = useState({ old: "", next: "" });
  const [bp, setBp] = useState({ a: "", b: "" });
  const [rp, setRp] = useState("");
  const [withKey, setWithKey] = useState(false);
  /** A freshly generated recovery key, held only in this component until the user hides it. Never stored by the app. */
  const [shown, setShown] = useState<{ key: string; id: string; building: string } | null>(null);
  const [keyStored, setKeyStored] = useState(false);
  const [restoreWith, setRestoreWith] = useState<"pass" | "key">("pass");
  const [rot, setRot] = useState<{ file: { name: string; text: string } | null; how: "pass" | "key"; secret: string; next: string; newKey: boolean }>({ file: null, how: "pass", secret: "", next: "", newKey: true });
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [confirmRestore, setConfirmRestore] = useState(false);
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [busy, setBusy] = useState(false);
  const handle = secureHandle();
  const t = c.t;
  const fail = (e: unknown) => { const k = codeOf(e); setMsg(null); return (t[`err${k}` as "errBAD_CODE"] as string | undefined) ?? (e instanceof Error ? e.message : String(e)); };
  const [problem, setProblem] = useState<string | null>(null);
  const guard = async (fn: () => Promise<string | null>) => {
    setBusy(true); setProblem(null); setMsg(null);
    try { setMsg(await fn()); } catch (e) { setProblem(fail(e)); } finally { setBusy(false); }
  };

  const makeBackup = (ev: FormEvent) => { ev.preventDefault(); void guard(async () => {
    if (bp.a.length < BACKUP_PASSPHRASE_MIN) throw Object.assign(new Error(t.backupShort), { code: "" });
    if (bp.a !== bp.b) throw Object.assign(new Error(t.backupMismatch), { code: "" });
    const recoveryKey = withKey ? generateRecoveryKey() : undefined;
    const sealed = await sealBackup(c.book, c.userId, bp.a, c.book.nowIso(), recoveryKey ? { recoveryKey } : {});
    const text = JSON.stringify(sealed);
    const name = `building360-${sealed.buildingId}-${sealed.createdAt.slice(0, 10)}.b360bak`;
    download(name, text);
    setBp({ a: "", b: "" });
    if (recoveryKey) { setShown({ key: recoveryKey, id: recoveryKeyId(recoveryKey), building: sealed.buildingId }); setKeyStored(false); }
    return fmt(t.backupMade, { name, bytes: String(text.length) });
  }); };

  const restore = () => { setConfirmRestore(false); void guard(async () => {
    if (!file) return null;
    const info = c.book.info();
    c.book.authorize(c.userId, "backup:manage");
    let sealed;
    try { sealed = parseSealedBackup(file.text); } catch { throw Object.assign(new Error(t.restoreWrong), { code: "" }); }
    if (sealed.orgId !== info.orgId || sealed.buildingId !== info.buildingId) throw Object.assign(new Error(t.restoreWrongWorkspace), { code: "" });
    const secret: BackupSecret = restoreWith === "key" ? { recoveryKey: rp } : { passphrase: rp };
    let book;
    try { book = await openSealedBackup(sealed, secret, () => c.book.nowIso(), { orgId: info.orgId, buildingId: info.buildingId }); } catch (e) {
      if (codeOf(e) === "RECOVERY_KEY_INVALID") throw e;
      throw Object.assign(new Error(t.restoreWrong), { code: "" });
    }
    const s = book.snapshot();
    c.book.audit(c.userId, "backup.restore", info.buildingId);
    c.store.replaceBook(book);
    setRp(""); setFile(null); setConfirmRestore(false);
    c.store.signOut(); // the restored data can hold different roles, so everyone signs in again
    return fmt(t.restoreOk, { books: "1", entries: String(s.journals.length) });
  }); };

  const fileInfo = (text: string | undefined) => { if (!text) return null; try { return describeBackup(parseSealedBackup(text)); } catch { return null; } };
  const restoreInfo = fileInfo(file?.text);
  const rotInfo = fileInfo(rot.file?.text);
  const note = (i: ReturnType<typeof fileInfo>) => (i ? (i.version === 1 ? t.backupV1 : i.hasRecoveryKey ? fmt(t.backupHasKey, { id: i.recoveryKeyId ?? "" }) : t.backupNoKey) : null);
  const reprotect = (ev: FormEvent) => { ev.preventDefault(); void guard(async () => {
    if (!rot.file) return null;
    c.book.authorize(c.userId, "backup:manage");
    let sealed;
    try { sealed = parseSealedBackup(rot.file.text); } catch { throw Object.assign(new Error(t.restoreWrong), { code: "" }); }
    if (sealed.format !== "b360-backup-enc-v2") throw Object.assign(new Error(t.rotV1), { code: "" });
    const info = c.book.info();
    if (sealed.orgId !== info.orgId || sealed.buildingId !== info.buildingId) throw Object.assign(new Error(t.restoreWrongWorkspace), { code: "" });
    if (rot.next.length < BACKUP_PASSPHRASE_MIN) throw Object.assign(new Error(t.backupShort), { code: "" });
    const current: BackupSecret = rot.how === "key" ? { recoveryKey: rot.secret } : { passphrase: rot.secret };
    const recoveryKey = rot.newKey ? generateRecoveryKey() : undefined;
    let next;
    try { next = await rewrapBackup(sealed, current, { passphrase: rot.next, ...(recoveryKey ? { recoveryKey } : {}) }); } catch (e) {
      if (codeOf(e) === "RECOVERY_KEY_INVALID") throw e;
      throw Object.assign(new Error(t.restoreWrong), { code: "" });
    }
    c.book.audit(c.userId, "backup.reprotect", info.buildingId);
    const name = `building360-${sealed.buildingId}-${sealed.createdAt.slice(0, 10)}-reprotected.b360bak`;
    download(name, JSON.stringify(next));
    if (recoveryKey) { setShown({ key: recoveryKey, id: recoveryKeyId(recoveryKey), building: sealed.buildingId }); setKeyStored(false); }
    setRot({ file: null, how: "pass", secret: "", next: "", newKey: true });
    return fmt(t.rotDone, { name });
  }); };

  return (
    <section aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`}>{t.securityTitle}</h2>
      <Feedback t={t} error={error} ok={ok} />
      <div aria-live="polite">
        {problem && <p role="alert" className="error">{problem}</p>}
        {msg && <p role="status">{msg}</p>}
      </div>

      <h3>{t.storageTitle}</h3>
      <p>{handle?.mode === "encrypted" ? t.storageEncrypted : t.storageMemory}</p>
      {handle && handle.report.dropped.length > 0 && <p role="status" className="note">{t.storageDropped}</p>}
      {handle && handle.report.migrated.length > 0 && <p role="status" className="note">{t.storageMigrated}</p>}
      {handle?.mode === "encrypted" && (
        <div className="actions">
          <button type="button" disabled={busy} onClick={() => void guard(async () => { await handle.rotateKey(); return t.keyRotated; })}>{t.rotateKey}</button>
          {!confirmWipe && <button type="button" onClick={() => setConfirmWipe(true)}>{t.wipeLocal}</button>}
        </div>
      )}
      {confirmWipe && handle && (
        <div role="group" aria-label={t.wipeLocal} className="confirm">
          <p>{t.wipeConfirm}</p>
          <button type="button" onClick={() => void guard(async () => { await handle.wipe(); setConfirmWipe(false); c.store.signOut(); return t.wiped; })}>{t.confirm}</button>
          <button type="button" onClick={() => setConfirmWipe(false)}>{t.cancel}</button>
        </div>
      )}

      <h3>{t.changePw}</h3>
      <form onSubmit={(e) => { e.preventDefault(); void guard(async () => { await c.store.changePassword(c.userId, pw.old, pw.next); setPw({ old: "", next: "" }); return t.pwChanged; }); }}>
        <div className="field"><label htmlFor={`${id}-o`}>{t.oldPw}</label><input id={`${id}-o`} type="password" autoComplete="current-password" value={pw.old} onChange={(e) => setPw({ ...pw, old: e.target.value })} /></div>
        <div className="field"><label htmlFor={`${id}-n`}>{t.newPw}</label><input id={`${id}-n`} type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} /></div>
        <button type="submit" disabled={busy || !pw.old || !pw.next}>{t.changePw}</button>
      </form>

      {c.can("backup:manage") ? (
        <>
          <h3>{t.backupTitle}</h3>
          <form onSubmit={makeBackup}>
            <div className="field"><label htmlFor={`${id}-b1`}>{t.backupPass}</label><input id={`${id}-b1`} type="password" autoComplete="new-password" value={bp.a} onChange={(e) => setBp({ ...bp, a: e.target.value })} /></div>
            <div className="field"><label htmlFor={`${id}-b2`}>{t.backupPass2}</label><input id={`${id}-b2`} type="password" autoComplete="new-password" value={bp.b} onChange={(e) => setBp({ ...bp, b: e.target.value })} /></div>
            <div className="field check"><label><input type="checkbox" checked={withKey} onChange={(e) => setWithKey(e.target.checked)} aria-describedby={`${id}-kh`} /> {t.recKeyOpt}</label>
              <p id={`${id}-kh`} className="note">{t.recKeyOptHelp}</p></div>
            <button type="submit" disabled={busy || !bp.a}>{t.backupCreate}</button>
          </form>
          {shown && (
            <div role="group" aria-labelledby={`${id}-rk`} className="confirm recovery" data-testid="recovery-key">
              <h4 id={`${id}-rk`}>{t.recKeyTitle}</h4>
              <p className="note">{t.recKeyWarn}</p>
              <p><code className="rkey" data-testid="recovery-key-text">{shown.key}</code></p>
              <p>{fmt(t.recKeyId, { id: shown.id })}</p>
              <div className="actions">
                <button type="button" onClick={() => { download(`building360-recovery-key-${shown.id}.txt`, fmt(t.recKeyFileText, { building: shown.building, id: shown.id, key: shown.key }), "text/plain"); }}>{t.recKeyDownload}</button>
              </div>
              <label><input type="checkbox" checked={keyStored} onChange={(e) => setKeyStored(e.target.checked)} /> {t.recKeyStored}</label>
              <div className="actions"><button type="button" disabled={!keyStored} onClick={() => { setShown(null); setKeyStored(false); }}>{t.recKeyHide}</button></div>
            </div>
          )}
          <h3>{t.restoreTitle}</h3>
          <div className="field"><label htmlFor={`${id}-f`}>{t.restoreFile}</label>
            <input id={`${id}-f`} type="file" accept=".b360bak,application/json" onChange={(e) => {
              const f = e.target.files?.[0];
              setFile(null); setConfirmRestore(false);
              if (f && f.size < 50_000_000) void readText(f).then((text) => setFile({ name: f.name, text }));
            }} /></div>
          {restoreInfo && <p className="note" role="status">{note(restoreInfo)}</p>}
          <div role="group" aria-label={t.restoreWith} className="subnav">
            <button type="button" aria-pressed={restoreWith === "pass"} onClick={() => { setRestoreWith("pass"); setRp(""); }}>{t.restoreWithPass}</button>
            <button type="button" aria-pressed={restoreWith === "key"} onClick={() => { setRestoreWith("key"); setRp(""); }}>{t.restoreWithKey}</button>
          </div>
          <div className="field"><label htmlFor={`${id}-rp`}>{restoreWith === "key" ? t.recKeyInput : t.backupPass}</label><input id={`${id}-rp`} type={restoreWith === "key" ? "text" : "password"} autoComplete="off" spellCheck={false} value={rp} onChange={(e) => setRp(e.target.value)} /></div>
          {!confirmRestore && <button type="button" disabled={busy || !file || !rp} onClick={() => setConfirmRestore(true)}>{t.restoreBtn}</button>}
          {confirmRestore && (
            <div role="group" aria-label={t.restoreBtn} className="confirm">
              <p>{t.restoreConfirmText}</p>
              <button type="button" disabled={busy} onClick={restore}>{t.confirm}</button>
              <button type="button" onClick={() => setConfirmRestore(false)}>{t.cancel}</button>
            </div>
          )}
          <h3>{t.rotTitle}</h3>
          <p className="note">{t.rotHelp}</p>
          <form onSubmit={reprotect}>
            <div className="field"><label htmlFor={`${id}-rf`}>{t.rotFile}</label>
              <input id={`${id}-rf`} type="file" accept=".b360bak,application/json" onChange={(e) => {
                const f = e.target.files?.[0];
                setRot((r) => ({ ...r, file: null }));
                if (f && f.size < 50_000_000) void readText(f).then((text) => setRot((r) => ({ ...r, file: { name: f.name, text } })));
              }} /></div>
            {rotInfo && <p className="note" role="status">{note(rotInfo)}</p>}
            <div role="group" aria-label={t.restoreWith} className="subnav">
              <button type="button" aria-pressed={rot.how === "pass"} onClick={() => setRot({ ...rot, how: "pass", secret: "" })}>{t.restoreWithPass}</button>
              <button type="button" aria-pressed={rot.how === "key"} onClick={() => setRot({ ...rot, how: "key", secret: "" })}>{t.restoreWithKey}</button>
            </div>
            <div className="field"><label htmlFor={`${id}-rs`}>{rot.how === "key" ? t.recKeyInput : t.backupPass}</label><input id={`${id}-rs`} type={rot.how === "key" ? "text" : "password"} autoComplete="off" spellCheck={false} value={rot.secret} onChange={(e) => setRot({ ...rot, secret: e.target.value })} /></div>
            <div className="field"><label htmlFor={`${id}-rn`}>{t.rotNewPass}</label><input id={`${id}-rn`} type="password" autoComplete="new-password" value={rot.next} onChange={(e) => setRot({ ...rot, next: e.target.value })} /></div>
            <div className="field check"><label><input type="checkbox" checked={rot.newKey} onChange={(e) => setRot({ ...rot, newKey: e.target.checked })} /> {t.rotNewKey}</label></div>
            <button type="submit" disabled={busy || !rot.file || !rot.secret || !rot.next}>{t.rotBtn}</button>
          </form>
          <h3>{t.drTitle}</h3>
          <p>{t.drText}</p>
        </>
      ) : <p className="note">{t.readOnlyNote}</p>}

      <div className="actions">
        <button type="button" onClick={() => run(() => { setOut(JSON.stringify(exportMyData(c.book, c.userId), null, 1)); })}>{t.exportMyData}</button>
        <button type="button" onClick={() => run(() => { const r = planErasure(c.book, c.userId); setOut(JSON.stringify(r, null, 1)); }, t.erasureNote)}>{t.erasure}</button>
      </div>
      {out && <textarea className="pre" readOnly rows={14} aria-label={t.securityTitle} value={out.slice(0, 6000)} />}
    </section>
  );
}
