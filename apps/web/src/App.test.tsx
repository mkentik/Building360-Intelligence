import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "./App";
import { detectLocale } from "./i18n";

const norm = (s: string | null) => (s ?? "").replace(/[\u00a0\u202f]/g, " ");

describe("App shell (demo only)", () => {
  it("always shows the demo banner and a skip link", () => {
    render(<App initialLocale="en" />);
    expect(screen.getByRole("status")).toHaveTextContent(/DEMO ONLY/);
    expect(screen.getByRole("link", { name: "Skip to content" })).toHaveAttribute("href", "#main");
  });

  it("starts on Home with the 8 synthetic houses and the current and next manager", () => {
    render(<App initialLocale="en" />);
    expect(screen.getByRole("heading", { level: 1, name: "What needs action" })).toBeInTheDocument();
    const items = within(screen.getByRole("main")).getAllByRole("listitem");
    expect(items.length).toBe(2 + 8);
    expect(screen.getByText(/1 Jan 2027 until 1 Jan 2028 \(exclusive\)/)).toBeInTheDocument();
  });

  it("Bills tab lists 8 line cards, U1 exempt, and the total is exactly EUR 60.00", async () => {
    const user = userEvent.setup();
    render(<App initialLocale="en" />);
    await user.click(screen.getByRole("button", { name: "Bills" }));
    const rows = within(screen.getByRole("main")).getAllByRole("listitem");
    expect(rows).toHaveLength(9);
    expect(norm(rows[0]!.textContent)).toContain("U1");
    expect(norm(rows[0]!.textContent)).toContain("Exempt (manager)");
    expect(norm(rows[0]!.textContent)).toContain("€0.00");
    expect(norm(rows[1]!.textContent)).toContain("€8.58");
    expect(norm(rows[2]!.textContent)).toContain("€8.57");
    expect(norm(rows[8]!.textContent)).toContain("€60.00");
    expect(screen.getByText(/does not calculate amounts yet/)).toBeInTheDocument();
  });

  it("is operable by keyboard only (Tab to a tab, Enter to open it)", async () => {
    const user = userEvent.setup();
    render(<App initialLocale="en" />);
    const community = screen.getByRole("button", { name: "Community" });
    for (let i = 0; i < 12 && document.activeElement !== community; i++) await user.tab();
    expect(community).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(community).toHaveAttribute("aria-current", "page");
    expect(screen.getByText("No messages yet.")).toBeInTheDocument();
    expect(screen.getByText(/not available in this demo build/)).toBeInTheDocument();
  });

  it("switches between Greek and English and keeps the figures", async () => {
    const user = userEvent.setup();
    const { container } = render(<App initialLocale="el" />);
    expect(container.firstElementChild).toHaveAttribute("lang", "el");
    expect(screen.getByRole("heading", { level: 1, name: "Τι χρειάζεται ενέργεια" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Λογαριασμοί" }));
    expect(norm(screen.getAllByRole("listitem")[1]!.textContent)).toContain("8,58 €");
    await user.click(screen.getByRole("button", { name: "EN" }));
    expect(screen.getByRole("button", { name: "Bills" })).toHaveAttribute("aria-current", "page");
    expect(container.firstElementChild).toHaveAttribute("lang", "en");
  });

  it("states honestly what is not implemented", async () => {
    const user = userEvent.setup();
    render(<App initialLocale="en" />);
    await user.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByText(/demo only \(P0\)/)).toBeInTheDocument();
    expect(screen.getByText(/Not implemented: allocation calculation, payments/)).toBeInTheDocument();
  });
});

describe("detectLocale", () => {
  it("defaults to Greek, uses English only when no Greek is preferred", () => {
    expect(detectLocale([])).toBe("el");
    expect(detectLocale(["fr-FR"])).toBe("el");
    expect(detectLocale(["en-US", "el-GR"])).toBe("el");
    expect(detectLocale(["en-GB"])).toBe("en");
  });
});
