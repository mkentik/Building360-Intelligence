/**
 * Building360 Connect push worker (Supabase Edge Function, free tier).
 *  POST with header x-b360-worker  -> send the due rows of b360.push_outbox. Called by the database (pg_net) only.
 *  POST ?ack=<uuid>                -> a device confirms an arrival. The random id gives access to nothing.
 *  POST ?scan=<uuid>               -> check one uploaded file now. The answer is its state. The random id gives access to nothing.
 *  The minute job also checks waiting files and deletes files whose period has ended.
 * The platform key of the project is read from the function's own environment. It is never in the repository or in an app.
 */
import { encrypt, newVapidKeys, payload, vapidHeader, type Job, type VapidKeys } from "./webpush.ts";
import { purge, scan, type Store } from "./files.ts";
import { fcmReady, sendFcm } from "./fcm.ts";

const BASE = Deno.env.get("SUPABASE_URL") ?? "";
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "content-type" };
const rpc = async (fn: string, args: Record<string, unknown>): Promise<unknown> => {
  const r = await fetch(`${BASE}/rest/v1/rpc/${fn}`, { method: "POST", headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json", "Content-Profile": "b360" }, body: JSON.stringify(args) });
  if (!r.ok) throw new Error(`${fn} ${r.status}`);
  const t = await r.text();
  return t ? JSON.parse(t) : null;
};
const store: Store = {
  async get(path) {
    const r = await fetch(`${BASE}/storage/v1/object/authenticated/b360-connect/${path}`, { headers: { apikey: KEY, Authorization: `Bearer ${KEY}` }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) { await r.body?.cancel(); return null; }
    return new Uint8Array(await r.arrayBuffer());
  },
  async remove(paths) {
    const r = await fetch(`${BASE}/storage/v1/object/b360-connect`, { method: "DELETE", headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" }, body: JSON.stringify({ prefixes: paths }), signal: AbortSignal.timeout(20000) });
    await r.body?.cancel();
    if (!r.ok) throw new Error(`storage delete ${r.status}`);
  },
};
let vapid: (VapidKeys & { contact: string }) | null = null;
const keys = async (secret: string) => {
  if (vapid) return vapid;
  let v = await rpc("connect_vapid", { p_secret: secret }) as { public: string | null; private: JsonWebKey | null; contact: string };
  if (!v.public) { const k = await newVapidKeys(); v = await rpc("connect_vapid", { p_secret: secret, p_public: k.publicKey, p_private: k.privateJwk }) as typeof v; }
  vapid = { publicKey: v.public as string, privateJwk: v.private as JsonWebKey, contact: v.contact };
  return vapid;
};
async function send(j: Job, secret: string): Promise<number> {
  const p = payload(j, BASE);
  try {
    if (j.platform === "fcm") return await sendFcm(j.endpoint, p);
    const k = await keys(secret);
    const r = await fetch(j.endpoint, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(10000), body: await encrypt(j.p256dh, j.auth, JSON.stringify(p)),
      headers: { Authorization: await vapidHeader(j.endpoint, k, k.contact, Math.trunc(Date.now() / 1000)), "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: "86400", Urgency: p.urgent ? "high" : "normal" },
    });
    await r.body?.cancel();
    return r.status;
  } catch { return 0; }
}
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return new Response(null, { status: 405 });
  try {
    const ack = new URL(req.url).searchParams.get("ack");
    if (ack !== null) {
      if (!/^[0-9a-f-]{36}$/.test(ack)) return new Response(null, { status: 400, headers: CORS });
      await rpc("connect_ack", { p_ack: ack });
      return new Response(null, { status: 204, headers: CORS });
    }
    const file = new URL(req.url).searchParams.get("scan");
    if (file !== null) {
      if (!/^[0-9a-f-]{36}$/.test(file)) return new Response(null, { status: 400, headers: CORS });
      await scan(rpc, store, file);
      return Response.json({ state: await rpc("connect_scan_state", { p_id: file }) }, { headers: CORS });
    }
    const secret = req.headers.get("x-b360-worker");
    if (!secret) return new Response(null, { status: 401 });
    await keys(secret); // a wrong secret stops here, and the first run makes the key pair
    let sent = 0;
    for (let round = 0; round < 5; round++) {
      const jobs = await rpc("connect_claim", { p_secret: secret, p_fcm: fcmReady() }) as Job[];
      if (jobs.length === 0) break;
      await Promise.all(jobs.map(async (j) => { await rpc("connect_result", { p_secret: secret, p_id: j.id, p_code: await send(j, secret) }); }));
      sent += jobs.length;
    }
    // Push first. A problem with a file must not stop notifications.
    let files = 0, deleted = 0;
    try { files = await scan(rpc, store, null); deleted = await purge(rpc, store); } catch (e) { console.error("connect-files", (e as Error).message); }
    return Response.json({ sent, files, deleted });
  } catch (e) {
    console.error("connect-push", (e as Error).message);
    return new Response(null, { status: 500, headers: CORS });
  }
});
