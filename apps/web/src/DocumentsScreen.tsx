import { useState } from "react";
import { scanUpload, sha256, toHex, type Access, type Doc } from "@b360/domain";
import { Empty, Feedback, Pill, Select, Table, TextField, useRun, type Ctx } from "./ui";

const CATS: Doc["category"][] = ["invoice", "contract", "minutes", "insurance", "certificate", "plan", "statement", "other"];
const ACCESS: Access[] = ["staff", "owners", "residents", "unit"];

export function DocumentsScreen({ c }: { c: Ctx }) {
  const d = c.mods.documents;
  const { run, error, ok } = useRun();
  const [q, setQ] = useState("");
  const list = d.list(c.userId, q ? { q } : {});
  const [f, setF] = useState({ title: "", category: "other" as Doc["category"], access: "owners" as Access, doc: "" });
  const manage = c.can("document:manage");
  const onFile = async (file: File | undefined) => {
    if (!file) return;
    const bytes = new Uint8Array(await file.arrayBuffer());
    const digest = toHex(sha256(bytes));
    run(() => {
      const scan = scanUpload(file.type, bytes.slice(0, 1024));
      if (!scan.ok) throw new Error(scan.reason ?? "rejected");
      const file2 = { mime: file.type, bytes: bytes.length, head: bytes.slice(0, 1024), sha256: digest };
      if (f.doc) { d.addVersion(c.userId, f.doc, file2); return; }
      d.upload(c.userId, { title: f.title || file.name, category: f.category, access: f.access, ...file2 });
    }, c.t.addedOk);
  };
  return (
    <section aria-labelledby="h-docs">
      <h1 id="h-docs">{c.t.documentsTitle}</h1>
      <Feedback t={c.t} error={error} ok={ok} />
      <TextField label={c.t.search} value={q} onChange={setQ} />
      {list.length === 0 ? <Empty c={c} /> : <Table head={[c.t.title, c.t.category, c.t.access, c.t.status]} rows={list.map((x) => {
        const v = x.versions.at(-1);
        return [x.title, c.t[`cat_${x.category}` as "cat_other"], c.t[`access_${x.access}` as "access_staff"], v ? <Pill key="v" text={`${c.t[`dv_${v.status}` as "dv_clean"]} · ${x.versions.length} ${c.t.versions}`} tone={v.status === "clean" ? "ok" : "warn"} /> : ""];
      })} />}
      {manage && (
        <div className="form">
          <h2>{c.t.upload}</h2>
          <p className="note">{c.t.uploadNote}</p>
          <Select label={c.t.o9NewVersion} value={f.doc} onChange={(v) => setF({ ...f, doc: v })} options={[{ value: "", label: c.t.o9NewDoc }, ...d.list(c.userId).map((x) => ({ value: x.id, label: x.title }))]} />
          {!f.doc && <><TextField label={c.t.title} value={f.title} onChange={(v) => setF({ ...f, title: v })} />
          <Select label={c.t.category} value={f.category} onChange={(v) => setF({ ...f, category: v as Doc["category"] })} options={CATS.map((k) => ({ value: k, label: c.t[`cat_${k}` as "cat_other"] }))} />
          <Select label={c.t.access} value={f.access} onChange={(v) => setF({ ...f, access: v as Access })} options={ACCESS.filter((a) => a !== "unit").map((k) => ({ value: k, label: c.t[`access_${k}` as "access_staff"] }))} />
          </>}
          <label className="label" htmlFor="docfile">{c.t.file}</label>
          <input id="docfile" type="file" accept="application/pdf,image/png,image/jpeg,image/webp,text/plain,text/csv" onChange={(e) => void onFile(e.target.files?.[0])} />
        </div>
      )}
      {manage && list.length > 0 && <details><summary>{c.t.manifest}</summary><pre className="pre">{JSON.stringify(d.manifest(c.userId), null, 1).slice(0, 4000)}</pre></details>}
    </section>
  );
}
