import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { TIER_DEFS, type Tier } from "@b360/domain";
import { App } from "./App";
import { DEMO_PASSWORD, type DemoStore } from "./store";
import { fastStore, openSessions, signInAs } from "./testkit";
import { memoryKeyProvider, openSecureStorage, setSecureStorage } from "./secureStorage";

const norm = (s: string | null) => (s ?? "").replace(/[\u00a0\u202f]/g, " ");
const nav = () => within(screen.getByRole("navigation", { name: /navigation/i })).getAllByRole("button").map((b) => b.textContent);
async function violations(container: HTMLElement) {
  const r = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
  return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}
afterEach(() => { cleanup(); setSecureStorage(null); });

describe("RC2 sign-in", () => {
  it("shows only the sign-in screen when nobody is signed in, and no building data", async () => {
    const store = fastStore();
    render(<App initialLocale="en" store={store} />);
    expect(screen.getByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: /navigation/i })).toBeNull();
    expect(screen.queryByText(/Balance per unit/)).toBeNull();
    expect(store.book().can("mgr", "payment:record")).toBe(false);
    expect(store.book().can("own5", "statement:read:own", "U5")).toBe(false);
    expect(screen.getByRole("status", { name: "" }) || true).toBeTruthy();
  });
  it("rejects a wrong password with one message that does not say which part was wrong", async () => {
    const store = fastStore();
    const user = userEvent.setup();
    render(<App initialLocale="en" store={store} />);
    await user.type(screen.getByLabelText("User name"), "own5");
    await user.type(screen.getByLabelText("Password"), "not the right password 1");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Wrong user name, password or code.");
    expect(store.session()).toBeNull();
    // An unknown user gets the same answer.
    await user.clear(screen.getByLabelText("User name"));
    await user.type(screen.getByLabelText("User name"), "nobody.here");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Wrong user name, password or code.");
  });
  it("locks the account after five wrong passwords, even for the right password afterwards", async () => {
    const store = fastStore();
    await store.ready();
    for (let i = 0; i < 5; i += 1) await expect(store.signIn("own5", `wrong password ${i}x1`)).rejects.toMatchObject({ code: "BAD_CREDENTIALS" });
    await expect(store.signIn("own5", DEMO_PASSWORD)).rejects.toMatchObject({ code: "LOCKED" });
  });
  it("requires a second step for a manager and signs in with the demo shortcut", async () => {
    const store = fastStore();
    const user = userEvent.setup();
    render(<App initialLocale="en" store={store} />);
    await store.ready();
    await user.type(screen.getByLabelText("User name"), "mgr");
    await user.type(screen.getByLabelText("Password"), DEMO_PASSWORD);
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Enter the 6-digit code");
    expect(store.session()).toBeNull();
    await user.click(screen.getByRole("button", { name: /Use this account: mgr/ }));
    expect(screen.getByLabelText("Authenticator code (6 digits)")).toHaveValue(store.demoCode("mgr"));
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText(/Signed in as mgr \(Manager\)/)).toBeInTheDocument();
    expect(store.book().can("mgr", "expense:draft")).toBe(true);
  });
  it("a resident signs in without a code and sees only their own unit", async () => {
    const store = fastStore();
    const user = userEvent.setup();
    render(<App initialLocale="en" store={store} />);
    await store.ready();
    await user.click(screen.getByRole("button", { name: /Use this account: own5/ }));
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText(/Signed in as own5 \(Owner U5\)/)).toBeInTheDocument();
    expect(store.book().can("own5", "statement:read:own", "U5")).toBe(true);
    expect(store.book().can("own5", "statement:read:own", "U2")).toBe(false);
    expect(norm(screen.getByRole("main").textContent)).not.toMatch(/Balance per unit/);
  });
  it("signing out returns to the sign-in screen and the book denies the user again", async () => {
    const store = fastStore();
    await signInAs(store, "own5");
    const user = userEvent.setup();
    render(<App initialLocale="en" store={store} />);
    expect(store.book().can("own5", "statement:read:own", "U5")).toBe(true);
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    expect(screen.getByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    expect(store.book().can("own5", "statement:read:own", "U5")).toBe(false);
  });
  it("ends the session after 30 minutes without activity and shows a notice", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let now = Date.parse("2027-02-10T09:00:00Z");
      const store = fastStore(null, { authClock: () => new Date(now).toISOString() });
      await signInAs(store, "own5");
      render(<App initialLocale="en" store={store} />);
      expect(store.session()).not.toBeNull();
      now += 29 * 60000;
      expect(store.session()).not.toBeNull();
      now += 2 * 60000; // 31 minutes in total
      expect(store.session()).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
      expect(screen.getByRole("heading", { name: "Sign in" })).toBeInTheDocument();
      expect(screen.getByText("You were signed out after a period without activity.")).toBeInTheDocument();
      expect(store.book().can("own5", "statement:read:own", "U5")).toBe(false);
    } finally { vi.useRealTimers(); }
  });
  it("changing the password ends all sessions", async () => {
    const store = fastStore();
    await openSessions(store);
    await signInAs(store, "own5");
    await store.changePassword("own5", DEMO_PASSWORD, "A brand new password 77");
    expect(store.session()).toBeNull();
    expect(store.book().can("own5", "statement:read:own", "U5")).toBe(false);
    await expect(store.signIn("own5", DEMO_PASSWORD)).rejects.toMatchObject({ code: "BAD_CREDENTIALS" });
    await store.signIn("own5", "A brand new password 77");
    expect(store.session()?.userId).toBe("own5");
  });
  it("sign-in screen has no axe violations in English and Greek", async () => {
    for (const l of ["en", "el"] as const) {
      const { container, unmount } = render(<App initialLocale={l} store={fastStore()} />);
      expect(await violations(container)).toEqual([]);
      unmount();
    }
  });
});

