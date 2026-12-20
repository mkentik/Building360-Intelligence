/** Fail closed: only "demo" is supported in P0. Anything else (including a typo) is refused. */
export type ModeResult = { ok: true; mode: "demo" } | { ok: false; reason: string };

export function resolveMode(value: string | undefined): ModeResult {
  const v = value === undefined || value === "" ? "demo" : value;
  return v === "demo"
    ? { ok: true, mode: "demo" }
    : { ok: false, reason: `Unsupported APP_MODE "${v}". Only "demo" is available in P0.` };
}
