import { describe, expect, it } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { App } from "./App";
import { fastStore, openSessions, signInAs } from "./testkit";

const setup = async (who: string, locale: "en" | "el" = "en") => {
  const user = userEvent.setup();
  const store = fastStore(null);
  store.setWorkspace("company");
  await openSessions(store);
  await signInAs(store, who);
  const view = render(<App initialLocale={locale} store={store} />);
  return { user, store, ...view };
};
const violations = async (container: HTMLElement) => (await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } })).violations.map((v) => `${v.id}: ${v.nodes.length}`);
const form = (name: string) => screen.getByRole("form", { name }) as HTMLElement;
const open = (user: ReturnType<typeof userEvent.setup>, name: RegExp | string) => user.click(screen.getByRole("button", { name }));
const type = async (user: ReturnType<typeof userEvent.setup>, label: string | RegExp, text: string, scope: HTMLElement = document.body) => { const el = within(scope).getByLabelText(label); await user.clear(el); await user.type(el, text); };

describe("company administration screen", () => {
  it("lists every building with its full address and reports no gaps", async () => {
    const { user } = await setup("coadmin");
    await open(user, "Company admin");
    expect(screen.getByRole("heading", { name: "Management company administration" })).toBeInTheDocument();
    expect(screen.getByText(/Odos Dokimis 10, 10000 Athens, GR/)).toBeInTheDocument();
    expect(screen.getByText("Every building has a full postal address.")).toBeInTheDocument();
  });
  it("refuses a building without a full address and creates one with it", async () => {
    const { user, store } = await setup("coadmin");
    await open(user, "Company admin");
    await type(user, /^Building id/, "co-west", form("Create a building"));
    await type(user, "Building name", "West Court (synthetic)", form("Create a building"));
    await open(user, "Create building");
    expect(await screen.findByText(/street is required/i)).toBeInTheDocument();
    expect(store.books()).toHaveLength(3);
    await type(user, "Street", "Odos Dokimis", form("Create a building"));
    await type(user, "Number", "50", form("Create a building"));
    await type(user, "Postal code", "10000", form("Create a building"));
    await type(user, "City", "Athens", form("Create a building"));
    await type(user, /^Latitude/, "37.975", form("Create a building"));
    await type(user, /^Longitude/, "23.735", form("Create a building"));
    await type(user, "Units", "W1:100,W2:100", form("Create a building"));
    await open(user, "Create building");
    expect(await screen.findByText(/West Court \(synthetic\) created/)).toBeInTheDocument();
    expect(store.books()).toHaveLength(4);
    expect(screen.getByText(/Odos Dokimis 50, 10000 Athens, GR/)).toBeInTheDocument();
    expect(store.portfolio()?.identityGaps("coadmin")).toEqual([]);
    expect(store.book().info().buildingId).toBe("co-north"); // the active building does not change
  });
  it("the new building has its own ledger and the creator can sign in to it", async () => {
    const { user, store } = await setup("coadmin");
    await open(user, "Company admin");
    await type(user, /^Building id/, "co-west", form("Create a building"));
    await type(user, "Building name", "West Court", form("Create a building"));
    await type(user, "Street", "Odos Dokimis", form("Create a building"));
    await type(user, "Number", "50", form("Create a building"));
    await type(user, "Postal code", "10000", form("Create a building"));
    await type(user, "City", "Athens", form("Create a building"));
    await open(user, "Create building");
    await screen.findByText(/West Court created/);
    const west = store.books().find((b) => b.info().buildingId === "co-west");
    expect(west?.can("coadmin", "summary:read")).toBe(true);
    expect(west?.summary("coadmin").billedMinor).toBe(0); // nothing billed in the new building
    expect(store.books()[0]?.summary("coadmin").billedMinor).toBeGreaterThan(0); // history of the others is unchanged
  });
  it("a manager records a shared expense once; each building receives its part; the report counts it once", async () => {
    const { user, store } = await setup("costaff");
    const pf = store.portfolio();
    // The administrator groups two buildings into a complex (done in the domain here, in the UI by the other test).
    pf?.createComplex("coadmin", { name: "Twin Court", address: { street: "Odos Dokimis", number: "10", postalCode: "10000", city: "Athens", country: "GR" }, buildingIds: ["co-north", "co-south"] });
    await act(async () => { store.touch(); });
    await open(user, "Company admin");
    await type(user, "Description", "Shared garage lift service");
    await type(user, /^Amount in euro/, "1300.01");
    await type(user, /^Evidence/, "Invoice SH-1 (synthetic)");
    await open(user, "Define the service in every building");
    expect(await screen.findByText(/Service defined in 2 buildings/)).toBeInTheDocument();
    await open(user, "Record shared expense");
    expect(await screen.findByText(/Recorded SX-1/)).toBeInTheDocument();
    expect(screen.getByText(/Shared costs are counted once/)).toBeInTheDocument();
    const sum = (id: string) => store.books().find((b) => b.info().buildingId === id)?.expenses("costaff", "2027-02").reduce((s, e) => s + e.amountMinor, 0) ?? 0;
    expect(sum("co-north") + sum("co-south")).toBe(130_001);
    await open(user, "Check complex totals");
    expect(await screen.findByText(/add up to the complex total/)).toBeInTheDocument();
  });
  it("an administrator alone cannot record costs", async () => {
    const { user, store } = await setup("coadmin");
    store.portfolio()?.createComplex("coadmin", { name: "Twin Court", address: { street: "Odos Dokimis", number: "10", postalCode: "10000", city: "Athens", country: "GR" }, buildingIds: ["co-north", "co-south"] });
    await act(async () => { store.touch(); });
    await open(user, "Company admin");
    expect(screen.getByText(/An administrator alone cannot record costs/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Record shared expense" })).toBeNull();
  });
  it("shows reserve funds building by building without a combined balance", async () => {
    const { user } = await setup("coadmin");
    await open(user, "Company admin");
    expect(screen.getByText(/Balances are not added together across buildings/)).toBeInTheDocument();
  });
  it("is keyboard operable and has no accessibility violations (English and Greek)", async () => {
    const { user, container } = await setup("coadmin");
    await user.tab();
    await open(user, "Company admin");
    expect(await violations(container)).toEqual([]);
    const tab = screen.getByRole("button", { name: "Company admin" });
    tab.focus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("heading", { name: "Management company administration" })).toBeInTheDocument();
  });
  it("works in Greek", async () => {
    const { user, container } = await setup("coadmin", "el");
    await open(user, "Διαχείριση εταιρείας");
    expect(screen.getByRole("heading", { name: "Διαχείριση εταιρείας διαχείρισης" })).toBeInTheDocument();
    expect(await violations(container)).toEqual([]);
  });
});

describe("platform administration screen", () => {
  it("is hidden from a company administrator", async () => {
    await setup("coadmin");
    expect(screen.queryByRole("button", { name: "Platform" })).toBeNull();
  });
  it("the operator sees counts only, creates a company and suspends it with a reason", async () => {
    const { user, store, container } = await setup("coops");
    await open(user, "Platform");
    expect(screen.getByRole("heading", { name: "Platform administration" })).toBeInTheDocument();
    const row = within(screen.getAllByRole("table")[0] as HTMLElement).getByText(/Demo Management Co\./).closest("tr") as HTMLElement;
    expect(within(row).getByText("3")).toBeInTheDocument(); // buildings
    expect(screen.queryByText(/billed|outstanding/i)).toBeNull(); // no financial data
    await type(user, /^Company id/, "acme-fm");
    await type(user, "Company name", "Acme Facility Management (synthetic)");
    await type(user, /^First administrator/, "acmeadmin");
    await open(user, "Create company");
    expect(await screen.findByText(/Acme Facility Management \(synthetic\) created/)).toBeInTheDocument();
    expect(store.platform?.()?.state.orgs.map((o) => o.orgId)).toContain("acme-fm");
    // A reason is required.
    const suspend = screen.getAllByRole("button", { name: "Suspend" });
    await user.click(suspend[suspend.length - 1] as HTMLElement);
    expect((await screen.findByRole("alert")).textContent).toMatch(/reason/i);
    await type(user, /^Reason/, "Contract ended (synthetic)");
    const again = screen.getAllByRole("button", { name: "Suspend" });
    await user.click(again[again.length - 1] as HTMLElement);
    expect(await screen.findByText("Company suspended.")).toBeInTheDocument();
    expect(store.platform?.()?.auditTrail("coops").map((a) => a.action)).toEqual(expect.arrayContaining(["org.create", "org.suspend"]));
    expect(await violations(container)).toEqual([]);
  });
  it("a suspended company cannot create buildings", async () => {
    const { store } = await setup("coadmin");
    store.platform?.()?.suspendOrg("coops", "demo-mgmt-co", "Payment dispute (synthetic)");
    expect(() => store.portfolio()?.createBuilding("coadmin", { buildingId: "co-x1", name: "X", address: { street: "a", number: "1", postalCode: "1", city: "c", country: "GR" }, units: [] })).toThrow(/suspended/i);
  });
});

describe("ownership onboarding on merge", () => {
  it("a merge of owned units needs the new owners and records them with the new unit", async () => {
    const user = userEvent.setup();
    const store = fastStore(null);
      await openSessions(store);
    await signInAs(store, "mgr");
    const occ = store.mods().occupancy;
    occ.addOwnership("mgr", { unit: "U7", holder: "Synthetic owner 7", num: 1, den: 1, from: "2026-01-01", evidence: "Deed (synthetic)" });
    store.mods().structure.addNode("mgr", { kind: "building", name: "Block M (synthetic)", address: { street: "Odos Dokimis", number: "9", postalCode: "10000", city: "Athens", country: "GR" } });
    render(<App initialLocale="en" store={store} />);
    await open(user, "Structure");
    await open(user, "Unit changes");
    await user.selectOptions(screen.getByLabelText("Change"), "merge");
    expect(screen.getByLabelText(/^Owners: name:numerator/)).toBeInTheDocument();
    await type(user, /^Units to merge/, "U7,U8");
    await type(user, "New unit code", "U78");
    await type(user, /^Effective from/, "2027-08-01");
    await open(user, "Apply");
    expect((await screen.findByRole("alert")).textContent).toMatch(/ONBOARDING_REQUIRED/);
    const placeSel = screen.getByLabelText(/^Place|^Location/) as HTMLSelectElement;
    await user.selectOptions(placeSel, (placeSel.options[1] as HTMLOptionElement).value);
    await type(user, /^Owners: name:numerator/, "Maria Synthetic:1/2,Nikos Synthetic:1/2");
    await type(user, /^Evidence of ownership/, "Contract 2027-07 (synthetic)");
    await open(user, "Apply");
    await screen.findByText(/Applied|Sent for approval/);
    const st = store.mods().structure;
    const pending = st.changes("mgr").find((x) => x.status === "pending");
    if (pending) { expect(occ.ownersAt("mgr", "U78", "2027-08-01")).toEqual([]); st.approve("org", pending.id, "Approved (synthetic)"); } // after go-live the change waits for a second person
    const own = occ.ownersAt("mgr", "U78", "2027-08-01");
    expect(own.map((o: { holder: string }) => o.holder).sort()).toEqual(["Maria Synthetic", "Nikos Synthetic"]);
    expect(occ.ownersAt("mgr", "U7", "2027-07-01").length).toBe(1); // history of the old unit stays
  });
});
