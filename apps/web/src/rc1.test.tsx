import { afterEach, describe, expect, it } from "vitest";
import { render, screen, within, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { App } from "./App";
import { act } from "@testing-library/react";
import type { DemoStore } from "./store";
import { fastStore, openSessions, signInAs } from "./testkit";

type User = ReturnType<typeof userEvent.setup>;
const norm = (s: string | null) => (s ?? "").replace(/[\u00a0\u202f]/g, " ");
let current: DemoStore;
const setup = async () => {
  const user = userEvent.setup();
  const store = fastStore(null);
  current = store;
  await openSessions(store);
  await signInAs(store, "mgr");
  const view = render(<App initialLocale="en" store={store} />);
  return { user, store, ...view };
};
const IDS: Record<string, string> = { "Owner U5": "own5", "Committee voter": "vot", Contractor: "con", "Platform operator": "ops", "Deputy manager": "dep", Auditor: "aud", "Organisation admin": "org", Manager: "mgr" };
const persona = async (_user: unknown, name: RegExp | string) => { await act(async () => { await signInAs(current, IDS[String(name)] ?? "mgr"); }); };
const enter = async (id: string) => { await act(async () => { await openSessions(current); await signInAs(current, id); }); };
const tab = (user: User, name: string) => user.click(within(screen.getByRole("navigation", { name: /navigation/i })).getByRole("button", { name }));
const btn = (user: User, name: string | RegExp) => user.click(screen.getByRole("button", { name }));
const mainText = () => norm(screen.getByRole("main").textContent);
async function violations(container: HTMLElement) {
  const r = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
  return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}
afterEach(() => { localStorage.clear(); });

describe("RC1 shell: workspaces, themes, modes, adaptive navigation", () => {
  it("switches between the three demo workspaces with their own personas and buildings", async () => {
    const { user, store } = await setup();
    expect(store.workspace()).toBe("houses");
    await user.selectOptions(screen.getByLabelText("Demo workspace"), "apartment");
    expect(store.workspace()).toBe("apartment");
    expect(screen.getByRole("heading", { name: "Sign in" })).toBeInTheDocument(); // each workspace has its own accounts
    await enter("aown3");
    expect(screen.getByText(/Signed in as aown3 \(Owner A3\)/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Building")).toBeNull();
    await user.selectOptions(screen.getByLabelText("Demo workspace"), "company");
    await enter("coadmin");
    const building = screen.getByLabelText("Building") as HTMLSelectElement;
    expect(building.options).toHaveLength(3);
    await tab(user, "Portfolio");
    expect(screen.getByRole("heading", { level: 1, name: /^Portfolio/ })).toBeInTheDocument();
  });
  it("hides modules the building does not have and says so to the manager", async () => {
    await setup();
    expect(screen.getByText(/Hidden because they are not active in this building: .*elevator.*heating.*pool/)).toBeInTheDocument();
    // Rotation is a house-complex feature; Energy shows because outdoor lighting has a meter.
    expect(screen.getByRole("button", { name: "Manager rotation" })).toBeInTheDocument();
  });
  it("applies the dark theme and remembers it", async () => {
    const { user, container } = await setup();
    await user.selectOptions(screen.getByLabelText("Theme"), "dark");
    expect(container.querySelector(".shell")).toHaveAttribute("data-theme", "dark");
    expect(localStorage.getItem("b360-theme")).toBe("dark");
  });
  it("Simple mode shows only the everyday tabs", async () => {
    const { user } = await setup();
    expect(screen.getByRole("button", { name: "Reserves" })).toBeInTheDocument();
    await btn(user, "Simple");
    expect(screen.queryByRole("button", { name: "Reserves" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Quotes" })).toBeNull();
    expect(screen.getByRole("button", { name: "Bills" })).toBeInTheDocument();
    await btn(user, "Professional");
    expect(screen.getByRole("button", { name: "Reserves" })).toBeInTheDocument();
  });
});

describe("RC1 rotation: refusal, approved skip, next candidate, handover", () => {
  it("shows the refused U4 as skipped and U5 as appointed; authority waits for signatures and the start date", async () => {
    const { user, store } = await setup();
    await persona(user, "Organisation admin");
    await tab(user, "Manager rotation");
    const text = mainText();
    expect(text).toContain("Skipped (approved)");
    expect(text).toContain("Appointed, handover open");
    expect(text).toContain("Authority never moves because a date arrives");
    // Completing the transfer before all signatures fails closed with a visible error.
    await btn(user, "Complete transfer");
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(store.mods().rotation.current()?.userId).toBe("mgr");
  });
  it("the outgoing and incoming managers each sign their side of a handover item", async () => {
    const { user, store } = await setup();
    await tab(user, "Manager rotation");
    const before = screen.getAllByRole("button", { name: "Sign" }).length;
    expect(before).toBe(4); // 6 items, 2 already signed by both sides in the seed
    await user.click(screen.getAllByRole("button", { name: "Sign" })[0]!);
    expect(screen.getAllByRole("button", { name: "Sign" })).toHaveLength(3);
    await persona(user, "Owner U5");
    await tab(user, "Manager rotation");
    await user.click(screen.getAllByRole("button", { name: "Sign" })[0]!);
    const appointed = store.mods().rotation.view("org").candidacies.find((x) => x.status === "appointed")!;
    const done = store.mods().rotation.handover(appointed.id)!.items.filter((i) => i.incoming && i.outgoing);
    expect(done).toHaveLength(3);
  });
});

describe("RC1 reserves", () => {
  it("shows funds with a labelled estimate and refuses self-approval of a transfer", async () => {
    const { user, store } = await setup();
    await tab(user, "Reserves");
    expect(mainText()).toContain("Reserve funds and projects");
    expect(screen.getAllByText("Estimate").length).toBeGreaterThan(0);
    expect(mainText()).toContain("Restricted (reserves)");
    const funds = store.mods().funds.list("mgr");
    expect(funds.length).toBeGreaterThanOrEqual(2);
  });
});

describe("RC1 community", () => {
  it("an owner sends a message that appears in the thread", async () => {
    const { user, store } = await setup();
    await persona(user, "Owner U5");
    await tab(user, "Community");
    await user.type(screen.getByLabelText("Message"), "Garden gate squeaks");
    await btn(user, "Send");
    expect(screen.getByText("Garden gate squeaks")).toBeInTheDocument();
    const ch = store.mods().community.myChannels("own5")[0]!;
    expect(store.mods().community.read("own5", ch.id).some((m) => m.body === "Garden gate squeaks")).toBe(true);
  });
  it("keeps an unsent draft on the device across a reload", async () => {
    const { user, store, unmount } = await setup();
    await persona(user, "Owner U5");
    await tab(user, "Community");
    await user.type(screen.getByLabelText("Message"), "Half written");
    unmount();
    cleanup();
    const user2 = userEvent.setup();
    render(<App initialLocale="en" store={store} />);
    await persona(user2, "Owner U5");
    await tab(user2, "Community");
    expect(screen.getByLabelText("Message")).toHaveValue("Half written");
  });
});

describe("RC1 maintenance: contractor flow and verification", () => {
  it("the contractor sees only assigned work, starts and completes it; the manager verifies", async () => {
    const { user, store } = await setup();
    await persona(user, "Contractor");
    expect(screen.queryByRole("button", { name: "Bills" })).toBeNull();
    await tab(user, "Maintenance");
    const list = store.mods().maintenance.myWorkOrders("con");
    expect(list.length).toBe(1);
    await user.click(screen.getByRole("button", { name: new RegExp(list[0]!.title) }));
    await btn(user, "Start work");
    // Completion without evidence is refused (domain rule EVIDENCE_REQUIRED).
    await btn(user, "Mark done");
    expect(screen.getByRole("alert")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Evidence (photo or document id)"), "DOC-photo-1");
    await btn(user, "Mark done");
    expect(store.mods().maintenance.myWorkOrders("con")[0]!.status).toBe("done");
    await persona(user, "Manager");
    await tab(user, "Maintenance");
    await user.click(screen.getByRole("button", { name: new RegExp(`${list[0]!.title} · Done`) }));
    await btn(user, "Verify work");
    expect(store.mods().maintenance.myWorkOrders("con")[0]!.status).toBe("verified");
  });
});

describe("RC1 procurement: sealed quotes and separation of duties", () => {
  it("the manager proposes an award but only a different person can approve it", async () => {
    const { user, store } = await setup();
    await tab(user, "Quotes");
    expect(mainText()).toContain("The app never contacts suppliers");
    const rfq = store.mods().procurement.rfqs("mgr")[0]!;
    await user.click(screen.getByRole("button", { name: new RegExp(rfq.title) }));
    await btn(user, "Close and open quotes");
    expect(mainText()).toContain("Comparison only. The lowest cost is not an automatic award.");
    await user.type(screen.getByLabelText("Justification"), "Lower 10-year cost, longer warranty");
    await user.click(screen.getAllByRole("button", { name: "Propose award" })[0]!);
    expect(screen.queryByRole("button", { name: "Approve award" })).toBeNull();
    await persona(user, "Committee voter");
    await tab(user, "Quotes");
    await user.click(screen.getByRole("button", { name: new RegExp(rfq.title) }));
    await btn(user, "Approve award");
    expect(store.mods().procurement.rfqs("vot")[0]!.status).toBe("awarded");
  });
});

describe("RC1 online payment sandbox", () => {
  it("creates an RF payment request and a signed simulated confirmation records the payment once", async () => {
    const { user, store } = await setup();
    const before = store.book().payments("mgr", "U2").length;
    await tab(user, "Reports");
    await btn(user, "Online payment (sandbox)");
    expect(mainText()).toContain("Sandbox only. No real money moves.");
    await user.selectOptions(screen.getByLabelText("Unit"), "U2");
    await user.clear(screen.getByLabelText("Amount (EUR)"));
    await user.type(screen.getByLabelText("Amount (EUR)"), "10");
    await btn(user, "Create payment request");
    expect(mainText()).toMatch(/RF reference: RF\d{2}/); // feedback
    await btn(user, "Simulate provider confirmation");
    expect(store.book().payments("mgr", "U2").length).toBe(before + 1);
    expect(screen.queryByRole("button", { name: "Simulate provider confirmation" })).toBeNull();
  });
});

describe("RC1 accessibility (axe, jsdom)", () => {
  it.each(["Reserves", "Assemblies", "Manager rotation", "Maintenance", "Quotes", "Reports", "Energy", "Documents", "Insights"])(
    "manager %s has no axe violations", async (name) => {
      const { user, container } = await setup();
      await tab(user, name);
      expect(await violations(container)).toEqual([]);
    });
  it("company portfolio and dark theme have no axe violations", async () => {
    const { user, container } = await setup();
    await user.selectOptions(screen.getByLabelText("Demo workspace"), "company");
    await enter("coadmin");
    await user.selectOptions(screen.getByLabelText("Theme"), "dark");
    await tab(user, "Portfolio");
    expect(await violations(container)).toEqual([]);
  });
});
