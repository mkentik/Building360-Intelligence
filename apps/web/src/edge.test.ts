import { createHash, createVerify, generateKeyPairSync } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { purge, scan, type Store, type Waiting } from "../../../supabase/functions/connect-push/files";
import { PDF } from "./testkit-files";

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
function world(files: Record<string, Uint8Array | null>) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const jobs: Waiting[] = Object.entries(files).map(([path, b]) => ({ id: `id-${path}`, path, mime: "application/pdf", bytes: b?.length ?? 1, sha256: b ? sha(b) : "" }));
  const gone: string[] = [];
  const store: Store = { get: (p) => Promise.resolve(files[p] ?? null), remove: (p) => { gone.push(...p); return Promise.resolve(); } };
  return { calls, jobs, gone, store, rpc: (fn: string, args: Record<string, unknown>) => { calls.push({ fn, args }); return Promise.resolve(fn === "connect_scan_next" ? jobs : fn === "connect_purge_next" ? ["x/1", "x/2"] : fn === "connect_purge_done" ? 2 : null); } };
}
describe("file worker on the server", () => {
  it("releases a clean file with the checksum it read itself, and refuses a harmful one", async () => {
    const bad = new Uint8Array(Buffer.from(Buffer.from(PDF).toString("latin1").replace("/Type /Catalog", "/OpenAction << /S /JavaScript /JS (x) >> /Type /Catalog"), "latin1"));
    const w = world({ good: PDF, bad });
    expect(await scan(w.rpc, w.store, null)).toBe(2);
    expect(w.calls.filter((c) => c.fn === "connect_scan_result").map((c) => c.args)).toEqual([{ p_id: "id-good", p_sha256: sha(PDF), p_reason: null }, { p_id: "id-bad", p_sha256: sha(bad), p_reason: "ACTIVE" }]);
  });
  it("gives no verdict when the file cannot be read, so it stays closed", async () => {
    const w = world({ lost: null });
    await scan(w.rpc, w.store, "id-lost");
    expect(w.calls).toEqual([{ fn: "connect_scan_next", args: { p_id: "id-lost" } }]);
  });
  it("refuses a file with another size than the sender declared", async () => {
    const w = world({ a: PDF }); (w.jobs[0] as Waiting).bytes += 1;
    await scan(w.rpc, w.store, null);
    expect(w.calls[1]?.args["p_reason"]).toBe("CHANGED");
  });
  it("deletes only what the database released, then reports it", async () => {
    const w = world({});
    expect(await purge(w.rpc, w.store)).toBe(2);
    expect(w.gone).toEqual(["x/1", "x/2"]);
    expect(w.calls.at(-1)).toEqual({ fn: "connect_purge_done", args: { p_paths: ["x/1", "x/2"] } });
  });
});

