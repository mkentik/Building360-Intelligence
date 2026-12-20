/**
 * Display-only formatting of integer minor units (EUR cents). No float arithmetic:
 * the amount becomes an exact decimal string, which Intl.NumberFormat formats exactly.
 */
export function formatMinor(minor: number, locale: string, currency = "EUR"): string {
  if (!Number.isSafeInteger(minor)) throw new RangeError("amount must be a safe integer of minor units");
  const negative = minor < 0;
  const abs = BigInt(negative ? -minor : minor);
  const whole = abs / 100n;
  const cents = (abs % 100n).toString().padStart(2, "0");
  const decimal = `${negative ? "-" : ""}${whole}.${cents}` as `${number}`;
  return new Intl.NumberFormat(locale, { style: "currency", currency }).format(decimal);
}

/** Calendar date (YYYY-MM-DD) shown in the building's timezone without day shifting. */
export function formatDate(isoDate: string, locale: string, timeZone: string): string {
  const [y, m, d] = isoDate.split("-").map(Number) as [number, number, number];
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone }).format(new Date(Date.UTC(y, m - 1, d, 12)));
}
