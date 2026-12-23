/**
 * Content inspection of untrusted uploads. The server's worker runs it on the stored bytes before anybody can open a file; the app runs
 * the same code first, to answer at once. It is an allow list: a file that is not a complete, plain JPEG, PNG, WebP or PDF is refused.
 * It is NOT a virus scanner with signatures. It refuses what such files need to do harm: scripts, launch actions, embedded files,
 * forms that send data, encryption that hides content, and anything placed before or after the document.
 * No imports: supabase/functions/connect-push/inspect.ts is an exact copy (a test compares them).
 */
export type InspectReason = "TYPE" | "BROKEN" | "TRAILING" | "TOO_MANY_PIXELS" | "ACTIVE" | "ENCRYPTED" | "UNREADABLE" | "KNOWN_BAD";
export type InspectResult = { ok: true } | { ok: false; reason: InspectReason };
const MAX_SIDE = 16384, MAX_PIXELS = 60_000_000, MAX_INFLATED = 32 * 1024 * 1024;
const bad = (reason: InspectReason): InspectResult => ({ ok: false, reason });
const text = (b: Uint8Array): string => { let s = ""; for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode(...b.subarray(i, i + 32768)); return s; };
/** The harmless test file that every virus scanner recognises. Split, so that this source file is not reported itself. */
const EICAR = ["X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR", "-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*"].join("");
const pixels = (w: number, h: number) => w > 0 && h > 0 && w <= MAX_SIDE && h <= MAX_SIDE && w * h <= MAX_PIXELS;

let table: Uint32Array | null = null;
const crc = (b: Uint8Array): number => {
  if (!table) { table = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; table[n] = c >>> 0; } }
  let c = 0xffffffff;
  for (const x of b) c = (table[(c ^ x) & 255] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function png(b: Uint8Array): InspectResult {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (b.length < 45 || sig.some((x, i) => b[i] !== x)) return bad("TYPE");
  let at = 8, data = false;
  for (let n = 0; at + 12 <= b.length; n++) {
    const len = v.getUint32(at), type = text(b.subarray(at + 4, at + 8));
    if (len > b.length - at - 12 || !/^[A-Za-z]{4}$/.test(type) || crc(b.subarray(at + 4, at + 8 + len)) !== v.getUint32(at + 8 + len)) return bad("BROKEN");
    if ((n === 0) !== (type === "IHDR") || (type === "IHDR" && len !== 13)) return bad("BROKEN");
    if (type === "IHDR" && !pixels(v.getUint32(at + 8), v.getUint32(at + 12))) return bad("TOO_MANY_PIXELS");
    if (type === "IDAT") data = true;
    at += 12 + len;
    if (type === "IEND") return !data ? bad("BROKEN") : at === b.length ? { ok: true } : bad("TRAILING");
  }
  return bad("BROKEN");
}
function jpeg(b: Uint8Array): InspectResult {
  if (b.length < 20 || b[0] !== 0xff || b[1] !== 0xd8) return bad("TYPE");
  let at = 2, size = false, scan = false;
  while (at + 1 < b.length) {
    if (b[at] !== 0xff) return bad("BROKEN");
    const m = b[at + 1] as number;
    if (m === 0xff) { at += 1; continue; } // fill byte
    if (m === 0xd9) return !size || !scan ? bad("BROKEN") : at + 2 === b.length ? { ok: true } : bad("TRAILING");
    if (at + 4 > b.length || m === 0 || m === 0xd8 || (m >= 0xd0 && m <= 0xd7)) return bad("BROKEN");
    const len = ((b[at + 2] as number) << 8) | (b[at + 3] as number);
    if (len < 2 || at + 2 + len > b.length) return bad("BROKEN");
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      if (len < 8) return bad("BROKEN");
      if (!pixels(((b[at + 7] as number) << 8) | (b[at + 8] as number), ((b[at + 5] as number) << 8) | (b[at + 6] as number))) return bad("TOO_MANY_PIXELS");
      size = true;
    }
    at += 2 + len;
    if (m === 0xda) { scan = true; while (at + 1 < b.length && !(b[at] === 0xff && b[at + 1] !== 0 && !((b[at + 1] as number) >= 0xd0 && (b[at + 1] as number) <= 0xd7))) at += 1; }
  }
  return bad("BROKEN");
}
function webp(b: Uint8Array): InspectResult {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length < 30 || text(b.subarray(0, 4)) !== "RIFF" || text(b.subarray(8, 12)) !== "WEBP") return bad("TYPE");
  const end = v.getUint32(4, true) + 8;
  if (end > b.length) return bad("BROKEN");
  if (end < b.length) return bad("TRAILING");
  let at = 12, image = false;
  while (at + 8 <= end) {
    const type = text(b.subarray(at, at + 4)), len = v.getUint32(at + 4, true), d = at + 8;
    if (len > end - d || !/^(VP8 |VP8L|VP8X|ALPH|ANIM|ANMF|ICCP|EXIF|XMP )$/.test(type)) return bad("BROKEN");
    const u24 = (i: number) => (b[i] as number) | ((b[i + 1] as number) << 8) | ((b[i + 2] as number) << 16);
    let w = 1, h = 1;
    if (type === "VP8X") { if (len < 10) return bad("BROKEN"); w = u24(d + 4) + 1; h = u24(d + 7) + 1; }
    if (type === "VP8 ") { if (len < 10 || b[d + 3] !== 0x9d || b[d + 4] !== 1 || b[d + 5] !== 0x2a) return bad("BROKEN"); w = v.getUint16(d + 6, true) & 0x3fff; h = v.getUint16(d + 8, true) & 0x3fff; }
    if (type === "VP8L") { if (len < 5 || b[d] !== 0x2f) return bad("BROKEN"); const x = v.getUint32(d + 1, true); w = (x & 0x3fff) + 1; h = ((x >>> 14) & 0x3fff) + 1; }
    if (!pixels(w, h)) return bad("TOO_MANY_PIXELS");
    if (type === "VP8 " || type === "VP8L" || type === "ANMF") image = true;
    at = d + len + (len & 1);
  }
  return image && at === end ? { ok: true } : bad("BROKEN");
}

