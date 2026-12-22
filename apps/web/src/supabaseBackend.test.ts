import { afterEach, describe, expect, it, vi } from "vitest";
import { createSupabaseBackend } from "./supabaseBackend";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const MOVED = json.bind(null, 422, { code: 422, error_code: "mfa_ip_address_mismatch", msg: "Challenge and verify IP addresses mismatch." });
const be = createSupabaseBackend({ url: "https://x.supabase.co", anonKey: "k" });
/** Answers every challenge; `verify` answers the code requests one after the other. */
const server = (verify: Array<() => Response>) => {
  let challenge = 0; const used: string[] = [];
  vi.stubGlobal("fetch", vi.fn((url: string, init: RequestInit) => {
    if (url.endsWith("/challenge")) return Promise.resolve(json(200, { id: `c${++challenge}` }));
    used.push((JSON.parse(String(init.body)) as { challenge_id: string }).challenge_id);
    return Promise.resolve((verify[used.length - 1] ?? MOVED)());
  }));
  return used;
};
afterEach(() => vi.unstubAllGlobals());

describe("the second sign-in step on a network that changes its address", () => {
  it("asks for a new challenge and signs in", async () => {
    const used = server([MOVED, MOVED, () => json(200, { access_token: "a", refresh_token: "r", expires_in: 3600, user: { id: "u", email: "x@example.com", factors: [] } })]);
    expect((await be.verifyTotp("t", "f", "123456")).accessToken).toBe("a");
    expect(used).toEqual(["c1", "c2", "c3"]);
  });
  it("stops after four tries and does not blame the password", async () => {
    const used = server([]);
    await expect(be.verifyTotp("t", "f", "123456")).rejects.toMatchObject({ code: "NETWORK_CHANGED" });
    expect(used).toHaveLength(4);
  });
  it("sends a wrong code only once", async () => {
    const used = server([() => json(422, { error_code: "mfa_verification_failed", msg: "Invalid TOTP code entered" })]);
    await expect(be.verifyTotp("t", "f", "000000")).rejects.toMatchObject({ code: "BAD_CODE" });
    expect(used).toHaveLength(1);
  });
});
