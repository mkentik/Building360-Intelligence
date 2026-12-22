import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { App } from "./App";
import { SetupWizard } from "./SetupWizard";
import { messages } from "./i18n";
import { minorToInput } from "./eur";
import type { DemoStore } from "./store";
import { fastStore, openSessions, signInAs } from "./testkit";

type User = ReturnType<typeof userEvent.setup>;
let store: DemoStore;
const open = async (who = "mgr", locale: "en" | "el" = "en", before?: () => void) => {
  const user = userEvent.setup();
  store = fastStore(null);
  await openSessions(store); await signInAs(store, who); before?.();
  return { user, ...render(<App initialLocale={locale} store={store} />) };
};
const as = async (who: string) => { await act(async () => { await openSessions(store); await signInAs(store, who); }); };
const tab = (u: User, name: string) => u.click(within(screen.getByRole("navigation", { name: /navigation/i })).getByRole("button", { name }));
const press = (u: User, name: string | RegExp) => u.click(screen.getByRole("button", { name }));
const fill = async (u: User, label: string | RegExp, v: string) => { const el = screen.getByLabelText(label); await u.clear(el); await u.type(el, v); };
const violations = async (el: HTMLElement) => (await axe.run(el, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } })).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html.slice(0, 120)).join(" | ")}`);
afterEach(() => { cleanup(); localStorage.clear(); });

describe("setup wizard", () => {
  const t = messages.en;
  const mount = (onCreate: (r: { code: string; ownerLabel: string; mil: number }[]) => Promise<void> | void, key: string) => render(<SetupWizard t={t} draftKey={key} onCreate={onCreate} errorText={(e) => String((e as Error).message)} />);
  it("quick setup: A1 to A8, one creation for a double press, draft removed after success", async () => {
    const user = userEvent.setup();
    let done: () => void = () => undefined;
    const create = vi.fn(() => new Promise<void>((r) => { done = r; }));
    const { container } = mount(create, "k1");
    await press(user, "Next");
    expect(screen.getByText(/A1 … A8/)).toBeInTheDocument();
    await press(user, "Review");
    expect(screen.getByText("Total thousandths: 1000")).toBeInTheDocument();
    expect(await violations(container)).toEqual([]);
    const b = screen.getByRole("button", { name: "Create building" });
    await user.dblClick(b); await user.click(b);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]).toEqual([Array.from({ length: 8 }, (_, i) => ({ code: `A${i + 1}`, ownerLabel: `A${i + 1}`, mil: 125 }))]);
    await act(async () => { done(); await Promise.resolve(); });
    expect(screen.getByText(/Step 1 of 3/)).toBeInTheDocument();
  });
  it("keeps the draft after a reload, and moving to advanced keeps the same units", async () => {
    const user = userEvent.setup();
    const create = vi.fn();
    const a = mount(create, "k2");
    await press(user, "Next");
    await fill(user, /Number of units/, "3");
    a.unmount();
    mount(create, "k2");
    expect(screen.getByText(/Step 2 of 3/)).toBeInTheDocument();
    expect(screen.getByText(/A1 … A3/)).toBeInTheDocument();
    await press(user, /Switch to advanced/);
    expect(screen.getAllByLabelText("Unit code").map((x) => (x as HTMLInputElement).value)).toEqual(["A1", "A2", "A3"]);
    await user.clear(screen.getAllByLabelText("Unit code")[1] as HTMLElement); await user.type(screen.getAllByLabelText("Unit code")[1] as HTMLElement, "A1");
    expect(screen.getByRole("alert").textContent).toContain("DUPLICATE:A1");
    expect(screen.getByRole("button", { name: "Review" })).toBeDisabled();
    await press(user, "Back");
    expect(screen.getByText(/Step 1 of 3/)).toBeInTheDocument();
    expect(create).not.toHaveBeenCalled();
  });
  it("a refused creation keeps the draft and shows the reason", async () => {
    const user = userEvent.setup();
    mount(() => Promise.reject(new Error("VERSION_CONFLICT")), "k3");
    await press(user, "Next"); await press(user, "Review"); await press(user, "Create building");
    expect((await screen.findByRole("alert")).textContent).toContain("VERSION_CONFLICT");
    expect(screen.getByText(/Step 3 of 3/)).toBeInTheDocument();
  });
});

describe("setup guide", () => {
  it("runs the stages on the real records, blocks the finish while something is open, and passes axe", async () => {
    const { user, container } = await open();
    await tab(user, "Setup");
    expect(screen.getByRole("heading", { level: 1, name: /Building setup/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Finish setup" })).toBeDisabled();
    await press(user, "Bank account on bills");
    await fill(user, "IBAN", "GR16 0110 1250 0000 0001 2300 696"); await fill(user, "Account holder", "Synthetic house");
    await press(user, "Save account");
    expect(screen.getByRole("alert").textContent).toContain("INVALID_IBAN");
    await fill(user, "IBAN", "GR16 0110 1250 0000 0001 2300 695"); await press(user, "Save account");
    expect(screen.getByText(/In use: GR16 0110 1250/)).toBeInTheDocument();
    await fill(user, "IBAN", "DE89 3704 0044 0532 0130 00"); await fill(user, "Account holder", "Synthetic house"); await press(user, "Save account");
    expect(screen.getByText(/Waiting for approval: DE89/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull(); // the requester cannot approve
    expect(await violations(container)).toEqual([]);
  });
  it("the first-month trial shows an exact total and writes nothing", async () => {
    const { user } = await open();
    await tab(user, "Setup"); await press(user, "Services and allocation");
    const before = store.book().snapshot().expenses.length;
    await fill(user, "Manager fee (EUR)", "60"); await press(user, "Calculate");
    expect(screen.getByText(/add up to exactly €60\.00/)).toBeInTheDocument();
    expect(store.book().snapshot().expenses).toHaveLength(before);
  });
  it("is hidden from residents and works in Greek", async () => {
    const { user } = await open("mgr", "el");
    await user.click(screen.getByRole("button", { name: "Ρύθμιση" }));
    expect(screen.getByRole("heading", { level: 1, name: /Ρύθμιση κτιρίου/ })).toBeInTheDocument();
    await as("own5");
    expect(screen.queryByRole("button", { name: "Ρύθμιση" })).toBeNull();
  });
});

describe("payments and approvals", () => {
  it("an approval above the threshold needs a second person", async () => {
    const { user, container } = await open();
    await tab(user, "Payments");
    expect(await violations(container)).toEqual([]);
    await fill(user, /Approval threshold/, "300"); await fill(user, /Decision reference/, "Synthetic decision");
    await press(user, "Save threshold");
    const month = store.book().currentDate.slice(0, 7);
    await act(async () => { store.book().draftExpense("mgr", { serviceId: "cleaning", month: "2027-04", amountMinor: 45000, description: "Big job", evidence: "SYN", date: "2027-02-01" }); await Promise.resolve(); });
    expect(month).toMatch(/^2027/);
    await user.selectOptions(screen.getByLabelText("Month"), "2027-04");
    expect(screen.getByText(/another person must approve/)).toBeInTheDocument();
    await as("treas"); await tab(user, "Payments");
    await user.selectOptions(screen.getByLabelText("Month"), "2027-04");
    await user.type(screen.getByLabelText("Approval note"), "Checked");
    await press(user, "Approve: Big job");
    expect(store.book().snapshot().expenses.find((e) => e.description === "Big job")?.approval?.by).toBe("treas");
  });
  it("the manager pays a supplier with own money and is repaid; the ledger reconciles", async () => {
    const { user } = await open();
    const book = store.book();
    book.recordPayment("treas", { unit: "U1", amountMinor: 10000, date: "2027-02-01", method: "bank", reference: "SYN-IN", key: "o5-in" });
    const owed = book.accountBalance("payable:supplier", "credit");
    if (owed < 5000) { book.draftExpense("mgr", { serviceId: "cleaning", month: "2027-05", amountMinor: 45000, description: "x", evidence: "y", date: "2027-02-01" }); book.publishPeriod("mgr", "2027-05", book.previewPeriod("mgr", "2027-05").token, "k5"); }
    const adv = book.accountBalance("payable:manager-advance", "credit");
    await tab(user, "Payments");
    await user.selectOptions(screen.getByLabelText("Paid from"), "manager");
    await user.type(screen.getAllByLabelText(/^Amount/)[0] as HTMLElement, "50"); await user.type(screen.getAllByLabelText(/Payment reference/)[0] as HTMLElement, "SYN-1");
    await press(user, "Record payment");
    expect(book.accountBalance("payable:manager-advance", "credit")).toBe(adv + 5000);
    await user.type(screen.getAllByLabelText(/^Amount/)[1] as HTMLElement, "20"); await user.type(screen.getAllByLabelText(/Payment reference/)[1] as HTMLElement, "SYN-2");
    await press(user, "Repay the manager");
    expect(book.accountBalance("payable:manager-advance", "credit")).toBe(adv + 3000);
    expect(book.reconcile("mgr").ok).toBe(true);
  });
  it("a split invoice must add up", async () => {
    const { user } = await open();
    await tab(user, "Bills");
    await press(user, "One invoice for several services");
    const box = within(screen.getByRole("group", { name: "One invoice for several services" }));
    const n = store.book().snapshot().expenses.length;
    await user.type(box.getByLabelText("Invoice total (EUR)"), "100"); await user.type(box.getByLabelText("Description"), "Mixed"); await user.type(box.getByLabelText("Invoice or decision reference"), "SYN-9");
    await user.type(box.getByLabelText("Part for Cleaning (EUR)"), "60"); await user.type(box.getByLabelText("Part for Garden (EUR)"), "30");
    await user.click(box.getByRole("button", { name: "Save invoice" }));
    expect(box.getByRole("alert").textContent).toContain("SPLIT_SUM_MISMATCH");
    expect(store.book().snapshot().expenses).toHaveLength(n);
    await user.clear(box.getByLabelText("Part for Garden (EUR)")); await user.type(box.getByLabelText("Part for Garden (EUR)"), "40");
    await user.click(box.getByRole("button", { name: "Save invoice" }));
    expect(store.book().snapshot().expenses).toHaveLength(n + 2);
  });
  it("shows cents without rounding", () => { expect([5, 1250, 100000].map(minorToInput)).toEqual(["0.05", "12.50", "1000.00"]); });
});

describe("contracts and incidents", () => {
  it("adds a contract, a price rise and scope, ticks an item and ends it with evidence", async () => {
    const { user, container } = await open();
    await tab(user, "Maintenance"); await press(user, "Contracts and parts");
    await fill(user, "Supplier name", "Synthetic Lift Co"); await fill(user, "Subject", "Lift care 2027"); await fill(user, /^Ends/, "2028-02-01"); await fill(user, /^Amount/, "1200");
    await press(user, "New contract");
    const card = () => within(screen.getAllByText("Lift care 2027")[0]?.closest("li") as HTMLElement);
    await user.click(card().getByText("Manage: Lift care 2027"));
    await user.type(card().getByLabelText(/Yearly price rise/), "3"); await user.type(card().getByLabelText(/Contract clause/), "Clause 7");
    await user.click(card().getAllByRole("button", { name: "Save" })[0] as HTMLElement);
    expect(card().getByText(/Yearly rise 3\.00%/)).toBeInTheDocument();
    await user.type(card().getByLabelText(/Scope items/), "Oil{Enter}Ropes");
    await user.click(card().getAllByRole("button", { name: "Save" })[1] as HTMLElement);
    await user.click(card().getByRole("button", { name: "Mark done: Oil" }));
    expect(card().getByText("1 of 2 scope items done")).toBeInTheDocument();
    expect(await violations(container)).toEqual([]);
    await user.click(card().getByRole("button", { name: "Terminate contract" }));
    expect(screen.getByRole("alert")).toBeInTheDocument(); // reason and evidence are required
    await user.type(card().getByLabelText("Reason"), "Late work"); await user.type(card().getByLabelText(/^Evidence/), "Letter 1");
    await user.click(card().getByRole("button", { name: "Terminate contract" }));
    expect(card().getByText(/Terminated .*Late work/)).toBeInTheDocument();
  });
  it("records a warranty on a contract and shows it", async () => {
    const { user } = await open();
    await tab(user, "Maintenance"); await press(user, "Contracts and parts");
    const card = within(screen.getAllByText(/^Manage: /)[0]?.closest("li") as HTMLElement);
    await user.click(card.getByText(/^Manage: /));
    await user.type(card.getByLabelText(/^Warranty ends/), "2028-06-30"); await user.type(card.getByLabelText("Warranty terms"), "Parts and labour");
    await user.click(card.getAllByRole("button", { name: "Save" })[2] as HTMLElement);
    expect(card.getByText("Warranty until 2028-06-30: Parts and labour")).toBeInTheDocument();
  });
  it("staff see the response state and can link a repeated fault; the resident sees neither", async () => {
    let a = "", b = "";
    const { user } = await open("mgr", "en", () => {
      const m = store.mods().community;
      a = m.reportIncident("own5", { kind: "maintenance", title: "Lift door stuck", body: "Ground floor", unit: "U5" }).id;
      b = m.reportIncident("own5", { kind: "maintenance", title: "Lift door stuck again", body: "Ground floor", unit: "U5" }).id;
    });
    await tab(user, "Community"); await press(user, "Requests and faults");
    expect(screen.getAllByText("Response: on time. Resolution: on time.").length).toBeGreaterThanOrEqual(2);
    const row = within(screen.getByText("Lift door stuck again").closest("li") as HTMLElement); // other open faults suggest the same repeat
    await user.click(row.getByRole("button", { name: `Link as repeat: ${a}` }));
    expect(store.mods().community.incidents("mgr").find((i) => i.id === b)?.relatedTo).toContain(a);
    expect(store.mods().community.incidents("mgr").find((i) => i.id === a)?.relatedTo).toContain(b);
    await as("own5"); await tab(user, "Community"); await press(user, "Requests and faults");
    expect(screen.queryByText(/Response: on time/)).toBeNull();
    expect(screen.queryByRole("button", { name: /^Link as repeat/ })).toBeNull();
  });
  it("the reporter answers after 'resolved': no reopens the incident, yes closes it", async () => {
    let id = "";
    const { user } = await open("own5", "en", () => { id = store.mods().community.reportIncident("own5", { kind: "maintenance", title: "Dark stairs", body: "Lamp", unit: "U5" }).id; store.mods().community.updateIncident("mgr", id, "resolved", "Lamp changed"); });
    const st = () => store.mods().community.incidents("mgr").find((i) => i.id === id)?.status;
    await tab(user, "Community"); await press(user, "Requests and faults");
    await press(user, "Not fixed, reopen");
    expect(screen.getByRole("alert")).toBeInTheDocument();
    await fill(user, "What happened", "Still dark"); await press(user, "Not fixed, reopen");
    expect(st()).toBe("open");
    expect(store.mods().community.slaStatus("mgr", id, store.book().nowIso()).resolve).toBe("ok"); // reopened: the earlier "resolved" no longer counts
    await act(async () => { store.mods().community.updateIncident("mgr", id, "resolved", "Again"); await Promise.resolve(); });
    await waitFor(() => screen.getByRole("button", { name: "The problem is fixed" }));
    await press(user, "The problem is fixed");
    expect(st()).toBe("closed");
  });
});

describe("phone navigation", () => {
  it("shows five groups and the screens of the open group; every allowed screen can be reached", async () => {
    const old = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: q.includes("767"), addEventListener: () => undefined, removeEventListener: () => undefined })) as never;
    try {
      const { user, container } = await open();
      const main = () => within(screen.getByRole("navigation", { name: "Main navigation" }));
      expect(main().getAllByRole("button").map((b) => b.textContent)).toEqual(["Home", "Finances", "Property", "Tasks", "More"]);
      await user.click(main().getByRole("button", { name: "Finances" }));
      const sub = within(screen.getByRole("navigation", { name: "Finances" }));
      expect(sub.getAllByRole("button").map((b) => b.textContent)).toEqual(["Bills", "Payments", "Reserves", "Reports"]);
      await user.click(sub.getByRole("button", { name: "Payments" }));
      expect(screen.getByRole("heading", { level: 1, name: /Payments, approvals/ })).toBeInTheDocument();
      expect(await violations(container)).toEqual([]);
    } finally { window.matchMedia = old; }
  });
});

describe("finance reports", () => {
  const sub = (user: User, name: string) => user.click(within(screen.getByRole("group", { name: "Reports and treasury" })).getByRole("button", { name }));
  it("alerts, limits and the comparison of two periods for the manager", async () => {
    const { user, container } = await open();
    await tab(user, "Reports");
    await sub(user, "Alerts");
    await fill(user, /Warn when operating cash/, "999999"); await press(user, "Save the limits");
    expect(screen.getByText("The limits are saved.")).toBeInTheDocument();
    expect(screen.getByText(/is below your limit of/)).toHaveTextContent("999,999.00");
    await fill(user, /annual budget is used/, "101"); await press(user, "Save the limits");
    expect(screen.getByText(/Write a whole percentage/)).toBeInTheDocument();
    await fill(user, /annual budget is used/, "80"); await fill(user, /Warn when operating cash/, "0"); await press(user, "Save the limits");
    expect(screen.queryByText(/is below your limit of/)).toBeNull();
    expect(await violations(container)).toEqual([]);
    await sub(user, "Comparison");
    expect(screen.getByText("Total")).toBeInTheDocument();
    await fill(user, "Second period, from", "2027-13");
    expect(screen.getByText(/Write each month as/)).toBeInTheDocument();
    expect(await violations(container)).toEqual([]);
  });
  it("a resident sees the annual statement of the own unit and nothing of the building reports", async () => {
    const { user, container } = await open("own5");
    await tab(user, "Reports");
    await sub(user, "Annual statement");
    expect(within(screen.getByLabelText("Unit")).getAllByRole("option").map((o) => o.textContent)).toEqual(["U5"]);
    expect(screen.getByText("Balance at the end")).toBeInTheDocument();
    for (const n of ["Alerts", "Comparison"]) expect(screen.queryByRole("button", { name: n })).toBeNull();
    expect(await violations(container)).toEqual([]);
  });
});
