import { DomainError } from "./errors";

export type IsoDate = string; // YYYY-MM-DD, calendar date in the building's timezone
export type Month = string; // YYYY-MM

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH_RE = /^(\d{4})-(\d{2})$/;

export function isIsoDate(s: unknown): s is IsoDate {
  if (typeof s !== "string") return false;
  const m = DATE_RE.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}
export function assertIsoDate(s: unknown, label = "date"): asserts s is IsoDate {
  if (!isIsoDate(s)) throw new DomainError("INVALID_DATE", `${label} must be a real calendar date YYYY-MM-DD`);
}
export function assertMonth(s: unknown, label = "month"): asserts s is Month {
  const m = typeof s === "string" ? MONTH_RE.exec(s) : null;
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) throw new DomainError("INVALID_MONTH", `${label} must be YYYY-MM`);
}
const pad2 = (n: number) => String(n).padStart(2, "0");
export const monthStart = (m: Month): IsoDate => `${m}-01`;
export function monthIndex(m: Month): number {
  assertMonth(m);
  return Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1;
}
export function monthFromIndex(i: number): Month {
  const y = (i - (i % 12)) / 12;
  return `${String(y).padStart(4, "0")}-${pad2((i % 12) + 1)}`;
}
export const nextMonth = (m: Month): Month => monthFromIndex(monthIndex(m) + 1);
export const monthEndExclusive = (m: Month): IsoDate => monthStart(nextMonth(m));
export const monthsBetween = (a: Month, b: Month): number => monthIndex(b) - monthIndex(a);
export const monthOf = (d: IsoDate): Month => d.slice(0, 7);

/** Whole days from a (inclusive) to b (exclusive). */
export function daysBetween(a: IsoDate, b: IsoDate): number {
  const t = (s: IsoDate) => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)));
  return (t(b) - t(a)) / 86_400_000;
}

/** The same day `n` months later. A day that the month does not have becomes the last day of that month (31 January + 1 = 28 or 29 February). */
export function addMonths(d: IsoDate, n: number): IsoDate {
  assertIsoDate(d);
  const m = monthFromIndex(monthIndex(monthOf(d)) + n);
  const last = daysBetween(monthStart(m), monthEndExclusive(m));
  return `${m}-${pad2(Math.min(Number(d.slice(8, 10)), last))}`;
}
const zones = new Map<string, Intl.DateTimeFormat>();
/** The calendar date of a moment in a time zone. */
export function dateIn(iso: string, timeZone: string): IsoDate {
  let f = zones.get(timeZone);
  if (!f) { f = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }); zones.set(timeZone, f); }
  const p = Object.fromEntries(f.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return `${p["year"]}-${p["month"]}-${p["day"]}`;
}
