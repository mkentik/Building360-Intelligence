/**
 * The build decides the mode and the two modes never mix. Fail closed: a missing value means demo (the default of a local checkout),
 * and anything other than "demo" or "production", including a typo, is refused.
 */
export type ModeResult = { ok: true; mode: "demo" | "production" } | { ok: false; reason: string };

export function resolveMode(value: string | undefined): ModeResult {
  const v = value === undefined || value === "" ? "demo" : value;
  return v === "demo" || v === "production"
    ? { ok: true, mode: v }
    : { ok: false, reason: `Unsupported APP_MODE "${v}". Use "demo" or "production".` };
}
