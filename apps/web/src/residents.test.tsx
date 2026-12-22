import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it } from "vitest";
import { Book } from "@b360/domain";
import { App } from "./App";
import { createProductionStore, type ProductionStore } from "./productionStore";
import { FakeConnect, FakeResidents } from "./testkit-connect";
import { FakeServer } from "./testkit-prod";

const O = "11111111-1111-1111-1111-111111111111", B = "b1", PW = "Correct-Horse-9";
const DAY = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
function world() {
  const srv = new FakeServer();
  srv.buildings.push({ orgId: O, id: B, name: "Synthetic building" });
  for (const id of ["mgr", "adm", "own", "ten"]) srv.addUser({ id, email: `${id}@example.invalid`, password: PW, secret: "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP", verified: true });
  srv.grant({ userId: "mgr", orgId: O, buildingId: B, role: "manager" });
  srv.grant({ userId: "adm", orgId: O, buildingId: null, role: "org_admin" });
  srv.grant({ userId: "own", orgId: O, buildingId: B, role: "owner", unit: "U1" });
  const book = Book.create({ orgId: O, buildingId: B, name: "Synthetic building", units: [{ code: "U1", ownerLabel: "Owner 1", weights: { mil: 1000 } }], memberships: [{ userId: "mgr", role: "manager", validFrom: "2020-01-01" }] }, () => "2025-01-01T10:00:00.000Z");
  srv.books.set(`${O}/${B}`, [{ version: 1, snapshot: JSON.parse(JSON.stringify({ ...book.snapshot(), memberships: [] })) as never }]);
  return { srv, fc: new FakeConnect(srv, O, B), fr: new FakeResidents(srv, O, B) };
}
type W = ReturnType<typeof world>;
const open: ProductionStore[] = [];
const mk = (w: W) => { const s = createProductionStore({ backend: w.fr.attachTo(w.fc.attachTo(w.srv.backend())), pollMs: 0, socket: w.fc.socket }); open.push(s); return s; };
const signed = async (w: W, id: string) => { const s = mk(w); await s.signIn(`${id}@example.invalid`, PW, w.srv.code(`${id}@example.invalid`)); await waitFor(() => expect(s.connect?.()?.state).toBe("ready")); return s; };
const payments = (w: W) => (w.srv.books.get(`${O}/${B}`)?.at(-1)?.snapshot["payments"] ?? []) as { id: string; amountMinor: number }[];
const declare = async (w: W, over: object = {}) => { const s = await signed(w, "own"); await s.residents?.()?.declare({ unit: "U1", amountMinor: 5000, paidOn: DAY, method: "bank", reference: "TRX 77", key: crypto.randomUUID(), ...over }); s.signOut(); };
const accessible = async () => { const r = await axe.run(document.body, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } }); expect(r.violations.map((v) => v.id)).toEqual([]); };
afterEach(() => { cleanup(); for (const s of open.splice(0)) s.signOut(); });

