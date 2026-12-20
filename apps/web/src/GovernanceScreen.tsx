import { useState } from "react";
import { personasFor } from "./workspaces";
import { Empty, Feedback, Pill, Select, Table, TextField, useRun, type Ctx } from "./ui";

export function GovernanceScreen({ c }: { c: Ctx }) {
  const g = c.mods.governance;
  const { run, error, ok } = useRun();
  const list = g.list(c.userId);
  const reg = g.register(c.userId);
  const owners = personasFor(c.store.workspace()).filter((p) => p.role === "owner");
  const [who, setWho] = useState(owners[0]?.id ?? "");
  const [minutes, setMinutes] = useState("");
  const [proxy, setProxy] = useState({ to: "", doc: "" });
  const manage = c.can("assembly:manage");
  const [f, setF] = useState({ title: "", date: "2027-03-15", item: "" });
  return (
    <section aria-labelledby="h-gov">
      <h1 id="h-gov">{c.t.governanceTitle}</h1>
      <Feedback t={c.t} error={error} ok={ok} />
      {list.length === 0 && <Empty c={c} />}
      {list.map((a) => {
        const q = g.quorum(a.id);
        return (
          <article key={a.id} className="form">
            <h2>{a.title} <Pill text={c.t[`as_${a.status}` as "as_draft"]} /></h2>
            <p>{c.t.date}: {a.date} · {c.t.quorum}: {q.presentUnits}/{q.totalUnits} ({q.presentWeight}/{q.totalWeight}) <Pill text={q.reached ? c.t.quorumReached : c.t.quorumMissing} tone={q.reached ? "ok" : "warn"} /></p>
            <Table head={[c.t.item, c.t.majority, c.t.yes, c.t.no, c.t.abstain, c.t.status, ""]} rows={a.items.map((i) => [
              i.title, `${(i.majorityBp / 100).toFixed(2)}% · ${i.basis === "unit" ? c.t.basis_unit : c.t.basis_shares}`, i.tally.yes, i.tally.no, i.tally.abstain,
              i.result ? <Pill key="r" text={c.t[`result_${i.result}` as "result_approved"]} tone={i.result === "approved" ? "ok" : "bad"} /> : "",
              a.status === "open" && c.can("vote:cast") ? <span key="v" className="actions">{(["yes", "no", "abstain"] as const).map((ch) => <button key={ch} type="button" onClick={() => run(() => { g.vote(c.userId, a.id, i.id, ch); }, c.t.voted)}>{c.t[ch]}</button>)}</span> : "",
            ])} />
            {manage && a.status === "draft" && <button type="button" onClick={() => run(() => { g.convene(c.userId, a.id); }, c.t.as_convened)}>{c.t.convene}</button>}
            {manage && a.status === "convened" && owners.length > 0 && (
              <div className="actions">
                <Select label={c.t.checkIn} value={who} onChange={setWho} options={owners.map((o) => ({ value: o.id, label: `${c.t.role_owner} ${o.unit ?? ""}` }))} />
                <button type="button" onClick={() => run(() => { g.checkIn(c.userId, a.id, who); }, c.t.present)}>{c.t.checkIn}</button>
                <button type="button" onClick={() => run(() => { g.open(c.userId, a.id); }, c.t.as_open)}>{c.t.openVoting}</button>
              </div>
            )}
            {(a.status === "convened" || a.status === "draft") && c.can("proxy:grant") && c.ownUnit && (
              <div className="actions">
                <TextField label={c.t.grantProxy} value={proxy.to} onChange={(v) => setProxy({ ...proxy, to: v })} />
                <TextField label={c.t.proxyDoc} value={proxy.doc} onChange={(v) => setProxy({ ...proxy, doc: v })} />
                <button type="button" onClick={() => run(() => { g.grantProxy(c.userId, a.id, proxy.to, proxy.doc); }, c.t.addedOk)}>{c.t.grantProxy}</button>
              </div>
            )}
            {manage && a.status === "open" && <button type="button" onClick={() => run(() => { g.close(c.userId, a.id); }, c.t.as_closed)}>{c.t.closeVoting}</button>}
            {a.minutes ? <details><summary>{c.t.minutes}</summary><p>{a.minutes.text}</p><p className="note">SHA-256 {a.minutes.hash.slice(0, 16)}…</p></details>
              : manage && a.status === "closed" && (
                <div>
                  <label htmlFor={`min-${a.id}`} className="label">{c.t.minutes}</label>
                  <textarea id={`min-${a.id}`} value={minutes} onChange={(e) => setMinutes(e.target.value)} rows={4} />
                  <button type="button" onClick={() => run(() => { g.recordMinutes(c.userId, a.id, minutes); }, c.t.addedOk)}>{c.t.saveMinutes}</button>
                </div>
              )}
          </article>
        );
      })}
      {manage && (
        <form className="form" onSubmit={(e) => { e.preventDefault(); run(() => { g.create(c.userId, { title: f.title, date: f.date, quorumBp: 5001, items: [{ title: f.item, majorityBp: 5001, basis: "unit" }] }); setF({ ...f, title: "", item: "" }); }, c.t.addedOk); }}>
          <h2>{c.t.newAssembly}</h2>
          <TextField label={c.t.title} value={f.title} onChange={(v) => setF({ ...f, title: v })} />
          <TextField label={c.t.date} value={f.date} onChange={(v) => setF({ ...f, date: v })} />
          <TextField label={c.t.item} value={f.item} onChange={(v) => setF({ ...f, item: v })} />
          <button type="submit">{c.t.add}</button>
        </form>
      )}
      <h2>{c.t.register}</h2>
      <p><Pill text={g.verifyRegister() ? c.t.chainOk : c.t.chainBad} tone={g.verifyRegister() ? "ok" : "bad"} /></p>
      {reg.length === 0 ? <Empty c={c} /> : <Table head={["#", c.t.item, c.t.status, c.t.yes, c.t.no, "SHA-256"]} rows={reg.map((d) => [d.seq, d.title, c.t[`result_${d.result}` as "result_approved"], d.yes, d.no, `${d.hash.slice(0, 12)}…`])} />}
    </section>
  );
}
