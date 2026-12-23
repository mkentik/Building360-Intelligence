import { createDecipheriv, createECDH, createHmac, createPublicKey, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { b64u, encrypt, newVapidKeys, payload, unb64u, vapidHeader, type Job } from "../../../supabase/functions/connect-push/webpush";

const h = (k: Uint8Array, d: Uint8Array) => createHmac("sha256", k).update(d).digest();
const expand = (salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, n: number) => h(h(salt, ikm), Buffer.concat([info, Buffer.from([1])])).subarray(0, n);
/** The receiver side of RFC 8291, written separately with node:crypto. */
function decrypt(body: Uint8Array, ua: ReturnType<typeof createECDH>, auth: Uint8Array): string {
  const b = Buffer.from(body);
  const salt = b.subarray(0, 16), as = b.subarray(21, 21 + (b[20] as number)), data = b.subarray(21 + as.length);
  const ikm = expand(auth, ua.computeSecret(as), Buffer.concat([Buffer.from("WebPush: info\0"), ua.getPublicKey(), as]), 32);
  const d = createDecipheriv("aes-128-gcm", expand(salt, ikm, Buffer.from("Content-Encoding: aes128gcm\0"), 16), expand(salt, ikm, Buffer.from("Content-Encoding: nonce\0"), 12));
  d.setAuthTag(data.subarray(-16));
  const p = Buffer.concat([d.update(data.subarray(0, -16)), d.final()]);
  const end = p.lastIndexOf(2);
  return p.subarray(0, end).toString("utf8");
}
const job = (over: Partial<Job> = {}): Job => ({ id: "i", ack: "a", platform: "webpush", endpoint: "https://fcm.googleapis.com/fcm/send/x", p256dh: "", auth: "", kind: "message", notification: 7, ref: { channel: "c1", message: 9 }, orgId: "o", buildingId: "b", lang: "el", preview: null, ...over });

describe("push worker", () => {
  it("encrypts so that only the device can read it, always with the same size", async () => {
    const ua = createECDH("prime256v1"); ua.generateKeys();
    const auth = Buffer.from("0123456789abcdef");
    const a = await encrypt(b64u(ua.getPublicKey()), b64u(auth), "Γειά σου");
    const b = await encrypt(b64u(ua.getPublicKey()), b64u(auth), "x".repeat(900));
    expect(decrypt(a, ua, auth)).toBe("Γειά σου");
    expect(a.length).toBe(b.length);
    await expect(encrypt(b64u(ua.getPublicKey()), b64u(auth), "x".repeat(2001))).rejects.toThrow("PAYLOAD_TOO_LARGE");
  });
  it("signs the sender identity for the push service address", async () => {
    const k = await newVapidKeys();
    const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(await vapidHeader("https://fcm.googleapis.com/fcm/send/x", k, "mailto:push@example.invalid", 1000)) as RegExpExecArray;
    const claims = JSON.parse(Buffer.from(unb64u(m[2] as string)).toString()) as Record<string, unknown>;
    expect(claims).toEqual({ aud: "https://fcm.googleapis.com", exp: 1000 + 43200, sub: "mailto:push@example.invalid" });
    const pub = createPublicKey({ key: { kty: "EC", crv: "P-256", x: k.privateJwk.x as string, y: k.privateJwk.y as string }, format: "jwk" });
    expect(verify("sha256", Buffer.from(`${m[1]}.${m[2]}`), { key: pub, dsaEncoding: "ieee-p1363" }, unb64u(m[3] as string))).toBe(true);
    expect(m[4]).toBe(k.publicKey);
  });
  it("shows a private text by default and links to the right place", () => {
    const p = payload(job(), "https://x.invalid");
    expect(p.title).toBe("Νέο μήνυμα");
    expect(p.body).toBe("Ανοίξτε την εφαρμογή για ανάγνωση.");
    expect(p.url).toBe("./#go?kind=message&org=o&building=b&n=7&channel=c1&message=9");
    expect(p.ack).toBe("https://x.invalid/functions/v1/connect-push?ack=a");
    expect(payload(job({ preview: "hello", lang: "en" }), "").body).toBe("hello");
    expect(payload(job({ kind: "emergency" }), "").urgent).toBe(true);
  });
  it("has a Greek and an English title for every kind", () => {
    for (const kind of ["message", "expense", "payment", "approval", "meeting", "vote", "maintenance", "announcement", "booking", "reminder", "emergency"]) for (const lang of ["el", "en"] as const) expect(payload(job({ kind, lang }), "").title).not.toBe("Building360");
  });
});