describe("payment declarations", () => {
  it("a resident declares a payment with the keyboard, sees its state, and can withdraw it", async () => {
    const w = world(), user = userEvent.setup();
    render(<App store={await signed(w, "own")} initialLocale="en" />);
    await user.click(await screen.findByRole("button", { name: /^Units and announcements/ }));
    const box = await screen.findByRole("region", { name: "Declare a payment" });
    await user.type(within(box).getByLabelText("Amount (EUR)"), "12.345");
    await user.keyboard("{Enter}");
    expect(within(box).getByRole("alert").textContent).toContain("Enter an amount");
    expect(w.fr.decls).toHaveLength(0);
    await user.clear(within(box).getByLabelText("Amount (EUR)"));
    await user.type(within(box).getByLabelText("Amount (EUR)"), "50,00{Enter}");
    await within(box).findByText("The declaration was sent. The management will check it.");
    expect(w.fr.decls[0]).toMatchObject({ unit: "U1", amountMinor: 5000, method: "bank", status: "pending", by: "own" });
    expect(within(box).getByText("Waiting for the management")).toBeTruthy();
    await accessible();
    await user.click(within(box).getByRole("button", { name: "Withdraw" }));
    await within(box).findByText("Withdrawn");
  });
  it("a second press after a lost answer stores one declaration", async () => {
    const w = world(), user = userEvent.setup();
    render(<App store={await signed(w, "own")} initialLocale="en" />);
    await user.click(await screen.findByRole("button", { name: /^Units and announcements/ }));
    const box = await screen.findByRole("region", { name: "Declare a payment" });
    w.fr.loseAnswer = false;
    await user.type(within(box).getByLabelText("Amount (EUR)"), "50");
    w.fr.loseAnswer = true;
    await user.click(within(box).getByRole("button", { name: "Send declaration" }));
    await within(box).findByText(/no connection to the server/);
    await user.click(within(box).getByRole("button", { name: "Send declaration" }));
    await within(box).findByText("The declaration was sent. The management will check it.");
    expect(w.fr.decls).toHaveLength(1);
  });
  it("management records the payment in the books and confirms it, exactly once", async () => {
    const w = world(), user = userEvent.setup();
    await declare(w); await declare(w);
    render(<App store={await signed(w, "mgr")} initialLocale="en" />);
    await user.click(await screen.findByRole("button", { name: "Residents" }));
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Confirm" })).toHaveLength(2));
    await user.click(screen.getAllByRole("button", { name: "Confirm" })[0] as HTMLElement);
    await screen.findByText("The payment is recorded and the declaration is confirmed.");
    expect(payments(w)).toMatchObject([{ amountMinor: 5000 }]);
    expect(w.fr.decls.find((d) => d.status === "confirmed")?.paymentId).toBe(payments(w)[0]?.id);
    // The payment of the first declaration is not offered for the second one.
    expect(within(screen.getByLabelText("Payment in the books")).getAllByRole("option")).toHaveLength(1);
    await accessible();
  });
  it("offers a payment that is already in the books, so it is not recorded twice", async () => {
    const w = world(), user = userEvent.setup();
    await declare(w);
    const s = await signed(w, "mgr");
    s.book().recordPayment("mgr", { unit: "U1", amountMinor: 5000, date: DAY as never, method: "bank", reference: "bank statement", key: "k1" });
    await s.settled();
    render(<App store={s} initialLocale="en" />);
    await user.click(await screen.findByRole("button", { name: "Residents" }));
    await screen.findByText(/already hold a payment with this unit and amount/);
    await user.click(screen.getByRole("button", { name: "Confirm" }));
    await screen.findByText("The payment is recorded and the declaration is confirmed.");
    expect(payments(w)).toHaveLength(1);
  });
  it("confirms nothing when the book could not be saved", async () => {
    const w = world(), user = userEvent.setup();
    await declare(w);
    render(<App store={await signed(w, "mgr")} initialLocale="en" />);
    await user.click(await screen.findByRole("button", { name: "Residents" }));
    w.srv.failNextCommit = "VERSION_CONFLICT";
    await user.click(await screen.findByRole("button", { name: "Confirm" }));
    await screen.findByText(/was not saved, so nothing was confirmed/);
    expect(w.fr.decls[0]?.status).toBe("pending");
    expect(payments(w)).toHaveLength(0);
  });
  it("a refusal needs a reason, and the resident reads it", async () => {
    const w = world(), user = userEvent.setup();
    await declare(w);
    const v = render(<App store={await signed(w, "mgr")} initialLocale="en" />);
    await user.click(await screen.findByRole("button", { name: "Residents" }));
    expect((await screen.findByRole<HTMLButtonElement>("button", { name: "Refuse" })).disabled).toBe(true);
    await user.type(screen.getByLabelText("Reason for the refusal"), "Not in the bank statement");
    await user.click(screen.getByRole("button", { name: "Refuse" }));
    await screen.findByText("The resident gets a notification with the reason.");
    v.unmount();
    render(<App store={await signed(w, "own")} initialLocale="en" />);
    await user.click(await screen.findByRole("button", { name: /^Units and announcements/ }));
    await screen.findByText("Not in the bank statement");
  });
  it("a notification about a declaration opens the list of declarations", async () => {
    const w = world(), user = userEvent.setup();
    await declare(w); w.fc.notice("mgr", "approval", { declaration: "d1" });
    render(<App store={await signed(w, "mgr")} initialLocale="en" />);
    await user.click(await screen.findByRole("button", { name: /^Messages/ }));
    await user.click(await screen.findByRole("button", { name: /^Notifications \(1\)/ }));
    await user.click(await screen.findByRole("button", { name: /^Open: Something waits/ }));
    await screen.findByRole("heading", { name: "Declared payments" });
  });
});

