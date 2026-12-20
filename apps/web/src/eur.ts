/**
 * Strict EUR input to integer minor units. No floats, no thousands separators (ambiguous in el/en).
 * Accepts "12", "12.5", "12,50". Rejects everything else, including negatives, zero and > 9 whole digits.
 */
export function parseEuroToMinor(input: string): number | null {
  const s = input.trim();
  const m = /^(\d{1,9})(?:[.,](\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const cents = (m[2] ?? "").padEnd(2, "0");
  const minor = Number(m[1]) * 100 + Number(cents);
  return minor > 0 && Number.isSafeInteger(minor) ? minor : null;
}
