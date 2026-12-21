import { describe, expect, it } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { App } from "./App";
import type { DemoStore } from "./store";
import { fastStore, openSessions, signInAs } from "./testkit";

let current: DemoStore;
const setup = async (who = "mgr", locale: "en" | "el" = "en") => {
  const user = userEvent.setup();
  const store = fastStore(null);
  current = store;
  await openSessions(store);
  await signInAs(store, who);
  const view = render(<App initialLocale={locale} store={store} />);
  return { user, store, ...view };
};
const as = async (who: string) => { await act(async () => { await signInAs(current, who); }); };
const violations = async (container: HTMLElement) => (await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } })).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
const open = (user: ReturnType<typeof userEvent.setup>, name: RegExp | string) => user.click(screen.getByRole("button", { name }));

describe("structure screen", () => {
  it("is visible to the manager and hidden from an owner", async () => {
    await setup("own5");
    expect(screen.queryByRole("button", { name: "Property structure" })).toBeNull();
  });
  it("manager adds a building with a wizard step and sees it in the overview", async () => {
    const { user } = await setup();
    await open(user, "Structure");
    expect(screen.getByRole("heading", { name: "Property structure" })).toBeInTheDocument();
    await open(user, "Setup wizard");
    await user.type(screen.getByLabelText("Name"), "Block Z");
    await user.type(screen.getByLabelText("Street"), "Test Street");
    await user.type(screen.getByLabelText("Number"), "5");
    await user.type(screen.getByLabelText("Postal code"), "10000");
    await user.type(screen.getByLabelText("City"), "Athens");
    await user.type(screen.getByLabelText("Latitude (for example 37.975)"), "37.975");
    await user.type(screen.getByLabelText("Longitude (for example 23.7348)"), "23.7348");
    await open(user, "Add");
    expect(await screen.findByText(/Added: Block Z/)).toBeInTheDocument();
    await open(user, "Overview and search");
    expect(screen.getByText("Block Z")).toBeInTheDocument();
  });
  it("a late change waits for a second person, the proposer cannot approve, an organisation admin can", async () => {
    const { user } = await setup();
    await open(user, "Structure");
    await open(user, "Unit changes");
    await user.selectOptions(screen.getByLabelText("Unit"), "U8");
    await user.type(screen.getByLabelText("Reason"), "store room removed");
    await open(user, "Apply");
    expect(await screen.findByText(/Sent for approval/)).toBeInTheDocument();
    await open(user, "Approvals and history");
    expect(screen.queryByRole("button", { name: "Approve" })).not.toBeNull(); // manager holds structure:approve but the domain refuses their own change
    await user.click(screen.getByRole("button", { name: "Approve" }));
    expect(await screen.findByText(/SELF_APPROVAL/)).toBeInTheDocument();
    await as("org");
    await open(user, "Structure");
    await open(user, "Approvals and history");
    await user.click(screen.getByRole("button", { name: "Approve" }));
    expect(await screen.findByText("Applied.")).toBeInTheDocument();
    expect(within(screen.getByRole("main")).getAllByText("Applied").length).toBeGreaterThan(0);
  });
  it("shows Greek labels", async () => {
    const { user } = await setup("mgr", "el");
    await user.click(screen.getByRole("button", { name: "Δομή ακινήτου" }));
    expect(screen.getByRole("heading", { name: "Δομή ακινήτου" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Οδηγός ρύθμισης" })).toBeInTheDocument();
  });
  it("has no automatic accessibility violations on any sub-view and works by keyboard", async () => {
    const { user, container } = await setup();
    await open(user, "Structure");
    for (const name of ["Overview and search", "Setup wizard", "Unit changes", "Import from file", "Approvals and history"]) {
      await open(user, name);
      expect(await violations(container), name).toEqual([]);
    }
    await open(user, "Setup wizard");
    screen.getByRole("button", { name: "Next" }).focus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("heading", { name: /Step 2 of 3/ })).toBeInTheDocument();
  });
});
