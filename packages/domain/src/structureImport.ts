/**
 * Bulk import of a property structure from CSV, TSV or Excel (.xlsx). All input is untrusted:
 * size and row limits, no formulas, strict number parsing, and a dry-run plan with row errors before anything is applied.
 *
 * Columns (header names are not case sensitive; extra columns are reported, not ignored silently):
 *   complex, building, entrance, floor (level number), code, type, owner, features (separated by ;), from (YYYY-MM-DD),
 *   w_<name> for each weight (for example w_mil, w_m2), and for the first row of a building:
 *   street, number, postal_code, city, country, lat, lon.
 */
import { assertIsoDate, type IsoDate } from "./dates";
import { UNIT_TYPES, type UnitType } from "./config";
import { parseCoordinate, type Address, type NodeKind } from "./structure";

export const IMPORT_LIMITS = { bytes: 2_000_000, rows: 5000, xlsxEntries: 200, xlsxUncompressed: 20_000_000 } as const;
export type Table = string[][];

/** Splits CSV text. The delimiter (comma, semicolon or tab) is taken from the header line. Handles quotes and a BOM. */
export function parseDelimited(input: string): Table {
  if (input.length > IMPORT_LIMITS.bytes) throw new Error("FILE_TOO_LARGE");
  const s = input.replace(/^\uFEFF/, "");
  const head = s.split(/\r?\n/, 1)[0] ?? "";
  const count = (c: string) => head.split(c).length - 1;
  const delim = count("\t") > 0 ? "\t" : count(";") > count(",") ? ";" : ",";
  const rows: Table = [];
  let row: string[] = [], cell = "", q = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i] as string;
    if (q) {
      if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch;
    } else if (ch === '"' && cell === "") q = true;
    else if (ch === delim) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && s[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((c) => c.trim() !== "")) rows.push(row);
      row = [];
      if (rows.length > IMPORT_LIMITS.rows + 1) throw new Error("TOO_MANY_ROWS");
    } else cell += ch;
  }
  if (cell !== "" || row.length) { row.push(cell); if (row.some((c) => c.trim() !== "")) rows.push(row); }
  return rows;
}

/* ---------------- Excel (.xlsx) reader: ZIP + XML, no dependency ---------------- */
const u16 = (b: Uint8Array, o: number) => (b[o] as number) | ((b[o + 1] as number) << 8);
const u32 = (b: Uint8Array, o: number) => u16(b, o) + u16(b, o + 2) * 65536;
async function inflateRaw(data: Uint8Array, limit: number): Promise<Uint8Array> {
  const ds = new DecompressionStream("deflate-raw");
  const w = ds.writable.getWriter();
  void w.write(data as unknown as Uint8Array<ArrayBuffer>).then(() => w.close()).catch(() => undefined);
  const reader = ds.readable.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) { await reader.cancel(); throw new Error("XLSX_TOO_LARGE"); }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
