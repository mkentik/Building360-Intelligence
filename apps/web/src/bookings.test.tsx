import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, expect, it } from "vitest";
import { Book, BuildingConfig, Maintenance } from "@b360/domain";
import { App } from "./App";
import { createProductionStore, type ProductionStore } from "./productionStore";
import { FakeConnect, FakeResidents } from "./testkit-connect";
import { FakeServer } from "./testkit-prod";

const O = "11111111-1111-1111-1111-111111111111", B = "b1", PW = "Correct-Horse-9";
function world() {
  const srv = new FakeServer();
  srv.buildings.push({ orgId: O, id: B, name: "Synthetic building" });
  for (const id of ["mgr", "own"]) srv.addUser({ id, email: `${id}@example.invalid`, password: PW, secret: "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP", verified: true });
  srv.grant({ userId: "mgr", orgId: O, buildingId: B, role: "manager" });
  srv.grant({ userId: "own", orgId: O, buildingId: B, role: "owner", unit: "U1" });
  const book = Book.create({ orgId: O, buildingId: B, name: "Synthetic building", units: [1, 2].map((n) => ({ code: `U${n}`, ownerLabel: `Owner ${n}`, weights: { mil: 500 } })), memberships: [{ userId: "mgr", role: "manager", validFrom: "2020-01-01" }] }, () => "2025-01-01T10:00:00.000Z");
  const id = new BuildingConfig(book).addFacility("mgr", { kind: "custom", name: "Meeting room", active: true, optional: true, bookable: true }).id;
  new Maintenance(book).setBookingRule("mgr", id, { openHour: 9, closeHour: 12, maxHours: 2, maxPerUnitPerWeek: 3 });
  srv.books.set(`${O}/${B}`, [{ version: 1, snapshot: JSON.parse(JSON.stringify({ ...book.snapshot(), memberships: [] })) as never }]);
  const fr = new FakeResidents(srv, O, B);
  fr.facilities = [{ id, name: "Meeting room", open: 9, close: 12, maxHours: 2, perWeek: 3 }];
  return { srv, fc: new FakeConnect(srv, O, B), fr, id };
}
type W = ReturnType<typeof world>;
const open: ProductionStore[] = [];
const signed = async (w: W, id: string) => {
  const s = createProductionStore({ backend: w.fr.attachTo(w.fc.attachTo(w.srv.backend())), pollMs: 0, socket: w.fc.socket }); open.push(s);
  await s.signIn(`${id}@example.invalid`, PW, w.srv.code(`${id}@example.invalid`)); await waitFor(() => expect(s.connect?.()?.state).toBe("ready")); return s;
};
const resident = async (w: W) => {
  const user = userEvent.setup();
  render(<App store={await signed(w, "own")} initialLocale="en" />);
  await user.click(await screen.findByRole("button", { name: /^Units and announcements/ }));
  return { user, box: await screen.findByRole("region", { name: "Bookings" }) };
};
const manager = async (w: W) => {
  const user = userEvent.setup();
  render(<App store={await signed(w, "mgr")} initialLocale="en" />);
  await user.click((await screen.findAllByRole("button", { name: /^Maintenance/ }))[0] as HTMLElement);
  await user.click(await screen.findByRole("button", { name: "Bookings and parking" }));
  return { user, box: await screen.findByRole("region", { name: "Bookings" }) };
};
afterEach(() => { cleanup(); for (const s of open.splice(0)) s.signOut(); });

