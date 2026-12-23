/** Production settings come from build-time variables. They are public by design: the project URL and the public (anon) key. */
export interface ProdConfig { url: string; anonKey: string }
export type ProdConfigResult = { ok: true; config: ProdConfig } | { ok: false; reason: "not-configured" | "bad-url" | "secret-key" | "bad-key" };

const LOCAL = /^(127\.0\.0\.1|localhost|\[::1\])$/;
function jwtRole(key: string): string | null {
  const parts = key.split(".");
  if (parts.length !== 3) return null;
  try {
    const b64 = (parts[1] as string).replace(/-/g, "+").replace(/_/g, "/");
    const json = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
    const role = (JSON.parse(json) as { role?: unknown }).role;
    return typeof role === "string" ? role : null;
  } catch { return null; }
}
/**
 * Fail closed. A missing address, a plain-http address for a remote host, or a key that is not the public key
 * (a service-role key bundled into a browser app would give every visitor full database access) is refused.
 */
export function readProdConfig(env: { url?: string | undefined; anonKey?: string | undefined }): ProdConfigResult {
  const url = (env.url ?? "").trim();
  const anonKey = (env.anonKey ?? "").trim();
  if (!url || !anonKey) return { ok: false, reason: "not-configured" };
  let u: URL;
  try { u = new URL(url); } catch { return { ok: false, reason: "bad-url" }; }
  if (u.protocol !== "https:" && !(u.protocol === "http:" && LOCAL.test(u.hostname))) return { ok: false, reason: "bad-url" };
  if (u.username || u.password || u.search || u.hash) return { ok: false, reason: "bad-url" };
  const role = jwtRole(anonKey);
  if (role === "service_role" || anonKey.startsWith("sb_secret_")) return { ok: false, reason: "secret-key" };
  if (role !== null && role !== "anon" && !anonKey.startsWith("sb_publishable_")) return { ok: false, reason: "bad-key" };
  return { ok: true, config: { url: u.origin, anonKey } };
}
