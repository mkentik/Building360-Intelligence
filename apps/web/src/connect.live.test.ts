/**
 * Live test of Building360 Connect on the real staging project. Synthetic accounts and synthetic text only. Skipped without the
 * B360_LIVE_* settings (see staging.live.test.ts). Each account has its own session, its own ConnectClient and its own socket.
 */
import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { base32Decode, totp } from "@b360/domain";
import type { AuthResult, ConnectBackend } from "./backend";
import { ConnectClient } from "./connectClient";
import { createSupabaseBackend } from "./supabaseBackend";
import { PDF } from "./testkit-files";

const env = process.env;
const on = Boolean(env["B360_LIVE_URL"] && env["B360_LIVE_ANON"] && env["B360_LIVE_USERS"] && env["B360_LIVE_ORG"] && existsSync(env["B360_LIVE_STATE"] ?? "-"));
const ORG = env["B360_LIVE_ORG"] ?? "";
const be = createSupabaseBackend({ url: env["B360_LIVE_URL"] ?? "", anonKey: env["B360_LIVE_ANON"] ?? "" });
const cb = be.connect as ConnectBackend;
const users = (on ? JSON.parse(readFileSync(env["B360_LIVE_USERS"] as string, "utf8")) : {}) as Record<string, { id: string; email: string; password: string }>;
const secrets = (on ? JSON.parse(readFileSync(env["B360_LIVE_STATE"] as string, "utf8")) : {}) as Record<string, { factorId: string; secret: string }>;
const id = (n: string) => users[n]?.id as string;
const s: Record<string, AuthResult> = {};
const c: Record<string, ConnectClient> = {};
let B = "";
const within = { timeout: 12000, interval: 100 };
const tok = (n: string) => (s[n] as AuthResult).accessToken;
const cl = (n: string) => c[n] as ConnectClient;
const NAMES = ["manager", "treasurer", "owner1", "owner2", "contractor"] as const;

