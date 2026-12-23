import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { Maintenance, Procurement } from "@b360/domain";
import { App } from "./App";
import type { DemoStore } from "./store";
import { modsFor } from "./mods";
import { fastStore, openSessions, signInAs } from "./testkit";

type User = ReturnType<typeof userEvent.setup>;
let store: DemoStore;
const open = async (who = "mgr", locale: "en" | "el" = "en") => {
  const user = userEvent.setup();
  store = fastStore(null);
  await openSessions(store); await signInAs(store, who);
  return { user, ...render(<App initialLocale={locale} store={store} />) };
};
const as = async (who: string) => { await act(async () => { await openSessions(store); await signInAs(store, who); }); };
const tab = (u: User, name: string) => u.click(within(screen.getByRole("navigation", { name: /navigation|Πλοήγηση/i })).getByRole("button", { name }));
const press = (u: User, name: string | RegExp) => u.click(screen.getByRole("button", { name }));
const fill = async (u: User, label: string | RegExp, v: string) => { const el = screen.getByLabelText(label); await u.clear(el); if (v) await u.type(el, v); };
const pick = (u: User, label: string | RegExp, v: string) => u.selectOptions(screen.getByLabelText(label), v);
const violations = async (el: HTMLElement) => (await axe.run(el, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } })).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html.slice(0, 120)).join(" | ")}`);
const month = () => store.book().currentDate.slice(0, 7);
afterEach(() => { cleanup(); localStorage.clear(); });

describe("automations", () => {
  it("a manager writes a rule, sees what it would do, agrees, and gets the drafts", async () => {
    const { user, container } = await open();
    await tab(user, "More"); await press(user, "Automations");
    expect(screen.getByText(/run only when a person presses/)).toBeInTheDocument();
    act(() => { store.book().addRecurring("mgr", { serviceId: "cleaning", amountMinor: 1000, description: "Extra cleaning (synthetic)", startsMonth: month() }); });
    const before = store.book().expenses("mgr", month()).length;
    // The rule of the demo already does the same work on day 1.
    await fill(user, "Name of the rule", "Drafts again"); await fill(user, "Day of the month (1 to 28)", "1");
    await user.click(screen.getByLabelText("A person must agree before the step happens"));
    await press(user, "Add rule");
    expect(screen.getByText(/do the same work/)).toBeInTheDocument();
    const list = screen.getByRole("list", { name: "What happens now" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(store.book().expenses("mgr", month())).toHaveLength(before); // the preview wrote nothing
    await user.click(screen.getByRole("button", { name: "Turn off: Recurring drafts on the 1st" }));
    expect(screen.queryByText(/do the same work/)).not.toBeInTheDocument();
    await press(user, "Run the due rules now");
    expect(store.book().expenses("mgr", month())).toHaveLength(before);
    await press(user, "Agree: Drafts again");
    expect(store.book().expenses("mgr", month()).length).toBeGreaterThan(before);
    expect(screen.queryByRole("button", { name: "Agree: Drafts again" })).not.toBeInTheDocument();
    expect(await violations(container)).toEqual([]);
  }, 30000);
  it("changes a rule, keeps the old version and brings it back", async () => {
    const { user } = await open();
    await tab(user, "More"); await press(user, "Automations");
    await press(user, "Change: Recurring drafts on the 1st");
    await fill(user, "Name of the rule", "Drafts on day 9"); await fill(user, "Day of the month (1 to 28)", "9");
    await press(user, "Save the change");
    expect(screen.getByText("Drafts on day 9")).toBeInTheDocument();
    await press(user, "Bring back version 1: Recurring drafts on the 1st");
    expect(screen.getByText("Recurring drafts on the 1st")).toBeInTheDocument();
    expect(screen.getByText(/Version 3/)).toBeInTheDocument();
  }, 30000);
  it("is not shown to a treasurer or an owner", async () => {
    const { user } = await open("own5");
    await tab(user, "More");
    expect(screen.queryByRole("button", { name: "Automations" })).not.toBeInTheDocument();
  });
});

describe("maintenance and quotes", () => {
  it("records running hours, shows the history and retires an asset with a reason", async () => {
    const { user, container } = await open();
    await tab(user, "Maintenance"); await press(user, "Equipment");
    await user.click(screen.getByText("Hours and retirement: Irrigation pump"));
    const card = within(screen.getByText("Hours and retirement: Irrigation pump").closest("li") as HTMLElement);
    await user.clear(card.getByLabelText("Running hours")); await user.type(card.getByLabelText("Running hours"), "5000");
    await user.click(card.getByRole("button", { name: "Save reading" }));
    expect(card.getByText(/5000 h \(\+/)).toBeInTheDocument();
    await user.type(card.getByLabelText("Reason for the retirement"), "Replaced (synthetic)");
    await user.click(card.getByRole("button", { name: "Retire asset" }));
    const pump = () => new Maintenance(store.book()).assets("mgr").find((a) => a.name === "Irrigation pump");
    expect(pump()?.status).toBe("retired");
    expect(screen.getByText(/Retired .*Replaced \(synthetic\)/)).toBeInTheDocument();
    expect(await violations(container)).toEqual([]);
  }, 30000);
  it("an owner cancels their own booking, and sees no button on the booking of another unit", async () => {
    const { user } = await open("own5");
    act(() => { const g = modsFor(store.book()).config; g.setFacilityActive("mgr", g.view().facilities.find((f) => f.kind === "pool")!.id, true); });
    await tab(user, "Maintenance"); await press(user, "Bookings and parking");
    await fill(user, "Date", "2027-02-20"); await press(user, /^Book \(/);
    await press(user, /^Cancel the booking 2027-02-20/);
    expect(screen.queryByText(/2027-02-20 10:00/)).not.toBeInTheDocument();
    await press(user, /^Book \(/);
    await as("own2"); await tab(user, "Maintenance"); await press(user, "Bookings and parking");
    expect(screen.getByText(/2027-02-20 10:00/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Cancel the booking/ })).not.toBeInTheDocument();
  }, 30000);
  it("the manager opens a dispute; another person decides it", async () => {
    const { user, container } = await open();
    act(() => {
      const p = new Procurement(store.book()), r = p.rfqs("mgr")[0]!;
      p.close("mgr", r.id);
      p.requestAward("mgr", r.id, p.compare("mgr", r.id).rows[0]!.quoteId, "Lowest total cost (synthetic)");
      p.approveAward("vot", r.id);
    });
    await tab(user, "Quotes");
    await fill(user, "What went wrong", "Two visits were missed (synthetic)"); await press(user, "Open a dispute");
    expect(screen.getByText(/Two visits were missed/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Accept the dispute" })).not.toBeInTheDocument();
    expect(await violations(container)).toEqual([]);
    await as("vot"); await tab(user, "Quotes");
    await press(user, "Accept the dispute");
    expect(screen.getByRole("alert")).toHaveTextContent(/REQUIRED/);
    await fill(user, "Decision", "Two extra visits"); await press(user, "Accept the dispute");
    expect(screen.getByText(/Two extra visits/)).toBeInTheDocument();
  }, 30000);
});
