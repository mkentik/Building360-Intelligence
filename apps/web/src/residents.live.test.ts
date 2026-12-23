/**
 * Live test on the staging project: the file check, payment declarations and invitations between real accounts. Synthetic data only.
 * Skipped without the B360_LIVE_* settings. The account it makes ends with @invite-test.example.invalid and is deleted by the operator.
 */
import { existsSync, readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { base32Decode, totp } from "@b360/domain";
import type { AuthResult, ConnectBackend, ResidentBackend } from "./backend";
import { createProductionStore, type ProductionStore } from "./productionStore";
import { createSupabaseBackend } from "./supabaseBackend";
import { PDF } from "./testkit-files";

const env = process.env;
const on = Boolean(env["B360_LIVE_URL"] && env["B360_LIVE_ANON"] && env["B360_LIVE_USERS"] && env["B360_LIVE_ORG"] && existsSync(env["B360_LIVE_STATE"] ?? "-"));
const ORG = env["B360_LIVE_ORG"] ?? "";
const be = createSupabaseBackend({ url: env["B360_LIVE_URL"] ?? "", anonKey: env["B360_LIVE_ANON"] ?? "" });
const cb = be.connect as ConnectBackend, rb = be.residents as ResidentBackend;
const users = (on ? JSON.parse(readFileSync(env["B360_LIVE_USERS"] as string, "utf8")) : {}) as Record<string, { id: string; email: string; password: string }>;
const secrets = (on ? JSON.parse(readFileSync(env["B360_LIVE_STATE"] as string, "utf8")) : {}) as Record<string, { secret: string; factorId: string }>;
const NAMES = ["manager", "treasurer", "owner1", "owner2", "contractor"] as const;
const st: Record<string, ProductionStore> = {}, raw: Record<string, AuthResult> = {};
const code = (secret: string) => totp(base32Decode(secret), Math.trunc(Date.now() / 1000));
const store = (n: string) => st[n] as ProductionStore;
const rs = (n: string) => { const r = store(n).residents?.(); if (!r) throw new Error("no residents module"); return r; };
const tok = (n: string) => (raw[n] as AuthResult).accessToken;
const DAY = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
let B = "", UNIT = "";
const place = () => ({ p_org: ORG, p_building: B });

describe.skipIf(!on)("staging: files, declarations and invitations", () => {
  beforeAll(async () => {
    for (const n of NAMES) {
      const a = await be.signInPassword(users[n]?.email ?? "", users[n]?.password ?? "");
      raw[n] = await be.verifyTotp(a.accessToken, secrets[n]?.factorId ?? "", code(secrets[n]?.secret ?? ""));
    }
    const acc = await Promise.all(NAMES.map((n) => be.myAccess(tok(n))));
    const sets = acc.map((a) => new Set(a.memberships.filter((m) => m.orgId === ORG && m.buildingId).map((m) => m.buildingId as string)));
    B = [...(sets[0] as Set<string>)].filter((b) => sets.every((x) => x.has(b))).sort().at(-1) ?? "";
    UNIT = acc[2]?.memberships.find((m) => m.buildingId === B && m.unit)?.unit ?? "";
    expect(B && UNIT).not.toBe("");
    for (const n of ["manager", "owner1"]) {
      const s = createProductionStore({ backend: be, pollMs: 0, socket: null });
      // A code works once at the sign-in server, so wait for the next one after the session above.
      await vi.waitFor(async () => { await s.signIn(users[n]?.email ?? "", users[n]?.password ?? "", code(secrets[n]?.secret ?? "")); }, { timeout: 65000, interval: 5000 });
      expect(s.openBuilding?.(ORG, B)).toBe(true);
      st[n] = s;
    }
  }, 180000);
  afterAll(() => { for (const s of Object.values(st)) s.signOut(); });

  it("the server checks a file before anybody can send or open it, and refuses a harmful one", async () => {
    const m = store("manager").connect?.() as NonNullable<ReturnType<NonNullable<ProductionStore["connect"]>>>;
    await vi.waitFor(() => expect(m.state).toBe("ready"), { timeout: 15000 });
    const ch = await m.direct(users["owner1"]?.id ?? "");
    const f = await m.attach(ch, new File([PDF], "synthetic.pdf", { type: "application/pdf" }));
    expect(await cb.scan(f.id)).toBe("clean");
    // A modified app that skips the check on the device: the server refuses the file.
    const bad = new TextEncoder().encode(new TextDecoder().decode(PDF).replace("/Count 0", "/Count 0 /AA << /S /JavaScript >>"));
    const sha = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bad))].map((x) => x.toString(16).padStart(2, "0")).join("");
    const a = (await cb.rpc(tok("manager"), "attach", { p_channel: ch, p_name: "bad.pdf", p_mime: "application/pdf", p_bytes: bad.length, p_sha256: sha })) as { id: string; path: string };
    await cb.upload(tok("manager"), a.path, new Blob([bad], { type: "application/pdf" }), "application/pdf");
    const send = () => cb.rpc(tok("manager"), "send", { p_channel: ch, p_key: crypto.randomUUID(), p_body: "synthetic", p_attachments: [a.id] });
    await expect(send()).rejects.toMatchObject({ code: "ATTACHMENT_PENDING" });
    expect(await cb.scan(a.id)).toBe("rejected");
    await expect(send()).rejects.toMatchObject({ code: "ATTACHMENT_UNSAFE" });
    await expect(cb.download(tok("owner1"), a.path)).rejects.toMatchObject({ code: "FILE_REFUSED" });
  }, 60000);

  it("a declared payment is recorded and confirmed, and no other account sees it", async () => {
    const amountMinor = 1000 + Math.trunc(Date.now() / 1000) % 9000, key = crypto.randomUUID();
    const d = { unit: UNIT, amountMinor, paidOn: DAY, method: "bank" as const, reference: "synthetic", key };
    await rs("owner1").declare(d); await rs("owner1").declare(d);
    const mine = (await rs("owner1").declarations()).filter((x) => x.amountMinor === amountMinor && x.status === "pending");
    expect(mine).toHaveLength(1);
    const id = mine[0]?.id as string;
    expect(JSON.stringify(await rb.rpc(tok("owner2"), "declaration_mine", place()))).not.toContain(id);
    for (const n of ["owner2", "contractor"]) {
      await expect(rb.rpc(tok(n), "declaration_list", place())).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(rb.rpc(tok(n), "declaration_decide", { p_id: id, p_confirm: false, p_payment: null, p_note: "x" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    await expect(rb.rpc(tok("owner2"), "declaration_withdraw", { p_id: id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(rs("owner1").declare({ ...d, key: crypto.randomUUID(), reference: "GR16 0110 1250 0000 0001 2300 695" })).rejects.toMatchObject({ code: "SENSITIVE_REFERENCE" });
    const b = store("manager").book();
    const p = b.recordPayment(users["manager"]?.id ?? "", { unit: UNIT, amountMinor, date: DAY as never, method: "bank", reference: "synthetic", key: `decl:${id}` }).payment;
    await rs("manager").confirm(id, p.id);
    expect((await rs("owner1").declarations()).find((x) => x.id === id)).toMatchObject({ status: "confirmed", paymentId: p.id });
    expect((await store("manager").serverCheck?.())?.ok).toBe(true);
  }, 60000);

  it("an invited person makes an account and gets exactly the invited access, after the second step", async () => {
    const email = `t${Date.now()}@invite-test.example.invalid`, password = `Synthetic-${crypto.randomUUID()}`;
    for (const n of ["treasurer", "owner1", "contractor"]) await expect(rb.rpc(tok(n), "invitation_create", { ...place(), p_role: "tenant", p_unit: UNIT, p_email: email, p_days: 1 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(rb.rpc(tok("manager"), "invitation_create", { ...place(), p_role: "treasurer", p_unit: null, p_email: email, p_days: 1 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const inv = await rs("manager").invite({ role: "tenant", unit: UNIT, email, days: 1 });
    const s = createProductionStore({ backend: be, pollMs: 0, socket: null });
    st["new"] = s;
    await expect(s.join?.("AAAAA-AAAAA-AAAAA-AAAAA", email, password)).rejects.toMatchObject({ code: "INVITE_INVALID" });
    await expect(s.join?.(inv.code, "other@invite-test.example.invalid", password)).rejects.toMatchObject({ code: "INVITE_INVALID" });
    await expect(s.join?.(inv.code, email, "short")).rejects.toMatchObject({ code: "WEAK_PASSWORD" });
    await expect(s.join?.(inv.code, email, password)).resolves.toBe("CREATED");
    const a1 = await be.signInPassword(email, password);
    expect((await be.myAccess(a1.accessToken)).memberships).toEqual([]);
    await expect(rb.rpc(a1.accessToken, "invitation_accept", { p_code: inv.code })).rejects.toMatchObject({ code: "MFA_REQUIRED" });
    await expect(rb.rpc(tok("owner2"), "invitation_accept", { p_code: inv.code })).rejects.toMatchObject({ code: "INVITE_INVALID" });
    const m = await s.beginMfa(email, password);
    await s.confirmMfa(email, code(m.secret));
    expect(s.inbox()).toMatchObject({ mode: "resident", units: [UNIT] });
    expect(await rs("new").declarations()).toEqual([]); // the owner of the same unit declared a payment; the tenant does not see it
    expect((await rs("manager").invitations()).find((i) => i.id === inv.id)?.status).toBe("used");
    await expect(rb.rpc(tok("owner2"), "invitation_accept", { p_code: inv.code })).rejects.toMatchObject({ code: "INVITE_INVALID" });
    const me = await be.signInPassword(email, password);
    await expect(be.loadBook(me.accessToken, ORG, B)).rejects.toBeTruthy();
  }, 90000);
});
