/**
 * Native Android delivery through Firebase Cloud Messaging (free). INTEGRATION-READY, NOT ACTIVE: it needs the owner's Firebase
 * project. The service account goes into the Edge Function secret FCM_SERVICE_ACCOUNT, never into the repository.
 * Without the secret, fcmReady() is false and the database gives no FCM rows to this worker.
 */
import { b64u, unb64u } from "./webpush.ts";
const raw = (globalThis as { Deno?: { env: { get(k: string): string | undefined } } }).Deno?.env.get("FCM_SERVICE_ACCOUNT");
interface Account { client_email: string; private_key: string; project_id: string }
export const fcmReady = (): boolean => !!raw;
let token: { value: string; until: number } | null = null;
async function access(a: Account): Promise<string> {
  const now = Math.trunc(Date.now() / 1000);
  if (token && token.until > now + 60) return token.value;
  const e = (o: unknown) => b64u(new TextEncoder().encode(JSON.stringify(o)));
  const body = `${e({ alg: "RS256", typ: "JWT" })}.${e({ iss: a.client_email, scope: "https://www.googleapis.com/auth/firebase.messaging", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 })}`;
  const key = await crypto.subtle.importKey("pkcs8", unb64u(a.private_key.replace(/-----[^-]+-----|\s/g, "").replace(/=+$/, "")), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(body)));
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${body}.${b64u(sig)}` }) });
  if (!r.ok) throw new Error(`fcm token ${r.status}`);
  const t = await r.json() as { access_token: string; expires_in: number };
  token = { value: t.access_token, until: now + t.expires_in };
  return token.value;
}
export async function sendFcm(device: string, p: { title: string; body: string; tag: string; url: string; ack: string; urgent: boolean }): Promise<number> {
  const a = JSON.parse(raw as string) as Account;
  const r = await fetch(`https://fcm.googleapis.com/v1/projects/${a.project_id}/messages:send`, {
    method: "POST", signal: AbortSignal.timeout(10000), headers: { Authorization: `Bearer ${await access(a)}`, "Content-Type": "application/json" },
    // Data only: the app builds the notification itself, also when it is closed. The app decides what the lock screen shows.
    // High priority, because Android delays normal data messages while the phone sleeps.
    body: JSON.stringify({ message: { token: device, data: { title: p.title, body: p.body, tag: p.tag, url: p.url, ack: p.ack, urgent: p.urgent ? "1" : "0" }, android: { priority: "HIGH", ttl: "86400s" } } }),
  });
  await r.body?.cancel();
  return r.status;
}
