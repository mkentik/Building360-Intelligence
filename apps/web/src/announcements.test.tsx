import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, expect, it } from "vitest";
import { Book } from "@b360/domain";
import { App } from "./App";
import { createProductionStore, type ProductionStore } from "./productionStore";
import { FakeConnect, FakeResidents } from "./testkit-connect";
import { FakeServer } from "./testkit-prod";

const O = "11111111-1111-1111-1111-111111111111", B = "b1", PW = "Correct-Horse-9";
const ANN = (id: string, x: object = {}) => ({ id, title: `Title ${id}`, body: `Body ${id}`, at: "2025-01-01T10:00:00Z", by: "mgr", audience: "all", requireConfirm: false, confirmedBy: [], pinned: false, ...x });
function world(list: object[]) {
  const srv = new FakeServer();
  srv.buildings.push({ orgId: O, id: B, name: "Synthetic building" });
  for (const id of ["mgr", "own"]) srv.addUser({ id, email: `${id}@example.invalid`, password: PW, secret: "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP", verified: true });
  srv.grant({ userId: "mgr", orgId: O, buildingId: B, role: "manager" });
  srv.grant({ userId: "own", orgId: O, buildingId: B, role: "owner", unit: "U1" });
  const book = Book.create({ orgId: O, buildingId: B, name: "Synthetic building", units: [{ code: "U1", ownerLabel: "Owner 1", weights: { mil: 1000 } }], memberships: [{ userId: "mgr", role: "manager", validFrom: "2020-01-01" }] }, () => "2025-01-01T10:00:00.000Z");
  const snap = JSON.parse(JSON.stringify({ ...book.snapshot(), memberships: [] })) as { ext?: Record<string, unknown> };
  snap.ext = { ...snap.ext, community: { channels: [], messages: [], reports: [], blocks: {}, mutes: {}, incidents: [], polls: [], bookings: [], resources: [], announcements: list, ...((snap.ext?.["community"] as object | undefined) ?? {}), } };
  (snap.ext["community"] as { announcements: object[] }).announcements = list;
  srv.books.set(`${O}/${B}`, [{ version: 1, snapshot: snap as never }]);
  return { srv, fc: new FakeConnect(srv, O, B), fr: new FakeResidents(srv, O, B) };
}
type W = ReturnType<typeof world>;
const open: ProductionStore[] = [];
const signed = async (w: W, id: string) => {
  const s = createProductionStore({ backend: w.fr.attachTo(w.fc.attachTo(w.srv.backend())), pollMs: 0, socket: w.fc.socket }); open.push(s);
  await s.signIn(`${id}@example.invalid`, PW, w.srv.code(`${id}@example.invalid`)); await waitFor(() => expect(s.connect?.()?.state).toBe("ready")); return s;
};
afterEach(() => { cleanup(); for (const s of open.splice(0)) s.signOut(); });

it("a resident reads the announcements of the management and confirms with the keyboard", async () => {
  const w = world([ANN("A1", { requireConfirm: true }), ANN("A2", { audience: "tenants" }), ANN("A3", { draft: true })]), user = userEvent.setup();
  render(<App store={await signed(w, "own")} initialLocale="en" />);
  await user.click(await screen.findByRole("button", { name: /^Units and announcements/ }));
  const box = await screen.findByRole("region", { name: "Announcements" });
  expect(await within(box).findByText("Body A1")).toBeTruthy();
  expect(within(box).queryByText("Body A2")).toBeNull();
  expect(within(box).queryByText("Body A3")).toBeNull();
  within(box).getByRole("button", { name: /I have read/ }).focus();
  await user.keyboard("{Enter}");
  await waitFor(() => expect(w.fr.confirmed).toEqual([{ id: "A1", by: "own" }]));
  await waitFor(() => expect(within(box).queryByRole("button", { name: /I have read/ })).toBeNull());
  const r = await axe.run(document.body, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
  expect(r.violations.map((v) => v.id)).toEqual([]);
});

it("a refused confirmation is shown and the button stays", async () => {
  const w = world([ANN("A1", { requireConfirm: true })]), user = userEvent.setup();
  render(<App store={await signed(w, "own")} initialLocale="en" />);
  await user.click(await screen.findByRole("button", { name: /^Units and announcements/ }));
  const box = await screen.findByRole("region", { name: "Announcements" });
  const btn = await within(box).findByRole("button", { name: /I have read/ });
  w.fr.refuse = "NOT_FOUND";
  await user.click(btn);
  expect((await within(box).findByRole("alert")).textContent).not.toBe("");
  expect(within(box).getByRole("button", { name: /I have read/ })).toBeTruthy();
});

it("a notice about an announcement opens the announcements", async () => {
  const w = world([ANN("A1")]), user = userEvent.setup();
  w.fc.notice("own", "announcement", { announcement: "A1" });
  render(<App store={await signed(w, "own")} initialLocale="en" />);
  await user.click(await screen.findByRole("button", { name: /^Notifications \(1\)/ }));
  await user.click(await screen.findByRole("button", { name: /New announcement/ }));
  expect(await screen.findByText("Body A1")).toBeTruthy();
});

it("the management sees how many of how many residents confirmed", async () => {
  const w = world([ANN("A1", { requireConfirm: true })]), user = userEvent.setup();
  w.fr.confirmed.push({ id: "A1", by: "own" });
  render(<App store={await signed(w, "mgr")} initialLocale="en" />);
  await user.click((await screen.findAllByRole("button", { name: /^Community/ }))[0] as HTMLElement);
  expect(await screen.findByText(/1 of 1/)).toBeTruthy();
});