describe("RC2 accessibility", () => {
  it("the skip link is the first tab stop and points at the main region", async () => {
    const store = fastStore();
    await signInAs(store, "mgr");
    const user = userEvent.setup();
    render(<App initialLocale="en" store={store} />);
    await user.tab();
    const skip = screen.getByRole("link", { name: "Skip to content" });
    expect(skip).toHaveFocus();
    expect(skip).toHaveAttribute("href", "#main");
    const main = screen.getByRole("main");
    expect(main).toHaveAttribute("id", "main");
    expect(main).toHaveAttribute("tabindex", "-1");
  });
  it("sets the document language from the language switch", async () => {
    const store = fastStore();
    const user = userEvent.setup();
    render(<App initialLocale="en" store={store} />);
    expect(document.documentElement.lang).toBe("en");
    await user.click(screen.getByRole("button", { name: "EL" }));
    expect(document.documentElement.lang).toBe("el");
  });
});

describe("RC2 receipts are not fiscal documents", () => {
  it.each([["en", "Not a fiscal document"], ["el", "Δεν αποτελεί φορολογικό παραστατικό"]] as const)("every receipt carries the %s notice", async (locale, text) => {
    const store = fastStore();
    await openSessions(store);
    await signInAs(store, "own5");
    const user = userEvent.setup();
    render(<App initialLocale={locale} store={store} />);
    await user.click(screen.getByRole("button", { name: locale === "en" ? "Bills" : "Λογαριασμοί" }));
    await user.click(screen.getByRole("button", { name: locale === "en" ? "Payments and receipts" : "Πληρωμές και αποδείξεις" }));
    const notes = screen.getAllByTestId("not-fiscal");
    expect(notes.length).toBeGreaterThan(0);
    for (const n of notes) expect(n.textContent).toContain(text);
  });
});

