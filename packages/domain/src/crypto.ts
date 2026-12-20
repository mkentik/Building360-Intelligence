/**
 * Pure TypeScript hashing helpers (no network, no native code). Used for integrity checksums,
 * webhook signature checks, TOTP (MFA architecture), password hashing in the local demo and RF payment references.
 * Bit operations only; no floating point.
 */
const enc = new TextEncoder();
export const utf8 = (s: string): Uint8Array => enc.encode(s);
export const toHex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
export function fromHex(h: string): Uint8Array {
  if (!/^(?:[0-9a-f]{2})*$/i.test(h)) throw new Error("invalid hex");
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
function pad(msg: Uint8Array): Uint8Array {
  const bitLen = msg.length * 8;
  const total = (((msg.length + 9 + 63) >> 6) << 6);
  const p = new Uint8Array(total);
  p.set(msg);
  p[msg.length] = 0x80;
  const dv = new DataView(p.buffer);
  dv.setUint32(total - 8, (msg.length / 0x20000000) >>> 0);
  dv.setUint32(total - 4, bitLen >>> 0);
  return p;
}
const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
const rotl = (x: number, n: number) => (x << n) | (x >>> (32 - n));

export function sha256(data: Uint8Array | string): Uint8Array {
  const m = pad(typeof data === "string" ? utf8(data) : data);
  const H = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const W = new Uint32Array(64);
  const dv = new DataView(m.buffer);
  for (let off = 0; off < m.length; off += 64) {
    for (let i = 0; i < 16; i++) W[i] = dv.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const w15 = W[i - 15] as number, w2 = W[i - 2] as number;
      const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3);
      const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10);
      W[i] = ((W[i - 16] as number) + s0 + (W[i - 7] as number) + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H as unknown as number[] as [number, number, number, number, number, number, number, number];
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + (K[i] as number) + (W[i] as number)) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] = ((H[0] as number) + a) >>> 0; H[1] = ((H[1] as number) + b) >>> 0; H[2] = ((H[2] as number) + c) >>> 0; H[3] = ((H[3] as number) + d) >>> 0;
    H[4] = ((H[4] as number) + e) >>> 0; H[5] = ((H[5] as number) + f) >>> 0; H[6] = ((H[6] as number) + g) >>> 0; H[7] = ((H[7] as number) + h) >>> 0;
  }
  const out = new Uint8Array(32);
  const ov = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) ov.setUint32(i * 4, H[i] as number);
  return out;
}

/** SHA-1 only for TOTP compatibility with authenticator apps (RFC 6238 default). Never for integrity. */
export function sha1(data: Uint8Array): Uint8Array {
  const m = pad(data);
  const H = new Uint32Array([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0]);
  const W = new Uint32Array(80);
  const dv = new DataView(m.buffer);
  for (let off = 0; off < m.length; off += 64) {
    for (let i = 0; i < 16; i++) W[i] = dv.getUint32(off + i * 4);
    for (let i = 16; i < 80; i++) W[i] = rotl((W[i - 3] as number) ^ (W[i - 8] as number) ^ (W[i - 14] as number) ^ (W[i - 16] as number), 1) >>> 0;
    let a = H[0] as number, b = H[1] as number, c = H[2] as number, d = H[3] as number, e = H[4] as number;
    for (let i = 0; i < 80; i++) {
      const [f, k] = i < 20 ? [(b & c) | (~b & d), 0x5a827999] : i < 40 ? [b ^ c ^ d, 0x6ed9eba1] : i < 60 ? [(b & c) | (b & d) | (c & d), 0x8f1bbcdc] : [b ^ c ^ d, 0xca62c1d6];
      const t = (rotl(a, 5) + f + e + k + (W[i] as number)) >>> 0;
      e = d; d = c; c = rotl(b, 30) >>> 0; b = a; a = t;
    }
    H[0] = ((H[0] as number) + a) >>> 0; H[1] = ((H[1] as number) + b) >>> 0; H[2] = ((H[2] as number) + c) >>> 0; H[3] = ((H[3] as number) + d) >>> 0; H[4] = ((H[4] as number) + e) >>> 0;
  }
  const out = new Uint8Array(20);
  const ov = new DataView(out.buffer);
  for (let i = 0; i < 5; i++) ov.setUint32(i * 4, H[i] as number);
  return out;
}

