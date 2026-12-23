import { useState } from "react";
import { EnergyForms } from "./RecordForms";
import { Empty, Feedback, Pill, Select, Table, TextField, useRun, type Ctx } from "./ui";

export function EnergyScreen({ c }: { c: Ctx }) {
  const e = c.mods.energy;
  const { run, error, ok } = useRun();
  const meters = e.meters(c.userId);
  const [mid, setMid] = useState(meters[0]?.id ?? "");
  const [val, setVal] = useState("");
  const [at, setAt] = useState(c.book.currentDate);
  const [topic, setTopic] = useState("homeassistant/sensor/lighting/state");
  const [payload, setPayload] = useState('{"state":"1400","unit_of_measurement":"kWh"}');
  const manage = c.can("meter:manage");
  const kinds = [...new Set(meters.map((m) => m.kind))];
  const from = `${c.book.currentDate.slice(0, 4)}-01-01`;
  return (
    <section aria-labelledby="h-en">
      <h1 id="h-en">{c.t.energyTitle}</h1>
      <Feedback t={c.t} error={error} ok={ok} />
      <h2>{c.t.meters}</h2>
      {meters.length === 0 ? <Empty c={c} /> : <Table head={[c.t.name, c.t.kind, c.t.unit]} rows={meters.map((m) => [m.name, `${m.kind} (${m.uom})`, m.unit ?? "-"])} />}
      {manage && <EnergyForms c={c} />}
      {meters.length > 0 && (c.can("meter:submit:own") || manage) && (
        <form className="form" onSubmit={(ev) => { ev.preventDefault(); run(() => { const v = Number(val); if (!Number.isSafeInteger(v)) throw new Error(c.t.amountInvalid); e.submit(c.userId, mid, v, at, manage ? "manual" : "resident"); setVal(""); }, c.t.addedOk); }}>
          <Select label={c.t.meters} value={mid} onChange={setMid} options={meters.map((m) => ({ value: m.id, label: m.name }))} />
          <TextField label={c.t.reading} value={val} onChange={setVal} inputMode="numeric" />
          <TextField label={c.t.date} value={at} onChange={setAt} />
          <div className="actions">
            <button type="submit">{c.t.submitReading}</button>
            {manage && <button type="button" onClick={() => run(() => { e.verify(c.userId, mid, at); }, c.t.verify)}>{c.t.verify}</button>}
          </div>
        </form>
      )}
      {manage && kinds.length > 0 && (
        <>
          <h2>{c.t.consumption}</h2>
          <p className="note">{c.t.unverifiedNote}</p>
          {kinds.map((k) => {
            const cons = e.consumption(k, from, c.book.currentDate);
            const rows = Object.entries(cons);
            return <Table key={k} caption={k} head={[c.t.meters, c.t.reading]} rows={rows.length ? rows.map(([u, v]) => [u, v]) : [[c.t.empty, ""]]} />;
          })}
          <h2>{c.t.simulateDevice} <Pill text={c.t.simulated} tone="warn" /></h2>
          <p className="note">{c.t.deviceNote}</p>
          <TextField label={c.t.topic} value={topic} onChange={setTopic} />
          <button type="button" onClick={() => run(() => { e.bindDevice(c.userId, topic, mid); }, c.t.addedOk)}>{c.t.bindDevice}</button>
          <TextField label={c.t.payload} value={payload} onChange={setPayload} />
          <button type="button" onClick={() => run(() => { e.ingest(c.userId, topic, payload, c.book.nowIso()); }, c.t.addedOk)}>{c.t.simulateDevice}</button>
        </>
      )}
    </section>
  );
}
