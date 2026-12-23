/**
 * Web Push with WebCrypto only: message encryption (RFC 8291, aes128gcm of RFC 8188) and sender identity (VAPID, RFC 8292).
 * No dependency and no paid service. The push service (Google, Mozilla, Apple, Microsoft) sees only encrypted bytes.
 */
type Bytes = Uint8Array<ArrayBuffer>;
const enc = new TextEncoder();
const utf8 = (s: string): Bytes => new Uint8Array(enc.encode(s));
export const b64u = (b: Uint8Array): string => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const unb64u = (s: string): Bytes => {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};
const cat = (...p: Uint8Array[]): Bytes => {
  const out = new Uint8Array(p.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of p) { out.set(x, o); o += x.length; }
  return out;
};
const hkdf = async (salt: Bytes, ikm: Bytes, info: Bytes, len: number): Promise<Bytes> =>
  new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]), len * 8));

export interface VapidKeys { publicKey: string; privateJwk: JsonWebKey }
export async function newVapidKeys(): Promise<VapidKeys> {
  const k = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]) as CryptoKeyPair;
  return { publicKey: b64u(new Uint8Array(await crypto.subtle.exportKey("raw", k.publicKey))), privateJwk: await crypto.subtle.exportKey("jwk", k.privateKey) };
}
export async function vapidHeader(endpoint: string, keys: VapidKeys, contact: string, nowS: number): Promise<string> {
  const key = await crypto.subtle.importKey("jwk", keys.privateJwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const body = `${b64u(utf8(JSON.stringify({ typ: "JWT", alg: "ES256" })))}.${b64u(utf8(JSON.stringify({ aud: new URL(endpoint).origin, exp: nowS + 12 * 3600, sub: contact })))}`;
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, utf8(body)));
  return `vapid t=${body}.${b64u(sig)}, k=${keys.publicKey}`;
}
export async function encrypt(p256dh: string, auth: string, text: string): Promise<Bytes> {
  const ua = unb64u(p256dh);
  const uaKey = await crypto.subtle.importKey("raw", ua, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const own = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]) as CryptoKeyPair;
  const as = new Uint8Array(await crypto.subtle.exportKey("raw", own.publicKey));
  const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, own.privateKey, 256));
  const ikm = await hkdf(unb64u(auth), secret, cat(utf8("WebPush: info\0"), ua, as), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, utf8("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, utf8("Content-Encoding: nonce\0"), 12);
  // Padding to a fixed size, so the length of the text cannot be guessed from the length of the push.
  const plain = utf8(text);
  if (plain.length > 2000) throw new Error("PAYLOAD_TOO_LARGE");
  const padded = new Uint8Array(2048);
  padded.set(plain); padded[plain.length] = 2;
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]), padded));
  return cat(salt, new Uint8Array([0, 0, 16, 0, as.length]), as, sealed);
}

export interface Job { id: string; ack: string; platform: "webpush" | "fcm"; endpoint: string; p256dh: string; auth: string; kind: string; notification: number; ref: Record<string, unknown>; orgId: string; buildingId: string; lang: "el" | "en"; preview: string | null }
// A lock screen can be read by others, so the reminder title does not mention money.
const TEXT: Record<"el" | "en", Record<string, string>> = {
  en: { message: "New message", expense: "New expense statement", payment: "Payment update", approval: "Approval needed", meeting: "Meeting notice", vote: "Voting is open", maintenance: "Maintenance update", announcement: "New announcement", booking: "Booking update", reminder: "New notice for you", emergency: "Emergency notice" },
  el: { message: "Νέο μήνυμα", expense: "Νέα κατάσταση δαπανών", payment: "Ενημέρωση για πληρωμή", approval: "Εκκρεμεί έγκριση", meeting: "Ειδοποίηση συνέλευσης", vote: "Ανοιχτή ψηφοφορία", maintenance: "Ενημέρωση συντήρησης", announcement: "Νέα ανακοίνωση", booking: "Ενημέρωση κράτησης", reminder: "Νέα ειδοποίηση για εσένα", emergency: "Έκτακτη ειδοποίηση" },
};
const OPEN = { en: "Open the app to read it.", el: "Ανοίξτε την εφαρμογή για ανάγνωση." };
/** What the phone shows. No sender, building, amount or text, unless the receiver turned previews on. The link has ids only. */
export function payload(j: Job, base: string): { title: string; body: string; tag: string; url: string; ack: string; urgent: boolean } {
  const q = new URLSearchParams({ kind: j.kind, org: j.orgId, building: j.buildingId, n: String(j.notification) });
  for (const k of ["channel", "thread", "message"]) if (j.ref[k] !== undefined) q.set(k, String(j.ref[k]));
  return { title: TEXT[j.lang][j.kind] ?? "Building360", body: j.preview ?? OPEN[j.lang], tag: `n${j.notification}`, url: `./#go?${q.toString()}`, ack: `${base}/functions/v1/connect-push?ack=${j.ack}`, urgent: j.kind === "emergency" };
}
