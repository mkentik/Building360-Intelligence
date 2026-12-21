import { useId, useState, type FormEvent } from "react";
import { BACKUP_PASSPHRASE_MIN, exportMyData, openSealedBackup, parseSealedBackup, planErasure, sealBackup } from "@b360/domain";
import { fmt } from "./i18n";
import { secureHandle } from "./secureStorage";
import { Feedback, useRun, type Ctx } from "./ui";

const codeOf = (e: unknown): string => (e && typeof e === "object" && "code" in e && typeof (e as { code: unknown }).code === "string" ? (e as { code: string }).code : "");

const readText = (f: File) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(r.error); r.readAsText(f); });

function download(name: string, text: string): boolean {
  if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return false;
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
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
    const sealed = await sealBackup(c.book, c.userId, bp.a, c.book.nowIso());
    const text = JSON.stringify(sealed);
    const name = `building360-${sealed.buildingId}-${sealed.createdAt.slice(0, 10)}.b360bak`;
    download(name, text);
    setBp({ a: "", b: "" });
    return fmt(t.backupMade, { name, bytes: String(text.length) });
  }); };

  const restore = () => { setConfirmRestore(false); void guard(async () => {
    if (!file) return null;
    const info = c.book.info();
    c.book.authorize(c.userId, "backup:manage");
    let sealed;
    try { sealed = parseSealedBackup(file.text); } catch { throw Object.assign(new Error(t.restoreWrong), { code: "" }); }
    if (sealed.orgId !== info.orgId || sealed.buildingId !== info.buildingId) throw Object.assign(new Error(t.restoreWrongWorkspace), { code: "" });
    let book;
    try { book = await openSealedBackup(sealed, rp, () => c.book.nowIso(), { orgId: info.orgId, buildingId: info.buildingId }); } catch { throw Object.assign(new Error(t.restoreWrong), { code: "" }); }
    const s = book.snapshot();
    c.book.audit(c.userId, "backup.restore", info.buildingId);
    c.store.replaceBook(book);
    setRp(""); setFile(null); setConfirmRestore(false);
    c.store.signOut(); // the restored data can hold different roles, so everyone signs in again
    return fmt(t.restoreOk, { books: "1", entries: String(s.journals.length) });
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
            <button type="submit" disabled={busy || !bp.a}>{t.backupCreate}</button>
          </form>
          <h3>{t.restoreTitle}</h3>
          <div className="field"><label htmlFor={`${id}-f`}>{t.restoreFile}</label>
            <input id={`${id}-f`} type="file" accept=".b360bak,application/json" onChange={(e) => {
              const f = e.target.files?.[0];
              setFile(null); setConfirmRestore(false);
              if (f && f.size < 50_000_000) void readText(f).then((text) => setFile({ name: f.name, text }));
            }} /></div>
          <div className="field"><label htmlFor={`${id}-rp`}>{t.backupPass}</label><input id={`${id}-rp`} type="password" autoComplete="off" value={rp} onChange={(e) => setRp(e.target.value)} /></div>
          {!confirmRestore && <button type="button" disabled={busy || !file || !rp} onClick={() => setConfirmRestore(true)}>{t.restoreBtn}</button>}
          {confirmRestore && (
            <div role="group" aria-label={t.restoreBtn} className="confirm">
              <p>{t.restoreConfirmText}</p>
              <button type="button" disabled={busy} onClick={restore}>{t.confirm}</button>
              <button type="button" onClick={() => setConfirmRestore(false)}>{t.cancel}</button>
            </div>
          )}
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