describe("invitations", () => {
  it("a manager makes a code, it is shown once, and it can be withdrawn; higher roles need an administrator", async () => {
    const w = world(), user = userEvent.setup();
    const v = render(<App store={await signed(w, "mgr")} initialLocale="en" />);
    await user.click(await screen.findByRole("button", { name: "Residents" }));
    const box = await screen.findByRole("region", { name: "Invitations" });
    expect(within(within(box).getByLabelText("Role")).queryByRole("option", { name: "Treasurer" })).toBeNull();
    await user.type(within(box).getByLabelText("Email of the person"), "new@example.invalid{Enter}");
    await within(box).findByText("CODE-1");
    expect(w.fr.invites[0]).toMatchObject({ role: "owner", unit: "U1", email: "new@example.invalid" });
    await accessible();
    await user.click(within(box).getByRole("button", { name: "Withdraw invitation of new@example.invalid" }));
    await waitFor(() => expect(within(box).queryByText("CODE-1")).toBeNull());
    expect(w.fr.invites[0]?.status).toBe("revoked");
    v.unmount();
    render(<App store={await signed(w, "adm")} initialLocale="en" />);
    await user.click(await screen.findByRole("button", { name: "Residents" }));
    expect(within(await screen.findByLabelText("Role")).getByRole("option", { name: "Treasurer" })).toBeTruthy();
  });
  const invite = (w: W, email: string, unit = "U1") => { w.fr.invites.push({ id: "i9", code: "GOOD-CODE", role: "tenant", unit, email, at: "", expiresAt: "2027-01-08T10:00:00Z", status: "open" }); };
  it("an invited person makes an account, sets up the second step, and only then has access", async () => {
    const w = world(), user = userEvent.setup();
    invite(w, "new@example.invalid");
    render(<App store={mk(w)} initialLocale="en" />);
    await user.click(screen.getByRole("button", { name: "I have an invitation code" }));
    await accessible();
    const fill = async (code: string) => { for (const [l, x] of [["Invitation code", code], ["Email address", "new@example.invalid"], ["New password", "synthetic-password-1"], ["New password again", "synthetic-password-1"]] as const) { const f = screen.getByLabelText(l); await user.clear(f); await user.type(f, x); } await user.keyboard("{Enter}"); };
    await fill("WRONG");
    await screen.findByText(/The invitation is not valid/);
    expect(w.srv.users.some((u) => u.email === "new@example.invalid")).toBe(false);
    await fill("GOOD-CODE");
    await screen.findByText(/Your account is ready/);
    expect(w.srv.members.some((m) => m.userId.startsWith("new"))).toBe(false);
    await user.type(screen.getByLabelText("Password"), "synthetic-password-1{Enter}");
    await screen.findByRole("heading", { name: /two-step/i });
    expect(w.srv.members.some((m) => m.userId.startsWith("new"))).toBe(false);
    await user.type(screen.getByLabelText("Authenticator code (6 digits)"), w.srv.code("new@example.invalid"));
    await user.click(screen.getByRole("button", { name: "Confirm code" }));
    await screen.findByRole("heading", { level: 1, name: "Synthetic building" });
    expect(w.srv.members.at(-1)).toMatchObject({ role: "tenant", unit: "U1", buildingId: B });
    expect(w.fr.invites[0]?.status).toBe("used");
  });
  it("a person with an account signs in as usual and gets the new access", async () => {
    const w = world(); invite(w, "ten@example.invalid");
    const s = mk(w);
    await expect(s.join?.("GOOD-CODE", "ten@example.invalid", "synthetic-password-1")).resolves.toBe("EXISTS");
    await s.signIn("ten@example.invalid", PW, w.srv.code("ten@example.invalid"));
    expect(s.inbox()?.units).toEqual(["U1"]);
  });
  it("another person cannot use the code, and the code is then forgotten", async () => {
    const w = world(); invite(w, "ten@example.invalid");
    const s = mk(w);
    await s.join?.("GOOD-CODE", "ten@example.invalid", "synthetic-password-1");
    await expect(s.signIn("own@example.invalid", PW, w.srv.code("own@example.invalid"))).rejects.toMatchObject({ code: "INVITE_INVALID" });
    expect(s.session()).toBeNull();
    await s.signIn("own@example.invalid", PW, w.srv.code("own@example.invalid"));
    expect(s.inbox()?.units).toEqual(["U1"]);
    expect(w.fr.invites[0]?.status).toBe("open");
  });
});
