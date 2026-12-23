/**
 * Building360 account creation for invited persons (Supabase Edge Function, free tier).
 *  POST { code, email, password }
 * Public sign-up is off. This function makes an account only for a valid invitation code and the email it was made for.
 * The account has no access yet: the person signs in, sets up the second step, and the app then redeems the code (b360.invitation_accept).
 * The platform key is read from the function's own environment. Nothing is logged except the kind of an error.
 */
const BASE = Deno.env.get("SUPABASE_URL") ?? "";
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "content-type, apikey, authorization" };
const H = { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" };
const say = (status: number, code: string) => Response.json({ code }, { status, headers: { ...CORS, "Cache-Control": "no-store" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return say(405, "BAD_INPUT");
  try {
    const text = await req.text();
    if (text.length > 2000) return say(400, "BAD_INPUT");
    let o: { code?: unknown; email?: unknown; password?: unknown };
    try { o = JSON.parse(text) as typeof o; } catch { return say(400, "BAD_INPUT"); }
    const { code, email, password } = o ?? {};
    if (typeof code !== "string" || typeof email !== "string" || typeof password !== "string") return say(400, "BAD_INPUT");
    const f = await fetch(`${BASE}/rest/v1/rpc/invitation_find`, { method: "POST", headers: { ...H, "Content-Profile": "b360" }, body: JSON.stringify({ p_code: code, p_email: email }), signal: AbortSignal.timeout(10000) });
    if (!f.ok) throw new Error(`find ${f.status}`);
    if ((await f.json()) === null) return say(400, "INVITE_INVALID"); // checked first: without a valid code nobody learns whether an account exists
    if (password.length < 12 || password.length > 72) return say(400, "WEAK_PASSWORD");
    const r = await fetch(`${BASE}/auth/v1/admin/users`, { method: "POST", headers: H, body: JSON.stringify({ email: email.trim().toLowerCase(), password, email_confirm: true }), signal: AbortSignal.timeout(10000) });
    if (r.ok) { await r.body?.cancel(); return say(201, "CREATED"); }
    const e = await r.json().catch(() => null) as { error_code?: string; msg?: string } | null;
    if (e?.error_code === "email_exists" || r.status === 422 && /already/i.test(e?.msg ?? "")) return say(409, "ACCOUNT_EXISTS");
    if (e?.error_code === "weak_password") return say(400, "WEAK_PASSWORD");
    throw new Error(`create ${r.status}`);
  } catch (e) {
    console.error("onboard", (e as Error).message);
    return say(500, "UNAVAILABLE");
  }
});
export {};