describe("RC2 plan entitlements and module visibility", () => {
  const labels = async (store: DemoStore, id: string) => {
    await openSessions(store);
    await signInAs(store, id);
    const view = render(<App initialLocale="en" store={store} />);
    const l = nav();
    view.unmount();
    return l;
  };
  const gates: { tier: Tier; tab: string; feature: string }[] = [
    { tier: "free", tab: "Quotes", feature: "procurement" }, { tier: "starter", tab: "Quotes", feature: "procurement" },
    { tier: "free", tab: "Reports", feature: "reports" }, { tier: "professional", tab: "Reports", feature: "reports" },
    { tier: "professional", tab: "Energy", feature: "energy" }, { tier: "intelligence", tab: "Energy", feature: "energy" },
  ];
  it.each(gates)("manager sees $tab on the $tier plan exactly when the plan includes $feature", async ({ tier, tab, feature }) => {
    const store = fastStore();
    store.sub().simulatePlan(tier);
    store.touch();
    const l = await labels(store, "mgr");
    expect(l.includes(tab)).toBe(TIER_DEFS[tier].features.includes(feature));
  });
  it("hides a tab when its module is switched off in the building configuration", async () => {
    const store = fastStore();
    await openSessions(store);
    expect((await labels(store, "mgr"))).toContain("Quotes");
    store.mods().config.setModuleDisabled("mgr", "procurement", true);
    expect(await labels(store, "mgr")).not.toContain("Quotes");
  });
  it("a contractor never sees finance, funds, reports or portfolio, and a plan downgrade also blocks the quote actions", async () => {
    const store = fastStore();
    const l = await labels(store, "con");
    for (const hidden of ["Bills", "Funds", "Reports", "Portfolio", "Governance"]) expect(l).not.toContain(hidden);
    expect(store.book().can("con", "quote:submit")).toBe(true);
    store.sub().simulatePlan("free");
    expect(store.book().can("con", "quote:submit")).toBe(false);
  });
  it("the three demo workspaces carry the plans the demo claims", async () => {
    const store = fastStore();
    expect(store.sub().dashboard().tier).toBe("intelligence");
    store.setWorkspace("apartment");
    expect(store.sub().dashboard().tier).toBe("professional");
    store.setWorkspace("company");
    expect(store.sub().dashboard().tier).toBe("business");
    await openSessions(store);
    expect(store.book().can("coadmin", "org:portfolio")).toBe(true);
  });
});