it("a resident books a free time with the keyboard, sees it and cancels it", async () => {
  const w = world(), { user, box } = await resident(w);
  await within(box).findByLabelText("Date");
  await user.selectOptions(within(box).getByLabelText("From (hour)"), "10");
  await user.selectOptions(within(box).getByLabelText("Hours"), "2");
  within(box).getByRole("button", { name: "Book" }).focus();
  await user.keyboard("{Enter}");
  await waitFor(() => expect(w.fr.bookings).toMatchObject([{ facility: w.id, unit: "U1", from: 10, to: 12, by: "own", status: "confirmed" }]));
  const mine = await within(box).findByRole("list", { name: "My bookings" });
  expect(mine.textContent).toContain("10:00");
  const r = await axe.run(document.body, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
  expect(r.violations.map((v) => v.id)).toEqual([]);
  await user.click(within(mine).getByRole("button", { name: /^Cancel the booking/ }));
  await waitFor(() => expect(w.fr.bookings[0]?.status).toBe("cancelled"));
  await waitFor(() => expect(within(box).queryByRole("list", { name: "My bookings" })).toBeNull());
});

it("a taken time is shown without the unit, and a refusal says why", async () => {
  const w = world();
  w.fr.bookings.push({ id: "x", facility: w.id, unit: "U2", day: w.fr.today, from: 9, to: 10, by: "someone", status: "confirmed", note: null });
  const { user, box } = await resident(w);
  const taken = await within(box).findByRole("list", { name: "Taken times" });
  expect(taken.textContent).toContain("09:00");
  expect(box.textContent).not.toContain("U2");
  w.fr.refuse = "SLOT_TAKEN";
  await user.click(within(box).getByRole("button", { name: "Book" }));
  expect((await within(box).findByRole("alert")).textContent).toMatch(/taken/i);
});

it("a second press after a lost answer makes one booking", async () => {
  const w = world(), { user, box } = await resident(w);
  await within(box).findByLabelText("Date");
  w.fr.loseAnswer = true;
  await user.click(within(box).getByRole("button", { name: "Book" }));
  await within(box).findByRole("alert");
  await user.click(within(box).getByRole("button", { name: "Book" }));
  await within(box).findByRole("status");
  expect(w.fr.bookings).toHaveLength(1);
});

it("the management cancels with a reason on the server, and the resident reads it", async () => {
  const w = world();
  w.fr.bookings.push({ id: "x", facility: w.id, unit: "U1", day: w.fr.today, from: 9, to: 10, by: "own", status: "confirmed", note: null });
  const m = await manager(w);
  const list = await within(m.box).findByRole("list", { name: "Taken times" });
  expect(list.textContent).toContain("U1");
  const cancel = within(list).getByRole("button", { name: /^Cancel the booking/ });
  expect((cancel as HTMLButtonElement).disabled).toBe(true);
  await m.user.type(within(m.box).getByLabelText("Reason for a cancellation"), "Repair of the floor");
  await m.user.click(cancel);
  await waitFor(() => expect(w.fr.bookings[0]).toMatchObject({ status: "cancelled", note: "Repair of the floor" }));
  cleanup();
  const r = await resident(w);
  expect((await within(r.box).findByRole("list", { name: "Cancelled by the management" })).textContent).toContain("Repair of the floor");
});

it("in production the management books on the server, not in the book", async () => {
  const w = world(), { user, box } = await manager(w);
  await within(box).findByLabelText("Date");
  await user.selectOptions(within(box).getByLabelText("Unit"), "U2");
  await user.click(within(box).getByRole("button", { name: "Book" }));
  await waitFor(() => expect(w.fr.bookings).toMatchObject([{ unit: "U2", by: "mgr" }]));
  expect(screen.queryByRole("button", { name: /^Book \(/ })).toBeNull();
});

it("a resident sees the own reminder with the overdue amount, and a notice opens it", async () => {
  const w = world(), user = userEvent.setup();
  w.fr.reminders = [{ unit: "U1", at: "2025-03-01T10:00:00Z", overdueMinor: 14000, since: "2025-01-10" }];
  w.fc.notice("own", "reminder", { reminder: "R1" });
  render(<App store={await signed(w, "own")} initialLocale="en" />);
  await user.click(await screen.findByRole("button", { name: /^Notifications \(1\)/ }));
  await user.click(await screen.findByRole("button", { name: /Payment reminder/ }));
  const box = await screen.findByRole("region", { name: "Payment reminder" });
  expect(box.textContent).toMatch(/U1/); expect(box.textContent).toMatch(/140[.,]00/);
});

it("without a reminder there is no reminder section", async () => {
  await resident(world());
  expect(screen.queryByRole("region", { name: "Payment reminder" })).toBeNull();
});

it("the management sees which units were reminded and how many people were told", async () => {
  const w = world(), user = userEvent.setup();
  w.fr.sent = [{ id: "R1", unit: "U1", at: "2025-03-01T10:00:00Z", people: 2 }, { id: "R2", unit: "U2", at: "2025-03-01T10:00:00Z", people: 0 }];
  render(<App store={await signed(w, "mgr")} initialLocale="en" />);
  await user.click((await screen.findAllByRole("button", { name: /^Reports/ }))[0] as HTMLElement);
  const tab = screen.queryByRole("button", { name: /Debt|Aging|Arrears/ }); if (tab) await user.click(tab);
  const list = await screen.findByRole("list", { name: "Reminders sent" });
  expect(list.textContent).toMatch(/U1.*2 people/); expect(list.textContent).toMatch(/U2.*nobody/);
});