const unxml = (s: string) => s.replace(/&#x([0-9a-fA-F]+);/g, (_m, h: string) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_m, d: string) => String.fromCodePoint(Number(d))).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const colIndex = (ref: string) => { let n = 0; for (const ch of /^[A-Z]+/.exec(ref)?.[0] ?? "A") n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };

/** Reads the first worksheet of an .xlsx file as text cells. Formulas are not evaluated: only stored values are read. */
export async function readXlsx(bytes: Uint8Array): Promise<Table> {
  if (bytes.length > IMPORT_LIMITS.bytes * 5) throw new Error("FILE_TOO_LARGE");
  let e = bytes.length - 22;
  while (e >= 0 && u32(bytes, e) !== 0x06054b50) e--;
  if (e < 0) throw new Error("NOT_XLSX");
  const n = u16(bytes, e + 10);
  if (n > IMPORT_LIMITS.xlsxEntries) throw new Error("XLSX_TOO_MANY_ENTRIES");
  let p = u32(bytes, e + 16);
  const files = new Map<string, { method: number; size: number; off: number }>();
  for (let i = 0; i < n; i++) {
    if (u32(bytes, p) !== 0x02014b50) throw new Error("NOT_XLSX");
    const nl = u16(bytes, p + 28), xl = u16(bytes, p + 30), cl = u16(bytes, p + 32);
    files.set(new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nl)), { method: u16(bytes, p + 10), size: u32(bytes, p + 20), off: u32(bytes, p + 42) });
    p += 46 + nl + xl + cl;
  }
  const read = async (name: string): Promise<string | undefined> => {
    const f = files.get(name);
    if (!f) return undefined;
    if (u32(bytes, f.off) !== 0x04034b50) throw new Error("NOT_XLSX");
    const start = f.off + 30 + u16(bytes, f.off + 26) + u16(bytes, f.off + 28);
    const raw = bytes.subarray(start, start + f.size);
    if (f.method === 0) return new TextDecoder().decode(raw);
    if (f.method !== 8) throw new Error("XLSX_UNSUPPORTED");
    return new TextDecoder().decode(await inflateRaw(raw, IMPORT_LIMITS.xlsxUncompressed));
  };
  const sheetName = [...files.keys()].filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k)).sort((a, b) => Number(/\d+/.exec(a)?.[0]) - Number(/\d+/.exec(b)?.[0]))[0];
  if (!sheetName) throw new Error("NOT_XLSX");
  const sst = await read("xl/sharedStrings.xml");
  const strings = sst ? [...sst.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((m) => [...(m[1] as string).matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => unxml(t[1] as string)).join("")) : [];
  const xml = (await read(sheetName)) as string;
  const rows: Table = [];
  for (const rm of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row: string[] = [];
    for (const cm of (rm[1] as string).matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1] as string, body = cm[2] ?? "";
      const ref = /\br="([A-Z]+\d+)"/.exec(attrs)?.[1] ?? "A1";
      const t = /\bt="(\w+)"/.exec(attrs)?.[1] ?? "n";
      const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
      let val = "";
      if (t === "s") val = strings[Number(v)] ?? "";
      else if (t === "inlineStr") val = [...body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) => unxml(m[1] as string)).join("");
      else val = v !== undefined ? unxml(v) : "";
      row[colIndex(ref)] = val;
    }
    if (row.some((c) => c && c.trim() !== "")) rows.push(Array.from(row, (c) => c ?? ""));
    if (rows.length > IMPORT_LIMITS.rows + 1) throw new Error("TOO_MANY_ROWS");
  }
  return rows;
}

/* ---------------- plan ---------------- */
export interface PlannedNode { kind: NodeKind; path: string[]; level?: number; address?: Address; latMicro?: number; lonMicro?: number }
import type { UnitOnboarding } from "./occupancy";
export interface PlannedUnit { code: string; type: UnitType; ownerLabel: string; weights: Record<string, number>; features: string[]; nodePath: string[]; row: number; /** Present when the file names an owner. The evidence is the "evidence" column or a note that the file is unverified. */ onboarding?: UnitOnboarding }
export interface ImportPlan { from: IsoDate; nodes: PlannedNode[]; units: PlannedUnit[]; errors: { row: number; message: string }[]; weightKeys: string[]; unknownColumns: string[] }

const KNOWN = new Set(["complex", "building", "entrance", "floor", "code", "type", "owner", "evidence", "tenant", "features", "from", "street", "number", "postal_code", "city", "country", "region", "lat", "lon"]);
const BAD_START = /^[=@\t\r]/;
/**
 * Turns a table into a plan. Nothing is applied here. `existingCodes` are unit codes already in the register
 * (a code is never reused). Errors name the row number of the file (the header is row 1).
 */