describe("RC2 encrypted backup and recovery in the UI", () => {
  const pass = "correct horse battery";
  it("creates an encrypted file, restores it after confirmation and ends the session", async () => {
    let saved = "";
    const urlApi = URL as unknown as { createObjectURL?: (b: Blob) => string; revokeObjectURL?: (u: string) => void };
    const oldCreate = urlApi.createObjectURL, oldRevoke = urlApi.revokeObjectURL;
    urlApi.createObjectURL = (b: Blob) => { void b; saved = "pending"; return "blob:test"; };
    urlApi.revokeObjectURL = () => undefined;
    const reads: Blob[] = [];
    const OrigBlob = globalThis.Blob;
    globalThis.Blob = class extends OrigBlob { constructor(parts?: BlobPart[], o?: BlobPropertyBag) { super(parts, o); reads.push(this); } } as typeof Blob;
    try {
      const store = fastStore();
      await openSessions(store);
      await signInAs(store, "mgr");
      const user = userEvent.setup();
      render(<App initialLocale="en" store={store} />);
      await user.click(screen.getByRole("button", { name: "More" }));
      await user.click(screen.getByRole("button", { name: "Security and data" }));
      expect(screen.getByText(/nothing is saved on this device/)).toBeInTheDocument(); // tests run without encrypted storage
      // Weak and mismatching passphrases are refused.
      await user.type(screen.getByLabelText("Backup passphrase (12 characters or more)", { selector: "#" + screen.getAllByLabelText("Backup passphrase (12 characters or more)")[0]!.id }), "short");
      await user.click(screen.getByRole("button", { name: "Create encrypted backup" }));
      expect(await screen.findByRole("alert")).toHaveTextContent("at least 12 characters");
      const first = screen.getAllByLabelText("Backup passphrase (12 characters or more)")[0]!;
      await user.clear(first); await user.type(first, pass);
      await user.type(screen.getByLabelText("Repeat the passphrase"), "different passphrase 1");
      await user.click(screen.getByRole("button", { name: "Create encrypted backup" }));
      expect(await screen.findByRole("alert")).toHaveTextContent("passphrases are different");
      await user.clear(screen.getByLabelText("Repeat the passphrase")); await user.type(screen.getByLabelText("Repeat the passphrase"), pass);
      await user.click(screen.getByRole("button", { name: "Create encrypted backup" }));
      expect(await screen.findByText(/Backup file created/)).toBeInTheDocument();
      expect(saved).toBe("pending");
      const blob = reads[reads.length - 1]!;
      const text = await new Promise<string>((res) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.readAsText(blob); });
      expect(text).toContain("b360-backup-enc-v2");
      expect(text).not.toContain("journals");
      // Change data, then restore the older file.
      store.book().recordPayment("treas", { unit: "U3", amountMinor: 500, date: "2027-02-09", method: "cash", reference: "after", key: "after-backup" });
      expect(store.book().payments("mgr", "U3")).toHaveLength(1);
      const file = new File([text], "backup.b360bak", { type: "application/json" });
      await user.upload(screen.getByLabelText("Backup file"), file);
      const rp = screen.getAllByLabelText("Backup passphrase (12 characters or more)")[1]!;
      await user.type(rp, "wrong passphrase 99");
      await user.click(screen.getByRole("button", { name: "Verify and restore" }));
      await user.click(screen.getByRole("button", { name: "Confirm" }));
      expect(await screen.findByRole("alert")).toHaveTextContent("Wrong passphrase or damaged file. Nothing was changed.");
      expect(store.book().payments("mgr", "U3")).toHaveLength(1);
      await user.clear(rp); await user.type(rp, pass);
      await user.click(screen.getByRole("button", { name: "Verify and restore" }));
      await user.click(screen.getByRole("button", { name: "Confirm" }));
      await screen.findByRole("heading", { name: "Sign in" }); // the restore ends every session
      await openSessions(store);
      expect(store.book().payments("mgr", "U3")).toHaveLength(0);
      expect(store.book().reconcile("mgr").ok).toBe(true);
    } finally {
      globalThis.Blob = OrigBlob;
      if (oldCreate) urlApi.createObjectURL = oldCreate; else delete urlApi.createObjectURL;
      if (oldRevoke) urlApi.revokeObjectURL = oldRevoke; else delete urlApi.revokeObjectURL;
    }
  }, 30000);
  it("a resident cannot see backup controls", async () => {
    const store = fastStore();
    await signInAs(store, "own5");
    const user = userEvent.setup();
    render(<App initialLocale="en" store={store} />);
    await user.click(screen.getByRole("button", { name: "More" }));
    await user.click(screen.getByRole("button", { name: "Security and data" }));
    expect(screen.queryByRole("button", { name: "Create encrypted backup" })).toBeNull();
    expect(screen.getByText(/Read only/)).toBeInTheDocument();
  });
});

describe("RC2 encrypted storage shown to the user", () => {
  it("reports encrypted storage and rotates the key from the Security screen", async () => {
    const mem = new Map<string, string>();
    const backing = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k), key: () => null, clear: () => mem.clear(), length: 0 } as unknown as Storage;
    const secure = await openSecureStorage(backing, memoryKeyProvider());
    setSecureStorage(secure);
    const store = fastStore(secure);
    await openSessions(store);
    await signInAs(store, "mgr");
    await secure.flush();
    expect([...mem.values()].every((v) => v.startsWith("b360enc1:"))).toBe(true);
    expect([...mem.values()].some((v) => v.includes("journals"))).toBe(false);
    const user = userEvent.setup();
    render(<App initialLocale="en" store={store} />);
    await user.click(screen.getByRole("button", { name: "More" }));
    await user.click(screen.getByRole("button", { name: "Security and data" }));
    expect(screen.getByText(/encrypted on this device/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Rotate encryption key" }));
    expect(await screen.findByText(/Encryption key rotated/)).toBeInTheDocument();
    await secure.flush();
    expect([...mem.values()].every((v) => v.startsWith("b360enc1:"))).toBe(true);
  });
});