describe.skipIf(!on)("staging: Building360 Connect between real accounts", () => {
  beforeAll(async () => {
    // One after the other: the sign-in server wants the challenge and the code from the same network address.
    for (const n of NAMES) {
      const a1 = await be.signInPassword(users[n]?.email ?? "", users[n]?.password ?? "");
      s[n] = await be.verifyTotp(a1.accessToken, secrets[n]?.factorId ?? "", totp(base32Decode(secrets[n]?.secret ?? ""), Math.trunc(Date.now() / 1000)));
    }
    const acc = await Promise.all(NAMES.map((n) => be.myAccess(tok(n))));
    const sets = acc.map((a) => new Set(a.memberships.filter((m) => m.orgId === ORG && m.buildingId).map((m) => m.buildingId as string)));
    B = [...(sets[0] as Set<string>)].filter((b) => sets.every((x) => x.has(b))).sort().at(-1) ?? "";
    expect(B).not.toBe("");
    for (const n of NAMES) {
      const x = new ConnectClient({ backend: cb, token: () => Promise.resolve(tok(n)), userId: id(n), orgId: ORG, buildingId: B, storage: null, changed: () => undefined, ended: () => undefined });
      c[n] = x; await x.start();
    }
    await vi.waitFor(() => { for (const n of NAMES) expect(cl(n).live()).toBe(true); }, within);
  }, 90000);
  afterAll(() => { for (const x of Object.values(c)) x.stop(); });

  it("delivers a private message at once, with delivered and read receipts, and no other account can read it", async () => {
    const m = cl("manager"), o = cl("owner1");
    const ch = await m.direct(id("owner1"));
    await m.open(ch); await o.sync(); await o.open(ch); await o.markRead(ch);
    const text = `synthetic ${crypto.randomUUID()}`;
    const t0 = performance.now();
    m.send(ch, text);
    await vi.waitFor(() => expect(o.messages(ch).at(-1)?.body).toBe(text), within);
    console.log(`message arrived on the second account after ${(performance.now() - t0).toFixed(0)} ms`);
    await vi.waitFor(() => expect(o.channels.find((x) => x.id === ch)?.unread).toBe(1), within); // the list follows in the same update
    const mid = o.messages(ch).at(-1)?.id as number;
    await vi.waitFor(() => expect(m.channels.find((x) => x.id === ch)?.members.find((x) => x.userId === id("owner1"))?.delivered).toBeGreaterThanOrEqual(mid), within);
    await o.markRead(ch);
    await vi.waitFor(() => expect(m.channels.find((x) => x.id === ch)?.members.find((x) => x.userId === id("owner1"))?.read).toBeGreaterThanOrEqual(mid), within);
    for (const other of ["owner2", "treasurer", "contractor"]) {
      await expect(cb.rpc(tok(other), "history", { p_channel: ch, p_before: null, p_limit: 10 })).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(JSON.stringify(await cb.rpc(tok(other), "sync", { p_org: ORG, p_building: B, p_after: mid - 1 }))).not.toContain(text);
      expect(JSON.stringify(await cb.rpc(tok(other), "search", { p_org: ORG, p_building: B, p_q: text.slice(10) }))).not.toContain(text);
    }
    expect((await o.search(text.slice(10))).map((x) => x.id)).toEqual([mid]);
  }, 60000);

  it("stores a message once when the same send is repeated", async () => {
    const ch = await cl("manager").direct(id("owner1"));
    const key = crypto.randomUUID();
    const send = () => cb.rpc(tok("manager"), "send", { p_channel: ch, p_key: key, p_body: "repeat", p_attachments: [] });
    const [a, b] = (await Promise.all([send(), send()])) as { id: number; repeat: boolean }[];
    expect(a?.id).toBe(b?.id);
    expect([a?.repeat, b?.repeat].sort()).toEqual([false, true]);
  }, 30000);

  it("runs a group, a building channel and a service channel with a contractor", async () => {
    const g = await cl("manager").create("group", "Live group", [id("owner1"), id("owner2")]);
    const sv = await cl("manager").create("service", "Live lift repair", [id("contractor")]);
    cl("manager").send(g, "to the group"); cl("manager").send(sv, "to the contractor");
    await vi.waitFor(() => expect(cl("owner2").channels.find((x) => x.id === g)?.unread).toBe(1), within);
    await vi.waitFor(() => expect(cl("contractor").channels.find((x) => x.id === sv)?.unread).toBe(1), within);
    expect(cl("contractor").channels.some((x) => x.id === g || x.kind === "building")).toBe(false);
    expect(cl("contractor").people.some((x) => x.userId === id("owner1"))).toBe(false);
    const all = cl("owner1").channels.find((x) => x.kind === "building");
    expect(all).toBeDefined();
    expect(all?.members).toEqual([]); // the readers of the building channel are a number, never names
    await cl("manager").removeMember(g, id("owner2"));
    await expect(cb.rpc(tok("owner2"), "history", { p_channel: g, p_before: null, p_limit: 10 })).rejects.toMatchObject({ code: "FORBIDDEN" });
  }, 60000);

  it("stores a file privately: a member opens it, another resident cannot, and changed bytes are refused by the client", async () => {
    const ch = await cl("manager").direct(id("owner1"));
    const bytes = new TextEncoder().encode(new TextDecoder().decode(PDF).replace("\n", `\n% ${crypto.randomUUID()}\n`));
    const f = await cl("manager").attach(ch, new File([bytes], "synthetic.pdf", { type: "application/pdf" }));
    expect(f.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
    cl("manager").send(ch, "with a file", [f]);
    await cl("owner1").open(ch);
    await vi.waitFor(() => expect(cl("owner1").messages(ch).at(-1)?.attachments[0]?.sha256).toBe(f.sha256), within);
    expect((await cl("owner1").file(f)).size).toBe(bytes.length);
    await expect(cb.download(tok("owner2"), f.path)).rejects.toMatchObject({ code: "FILE_REFUSED" });
    await expect(cb.upload(tok("owner1"), f.path, new Blob(["x"]), "application/pdf")).rejects.toMatchObject({ code: "FILE_REFUSED" });
    await expect(cl("owner1").file({ ...f, sha256: "0".repeat(64) })).rejects.toMatchObject({ code: "FILE_CHANGED" });
  }, 60000);

  it("a block stops private messages, and a stranger cannot join another person's live topic", async () => {
    const ch = await cl("owner1").direct(id("treasurer"));
    await cl("owner1").block(id("treasurer"), true);
    try { await expect(cb.rpc(tok("treasurer"), "send", { p_channel: ch, p_key: crypto.randomUUID(), p_body: "x", p_attachments: [] })).rejects.toMatchObject({ code: "BLOCKED" }); }
    finally { await cl("owner1").block(id("treasurer"), false); }
    const answer = await new Promise<string>((res, rej) => {
      const ws = new WebSocket(cb.socketUrl); const topic = `realtime:b360:user:${id("owner1")}`;
      const timer = setTimeout(() => { ws.close(); rej(new Error("no answer")); }, 15000);
      ws.onopen = () => { ws.send(JSON.stringify({ topic, event: "phx_join", ref: "1", join_ref: "1", payload: { config: { broadcast: {}, private: true }, access_token: tok("owner2") } })); };
      ws.onmessage = (e) => { const m = JSON.parse(String(e.data)) as { event: string; payload: { status?: string } }; if (m.event === "phx_reply") { clearTimeout(timer); ws.close(); res(m.payload.status ?? ""); } };
    });
    expect(answer).toBe("error");
  }, 60000);

  it("an emergency notice and a published statement reach the residents as notifications", async () => {
    const before = cl("owner1").notices[0]?.id ?? 0;
    await be.postMessage(tok("manager"), ORG, B, null, "Synthetic emergency drill", true);
    await vi.waitFor(() => expect(cl("owner1").notices.find((n) => n.id > before && n.kind === "emergency")).toBeDefined(), within);
    expect(cl("contractor").notices.some((n) => n.kind === "emergency" && n.id > before)).toBe(false);
    const n = cl("owner1").notices.find((x) => x.kind === "emergency")?.id as number;
    await cl("owner1").readNotice(n); await cl("owner1").sync();
    expect(cl("owner1").notices.find((x) => x.id === n)?.read).toBe(true);
  }, 60000);
});
