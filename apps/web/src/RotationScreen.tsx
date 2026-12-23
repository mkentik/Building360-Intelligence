import { useState } from "react";
import { RotationForms } from "./RecordForms";
import { Feedback, Pill, Table, TextField, useRun, type Ctx } from "./ui";

export function RotationScreen({ c }: { c: Ctx }) {
  const r = c.mods.rotation;
  const { run, error, ok } = useRun();
  const v = r.view(c.userId);
  const cur = r.current();
  const manage = c.can("rotation:manage");
  const [from, setFrom] = useState(`${Number(c.book.currentDate.slice(0, 4)) + 1}-01-01`);
  const [evidence, setEvidence] = useState("");
  const [ext, setExt] = useState({ n: "", ev: "" });
  const [reason, setReason] = useState("");
  const [date, setDate] = useState(c.book.currentDate);
  if (v.policy.sequence.length === 0) return <section aria-labelledby="h-rot"><h1 id="h-rot">{c.t.rotationTitle}</h1><p>{c.t.noRotation}</p>{manage && <RotationForms c={c} />}</section>;
  const open = v.candidacies.filter((x) => !["skipped", "transferred", "cancelled", "refused"].includes(x.status) || x.status === "refused");
  const appointed = v.candidacies.find((x) => x.status === "appointed");
  const ho = appointed ? r.handover(appointed.id) : undefined;
  const side = appointed ? (c.userId === appointed.userId ? "incoming" : cur && c.userId === cur.userId ? "outgoing" : null) : null;
  return (
    <section aria-labelledby="h-rot">
      <h1 id="h-rot">{c.t.rotationTitle}</h1>
      <Feedback t={c.t} error={error} ok={ok} />
      <p className="note">{c.t.authorityNote}</p>
      <dl className="sums wide">
        <dt>{c.t.currentTerm}</dt><dd>{cur ? `${cur.unit ?? cur.holder} (${cur.from})` : "-"}</dd>
        <dt>{c.t.o6TermEnds}</dt><dd>{r.endsOn() ?? "-"}</dd>
        <dt>{c.t.termMonths}</dt><dd>{v.policy.termMonths}</dd>
        <dt>{c.t.sequence}</dt><dd>{v.policy.sequence.join(" → ")}</dd>
      </dl>
      {manage && cur && (
        <form className="form" onSubmit={(e) => { e.preventDefault(); run(() => { r.extend(c.userId, Number(ext.n), ext.ev); setExt({ n: "", ev: "" }); }, c.t.addedOk); }}>
          <TextField label={c.t.o6Months} value={ext.n} onChange={(n) => setExt({ ...ext, n })} inputMode="numeric" />
          <TextField label={c.t.o6ExtendEv} value={ext.ev} onChange={(ev) => setExt({ ...ext, ev })} />
          <button type="submit">{c.t.o6Extend}</button>
        </form>
      )}
      <Table caption={c.t.o6Terms} head={[c.t.o6Holder, c.t.o6From, c.t.o6To, c.t.o6Ext]} rows={r.history(c.userId).map((x) => [x.unit ?? x.holder, x.from, x.to ?? "-", x.extendedMonths])} />
      {manage && <RotationForms c={c} />}
      <h2>{c.t.upcoming}</h2>
      <ol className="inline-list">{r.schedule(from, 4).map((s) => <li key={s.from}>{s.unit} ({s.from})</li>)}</ol>
      <h2>{c.t.candidacies}</h2>
      <Table head={[c.t.unit, c.t.startsOn, c.t.status, c.t.reason, ""]} rows={v.candidacies.map((x) => [
        x.unit, x.proposedFrom, <Pill key="s" text={c.t[`cand_${x.status}` as "cand_proposed"]} tone={x.status === "appointed" || x.status === "transferred" ? "ok" : x.status === "refused" ? "warn" : "neutral"} />,
        x.reason ?? x.evidence ?? "",
        <span key="a" className="actions">
          {x.status === "proposed" && c.ownUnits.includes(x.unit) && c.can("rotation:respond") && (<>
            <button type="button" onClick={() => run(() => { r.respond(c.userId, x.id, true); }, c.t.cand_accepted)}>{c.t.accept}</button>
            <button type="button" onClick={() => run(() => { r.respond(c.userId, x.id, false, reason); }, c.t.cand_refused)}>{c.t.refuse}</button>
          </>)}
          {manage && (x.status === "refused" || x.status === "proposed") && <button type="button" onClick={() => run(() => { const n = r.approveSkip(c.userId, x.id, evidence); return `${c.t.cand_proposed}: ${n.unit}`; })}>{c.t.approveSkip}</button>}
          {manage && x.status === "accepted" && <button type="button" onClick={() => run(() => { r.approveAppointment(c.userId, x.id, evidence); }, c.t.cand_appointed)}>{c.t.approveAppointment}</button>}
        </span>,
      ])} />
      {(manage || open.some((x) => c.ownUnits.includes(x.unit))) && (
        <div className="form">
          {open.some((x) => x.status === "proposed" && c.ownUnits.includes(x.unit)) && <TextField label={c.t.reason} value={reason} onChange={setReason} />}
          {manage && <TextField label={c.t.evidence} value={evidence} onChange={setEvidence} />}
          {manage && !v.candidacies.some((x) => ["proposed", "accepted", "appointed"].includes(x.status)) && (<>
            <TextField label={c.t.startsOn} value={from} onChange={setFrom} />
            <button type="button" onClick={() => run(() => { const n = r.propose(c.userId, from); return `${c.t.cand_proposed}: ${n.unit}`; })}>{c.t.propose}</button>
          </>)}
        </div>
      )}
      {appointed && ho && (
        <>
          <h2>{c.t.handoverTitle} ({appointed.unit})</h2>
          <Table head={[c.t.description, c.t.outgoing, c.t.incoming, ""]} rows={ho.items.map((i) => [
            c.t[`ho_${i.key}` as "ho_keys"] ?? i.label, i.outgoing ? "✓" : "—", i.incoming ? "✓" : "—",
            side && c.can("handover:sign") && !i[side] ? <button type="button" onClick={() => run(() => { r.sign(c.userId, appointed.id, i.key); }, c.t.sign)}>{c.t.sign}</button> : "",
          ])} />
          {manage && (
            <div className="form">
              <TextField label={c.t.transferDate} value={date} onChange={setDate} />
              <button type="button" onClick={() => run(() => { const t2 = r.completeTransfer(c.userId, appointed.id, date); return `${c.t.cand_transferred}: ${t2.unit ?? ""}`; })}>{c.t.completeTransfer}</button>
            </div>
          )}
        </>
      )}
      {manage && (<><h2>{c.t.remindersTitle}</h2><ul>{r.reminders(c.book.currentDate).map((x) => <li key={x.kind + x.ref}>{x.text}</li>)}</ul></>)}
    </section>
  );
}
