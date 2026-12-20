/**
 * Energy and IoT (M42-M44): meters and readings, consumption per period, PV production, EV charging
 * sessions, and Home Assistant / MQTT adapters that run on SIMULATED inputs only in RC1.
 * Readings from devices are untrusted: validated, never moved backwards, source recorded.
 */
import type { Book } from "./book";
import { DomainError } from "./errors";
import { Module, clone, req, text } from "./module";

export interface Meter { id: string; kind: "electricity" | "water" | "gas" | "heat" | "pv" | "ev"; name: string; unit?: string; uom: "kWh" | "m3" | "L"; source: "manual" | "home-assistant" | "mqtt" }
export interface Reading { meterId: string; at: string; value: number; by: string; source: "manual" | "resident" | "simulated-device"; verified: boolean }
export interface EvSession { id: string; unit: string; meterId: string; kwh: number; at: string }
interface EState { meters: Meter[]; readings: Reading[]; ev: EvSession[]; devices: { topic: string; meterId: string }[] }

export class Energy extends Module<EState> {
  constructor(book: Book) { super(book, "energy", () => ({ meters: [], readings: [], ev: [], devices: [] })); }
  addMeter(userId: string, m: Omit<Meter, "id">): Meter {
    this.need(userId, "meter:manage");
    req(!m.unit || this.book.unitCodes().includes(m.unit), "NOT_FOUND", "unknown unit");
    const x: Meter = { ...clone(m), name: text(m.name, "name", 80), id: this.id("MTR") };
    this.st.meters.push(x);
    this.done(userId, "meter.add", x.id);
    return clone(x);
  }
  meters(userId: string) {
    if (this.book.can(userId, "meter:manage")) return clone(this.st.meters);
    const mine = this.book.unitsOf(userId);
    return clone(this.st.meters.filter((m) => m.unit && mine.includes(m.unit)));
  }
  private meter(id: string) { const m = this.st.meters.find((x) => x.id === id); if (!m) throw new DomainError("NOT_FOUND", "meter not found"); return m; }
  /** Integer readings (Wh, litres); a resident may submit only for their own unit's meter. */
  submit(userId: string, meterId: string, value: number, at: string, source: Reading["source"] = "manual"): Reading {
    const m = this.meter(meterId);
    const staff = this.book.can(userId, "meter:manage");
    if (!staff) { req(m.unit !== undefined, "STAFF_ONLY", "common meters are read by staff"); this.need(userId, "meter:submit:own", meterId, m.unit); }
    req(Number.isSafeInteger(value) && value >= 0, "INVALID_READING", "reading must be a non-negative integer");
    const last = this.st.readings.filter((r) => r.meterId === meterId).at(-1);
    req(!last || (at > last.at && value >= last.value), "READING_BACKWARDS", "readings must increase over time");
    const r: Reading = { meterId, at, value, by: userId, source: staff ? (source === "simulated-device" ? source : "manual") : "resident", verified: staff && source === "manual" };
    this.st.readings.push(r);
    this.done(userId, "meter.reading", meterId, { value });
    return clone(r);
  }
  verify(userId: string, meterId: string, at: string) {
    this.need(userId, "meter:manage", meterId);
    const r = this.st.readings.find((x) => x.meterId === meterId && x.at === at);
    if (!r) throw new DomainError("NOT_FOUND", "reading not found");
    r.verified = true;
    this.done(userId, "meter.verify", meterId);
  }
  /** Consumption between two dates per unit meter, for a "measured" expense split. */
  consumption(kind: Meter["kind"], from: string, to: string, verifiedOnly = true): Record<string, number> {
    const out: Record<string, number> = {};
    for (const m of this.st.meters.filter((x) => x.kind === kind && x.unit)) {
      const rs = this.st.readings.filter((r) => r.meterId === m.id && (!verifiedOnly || r.verified));
      const a = [...rs].reverse().find((r) => r.at <= from);
      const b = [...rs].reverse().find((r) => r.at <= to);
      out[m.unit as string] = (out[m.unit as string] ?? 0) + (a && b ? b.value - a.value : 0);
    }
    return out;
  }
  missingReadings(kind: Meter["kind"], at: string): string[] {
    return this.st.meters.filter((m) => m.kind === kind && m.unit && !this.st.readings.some((r) => r.meterId === m.id && r.at <= at && r.verified)).map((m) => m.unit as string);
  }
  logEv(userId: string, unit: string, meterId: string, kwh: number, at: string) {
    this.need(userId, "meter:manage");
    req(this.meter(meterId).kind === "ev" && Number.isSafeInteger(kwh) && kwh > 0, "INVALID_SESSION", "EV sessions need an EV meter and whole kWh");
    const s = { id: this.id("EV"), unit, meterId, kwh, at };
    this.st.ev.push(s);
    this.done(userId, "ev.session", s.id, { kwh });
    return clone(s);
  }
  evByUnit(from: string, to: string): Record<string, number> {
    const out: Record<string, number> = {};
    for (const s of this.st.ev) if (s.at >= from && s.at < to) out[s.unit] = (out[s.unit] ?? 0) + s.kwh;
    return out;
  }
  pvProduction(from: string, to: string): number {
    return this.st.meters.filter((m) => m.kind === "pv").reduce((s, m) => {
      const rs = this.st.readings.filter((r) => r.meterId === m.id);
      const a = [...rs].reverse().find((r) => r.at <= from), b = [...rs].reverse().find((r) => r.at <= to);
      return s + (a && b ? b.value - a.value : 0);
    }, 0);
  }
  /** Map a device topic (Home Assistant entity or MQTT topic) to a meter. */
  bindDevice(userId: string, topic: string, meterId: string) {
    this.need(userId, "iot:manage");
    req(/^[a-zA-Z0-9_./+-]{3,120}$/.test(topic), "INVALID_TOPIC", "invalid topic");
    this.meter(meterId);
    this.st.devices = this.st.devices.filter((d) => d.topic !== topic);
    this.st.devices.push({ topic, meterId });
    this.done(userId, "iot.bind", topic);
  }
  /**
   * Adapter for one SIMULATED device message, e.g. {"state":"1234.5","unit_of_measurement":"kWh"}.
   * Unknown topics and malformed or decreasing values are rejected. Readings stay unverified.
   */
  ingest(userId: string, topic: string, payload: string, at: string) {
    this.need(userId, "iot:manage");
    const d = this.st.devices.find((x) => x.topic === topic);
    if (!d) throw new DomainError("UNKNOWN_DEVICE", "topic is not bound to a meter");
    req(payload.length <= 2000, "PAYLOAD_TOO_LARGE", "payload too large");
    let raw: unknown;
    try { raw = JSON.parse(payload); } catch { raw = payload.trim(); }
    const state = typeof raw === "object" && raw !== null && "state" in raw ? String((raw as { state: unknown }).state) : String(raw);
    const m = /^(\d{1,9})(?:\.(\d{1,3}))?$/.exec(state);
    req(m, "INVALID_STATE", "device state must be a number");
    const value = Number(m![1]) * 1000 + Number((m![2] ?? "").padEnd(3, "0"));
    const last = this.st.readings.filter((r) => r.meterId === d.meterId).at(-1);
    req(!last || (at > last.at && value >= last.value), "READING_BACKWARDS", "device value went backwards");
    const r: Reading = { meterId: d.meterId, at, value, by: userId, source: "simulated-device", verified: false };
    this.st.readings.push(r);
    this.done(userId, "iot.ingest", topic, { value });
    return clone(r);
  }
}
