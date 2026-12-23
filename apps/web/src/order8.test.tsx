import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { App } from "./App";
import { monthsAround } from "./ui";
import { modsFor } from "./mods";
import type { DemoStore } from "./store";
import { fastStore, openSessions, signInAs } from "./testkit";

/** Every record that a building needs can be entered on a screen. Before, only demo data filled these screens. */
type User = ReturnType<typeof userEvent.setup>;
let store: DemoStore;
const open = async (who = "mgr", locale: "en" | "el" = "en") => {
  const user = userEvent.setup();
  store = fastStore(null);
  await openSessions(store); await signInAs(store, who);
  return { user, ...render(<App initialLocale={locale} store={store} />) };
};
const as = async (who: string) => { await act(async () => { await openSessions(store); await signInAs(store, who); }); };
const nav = (u: User, name: string) => u.click(within(screen.getByRole("navigation", { name: /navigation|Πλοήγηση/i })).getByRole("button", { name }));
const press = (u: User, name: string | RegExp) => u.click(screen.getByRole("button", { name }));
const violations = async (el: HTMLElement) => (await axe.run(el, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } })).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html.slice(0, 120)).join(" | ")}`);
const m = () => modsFor(store.book());
/** Opens one form, fills it and saves it. The form closes when the record is saved. */
const form = async (u: User, title: string, values: Record<string, string | boolean>, ok = true) => {
  if (!screen.queryByRole("form", { name: title })) await press(u, title);
  const f = within(screen.getByRole("form", { name: title }));
  for (const [label, v] of Object.entries(values)) {
    const el = f.getByLabelText(label);
    if (typeof v === "boolean") { if ((el as HTMLInputElement).checked !== v) await u.click(el); }
    else if (el.tagName === "SELECT") await u.selectOptions(el, within(el).getByRole("option", { name: v }));
    else { await u.clear(el); if (v) await u.type(el, v); }
  }
  await u.click(f.getByRole("button", { name: "Save" }));
  if (ok) expect(screen.queryByRole("form", { name: title })).not.toBeInTheDocument();
  else expect(f.getByRole("alert")).toBeInTheDocument();
};
afterEach(() => { cleanup(); localStorage.clear(); });

describe("records on the screens", () => {
  it("equipment, plan, spare parts and a cancelled work order", async () => {
    const { user, container } = await open();
    await nav(user, "Maintenance"); await press(user, "Equipment");
    await form(user, "Add equipment", { Name: "Gate motor", Type: "gate", Location: "Entrance", "Installed on (optional)": "2027-13-01" }, false);
    expect(m().maintenance.assets("mgr").some((a) => a.name === "Gate motor")).toBe(false);
    await form(user, "Add equipment", { "Installed on (optional)": "2024-05-01", "Expected life in years (optional)": "10" });
    expect(screen.getByText("Gate motor")).toBeInTheDocument();
    await press(user, "Plans and compliance");
    await form(user, "Add maintenance plan", { Equipment: "Gate motor", Task: "Grease the gate", "Repeat by": "Months", Every: "6", "Last done (optional)": "2026-08-01" });
    expect(screen.getByText("Grease the gate")).toBeInTheDocument(); // due now
    await press(user, "Contracts and parts");
    await form(user, "Add spare part", { Name: "Remote control", "For equipment of type": "gate", "In stock": "5", "Order again at": "1" });
    await form(user, "Use a spare part", { Part: "Remote control (5)", Quantity: "9" }, false);
    await form(user, "Use a spare part", { Quantity: "2" });
    expect(m().maintenance.parts("mgr").find((p) => p.name === "Remote control")?.qty).toBe(3);
    expect(await violations(container)).toEqual([]);
    await press(user, "Work orders");
    await user.type(screen.getByLabelText("New work order"), "Wrong order"); await press(user, "Add");
    await form(user, "Cancel this work order", { Reason: "Entered twice" });
    expect(m().maintenance.myWorkOrders("mgr").find((w) => w.title === "Wrong order")?.status).toBe("cancelled");
  }, 40000);
  it("a facility with hours can then be booked by an owner; a parking spot", async () => {
    const { user } = await open();
    await nav(user, "More"); await press(user, "Building configuration");
    await form(user, "Add facility", { Name: "Meeting room", Type: "custom", "Residents can book it": true });
    await form(user, "Add group of units", { Name: "Ground floor", U1: true, U2: true });
    expect(screen.getByText(/Ground floor.*U1, U2/)).toBeInTheDocument();
    await nav(user, "Maintenance"); await press(user, "Bookings and parking");
    await form(user, "Booking hours", { Facility: "Meeting room", "Opens at (hour)": "9", "Closes at (hour)": "20", "Longest booking in hours": "2", "Bookings for one unit in 7 days": "2" });
    await form(user, "Add parking spot", { Name: "P-7", Unit: "U5" });
    expect(screen.getByText("P-7")).toBeInTheDocument();
    await as("own5"); await nav(user, "Maintenance"); await press(user, "Bookings and parking");
    expect(screen.queryByRole("button", { name: "Booking hours" })).not.toBeInTheDocument();
    await press(user, /^Book \(/);
    expect(screen.getByRole("button", { name: /^Cancel the booking/ })).toBeInTheDocument();
  }, 40000);
  it("supplier with a checked certificate, quote request, and a quote from a document", async () => {
    const { user, container } = await open();
    await nav(user, "Quotes");
    await form(user, "Add supplier", { Name: "Synthetic Paint Co.", "Categories, separated by commas": "painting" });
    await form(user, "Approve or suspend a supplier", { Supplier: "Synthetic Paint Co.", Decision: "Approved" }, false); // no checked certificate yet
    await user.click(screen.getByRole("button", { name: "Close: Approve or suspend a supplier" }));
    await form(user, "Add certificate", { Supplier: "Synthetic Paint Co.", "Kind of certificate": "insurance", "Reference or note": "INS-1", "Valid until": "2028-01-01", "I checked the document": true });
    await form(user, "Approve or suspend a supplier", { Supplier: "Synthetic Paint Co.", Decision: "Approved" });
    await form(user, "New quote request", { Title: "Stairwell painting", Category: "painting", "Items, one per line: description; quantity; unit": "Walls; 200; m2\nDoors; 8; pcs", "Last day for quotes": "2027-02-20" });
    await user.click(screen.getByRole("button", { name: /Stairwell painting/ }));
    await form(user, "Record an invitation", { Supplier: "Synthetic Paint Co." });
    await form(user, "Enter a received quote", { Supplier: "Synthetic Paint Co.", "Price for: Walls": "900", "Price for: Doors": "100,50", "Reference of the received document": "PDF 12" });
    const r = m().procurement.rfqs("mgr").find((x) => x.title === "Stairwell painting")!;
    expect(r.items).toMatchObject([{ description: "Walls", qty: 200, unit: "m2" }, { description: "Doors", qty: 8 }]);
    expect(m().procurement.quotes("mgr", r.id)).toMatchObject({ sealed: true, count: 1 });
    expect(await violations(container)).toEqual([]);
  }, 40000);
  it("recurring expense, budget, correction of a charge and refund", async () => {
    const { user, container } = await open();
    await nav(user, "Bills"); await press(user, "Expenses");
    await form(user, "Add recurring expense", { Service: "Cleaning", "Amount (EUR)": "45,00", Description: "Window cleaning", "First month": "2027-03", "Last month (optional)": "2027-12" });
    expect(screen.getByText(/Window cleaning.*2027-03/)).toBeInTheDocument();
    await nav(user, "Reports");
    await form(user, "Set the yearly budget", { Year: "2027", "Cleaning": "1500", "Decision reference": "Assembly 3" });
    expect(m().treasury.budgetVsActual("mgr", 2027).find((x) => x.serviceId === "cleaning")?.budgetMinor).toBe(150000);
    await user.click(screen.getByRole("button", { name: "Arrears" }));
    await form(user, "Reminders for a unit", { Unit: "U3", Decision: "Stop reminders" });
    let sent: string[] = [];
    act(() => { sent = m().treasury.sendReminders("mgr", "2027-12-01"); });
    expect(sent).toContain("U5"); expect(sent).not.toContain("U3");
    await nav(user, "Payments");
    await form(user, "Extra charge for a unit", { Unit: "U3", "Amount (EUR)": "12", Reason: "Lost key" });
    const extra = () => store.book().charges("mgr", "U3").filter((x) => x.outstandingMinor === 1200);
    expect(extra()).toHaveLength(1);
    await press(user, "Cancel a charge");
    const sel = within(screen.getByRole("form", { name: "Cancel a charge" }));
    await user.selectOptions(sel.getByLabelText("Unit"), "U3");
    await user.selectOptions(sel.getByLabelText("Charge"), extra()[0]!.id);
    await user.type(sel.getByLabelText("Reason"), "Key found"); await user.click(sel.getByRole("button", { name: "Save" }));
    expect(extra()).toHaveLength(0);
    expect(store.book().reconcile("mgr").ok).toBe(true);
    await form(user, "Pay back a credit", { Unit: "U3", "Amount (EUR)": "5", Reason: "Moving out" }, false); // more than the credit
    expect(await violations(container)).toEqual([]);
  }, 40000);
  it("a resident sees the reminder for the own unit on the bills", async () => {
    const { user } = await open();
    act(() => { m().treasury.sendReminders("mgr", "2027-12-01"); });
    await as("own5"); await nav(user, "Bills");
    expect(screen.getByText(/Reminder.*overdue/)).toBeInTheDocument();
  }, 30000);
  it("reserve, project with milestones and long-term plan", async () => {
    const { user } = await open();
    await nav(user, "Reserves");
    await form(user, "New reserve", { "Greek name": "Βάψιμο", "English name": "Painting", Target: "2000", "First month": "2027-03", "Last month": "2027-12", "Decision reference": "Assembly 4" });
    expect(screen.getByText("Painting", { exact: false, selector: "strong" })).toBeInTheDocument();
    await form(user, "New project", { Name: "Facade", Reserve: "Painting", Contractor: "Synthetic Paint Co.", "Milestones, one per line: name; amount; date": "Scaffold; 500; 2027-05-01\nPaint; 1500,00; 2027-06-01" });
    expect(screen.getByText("Facade")).toBeInTheDocument(); expect(m().funds.projects("mgr").at(-1)?.budgetMinor).toBe(200000);
    await form(user, "Add to the long-term plan", { Name: "New roof", Year: "2031", "Estimated cost": "9000" });
    expect(m().funds.capexByYear("mgr")[2031]).toBeGreaterThanOrEqual(900000);
  }, 40000);
  it("meters and charging sessions; order of managers, exemption and swap", async () => {
    const { user, container } = await open();
    await nav(user, "Energy");
    await form(user, "Add meter", { Name: "Charger 1", Type: "Car charger", Unit: "All units" });
    await form(user, "Add charging session", { Meter: "Charger 1", Unit: "U2", kWh: "14", Date: "2027-02-05" });
    expect(screen.getByText(/U2: 14 kWh/)).toBeInTheDocument();
    await nav(user, "Manager rotation");
    await form(user, "Change the order of managers", { "Order of units, separated by commas": "U2, U1, U3, U4", "Months of a term": "6", "Decision reference": "Assembly 5" });
    expect(m().rotation.view("mgr").policy).toMatchObject({ termMonths: 6, sequence: ["U2", "U1", "U3", "U4"] });
    await form(user, "Swap two units", { "First unit": "U2", "Second unit": "U4", "Decision reference": "Letter 1" });
    expect(m().rotation.view("mgr").policy.sequence).toEqual(["U4", "U1", "U3", "U2"]);
    await form(user, "Free a unit from the duty", { Unit: "U1", Reason: "Illness" }, false); // needs an end date or "for good"
    await form(user, "Free a unit from the duty", { "Until (empty means for good only with the box below)": "2028-01-01" });
    expect(screen.getByText(/U1.*2028-01-01/)).toBeInTheDocument();
    expect(await violations(container)).toEqual([]);
  }, 40000);
  it("the months to choose follow the date of the building, not a fixed list", async () => {
    const { user } = await open();
    await nav(user, "Bills"); await press(user, "Expenses");
    const opts = within(screen.getByLabelText("Month")).getAllByRole("option").map((o) => o.textContent);
    expect(opts).toEqual(expect.arrayContaining(["2026-02", "2027-02", "2027-08"]));
    expect(monthsAround("2029-12-05")).toEqual(expect.arrayContaining(["2028-12", "2029-12", "2030-06"]));
  });
  it("the manager reviews an awarded supplier once", async () => {
    const { user } = await open();
    act(() => { const p = m().procurement, r = p.rfqs("mgr")[0]!; p.close("mgr", r.id); p.requestAward("mgr", r.id, p.compare("mgr", r.id).rows[0]!.quoteId, "x"); p.approveAward("vot", r.id); });
    await nav(user, "Quotes");
    await form(user, "Review the supplier", { "Score from 1 to 5": "9", Comment: "Good" }, false);
    await form(user, "Review the supplier", { "Score from 1 to 5": "4" });
    await form(user, "Review the supplier", { "Score from 1 to 5": "5", Comment: "Again" }, false);
  }, 30000);
  it("a document gets a new version and the old one stays; the order of managers follows the units", async () => {
    const { user } = await open();
    await nav(user, "Documents");
    const pdf = (t: string) => new File([`%PDF-1.4 ${t}`], "plan.pdf", { type: "application/pdf" });
    await user.type(screen.getByLabelText("Title"), "Fire plan"); await user.upload(screen.getByLabelText("File"), pdf("one"));
    await screen.findByText("Fire plan", { selector: "td" });
    await user.selectOptions(screen.getByLabelText("New version of"), "Fire plan"); await user.upload(screen.getByLabelText("File"), pdf("two"));
    await waitFor(() => expect(m().documents.list("mgr").find((d) => d.title === "Fire plan")?.versions).toHaveLength(2));
    expect(m().documents.list("mgr").filter((d) => d.title === "Fire plan")).toHaveLength(1);
    act(() => { m().rotation.setPolicy("mgr", { ...m().rotation.view("mgr").policy, sequence: ["U1", "U2"] }); });
    await nav(user, "Manager rotation"); await press(user, "Update the order after changes of units");
    expect(screen.getByText(/Added: .*U3/)).toBeInTheDocument();
  }, 30000);
  it("a sale, a new tenant and the end of a tenancy; the history stays", async () => {
    const { user, container } = await open();
    await nav(user, "More"); await press(user, "Owners and tenants");
    await user.selectOptions(screen.getByLabelText("Unit"), "U3");
    await form(user, "Record a change of owner", { "From date": "2027-02-01", "New owners, one per line: name; share": "Owner X; 1/2\nOwner Y; 1/3", "Reference of the deed or lease": "Deed 9" }, false); // not 100%
    expect(m().occupancy.history("mgr", "U3").ownerships.some((o) => o.holder === "Owner X")).toBe(false);
    await form(user, "Record a change of owner", { "New owners, one per line: name; share": "Owner X; 1/2\nOwner Y; 50%" });
    expect(m().occupancy.ownersAt("mgr", "U3", "2027-02-01").map((o) => [o.holder, o.num, o.den])).toEqual([["Owner X", 1, 2], ["Owner Y", 50, 100]]);
    await form(user, "Record a new tenant", { "Tenant": "Tenant Z", "From date": "2027-02-05", Cleaning: true });
    expect(m().occupancy.responsibleParty("U3", "cleaning", "2027-02-10")).toBe("tenant");
    await form(user, "End the tenancy", { "Last day plus one": "2027-03-01" });
    expect(m().occupancy.responsibleParty("U3", "cleaning", "2027-03-01")).toBe("owner");
    expect(screen.getByText("Tenant Z")).toBeInTheDocument(); expect(screen.getByText("2027-03-01")).toBeInTheDocument();
    expect(await violations(container)).toEqual([]);
  }, 30000);
  it("an owner sees none of the forms", async () => {
    const { user } = await open("own5");
    for (const t of ["Maintenance", "Reserves", "Energy", "Manager rotation"]) { await nav(user, t); expect(screen.queryByRole("button", { name: /^(Add|New|Change the order|Set the)/ })).not.toBeInTheDocument(); }
  }, 30000);
  it("works in Greek", async () => {
    const { user } = await open("mgr", "el");
    await nav(user, "Αποθεματικά"); await press(user, "Νέο αποθεματικό");
    expect(screen.getByRole("form", { name: "Νέο αποθεματικό" })).toBeInTheDocument();
  });
});