describe("account creation for invited persons", () => {
  let handler: (r: Request) => Promise<Response>;
  beforeAll(async () => {
    vi.stubGlobal("Deno", { env: { get: (k: string) => (k === "SUPABASE_URL" ? "https://x.example.invalid" : "platform-key") }, serve: (h: typeof handler) => { handler = h; } });
    await import("../../../supabase/functions/onboard/index");
  });
  afterAll(() => { vi.unstubAllGlobals(); });
  const ask = async (body: unknown, answers: [number, unknown][]) => {
    const f = vi.fn(() => { const [s, j] = answers.shift() as [number, unknown]; return Promise.resolve(new Response(JSON.stringify(j), { status: s })); });
    vi.stubGlobal("fetch", f);
    const r = await handler(new Request("https://x.example.invalid/", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }));
    const text = await r.text();
    expect(text).not.toContain("platform-key");
    return { status: r.status, code: (JSON.parse(text) as { code: string }).code, calls: f.mock.calls as unknown as [string, RequestInit][] };
  };
  const good = { code: "ABCDE-FGHJK", email: " New@Example.invalid ", password: "synthetic-password-1" };
  it("makes an account only after the invitation was found", async () => {
    const r = await ask(good, [[200, "inv-1"], [200, { id: "u" }]]);
    expect([r.status, r.code]).toEqual([201, "CREATED"]);
    expect(r.calls[0]?.[0]).toContain("/rpc/invitation_find");
    expect(JSON.parse(r.calls[1]?.[1].body as string)).toEqual({ email: "new@example.invalid", password: good.password, email_confirm: true });
  });
  it("without a valid invitation it makes nothing and does not say whether the account exists", async () => {
    const r = await ask({ ...good, password: "short" }, [[200, null]]);
    expect([r.status, r.code, r.calls.length]).toEqual([400, "INVITE_INVALID", 1]);
  });
  it("refuses weak passwords, wrong input and failures, and reports an existing account", async () => {
    expect((await ask({ ...good, password: "short" }, [[200, "i"]])).code).toBe("WEAK_PASSWORD");
    expect((await ask({ ...good, password: "x".repeat(73) }, [[200, "i"]])).code).toBe("WEAK_PASSWORD");
    expect((await ask("{", [])).code).toBe("BAD_INPUT");
    expect((await ask({ code: 1 }, [])).code).toBe("BAD_INPUT");
    expect((await ask(JSON.stringify({ ...good, x: "y".repeat(3000) }), [])).code).toBe("BAD_INPUT");
    expect((await ask(good, [[200, "i"], [422, { error_code: "email_exists" }]])).code).toBe("ACCOUNT_EXISTS");
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await ask(good, [[500, {}]])).toMatchObject({ status: 500, code: "UNAVAILABLE" });
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/password|example/i);
    log.mockRestore();
  });
});

describe("native Android sender", () => {
  it("signs in at Google with the owner's account and sends data only, so the app decides what the lock screen shows", async () => {
    const k = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
    vi.resetModules();
    vi.stubGlobal("Deno", { env: { get: (n: string) => (n === "FCM_SERVICE_ACCOUNT" ? JSON.stringify({ client_email: "push@synthetic.example.invalid", private_key: k.privateKey, project_id: "synthetic" }) : undefined) }, serve: () => undefined });
    const f = vi.fn((url: string, _o: RequestInit) => { void _o; return Promise.resolve(url.includes("oauth2") ? Response.json({ access_token: "short-lived", expires_in: 3600 }) : new Response("{}", { status: 200 })); });
    vi.stubGlobal("fetch", f);
    const m = await import("../../../supabase/functions/connect-push/fcm");
    expect(m.fcmReady()).toBe(true);
    const p = { title: "New message", body: "Open the app to read it.", tag: "n7", url: "./#go?kind=message", ack: "https://x.example.invalid/functions/v1/connect-push?ack=1", urgent: true };
    expect(await m.sendFcm("device-1", p)).toBe(200);
    expect(await m.sendFcm("device-1", p)).toBe(200);
    expect(f).toHaveBeenCalledTimes(3); // one sign-in for both messages
    const [head, body, sig] = ((f.mock.calls[0]?.[1].body as URLSearchParams).get("assertion") ?? "").split(".");
    expect(createVerify("RSA-SHA256").update(`${head}.${body}`).verify(k.publicKey, sig ?? "", "base64url")).toBe(true);
    const sent = JSON.parse(f.mock.calls[1]?.[1].body as string) as { message: Record<string, unknown> };
    expect(sent.message).toEqual({ token: "device-1", data: { ...p, urgent: "1" }, android: { priority: "HIGH", ttl: "86400s" } });
    expect(JSON.stringify(f.mock.calls[1])).not.toContain("PRIVATE KEY");
  });
  it("is off without the owner's account", async () => {
    vi.resetModules();
    vi.stubGlobal("Deno", { env: { get: () => undefined }, serve: () => undefined });
    expect((await import("../../../supabase/functions/connect-push/fcm")).fcmReady()).toBe(false);
  });
});
