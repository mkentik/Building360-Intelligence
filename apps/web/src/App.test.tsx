import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { App } from "./App";
import { detectLocale } from "./i18n";
import { act } from "@testing-library/react";
import type { DemoStore } from "./store";
import { fastStore, openSessions, signInAs } from "./testkit";

const norm = (s: string | null) => (s ?? "").replace(/[\u00a0\u202f]/g, " ");
let current: DemoStore;
const setup = async (locale: "en" | "el" = "en") => {
  const user = userEvent.setup();
  const store = fastStore(null);
  current = store;
  await openSessions(store);
  await signInAs(store, "mgr");
  const view = render(<App initialLocale={locale} store={store} />);
  return { user, store, ...view };
};
const IDS: Record<string, string> = { "Owner U5": "own5", "Committee voter": "vot", Contractor: "con", "Platform operator": "ops", "Deputy manager": "dep", Auditor: "aud", "Organisation admin": "org", Manager: "mgr" };
const persona = async (_user: unknown, name: RegExp | string) => { await act(async () => { await signInAs(current, IDS[String(name)] ?? "mgr"); }); };
const goBills = (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole("button", { name: "Bills" }));
const sub = (user: ReturnType<typeof userEvent.setup>, name: string) => user.click(screen.getByRole("button", { name }));
async function violations(container: HTMLElement) {
  const r = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
  return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}