export function planImport(table: Table, opts: { from: IsoDate; existingCodes: readonly string[] }): ImportPlan {
  assertIsoDate(opts.from, "effective date");
  const plan: ImportPlan = { from: opts.from, nodes: [], units: [], errors: [], weightKeys: [], unknownColumns: [] };
  const header = (table[0] ?? []).map((h) => h.trim().toLowerCase().replace(/\s+/g, "_"));
  if (header.length === 0) { plan.errors.push({ row: 1, message: "the file is empty" }); return plan; }
  const idx = (k: string) => header.indexOf(k);
  plan.weightKeys = header.filter((h) => /^w_[a-z0-9_]{1,30}$/.test(h)).map((h) => h.slice(2));
  plan.unknownColumns = header.filter((h) => h && !KNOWN.has(h) && !/^w_[a-z0-9_]{1,30}$/.test(h));
  for (const need of ["code", "type", "building"]) if (idx(need) < 0) plan.errors.push({ row: 1, message: `missing column "${need}"` });
  if (plan.weightKeys.length === 0) plan.errors.push({ row: 1, message: 'at least one weight column such as "w_mil" is required' });
  if (plan.errors.length) return plan;
  const seen = new Set(opts.existingCodes);
  const nodeKey = new Set<string>();
  const addNode = (n: PlannedNode) => {
    const k = `${n.kind}|${n.path.join("/")}`;
    if (!nodeKey.has(k)) { nodeKey.add(k); plan.nodes.push(n); return; }
    // The address may be given on any row of the building. The first complete one is kept.
    const have = plan.nodes.find((x) => x.kind === n.kind && x.path.join("/") === n.path.join("/"));
    if (have && n.kind === "building" && !have.address && n.address) { have.address = n.address; if (n.latMicro !== undefined) { have.latMicro = n.latMicro; if (n.lonMicro !== undefined) have.lonMicro = n.lonMicro; } }
  };
  const firstRow = new Map<string, number>();
  for (let r = 1; r < table.length; r++) {
    const rowNo = r + 1;
    const row = table[r] as string[];
    const get = (k: string) => (idx(k) >= 0 ? (row[idx(k)] ?? "").trim() : "");
    const err = (m: string) => plan.errors.push({ row: rowNo, message: m });
    const textCols = header.filter((h) => !h.startsWith("w_") && h !== "floor" && h !== "lat" && h !== "lon");
    const bad = textCols.find((h) => BAD_START.test((row[idx(h)] ?? "").trim()) || /^[+-]/.test((row[idx(h)] ?? "").trim()) && h !== "from");
    if (bad) { err(`the cell in "${bad}" starts with a formula character; it is refused`); continue; }
    const code = get("code");
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/.test(code)) { err("code: 1-32 letters, digits, dot, dash or underscore"); continue; }
    if (seen.has(code)) { err(`code ${code} already exists in the file or in the register; codes are never reused`); continue; }
    const type = get("type").toLowerCase() as UnitType;
    if (!UNIT_TYPES.includes(type)) { err(`type "${get("type")}" is not one of: ${UNIT_TYPES.join(", ")}`); continue; }
    const weights: Record<string, number> = {};
    let okW = true;
    for (const k of plan.weightKeys) {
      const raw = get(`w_${k}`);
      if (!/^\d{1,12}$/.test(raw)) { err(`w_${k}: a whole number of 0 or more is required (got "${raw}")`); okW = false; break; }
      weights[k] = Number(raw);
    }
    if (!okW) continue;
    const building = get("building");
    if (!building) { err("building is required"); continue; }
    const complex = get("complex");
    const base = complex ? [complex] : [];
    const bPath = [...base, building];
    let nodePath = bPath;
    try {
      if (complex) addNode({ kind: "complex", path: [complex] });
      const parts = ["street", "number", "postal_code", "city", "country"].map((k) => get(k));
      if (parts.some(Boolean) && !parts.every(Boolean)) throw new Error("a building address needs street, number, postal_code, city and country together");
      const addr = get("street") ? { street: get("street"), number: get("number"), postalCode: get("postal_code"), city: get("city"), country: get("country").toUpperCase(), ...(get("region") ? { region: get("region") } : {}) } : undefined;
      const geo = get("lat") && get("lon") ? { latMicro: parseCoordinate(get("lat"), 90), lonMicro: parseCoordinate(get("lon"), 180) } : {};
      addNode({ kind: "building", path: bPath, ...(addr ? { address: addr } : {}), ...geo });
      if (!firstRow.has(bPath.join("/"))) firstRow.set(bPath.join("/"), rowNo);
      if (get("entrance")) { nodePath = [...nodePath, get("entrance")]; addNode({ kind: "entrance", path: nodePath }); }
      if (get("floor") !== "") {
        if (!/^-?\d{1,3}$/.test(get("floor"))) throw new Error("floor must be a whole number such as 0, 1 or -1");
        nodePath = [...nodePath, `Floor ${get("floor")}`];
        addNode({ kind: "floor", path: nodePath, level: Number(get("floor")) });
      }
    } catch (e) { err(e instanceof Error ? e.message : "invalid location"); continue; }
    seen.add(code);
    const owner = get("owner");
    const onboarding: UnitOnboarding | undefined = owner && owner !== code
      ? { owners: [{ holder: owner, num: 1, den: 1, evidence: get("evidence") || `Import file ${opts.from}: ownership not yet verified against a deed` }], ...(get("tenant") ? { tenant: { tenant: get("tenant") } } : {}) }
      : undefined;
    plan.units.push({ code, type, ownerLabel: owner || code, weights, features: get("features").split(";").map((x) => x.trim()).filter(Boolean), nodePath, row: rowNo, ...(onboarding ? { onboarding } : {}) });
  }
  // Every active building needs a full postal address. Rows of a building without one are refused as a whole.
  for (const n of plan.nodes) if (n.kind === "building" && !n.address) plan.errors.push({ row: firstRow.get(n.path.join("/")) ?? 1, message: `building "${n.path.at(-1)}" has no postal address; street, number, postal_code, city and country are required` });
  if (plan.units.length === 0 && plan.errors.length === 0) plan.errors.push({ row: 1, message: "the file has no unit rows" });
  return plan;
}