export function hmac(hash: (d: Uint8Array) => Uint8Array, key: Uint8Array | string, msg: Uint8Array | string): Uint8Array {
  let k = typeof key === "string" ? utf8(key) : key;
  const m = typeof msg === "string" ? utf8(msg) : msg;
  if (k.length > 64) k = hash(k);
  const kp = new Uint8Array(64);
  kp.set(k);
  const inner = new Uint8Array(64 + m.length);
  const outer = new Uint8Array(64 + (hash === sha1 ? 20 : 32));
  for (let i = 0; i < 64; i++) { inner[i] = (kp[i] as number) ^ 0x36; outer[i] = (kp[i] as number) ^ 0x5c; }
  inner.set(m, 64);
  outer.set(hash(inner), 64);
  return hash(outer);
}
export const hmacSha256Hex = (key: string, msg: string) => toHex(hmac(sha256, key, msg));
export const sha256Hex = (s: string) => toHex(sha256(s));

/** Constant-time comparison for signatures and tokens. */
export function safeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

/** PBKDF2-HMAC-SHA256 (local demo password hashing). */
export function pbkdf2(password: string, salt: string, iterations: number, dkLen = 32): Uint8Array {
  if (!Number.isSafeInteger(iterations) || iterations < 1) throw new Error("iterations must be a positive integer");
  const out = new Uint8Array(dkLen);
  const blocks = (dkLen + 31) >> 5;
  for (let bi = 1; bi <= blocks; bi++) {
    const s = utf8(salt);
    const first = new Uint8Array(s.length + 4);
    first.set(s);
    new DataView(first.buffer).setUint32(s.length, bi);
    let u = hmac(sha256, password, first);
    const t = u.slice();
    for (let i = 1; i < iterations; i++) { u = hmac(sha256, password, u); for (let j = 0; j < 32; j++) t[j] = (t[j] as number) ^ (u[j] as number); }
    out.set(t.subarray(0, Math.min(32, dkLen - (bi - 1) * 32)), (bi - 1) * 32);
  }
  return out;
}

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export function base32Encode(b: Uint8Array): string {
  let bits = 0, value = 0, out = "";
  for (const x of b) { value = (value << 8) | x; bits += 8; while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
export function base32Decode(s: string): Uint8Array {
  const clean = s.toUpperCase().replace(/=+$/, "").replace(/\s/g, "");
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error("invalid base32");
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return new Uint8Array(out);
}

/** RFC 6238 TOTP (HMAC-SHA1, 30 s step). `unixSeconds` is an integer. */
export function totp(secret: Uint8Array, unixSeconds: number, digits = 6, step = 30): string {
  const counter = (unixSeconds - (unixSeconds % step)) / step;
  const msg = new Uint8Array(8);
  const dv = new DataView(msg.buffer);
  dv.setUint32(0, (counter / 0x100000000) >>> 0);
  dv.setUint32(4, counter >>> 0);
  const h = hmac(sha1, secret, msg);
  const o = (h[19] as number) & 0xf;
  const code = (((h[o] as number) & 0x7f) << 24) | ((h[o + 1] as number) << 16) | ((h[o + 2] as number) << 8) | (h[o + 3] as number);
  return String(code % 10 ** digits).padStart(digits, "0");
}
/** Accepts the current step and one step either side (clock drift). */
export function verifyTotp(secret: Uint8Array, code: string, unixSeconds: number): boolean {
  return [-30, 0, 30].some((d) => safeEqual(totp(secret, unixSeconds + d), code));
}

/** ISO 7064 mod 97 over a digit string, in chunks (no big numbers). */
function mod97(digits: string): number {
  let r = 0;
  for (let i = 0; i < digits.length; i += 7) r = Number(String(r) + digits.slice(i, i + 7)) % 97;
  return r;
}
const lettersToDigits = (s: string) => s.toUpperCase().replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
/** ISO 11649 structured creditor reference ("RF" + 2 check digits + up to 21 chars). */
export function rfReference(base: string): string {
  const b = base.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!b.length || b.length > 21) throw new Error("reference body must be 1-21 letters or digits");
  const check = 98 - mod97(lettersToDigits(b + "RF00"));
  return `RF${String(check).padStart(2, "0")}${b}`;
}
export function isValidRf(ref: string): boolean {
  const r = ref.toUpperCase().replace(/\s/g, "");
  if (!/^RF\d{2}[A-Z0-9]{1,21}$/.test(r)) return false;
  return mod97(lettersToDigits(r.slice(4) + r.slice(0, 4))) === 1;
}
