/**
 * Setup wizard helpers. Pure functions: bulk unit creation with a preview, strict draft parsing, and validation.
 * A draft never posts a charge and never sends an invitation. It only holds what the user typed until they confirm.
 */
import { DomainError } from "./errors";
import { allocate } from "./money";

export interface SetupRow { code: string; ownerLabel: string; mil: number }
export type SetupMode = "quick" | "advanced";
export type SetupStep = "mode" | "units" | "review";
export interface WizardDraft {
  version: 1;
  mode: SetupMode;
  step: SetupStep;
  /** Quick mode inputs. */
  prefix: string; count: number; start: number;
  /** The rows that will be created. Quick mode fills them from the preview; advanced mode edits them directly. */
  rows: SetupRow[];
}
export const SETUP_TOTAL_MIL = 1000;
// Latin or Greek letters: a Greek keyboard types a Greek "Α", which looks the same as the Latin "A".
const CODE = /^[A-Za-z0-9\u0370-\u03FF][A-Za-z0-9\u0370-\u03FF _.-]{0,19}$/;
const PREFIX = /^[A-Za-z0-9\u0370-\u03FF]{0,6}$/;
const LOOKALIKE: Record<string, string> = { Α: "A", Β: "B", Ε: "E", Ζ: "Z", Η: "H", Ι: "I", Κ: "K", Μ: "M", Ν: "N", Ο: "O", Ρ: "P", Τ: "T", Υ: "Y", Χ: "X" };
/** The same key for codes that look the same, so a Greek "Α1" and a Latin "A1" cannot both exist. */
export const codeKey = (code: string): string => Array.from(code.trim().toUpperCase(), (c) => LOOKALIKE[c] ?? c).join("");

export const emptyDraft = (): WizardDraft => ({ version: 1, mode: "quick", step: "mode", prefix: "A", count: 8, start: 1, rows: [] });

/** Rows for `count` equal units: A1..A8. Shares are whole thousandths that add up to exactly 1000; the first units take the remainder. */
export function previewBulkUnits(input: { prefix: string; count: number; start?: number }): SetupRow[] {
  const start = input.start ?? 1;
  if (!PREFIX.test(input.prefix)) throw new DomainError("INVALID_PREFIX", "the prefix has up to 6 letters or digits");
  if (!Number.isInteger(input.count) || input.count < 1 || input.count > 200) throw new DomainError("INVALID_COUNT", "create 1 to 200 units at a time");
  if (!Number.isInteger(start) || start < 0 || start > 9999) throw new DomainError("INVALID_START", "the first number is 0 to 9999");
  const codes = Array.from({ length: input.count }, (_, i) => `${input.prefix}${start + i}`);
  const weights = Object.fromEntries(codes.map((c) => [c, 1]));
  const shares = allocate(SETUP_TOTAL_MIL, weights, codes);
  return codes.map((c) => ({ code: c, ownerLabel: c, mil: shares[c] as number }));
}

export interface SetupCheck { ok: boolean; problems: string[]; milTotal: number }
/** Checks the rows before anything is written. Codes are unique ignoring case; shares are positive whole numbers. */
export function checkSetupRows(rows: readonly SetupRow[]): SetupCheck {
  const problems: string[] = [];
  if (rows.length === 0) problems.push("NO_UNITS");
  const seen = new Set<string>();
  let total = 0;
  for (const r of rows) {
    if (!CODE.test(r.code)) problems.push(`BAD_CODE:${r.code}`);
    const k = codeKey(r.code);
    if (seen.has(k)) problems.push(`DUPLICATE:${r.code}`);
    seen.add(k);
    if (!Number.isInteger(r.mil) || r.mil <= 0) problems.push(`BAD_MIL:${r.code}`);
    else total += r.mil;
  }
  return { ok: problems.length === 0, problems, milTotal: total };
}

/** Reads a stored draft. Anything unexpected gives null, so a damaged or hostile value never reaches the screen. */
export function parseDraft(raw: string | null | undefined): WizardDraft | null {
  if (!raw || raw.length > 200_000) return null;
  let v: unknown;
  try { v = JSON.parse(raw); } catch { return null; }
  if (!v || typeof v !== "object") return null;
  const d = v as Record<string, unknown>;
  const str = (x: unknown, max: number) => typeof x === "string" && x.length <= max;
  const int = (x: unknown) => typeof x === "number" && Number.isSafeInteger(x);
  if (d["version"] !== 1 || (d["mode"] !== "quick" && d["mode"] !== "advanced") || !["mode", "units", "review"].includes(d["step"] as string)) return null;
  if (!str(d["prefix"], 6) || !int(d["count"]) || !int(d["start"])) return null;
  if (!Array.isArray(d["rows"]) || d["rows"].length > 500) return null;
  const rows: SetupRow[] = [];
  for (const r of d["rows"] as unknown[]) {
    if (!r || typeof r !== "object") return null;
    const x = r as Record<string, unknown>;
    if (!str(x["code"], 20) || !str(x["ownerLabel"], 120) || !int(x["mil"])) return null;
    rows.push({ code: x["code"] as string, ownerLabel: x["ownerLabel"] as string, mil: x["mil"] as number });
  }
  return { version: 1, mode: d["mode"] as SetupMode, step: d["step"] as SetupStep, prefix: d["prefix"] as string, count: d["count"] as number, start: d["start"] as number, rows };
}

/** Quick to advanced keeps the same rows, so upgrading never creates a second set of units. */
export const upgradeToAdvanced = (d: WizardDraft): WizardDraft => ({ ...d, mode: "advanced" });
