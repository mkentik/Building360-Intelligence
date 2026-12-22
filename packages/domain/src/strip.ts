/**
 * Removes hidden data from a photo before it leaves the device: place (GPS), camera, time, comments, previews. The picture itself is not
 * changed. Phones also append a second picture or a short video after the photo; that part is cut off. A JPEG keeps only its rotation.
 * A file that does not have the expected form comes back unchanged; `inspectFile` then refuses it.
 */
const join = (parts: Uint8Array[]): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};
const ascii = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));

/** The rotation (1 to 8) in an Exif segment. 1 when there is none. */
function rotation(exif: Uint8Array): number {
  if (exif.length < 20 || ascii(exif, 0, 6) !== "Exif\0\0") return 1;
  const v = new DataView(exif.buffer, exif.byteOffset + 6, exif.byteLength - 6), le = ascii(exif, 6, 2) === "II";
  const dir = v.getUint32(4, le);
  if (dir + 2 > v.byteLength) return 1;
  const n = v.getUint16(dir, le);
  for (let i = 0; i < n; i++) {
    const e = dir + 2 + i * 12;
    if (e + 12 > v.byteLength) return 1;
    if (v.getUint16(e, le) === 0x0112) { const o = v.getUint16(e + 8, le); return o >= 1 && o <= 8 ? o : 1; }
  }
  return 1;
}
const onlyRotation = (o: number) => new Uint8Array([0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, o, 0, 0, 0, 0, 0, 0]);

function jpeg(b: Uint8Array): Uint8Array {
  if (b[0] !== 0xff || b[1] !== 0xd8) return b;
  const keep: Uint8Array[] = [b.subarray(0, 2)];
  let at = 2, turn = 1;
  while (at + 1 < b.length) {
    if (b[at] !== 0xff) return b;
    const m = b[at + 1] as number;
    if (m === 0xff) { at += 1; continue; }
    if (m === 0xd9) { keep.push(b.subarray(at, at + 2)); if (turn !== 1) keep.splice(1, 0, onlyRotation(turn)); return join(keep); }
    if (at + 4 > b.length) return b;
    const len = ((b[at + 2] as number) << 8) | (b[at + 3] as number);
    let end = at + 2 + len;
    if (len < 2 || end > b.length) return b;
    if (m === 0xda) while (end + 1 < b.length && !(b[end] === 0xff && b[end + 1] !== 0 && !((b[end + 1] as number) >= 0xd0 && (b[end + 1] as number) <= 0xd7))) end += 1;
    if (m === 0xe1) turn = turn === 1 ? rotation(b.subarray(at + 4, end)) : turn;
    // APP0 (JFIF), a colour profile in APP2 and Adobe's APP14 change how colours look. Every other APP segment and comments are dropped.
    const app = (m >= 0xe1 && m <= 0xef && m !== 0xee && !(m === 0xe2 && ascii(b, at + 4, 11) === "ICC_PROFILE")) || m === 0xfe;
    if (!app) keep.push(b.subarray(at, end));
    at = end;
  }
  return b;
}
function png(b: Uint8Array): Uint8Array {
  if (b.length < 45 || ascii(b, 1, 3) !== "PNG") return b;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), keep: Uint8Array[] = [b.subarray(0, 8)];
  for (let at = 8; at + 12 <= b.length;) {
    const end = at + 12 + v.getUint32(at), type = ascii(b, at + 4, 4);
    if (end > b.length) return b;
    if (!["tEXt", "zTXt", "iTXt", "eXIf", "tIME"].includes(type)) keep.push(b.subarray(at, end));
    if (type === "IEND") return end === b.length ? join(keep) : b;
    at = end;
  }
  return b;
}
function webp(b: Uint8Array): Uint8Array {
  if (b.length < 30 || ascii(b, 0, 4) !== "RIFF" || ascii(b, 8, 4) !== "WEBP") return b;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), keep: Uint8Array[] = [b.slice(0, 12)];
  for (let at = 12; at < b.length;) {
    if (at + 8 > b.length) return b;
    const len = v.getUint32(at + 4, true), end = at + 8 + len + (len & 1), type = ascii(b, at, 4);
    if (end > b.length) return b;
    if (type === "VP8X") { const x = b.slice(at, end); x[8] = (x[8] as number) & ~0x0c; keep.push(x); } // the flags "has Exif" and "has XMP"
    else if (type !== "EXIF" && type !== "XMP ") keep.push(b.subarray(at, end));
    at = end;
  }
  const out = join(keep);
  new DataView(out.buffer).setUint32(4, out.length - 8, true);
  return out;
}
export function stripPrivate(mime: string, b: Uint8Array): Uint8Array {
  return mime === "image/jpeg" ? jpeg(b) : mime === "image/png" ? png(b) : mime === "image/webp" ? webp(b) : b;
}