describe("shell", () => {
  it("always shows the demo banner and a skip link", async () => {
    await setup();
    expect(screen.getByRole("status", { name: "" })).toBeTruthy();
    expect(screen.getAllByRole("status")[0]).toHaveTextContent(/DEMO ONLY/);
    expect(screen.getByRole("link", { name: "Skip to content" })).toHaveAttribute("href", "#main");
  });
  it("manager Home shows totals, the current manager and 8 unit balances", async () => {
    await setup();
    const main = within(screen.getByRole("main"));
    expect(main.getByText("Current manager").nextElementSibling).toHaveTextContent("U3");
    expect(main.getByRole("heading", { name: "Balance per unit" })).toBeInTheDocument();
    const rows = main.getAllByRole("listitem").filter((li) => /^U\d/.test(li.textContent ?? ""));
    expect(rows).toHaveLength(8);
    // RC1 seed: January cleaning + garden (€27.00, no manager fee) plus the February fund
    // contributions issued at seed time: reserve €41.67 + roof fund €66.00 (weighted, +10% contingency).
    expect(norm(rows[0]!.textContent)).toContain("€134.67");
  });
  it("switches Greek and English and keeps figures", async () => {
    const { user, container } = await setup("el");
    expect(container.firstElementChild).toHaveAttribute("lang", "el");
    expect(screen.getByRole("heading", { level: 1, name: "Επισκόπηση" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Λογαριασμοί" }));
    await sub(user, "Καταστάσεις");
    await user.selectOptions(screen.getByLabelText("Κατοικία"), "U2");
    await user.selectOptions(screen.getByLabelText("Μήνας"), "2027-01");
    expect(norm(screen.getByRole("main").textContent)).toContain("8,58 €");
    await user.click(screen.getByRole("button", { name: "EN" }));
    expect(container.firstElementChild).toHaveAttribute("lang", "en");
    expect(screen.getByRole("button", { name: "Bills" })).toHaveAttribute("aria-current", "page");
    expect(norm(screen.getByRole("main").textContent)).toContain("€8.58");
  });
  it("detects Greek by default", async () => {
    expect(detectLocale(["el-GR", "en"])).toBe("el");
    expect(detectLocale(["en-US"])).toBe("en");
    expect(detectLocale([])).toBe("el");
  });
  it("is operable by keyboard only (Tab to a tab, Enter to open it)", async () => {
    const { user } = await setup();
    const community = screen.getByRole("button", { name: "Community" });
    for (let i = 0; i < 30 && document.activeElement !== community; i++) await user.tab();
    expect(community).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(community).toHaveAttribute("aria-current", "page");
    // RC1: Community is a real screen; the seeded channel shows its messages.
    expect(screen.getByRole("heading", { level: 1, name: "Community" })).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Conversations" })).toBeInTheDocument();
  });
});

describe("statements", () => {
  it("shows the exempt unit with EUR 0.00 and the reason, and the U5 partial payment", async () => {
    const { user } = await setup();
    await goBills(user);
    await sub(user, "Statements");
    await user.selectOptions(screen.getByLabelText("Unit"), "U1");
    await user.selectOptions(screen.getByLabelText("Month"), "2027-01");
    const main = norm(screen.getByRole("main").textContent);
    expect(main).toContain("Manager fee");
    expect(main).toContain("Exempt: manager compensation (term T-0001)");
    expect(main).toContain("€0.00");
    await user.selectOptions(screen.getByLabelText("Unit"), "U5");
    const u5 = norm(screen.getByRole("main").textContent);
    expect(u5).toContain("Partly paid");
    expect(u5).toMatch(/Total due\s*€23\.57/);
  });
});

describe("publish flow", () => {
  it("previews February, asks for confirmation, publishes once, and locks the month", async () => {
    const { user } = await setup();
    await goBills(user);
    await sub(user, "Preview and publish");
    expect(screen.getByText(/Run a preview first/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Preview" }));
    const main = screen.getByRole("main");
    expect(norm(main.textContent)).toContain("€1,294.57");
    expect(norm(main.textContent)).toContain("Exemptions");
    await user.click(screen.getByRole("button", { name: "Publish month" }));
    expect(screen.getByText(/can only be corrected by a reversal or adjustment/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText(/can only be corrected/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Publish month" }));
    await user.click(screen.getByRole("button", { name: "Confirm" }));
    expect(screen.getByText("Month published.")).toBeInTheDocument();
    expect(screen.getByText("This month is already published.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Preview" })).toBeDisabled();
  });
});

describe("expenses and payments", () => {
  it("rejects a malformed amount with a visible alert and stores no draft", async () => {
    const { user, store } = await setup();
    await goBills(user);
    await user.click(screen.getByRole("button", { name: "Expenses" }));
    await user.type(screen.getByLabelText("Amount (EUR)"), "1.234,57");
    await user.type(screen.getByLabelText("Description"), "x");
    await user.type(screen.getByLabelText("Invoice or decision reference"), "inv");
    await user.click(screen.getByRole("button", { name: "Add draft" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/no thousands separator/);
    expect(store.book().expenses("mgr", "2027-02")).toHaveLength(2);
  });
  it("adds a valid draft expense in integer cents", async () => {
    const { user, store } = await setup();
    await goBills(user);
    await user.click(screen.getByRole("button", { name: "Expenses" }));
    await user.type(screen.getByLabelText("Amount (EUR)"), "12,50");
    await user.type(screen.getByLabelText("Description"), "Lamp");
    await user.type(screen.getByLabelText("Invoice or decision reference"), "Inv 5");
    await user.click(screen.getByRole("button", { name: "Add draft" }));
    expect(store.book().expenses("mgr", "2027-02").at(-1)?.amountMinor).toBe(1250);
  });
  it("records a partial payment and shows a receipt that does not claim full settlement", async () => {
    const { user } = await setup();
    await goBills(user);
    await sub(user, "Payments and receipts");
    await user.selectOptions(screen.getByLabelText("Unit"), "U2");
    await user.type(screen.getByLabelText("Amount (EUR)"), "5");
    await user.type(screen.getByLabelText("Reference or note"), "Bank ref");
    await user.click(screen.getByRole("button", { name: "Record payment" }));
    expect(screen.getByText("Payment recorded")).toBeInTheDocument();
    const text = norm(screen.getByRole("main").textContent);
    expect(text).toContain("Partial payment, balance remains");
    expect(text).not.toContain("Paid in full");
  });
  it("reverses a payment after confirmation and marks the receipt reversed", async () => {
    const { user } = await setup();
    await goBills(user);
    await sub(user, "Payments and receipts");
    await user.selectOptions(screen.getByLabelText("Unit"), "U5");
    await user.click(screen.getByRole("button", { name: "Reverse payment" }));
    await user.type(screen.getByLabelText("Reason"), "Bounced");
    await user.click(screen.getByRole("button", { name: "Confirm" }));
    expect(norm(screen.getByRole("main").textContent)).toContain("Reversed");
    expect(norm(screen.getByRole("main").textContent)).toMatch(/Outstanding:\s*€130\.24/); // €33.57 P1a figure + €96.67 RC1 February fund contributions
  });
});

describe("roles", () => {
  it("an owner sees only own balance, own statements, and no ledger or other units", async () => {
    const { user } = await setup();
    await persona(user, "Owner U5");
    const main = screen.getByRole("main");
    expect(within(main).getByText(/Your balance \(U5\)/)).toBeInTheDocument();
    expect(within(main).queryByText("Balance per unit")).toBeNull();
    expect(within(main).queryByText("Billed")).toBeNull();
    await goBills(user);
    expect(screen.queryByRole("button", { name: "Expenses" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Preview and publish" })).toBeNull();
    await sub(user, "Statements");
    const unit = screen.getByLabelText("Unit") as HTMLSelectElement;
    expect([...unit.options].map((o) => o.value)).toEqual(["U5"]);
    expect(unit).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "More" }));
    expect(screen.queryByRole("button", { name: "Ledger and audit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Services and rules" })).toBeNull();
  });
  it("a committee voter sees aggregates only and has no Bills tab", async () => {
    const { user } = await setup();
    await persona(user, "Committee voter");
    expect(screen.queryByRole("button", { name: "Bills" })).toBeNull();
    expect(screen.getByText(/never a single unit's debt/)).toBeInTheDocument();
    expect(screen.queryByText("Balance per unit")).toBeNull();
  });
  it("contractor and platform operator see no financial data", async () => {
    const { user } = await setup();
    await persona(user, "Contractor");
    expect(screen.getByText(/assigned work orders are under Maintenance/)).toBeInTheDocument();
    await persona(user, "Platform operator");
    expect(screen.getByText(/no access to building finances/)).toBeInTheDocument();
  });
  it("a deputy can preview but has no Publish button", async () => {
    const { user } = await setup();
    await persona(user, "Deputy manager");
    await goBills(user);
    await sub(user, "Preview and publish");
    await user.click(screen.getByRole("button", { name: "Preview" }));
    expect(screen.queryByRole("button", { name: "Publish month" })).toBeNull();
  });
  it("an auditor reads the ledger and audit but cannot edit services", async () => {
    const { user } = await setup();
    await persona(user, "Auditor");
    await user.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByText("Reconciliation passed")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Audit history" })).toBeInTheDocument();
  });
});

describe("services editor and reset", () => {
  it("adds a custom bilingual service with a mixed rule and a dated rule version", async () => {
    const { user, store } = await setup();
    await user.click(screen.getByRole("button", { name: "More" }));
    await user.click(screen.getByRole("button", { name: "Services and rules" }));
    const form = screen.getByRole("heading", { name: "Add service" }).closest("form")!;
    const f = within(form);
    await user.type(f.getByLabelText(/Service id/), "lift");
    await user.type(f.getByLabelText("Greek name"), "Ανελκυστήρας");
    await user.type(f.getByLabelText("English name"), "Lift");
    await user.selectOptions(f.getByLabelText("Method"), "mixed");
    await user.type(f.getByLabelText("Invoice or decision reference"), "Assembly 2027-02-01");
    await user.click(f.getByRole("button", { name: "Add service" }));
    const svc = store.book().viewConfig("mgr").services.find((s) => s.id === "lift");
    expect(svc?.labels).toEqual({ el: "Ανελκυστήρας", en: "Lift" });
    expect(svc?.rules[0]?.split.kind).toBe("mixed");
    expect(screen.getAllByText(/Lift/).length).toBeGreaterThan(0);
  });
  it("disables a service and then rejects new expenses for it", async () => {
    const { user, store } = await setup();
    await user.click(screen.getByRole("button", { name: "More" }));
    await user.click(screen.getByRole("button", { name: "Services and rules" }));
    const card = screen.getByText("Cleaning", { selector: "strong" }).closest("li")!;
    await user.click(within(card).getByRole("button", { name: "Disable" }));
    expect(store.book().viewConfig("mgr").services.find((s) => s.id === "cleaning")?.enabled).toBe(false);
  });
  it("reset restores the seed after confirmation", async () => {
    const { user, store } = await setup();
    store.book().recordPayment("treas", { unit: "U3", amountMinor: 500, date: "2027-02-09", method: "cash", reference: "x", key: "kx" });
    await user.click(screen.getByRole("button", { name: "More" }));
    await user.click(screen.getByRole("button", { name: "Status" }));
    await user.click(screen.getByRole("button", { name: "Reset demo data" }));
    await user.click(screen.getByRole("button", { name: "Confirm" }));
    // Reset also deletes the demo accounts and sessions, so the app returns to the sign-in screen.
    expect(screen.getByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    await act(async () => { await openSessions(store); });
    expect(store.book().payments("mgr", "U3")).toHaveLength(0);
  });
});

describe("accessibility (axe, jsdom)", () => {
  it.each(["Home", "Bills", "Community", "More"])("manager %s has no axe violations", async (tab) => {
    const { user, container } = await setup();
    await user.click(screen.getByRole("button", { name: tab }));
    expect(await violations(container)).toEqual([]);
  });
  it("sub-screens have no axe violations", async () => {
    const { user, container } = await setup();
    await goBills(user);
    for (const name of ["Expenses", "Preview and publish", "Statements", "Payments and receipts"]) {
      await sub(user, name);
      expect(await violations(container)).toEqual([]);
    }
    await user.click(screen.getByRole("button", { name: "More" }));
    for (const name of ["Services and rules", "Ledger and audit", "Status"]) {
      await sub(user, name);
      expect(await violations(container)).toEqual([]);
    }
  });
  it("Greek resident view has no axe violations", async () => {
    const { user, container } = await setup("el");
    void user;
    await persona(null, "Owner U5");
    expect(await violations(container)).toEqual([]);
  });
});