/** Every harmful action needs one of these names. A plain web link (/URI) and a start page (/OpenAction without a script) stay allowed. */
const ACTIVE = /\/(JavaScript|Launch|EmbeddedFiles?|RichMedia|XFA|SubmitForm|ImportData|GoToE|Rendition)(?![A-Za-z0-9])/;
const names = (s: string) => s.replace(/#([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))); // /J#61vaScript is /JavaScript
async function inflate(b: Uint8Array, room: number): Promise<string | null> {
  try {
    const r = new Blob([b.slice()]).stream().pipeThrough(new DecompressionStream("deflate")).getReader();
    // First count, then make text: a small file that opens to a huge one must be refused before it costs time. Only ASCII names are searched here.
    const parts: Uint8Array[] = [];
    for (let n = 0; ;) { const { done, value } = await r.read(); if (done) break; n += value.length; if (n > room) { await r.cancel(); return null; } parts.push(value); }
    const latin = new TextDecoder("latin1");
    return parts.map((p) => latin.decode(p)).join("");
  } catch { return null; }
}
async function pdf(b: Uint8Array): Promise<InspectResult> {
  const s = text(b);
  if (!/^%PDF-[12]\.[0-9]/.test(s)) return bad("TYPE");
  const eof = s.lastIndexOf("%%EOF");
  if (eof < 0 || !s.includes("startxref") || !/\b\d+ \d+ obj\b/.test(s)) return bad("BROKEN");
  if (!/^[\s\0]*$/.test(s.slice(eof + 5))) return bad("TRAILING");
  if (/\/Encrypt(?![A-Za-z])/.test(names(s))) return bad("ENCRYPTED");
  if (ACTIVE.test(names(s))) return bad("ACTIVE");
  // Objects may also sit inside compressed object streams. Those are opened and read too.
  let room = MAX_INFLATED;
  const re = /stream\r?\n/g;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    if (s.slice(m.index - 3, m.index) === "end") continue;
    const from = m.index + m[0].length, head = names(s.slice(s.lastIndexOf(" obj", m.index), m.index));
    if (!/\/ObjStm(?![A-Za-z])/.test(head)) continue;
    const to = s.indexOf("endstream", from);
    if (to < 0) return bad("BROKEN");
    if (/\/DecodeParms/.test(head)) return bad("UNREADABLE");
    let inner: string | null;
    if (!/\/Filter/.test(head)) inner = s.slice(from, to);
    else if (/\/Filter\s*\[?\s*\/(FlateDecode|Fl)\s*\]?\s*(\/|>>)/.test(head)) {
      const len = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(head)?.[1];
      const stop = len && Number(len) <= to - from ? from + Number(len) : s[to - 1] === "\n" ? to - (s[to - 2] === "\r" ? 2 : 1) : to;
      inner = await inflate(b.subarray(from, stop), room);
    } else return bad("UNREADABLE");
    if (inner === null) return bad("UNREADABLE");
    room -= inner.length;
    if (ACTIVE.test(names(inner))) return bad("ACTIVE");
  }
  return { ok: true };
}
/** Looks at the complete file. `mime` is what the sender says the file is. */
export async function inspectFile(mime: string, b: Uint8Array): Promise<InspectResult> {
  const r = mime === "image/png" ? png(b) : mime === "image/jpeg" ? jpeg(b) : mime === "image/webp" ? webp(b) : mime === "application/pdf" ? await pdf(b) : bad("TYPE");
  return r.ok && text(b).includes(EICAR) ? bad("KNOWN_BAD") : r;
}
