import { BackendError, type AdminBackend, type AccessInfo, type AuthResult, type Backend, type Factor, type LoadedBook, type MembershipRow, type Message, type ServerCheck, type StatementRow } from "./backend";
import type { ProdConfig } from "./prodConfig";

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
const aalOf = (jwt: string): "aal1" | "aal2" => {
  try {
    const b64 = (jwt.split(".")[1] ?? "").replace(/-/g, "+").replace(/_/g, "/");
    const claims = JSON.parse(atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4))) as { aal?: unknown };
    return claims.aal === "aal2" ? "aal2" : "aal1";
  } catch { return "aal1"; }
};

/**
 * Thin client for Supabase Auth (GoTrue) and the b360 database functions, written with fetch only: no third-party client library
 * is bundled. Tokens are passed in by the caller and never stored here. A network error, a timeout or a 5xx answer becomes
 * UNAVAILABLE; the caller then shows nothing (fail closed).
 */
export function createSupabaseBackend(cfg: ProdConfig, fetchFn: Fetch = (i, o) => fetch(i, o), timeoutMs = 15000): Backend {
  const call = async (path: string, init: { method?: string; token?: string; body?: unknown; schema?: boolean } = {}): Promise<unknown> => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    let res: Response;
    try {
      const headers: Record<string, string> = { apikey: cfg.anonKey, "Content-Type": "application/json", Accept: "application/json" };
      headers["Authorization"] = `Bearer ${init.token ?? cfg.anonKey}`;
      if (init.schema) { headers["Content-Profile"] = "b360"; headers["Accept-Profile"] = "b360"; }
      res = await fetchFn(`${cfg.url}${path}`, { method: init.method ?? "POST", headers, signal: ctl.signal, cache: "no-store", credentials: "omit", ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }) });
    } catch { throw new BackendError("UNAVAILABLE", "the server cannot be reached"); } finally { clearTimeout(timer); }
    let json: unknown = null;
    const text = await res.text().catch(() => "");
    if (text) { try { json = JSON.parse(text); } catch { json = null; } }
    if (res.ok) return json;
    throw mapError(res.status, json);
  };
  const raw = async (method: string, path: string, token: string, body?: Blob, mime?: string): Promise<Response> => {
    let res: Response;
    try {
      res = await fetchFn(`${cfg.url}${path}`, { method, cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(60000), headers: { apikey: cfg.anonKey, Authorization: `Bearer ${token}`, ...(mime ? { "Content-Type": mime } : {}) }, ...(body ? { body } : {}) });
    } catch { throw new BackendError("UNAVAILABLE", "the server cannot be reached"); }
    if (!res.ok) throw new BackendError(res.status >= 500 ? "UNAVAILABLE" : "FILE_REFUSED");
    return res;
  };
  /** Edge Functions. No sign-in token is sent: these two answer to a random id or to an invitation code only. */
  const edge = async (path: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> => {
    try {
      const res = await fetchFn(`${cfg.url}/functions/v1/${path}`, { method: "POST", cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(30000), ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
      return { status: res.status, json: ((await res.json().catch(() => null)) ?? {}) as Record<string, unknown> };
    } catch { throw new BackendError("UNAVAILABLE", "the server cannot be reached"); }
  };
  const rpc = (fn: string, token: string, body: unknown) => call(`/rest/v1/rpc/${fn}`, { token, body, schema: true });
  const session = (j: unknown): AuthResult => {
    const o = j as { access_token?: string; refresh_token?: string; expires_at?: number; expires_in?: number; user?: { id?: string; email?: string; factors?: { id: string; factor_type: string; status: string }[] } } | null;
    if (!o?.access_token || !o.refresh_token || !o.user?.id) throw new BackendError("UNAVAILABLE", "unexpected answer from the server");
    const factors: Factor[] = (o.user.factors ?? []).map((f) => ({ id: f.id, type: f.factor_type, status: f.status === "verified" ? "verified" : "unverified" }));
    const ms = Date.now(); const nowS = (ms - (ms % 1000)) / 1000;
    return { accessToken: o.access_token, refreshToken: o.refresh_token, userId: o.user.id, email: o.user.email ?? "", expiresAt: o.expires_at ?? nowS + (o.expires_in ?? 3600), aal: aalOf(o.access_token), factors };
  };
  const arr = (j: unknown): unknown[] => { if (!Array.isArray(j)) throw new BackendError("UNAVAILABLE", "unexpected answer from the server"); return j; };
  const admin: AdminBackend = {
    async platformListOrgs(token) { return arr(await rpc("platform_list_orgs", token, {})) as never; },
    async platformCreateOrg(token, name, email) { const j = await rpc("platform_create_org", token, { p_name: name, p_first_admin_email: email }); if (typeof j !== "string") throw new BackendError("UNAVAILABLE", "unexpected answer from the server"); return j; },
    async platformSetOrgStatus(token, org, status, reason) { await rpc("platform_set_org_status", token, { p_org: org, p_status: status, p_reason: reason }); },
    async platformLog(token) { return arr(await rpc("platform_log_list", token, {})) as never; },
    async listCompany(token, org) {
      const j = (await rpc("list_company", token, { p_org: org })) as { buildings?: unknown; complexes?: unknown } | null;
      if (!j || !Array.isArray(j.buildings) || !Array.isArray(j.complexes)) throw new BackendError("UNAVAILABLE", "unexpected answer from the server");
      return j as never;
    },
    async createBuilding(token, org, id, name, address, lat, lon) { await rpc("create_building", token, { p_org: org, p_id: id, p_name: name, p_address: address, p_lat: lat, p_lon: lon }); },
    async createComplex(token, org, id, name, members) { await rpc("create_complex", token, { p_org: org, p_id: id, p_name: name, p_members: members }); },
    async recordSharedExpense(token, org, complex, key, month, amount, description) {
      const j = (await rpc("record_shared_expense", token, { p_org: org, p_complex: complex, p_key: key, p_month: month, p_amount: amount, p_description: description })) as { id?: unknown; shares?: unknown } | null;
      if (!j || typeof j.id !== "string" || typeof j.shares !== "object") throw new BackendError("UNAVAILABLE", "unexpected answer from the server");
      return j as never;
    },
    async openShares(token, org, building) { return arr(await rpc("my_open_shares", token, { p_org: org, p_building: building })) as never; },
    async reconcileComplex(token, org, complex) { return arr(await rpc("reconcile_complex", token, { p_org: org, p_complex: complex })) as never; },
  };
  return {
    admin,
    async signInPassword(email, password) { return session(await call("/auth/v1/token?grant_type=password", { body: { email, password } })); },
    async refresh(refreshToken) { return session(await call("/auth/v1/token?grant_type=refresh_token", { body: { refresh_token: refreshToken } })); },
    async enrollTotp(token) {
      const j = (await call("/auth/v1/factors", { token, body: { factor_type: "totp", friendly_name: `b360-${Date.now()}` } })) as { id?: string; totp?: { secret?: string; uri?: string } } | null;
      if (!j?.id || !j.totp?.secret || !j.totp.uri) throw new BackendError("UNAVAILABLE", "unexpected answer from the server");
      return { factorId: j.id, secret: j.totp.secret, uri: j.totp.uri };
    },
    async dropFactor(token, factorId) { await call(`/auth/v1/factors/${encodeURIComponent(factorId)}`, { method: "DELETE", token }); },
    async verifyTotp(token, factorId, code) {
      // The server wants both requests from one network address. Phone networks can change it in between, so a new challenge is
      // asked for, at most four times. The server refuses such a request before it looks at the code: this gives no extra guesses.
      for (let n = 1; ; n++) {
        const ch = (await call(`/auth/v1/factors/${encodeURIComponent(factorId)}/challenge`, { token, body: {} })) as { id?: string } | null;
        if (!ch?.id) throw new BackendError("UNAVAILABLE", "unexpected answer from the server");
        try { return session(await call(`/auth/v1/factors/${encodeURIComponent(factorId)}/verify`, { token, body: { challenge_id: ch.id, code } })); }
        catch (e) { if (n === 4 || !(e instanceof BackendError) || e.code !== "NETWORK_CHANGED") throw e; }
      }
    },
    async signOut(token) { await call("/auth/v1/logout", { token }); },
    async myAccess(token) {
      const j = (await rpc("my_access", token, {})) as AccessInfo | null;
      if (!j || typeof j.userId !== "string" || !Array.isArray(j.memberships) || !Array.isArray(j.buildings)) throw new BackendError("UNAVAILABLE", "unexpected answer from the server");
      return j;
    },
    async updatePassword(token, password) { await call("/auth/v1/user", { method: "PUT", token, body: { password } }); },
    async loadBook(token, org, building) {
      const j = (await rpc("load_book", token, { p_org: org, p_building: building })) as LoadedBook | null;
      if (!j || typeof j.version !== "number" || !Array.isArray(j.memberships)) throw new BackendError("UNAVAILABLE", "unexpected answer from the server");
      return { version: j.version, sha256: j.sha256 ?? null, snapshot: j.snapshot ?? null, memberships: j.memberships as MembershipRow[] };
    },
    async bookHead(token, org, building) {
      const j = (await rpc("book_head", token, { p_org: org, p_building: building })) as { version?: number; sha256?: string | null } | null;
      if (!j || typeof j.version !== "number") throw new BackendError("UNAVAILABLE", "unexpected answer from the server");
      return { version: j.version, sha256: j.sha256 ?? null };
    },
    async reconcileBook(token, org, building) {
      const j = (await rpc("reconcile_book", token, { p_org: org, p_building: building })) as ServerCheck | null;
      if (!j || typeof j.version !== "number" || typeof j.ok !== "boolean" || !Array.isArray(j.differences)) throw new BackendError("UNAVAILABLE", "unexpected answer from the server");
      return { version: j.version, ok: j.ok, differences: j.differences };
    },
    async listMessages(token, org, building, after) {
      const j = await rpc("list_messages", token, { p_org: org, p_building: building, p_after: after });
      if (!Array.isArray(j)) throw new BackendError("UNAVAILABLE", "unexpected answer from the server");
      return j as Message[];
    },
    async postMessage(token, org, building, unit, body, emergency) { await rpc("post_message", token, { p_org: org, p_building: building, p_unit: unit, p_body: body, ...(emergency ? { p_priority: "emergency" } : {}) }); },
    connect: {
      rpc: (token, fn, args) => rpc(`connect_${fn}`, token, args),
      async upload(token, path, file, mime) { await raw("POST", `/storage/v1/object/b360-connect/${path}`, token, file, mime); },
      async download(token, path) { return (await raw("GET", `/storage/v1/object/authenticated/b360-connect/${path}`, token)).blob(); },
      async scan(id) { const r = await edge(`connect-push?scan=${encodeURIComponent(id)}`); return typeof r.json["state"] === "string" ? r.json["state"] : null; },
      socketUrl: `${cfg.url.replace(/^http/, "ws")}/realtime/v1/websocket?apikey=${encodeURIComponent(cfg.anonKey)}&vsn=1.0.0`,
    },
    residents: {
      rpc: (token, fn, args) => rpc(fn, token, args),
      async onboard(code, email, password) {
        const r = await edge("onboard", { code, email, password });
        const c = r.json["code"];
        if (c === "CREATED" || c === "ACCOUNT_EXISTS") return c;
        throw new BackendError(c === "INVITE_INVALID" || c === "WEAK_PASSWORD" || c === "BAD_INPUT" ? c : "UNAVAILABLE");
      },
    },
    async myStatements(token, org, building) {
      const j = await rpc("my_statements", token, { p_org: org, p_building: building });
      if (!Array.isArray(j)) throw new BackendError("UNAVAILABLE", "unexpected answer from the server");
      return j as StatementRow[];
    },
    async publishStatement(token, org, building, unit, period, payload) { await rpc("publish_statement", token, { p_org: org, p_building: building, p_unit: unit, p_period: period, p_payload: payload }); },
    async commitBook(token, org, building, expected, snapshot) {
      const j = (await rpc("commit_book", token, { p_org: org, p_building: building, p_expected: expected, p_snapshot: snapshot })) as { version?: number; sha256?: string; denied?: boolean; code?: string } | null;
      if (j?.denied) throw new BackendError(j.code ?? "FORBIDDEN", "the server refused the change");
      if (!j || typeof j.version !== "number" || typeof j.sha256 !== "string") throw new BackendError("UNAVAILABLE", "unexpected answer from the server");
      return { version: j.version, sha256: j.sha256 };
    },
  };
}

function mapError(status: number, json: unknown): BackendError {
  const o = (json ?? {}) as { code?: unknown; error_code?: unknown; msg?: unknown; message?: unknown; error_description?: unknown };
  const msg = String(o.message ?? o.msg ?? o.error_description ?? "");
  const code = String(o.error_code ?? o.code ?? "");
  // Our own functions raise "CODE: text". PostgREST answers SQLSTATE 40001 (our version conflict) with HTTP 503, so this check
  // must come before the "5xx means unavailable" rule. Found by the live staging test.
  const own0 = /^([A-Z][A-Z_]+):/.exec(msg);
  if (own0 && code !== "") return new BackendError(own0[1] as string, msg);
  if (code === "40001") return new BackendError("VERSION_CONFLICT", msg);
  if (status >= 500 || status === 0) return new BackendError("UNAVAILABLE", "the server failed");
  if (status === 429 || code === "over_request_rate_limit") return new BackendError("LOCKED", "too many attempts");
  if (code === "invalid_credentials" || (status === 400 && /invalid login/i.test(msg))) return new BackendError("BAD_CREDENTIALS", "wrong credentials");
  if (code === "mfa_ip_address_mismatch") return new BackendError("NETWORK_CHANGED", "the network address changed");
  if (code === "mfa_verification_failed" || /invalid totp/i.test(msg)) return new BackendError("BAD_CODE", "wrong code");
  if (status === 401 || code === "bad_jwt" || code === "session_not_found" || code === "refresh_token_not_found") return new BackendError("SESSION_INVALID", "session ended");
  // Our own functions raise "CODE: text". SQLSTATE 40001 is the version conflict.
  const own = /^([A-Z][A-Z_]+):/.exec(msg);
  if (own) return new BackendError(own[1] as string, msg);
  if (code === "40001") return new BackendError("VERSION_CONFLICT", msg);
  if (code === "42501") return new BackendError("FORBIDDEN", msg);
  return new BackendError(status === 403 ? "FORBIDDEN" : "REQUEST_FAILED", msg || `status ${status}`);
}
