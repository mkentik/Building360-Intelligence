import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { App } from "./App";
import type { DemoStore } from "./store";
import { fastStore, openSessions, signInAs } from "./testkit";

type User = ReturnType<typeof userEvent.setup>;
let store: DemoStore;
const open = async (who = "mgr", locale: "en" | "el" = "en", workspace?: "apartment") => {
  const user = userEvent.setup();
  store = fastStore(null);
  if (workspace) store.setWorkspace(workspace);
  await openSessions(store); await signInAs(store, who);
  return { user, ...render(<App initialLocale={locale} store={store} />) };
};
const as = async (who: string) => { await act(async () => { await openSessions(store); await signInAs(store, who); }); };
const tab = (u: User, name: string) => u.click(within(screen.getByRole("navigation", { name: /navigation|Πλοήγηση/i })).getByRole("button", { name }));
const press = (u: User, name: string | RegExp) => u.click(screen.getByRole("button", { name }));
const fill = async (u: User, label: string | RegExp, v: string) => { const el = screen.getByLabelText(label); await u.clear(el); if (v) await u.type(el, v); };
const pick = (u: User, label: string | RegExp, v: string) => u.selectOptions(screen.getByLabelText(label), v);
const violations = async (el: HTMLElement) => (await axe.run(el, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } })).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html.slice(0, 120)).join(" | ")}`);
const lines = (who: string, id: string) => Object.fromEntries((store.book().previewPeriod(who, "2027-02").expenses.find((e) => e.serviceId === id)?.lines ?? []).filter((l) => !l.exempt).map((l) => [l.unit, l.amountMinor]));
const draft = (who: string, serviceId: string, amountMinor: number) => act(() => { store.book().draftExpense(who, { serviceId, month: "2027-02", amountMinor, description: "Synthetic", evidence: "INV", date: "2027-02-05" }); });
afterEach(() => { cleanup(); localStorage.clear(); });

describe("rules for a service", () => {
  const start = async (user: User, id: string) => {
    await tab(user, "More"); await press(user, "Services and rules");
    await fill(user, /^Service id/, id); await fill(user, "Greek name", "Δοκιμή"); await fill(user, "English name", "Test");
    await fill(user, "Invoice or decision reference", "Assembly 5 (synthetic)");
  };
  it("splits by another share, among chosen units, and records who pays", async () => {
    const { user, container } = await open("amgr", "en", "apartment");
    await start(user, "lift-repair");
    await pick(user, "Method", "weight");
    await pick(user, "Share to use", "elevator");
    await pick(user, "Paid by", "tenant");
    const codes = store.book().unitCodes();
    const part = within(screen.getByRole("group", { name: "Units that take part" }));
    for (const u of codes.slice(4)) await user.click(part.getByLabelText(u));
    expect(screen.getByText(/4 of 10 units take part/)).toBeInTheDocument();
    expect(await violations(container)).toEqual([]);
    await press(user, "Add service");
    const svc = store.book().viewConfig("amgr").services.find((s) => s.id === "lift-repair")!;
    expect(svc.payer).toBe("tenant");
    expect(svc.rules[0]).toMatchObject({ split: { kind: "single", method: { kind: "weighted", weight: "elevator" } }, participants: codes.slice(0, 4), denominator: { kind: "eligible" } });
    draft("amgr", "lift-repair", 25000);
    expect(lines("amgr", "lift-repair")).toEqual({ [codes[0]!]: 0, [codes[1]!]: 0, [codes[2]!]: 12000, [codes[3]!]: 13000 });
  });
  it("a unit that is excluded no longer blocks a rule by thousandths", async () => {
    const { user } = await open();
    await start(user, "lawn");
    await pick(user, "Method", "shares");
    expect(screen.getByLabelText(/must add up to/)).toHaveValue("1000");
    await user.click(within(screen.getByRole("group", { name: "Exclude units" })).getByLabelText("U1"));
    await fill(user, "Reason for exclusion", "No garden");
    expect(screen.getByLabelText(/must add up to/)).toHaveValue("850");
    await press(user, "Add service");
    draft("mgr", "lawn", 8500);
    expect(lines("mgr", "lawn")).toEqual({ U2: 1500, U3: 1250, U4: 1250, U5: 1250, U6: 1250, U7: 1000, U8: 1000 });
  });
  it("copies the rule of another service, but never its id, name or evidence", async () => {
    const { user } = await open("amgr", "en", "apartment");
    await tab(user, "More"); await press(user, "Services and rules");
    await pick(user, "Copy settings from", "elevator");
    expect(screen.getByLabelText("Method")).toHaveValue("weight");
    expect(screen.getByLabelText("Share to use")).toHaveValue("elevator");
    expect(screen.getByLabelText("Paid by")).toHaveValue("tenant");
    for (const l of [/^Service id/ as string | RegExp, "Greek name", "English name", "Invoice or decision reference"]) expect(screen.getByLabelText(l)).toHaveValue("");
  });
  it("refuses a total that is not a whole number", async () => {
    const { user } = await open();
    await start(user, "lawn");
    await pick(user, "Method", "shares");
    await fill(user, /must add up to/, "99.5");
    await press(user, "Add service");
    expect(screen.getByRole("alert").textContent).toMatch(/whole number/);
    expect(store.book().viewConfig("mgr").services.some((s) => s.id === "lawn")).toBe(false);
  });
});

describe("payment for a chosen charge", () => {
  it("pays only the charge that the manager picks", async () => {
    const { user, container } = await open();
    act(() => { for (const i of [1, 2]) store.book().postAdjustment("mgr", { unit: "U5", amountMinor: i * 1000, reason: `Extra ${i}`, dueDate: `2027-02-1${i}`, key: `x${i}` }); });
    await tab(user, "Bills"); await press(user, "Payments and receipts");
    await pick(user, "Unit", "U5");
    const target = store.book().charges("mgr", "U5").find((c) => c.outstandingMinor === 2000)!;
    const before = Object.fromEntries(store.book().charges("mgr", "U5").map((c) => [c.id, c.outstandingMinor]));
    await pick(user, "Which charge", target.id);
    expect(await violations(container)).toEqual([]);
    await fill(user, "Amount (EUR)", "20"); await fill(user, "Reference or note", "B-9");
    await press(user, "Record payment");
    const after = Object.fromEntries(store.book().charges("mgr", "U5").map((c) => [c.id, c.outstandingMinor]));
    expect(after).toEqual({ ...before, [target.id]: 0 });
    expect(screen.getByLabelText("Which charge")).toHaveValue("");
  });
});

describe("announcements", () => {
  it("draft, edit, schedule, back to draft, publish; the owner sees it only when it is published", async () => {
    const { user, container } = await open();
    await tab(user, "Community"); await press(user, "Announcements");
    await fill(user, "Title", "Water"); await fill(user, "Text", "Cut at 9");
    await pick(user, "For", "owners");
    await press(user, "Save as draft");
    const card = () => within(screen.getByRole("listitem", { name: /Water/ }));
    expect(card().getByText("Draft")).toBeInTheDocument();
    expect(store.mods().community.announcements("own5").some((a) => a.title.startsWith("Water"))).toBe(false);
    await user.click(card().getByRole("button", { name: "Edit" }));
    await fill(user, "Title", "Water cut");
    await press(user, "Save changes");
    await user.type(card().getByLabelText("Publish on (YYYY-MM-DD)"), "2027-02-20");
    await user.click(card().getByRole("button", { name: "Schedule" }));
    expect(card().getByText("Scheduled for 2027-02-20")).toBeInTheDocument();
    expect(await violations(container)).toEqual([]);
    expect(store.mods().community.announcements("own5").some((a) => a.title.startsWith("Water"))).toBe(false);
    await user.click(card().getByRole("button", { name: "Back to draft" }));
    await user.click(card().getByRole("button", { name: "Publish now" }));
    expect(card().queryByRole("button", { name: "Edit" })).toBeNull();
    expect(store.mods().community.announcements("own5").find((a) => a.title === "Water cut")).toMatchObject({ status: "published", audience: "owners" });
    expect(store.mods().community.announcements("ten2").some((a) => a.title === "Water cut")).toBe(false);
  });
  it("deletes a draft, and an owner has no form", async () => {
    const { user } = await open();
    await tab(user, "Community"); await press(user, "Announcements");
    await fill(user, "Title", "Wrong"); await fill(user, "Text", "x"); await press(user, "Save as draft");
    await user.click(within(screen.getByRole("listitem", { name: /Wrong/ })).getByRole("button", { name: "Delete draft" }));
    expect(screen.queryByText("Wrong")).toBeNull();
    await as("own5");
    await tab(user, "Community"); await press(user, "Announcements");
    expect(screen.queryByRole("button", { name: "Save as draft" })).toBeNull();
  });
});

describe("debt plans", () => {
  it("makes a new agreement for the rest, then cancels it with a reason and evidence", async () => {
    const { user, container } = await open();
    act(() => { store.book().postAdjustment("mgr", { unit: "U3", amountMinor: 9000, reason: "Extra", dueDate: "2027-02-01", key: "x" }); });
    await tab(user, "Reports"); await press(user, "Instalment plans");
    await pick(user, "Unit", "U3"); await fill(user, "Invoice or decision reference", "Agreement 1"); await press(user, "Create plan");
    const card = (n: number) => within(screen.getAllByRole("article")[n] as HTMLElement);
    await user.click(card(0).getByText("Change or end this plan"));
    await user.clear(card(0).getByLabelText("New number of instalments")); await user.type(card(0).getByLabelText("New number of instalments"), "6");
    await user.type(card(0).getByLabelText(/New first due date/), "2027-04-30");
    await user.type(card(0).getByLabelText("Reference of the new agreement"), "Agreement 2");
    expect(await violations(container)).toEqual([]);
    await user.click(card(0).getByRole("button", { name: "Save new agreement" }));
    expect(card(0).getByText(/Replaced by/)).toBeInTheDocument();
    await user.click(card(1).getByText("Change or end this plan"));
    await user.click(card(1).getByRole("button", { name: "End the plan" }));
    expect(screen.getByRole("alert").textContent).toMatch(/reason/);
    await user.type(card(1).getByLabelText("Reason for ending the plan"), "Missed twice"); await user.type(card(1).getByLabelText("Evidence (letter or decision)"), "Letter 7");
    await user.click(card(1).getByRole("button", { name: "End the plan" }));
    expect(card(1).getByText(/Cancelled/)).toBeInTheDocument();
    expect(store.mods().treasury.arrangements("mgr").map((a) => a.status)).toEqual(["replaced", "cancelled"]);
    expect(store.book().reconcile("mgr").ok).toBe(true);
  });
});

describe("manager term", () => {
  it("extends the current term with evidence and lists every term", async () => {
    const { user, container } = await open();
    const r = store.mods().rotation, end = r.endsOn();
    await tab(user, "Manager rotation");
    expect(screen.getByText(end as string)).toBeInTheDocument();
    expect(within(screen.getByRole("table", { name: "Past and current terms" })).getAllByRole("row").length).toBe(r.history("mgr").length + 1);
    await fill(user, "Months to add", "2");
    await press(user, "Extend the term");
    expect(screen.getByRole("alert").textContent).toMatch(/evidence/);
    expect(r.endsOn()).toBe(end);
    await fill(user, "Decision for the extension", "Assembly 9"); await press(user, "Extend the term");
    expect(r.endsOn()).not.toBe(end);
    expect(await violations(container)).toEqual([]);
  });
  it("works in Greek", async () => {
    const { user, container } = await open("mgr", "el");
    await tab(user, "Εναλλαγή διαχειριστή");
    expect(screen.getByRole("button", { name: "Παράταση θητείας" })).toBeInTheDocument();
    expect(await violations(container)).toEqual([]);
  });
});

describe("one owner of two units", () => {
  it("sees both balances, both statements and both payment lists, and can choose the unit of a request", async () => {
    const { user, container } = await open();
    act(() => { store.book().grantMembership("org", { userId: "own5", role: "owner", unit: "U7", validFrom: "2026-01-01" }); });
    await as("own5");
    await tab(user, "Home");
    for (const u of ["U5", "U7"]) expect(screen.getByText(`Your balance (${u})`)).toBeInTheDocument();
    expect(screen.queryByText("Your balance (U6)")).toBeNull();
    const units = () => within(screen.getByLabelText("Unit")).getAllByRole("option").map((o) => o.textContent);
    await tab(user, "Bills");
    for (const b of ["Statements", "Payments and receipts"]) { await press(user, b); expect(units()).toEqual(["U5", "U7"]); }
    await tab(user, "Community"); await press(user, "Requests and faults");
    await pick(user, "Unit", "U7"); await fill(user, "Title", "Dark lamp"); await fill(user, "Text", "x");
    expect(await violations(container)).toEqual([]);
    await press(user, "Report a problem");
    expect(store.mods().community.incidents("own5").find((i) => i.title === "Dark lamp")?.unit).toBe("U7");
  });
});
