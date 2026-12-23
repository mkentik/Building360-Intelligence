import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Book } from "@b360/domain";
import { App } from "./App";
import { openLink } from "./deeplink";
import { createProductionStore, type ProductionStore } from "./productionStore";
import { openSecureStorage, type KeyProvider } from "./secureStorage";
import { FakeConnect } from "./testkit-connect";
import { PDF } from "./testkit-files";
import { FakeServer } from "./testkit-prod";

const O = "11111111-1111-1111-1111-111111111111";
const B = "b1";
function world() {
  const srv = new FakeServer();
  srv.buildings.push({ orgId: O, id: B, name: "Synthetic building" }, { orgId: O, id: "b2", name: "Second building" });
  for (const id of ["mgr", "own", "ten", "con"]) srv.addUser({ id, email: `${id}@example.invalid`, password: "Correct-Horse-9", secret: "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP", verified: true });
  srv.grant({ userId: "mgr", orgId: O, buildingId: B, role: "manager" });
  srv.grant({ userId: "own", orgId: O, buildingId: B, role: "owner", unit: "U1" });
  srv.grant({ userId: "own", orgId: O, buildingId: "b2", role: "owner", unit: "A1" });
  srv.grant({ userId: "ten", orgId: O, buildingId: B, role: "tenant", unit: "U2" });
  srv.grant({ userId: "con", orgId: O, buildingId: B, role: "contractor" });
  const book = Book.create({ orgId: O, buildingId: B, name: "Synthetic building", units: [{ code: "U1", ownerLabel: "Owner 1", weights: { mil: 1000 } }], memberships: [{ userId: "mgr", role: "manager", validFrom: "2020-01-01" }] }, () => "2027-01-01T10:00:00.000Z");
  srv.books.set(`${O}/${B}`, [{ version: 1, snapshot: JSON.parse(JSON.stringify({ ...book.snapshot(), memberships: [] })) as never }]);
  const fc = new FakeConnect(srv, O, B);
  return { srv, fc };
}
const mk = ({ srv, fc }: ReturnType<typeof world>, extra: { storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">; socket?: null } = {}): ProductionStore =>
  createProductionStore({ backend: fc.attachTo(srv.backend()), pollMs: 0, socket: fc.socket, ...(extra as object) });
const login = async (store: ProductionStore, srv: FakeServer, id: string) => { await store.signIn(`${id}@example.invalid`, "Correct-Horse-9", srv.code(`${id}@example.invalid`)); await waitFor(() => expect(store.connect?.()?.state).toBe("ready")); };
const conn = (s: ProductionStore) => { const c = s.connect?.(); if (!c) throw new Error("no connect"); return c; };
const keys = (): KeyProvider => { let k: CryptoKey | null = null; return { load: () => Promise.resolve(k), save: (x: CryptoKey) => { k = x; return Promise.resolve(); }, remove: () => { k = null; return Promise.resolve(); } }; };

const open: ProductionStore[] = [];
const signed = async (w: ReturnType<typeof world>, id: string, extra?: Parameters<typeof mk>[1]) => { const s = mk(w, extra); open.push(s); await login(s, w.srv, id); return s; };
afterEach(() => { cleanup(); for (const s of open.splice(0)) s.signOut(); });

describe("Connect client", () => {
  it("carries a message between two accounts through the live hint, with sent, delivered and read", async () => {
    const w = world();
    const a = conn(await signed(w, "mgr")); const b = conn(await signed(w, "own"));
    await waitFor(() => expect(b.live()).toBe(true));
    const ch = await a.direct("own");
    await b.sync(); await a.open(ch);
    a.send(ch, "Hello");
    await waitFor(() => expect(b.channels.find((c) => c.id === ch)?.unread).toBe(1)); // no poll and no manual sync
    expect(b.unread()).toBe(1);
    await waitFor(() => expect(a.channels[0]?.members.find((m) => m.userId === "own")?.delivered).toBe(1));
    await b.open(ch); await b.markRead(ch);
    expect(b.unread()).toBe(0);
    await waitFor(() => expect(a.channels[0]?.members.find((m) => m.userId === "own")?.read).toBe(1));
  });
  it("keeps messages written offline, survives a closed app, and sends each one once", async () => {
    const w = world(); const k = keys();
    localStorage.clear();
    const storage = await openSecureStorage(localStorage, k);
    const s1 = mk(w, { storage }); await login(s1, w.srv, "own");
    const ch = await conn(s1).direct("mgr");
    w.fc.down = true;
    conn(s1).send(ch, "Written offline 1"); conn(s1).send(ch, "Written offline 2");
    await waitFor(() => expect(conn(s1).state).toBe("offline"));
    expect(conn(s1).waiting(ch)).toHaveLength(2);
    await storage.flush();
    expect(JSON.stringify({ ...localStorage })).not.toContain("Written offline"); // encrypted on the device
    s1.signOut(); // the app closes
    w.fc.down = false; w.fc.loseAnswer = true; // the server stores the first message but its answer is lost
    const s2 = await signed(w, "own", { storage: await openSecureStorage(localStorage, k) });
    await waitFor(() => expect(w.fc.sends).toBeGreaterThan(0));
    conn(s2).wake();
    await waitFor(() => expect(conn(s2).waiting()).toHaveLength(0), { timeout: 5000 });
    expect(w.fc.msgs.map((m) => m.body)).toEqual(["Written offline 1", "Written offline 2"]);
    expect(w.fc.sends).toBe(3);
  });
  it("another person on the same device never sees or sends the queue", async () => {
    const w = world(); const storage = await openSecureStorage(localStorage, keys());
    const s1 = mk(w, { storage }); await login(s1, w.srv, "own");
    const ch = await conn(s1).direct("mgr");
    w.fc.down = true; conn(s1).send(ch, "Private"); s1.signOut(); w.fc.down = false;
    const s2 = await signed(w, "ten", { storage });
    expect(conn(s2).waiting()).toHaveLength(0);
    expect(w.fc.msgs).toHaveLength(0);
  });
  it("a refused message stays visible with its reason and can be sent again", async () => {
    const w = world(); const c = conn(await signed(w, "own"));
    const ch = await c.direct("mgr");
    w.fc.refuse = "BLOCKED"; c.send(ch, "x");
    await waitFor(() => expect(c.waiting(ch)[0]).toMatchObject({ state: "refused", code: "BLOCKED" }));
    w.fc.refuse = null; c.retry(c.waiting(ch)[0]?.key as string);
    await waitFor(() => expect(c.waiting()).toHaveLength(0));
  });
  it("refuses a wrong file, and a file that changed on the server", async () => {
    const w = world(); const c = conn(await signed(w, "own"));
    const ch = await c.direct("mgr");
    const pdf = PDF;
    await expect(c.attach(ch, new File(["x"], "a.exe", { type: "application/x-msdownload" }))).rejects.toMatchObject({ code: "ATTACHMENT_TYPE" });
    await expect(c.attach(ch, new File(["no pdf"], "a.pdf", { type: "application/pdf" }))).rejects.toMatchObject({ code: "ATTACHMENT_TYPE" });
    await expect(c.attach(ch, new File([new Uint8Array(5 * 1024 * 1024 + 1)], "a.pdf", { type: "application/pdf" }))).rejects.toMatchObject({ code: "ATTACHMENT_SIZE" });
    const active = new File([new TextDecoder().decode(pdf).replace("/Count 0", "/Count 0 /AA << /S /JavaScript >>")], "a.pdf", { type: "application/pdf" });
    await expect(c.attach(ch, active)).rejects.toMatchObject({ code: "ATTACHMENT_UNSAFE" });
    expect(w.fc.files.size).toBe(0); // nothing left the device
    w.fc.verdict = "rejected"; // the server has the last word
    await expect(c.attach(ch, new File([pdf], "a.pdf", { type: "application/pdf" }))).rejects.toMatchObject({ code: "ATTACHMENT_UNSAFE" });
    w.fc.verdict = "clean";
    const f = await c.attach(ch, new File([pdf], "a.pdf", { type: "application/pdf" }));
    expect((await c.file(f)).size).toBe(pdf.length);
    (w.fc.files.get(f.id) as { blob?: Blob }).blob = new Blob(["%PDF-1.4 swapped"]);
    await expect(c.file(f)).rejects.toMatchObject({ code: "FILE_CHANGED" });
  });
  it("a message waits while the server still checks its file, and then goes out", async () => {
    const w = world(); const c = conn(await signed(w, "own"));
    const ch = await c.direct("mgr");
    w.fc.refuse = "ATTACHMENT_PENDING"; c.send(ch, "with a file");
    await waitFor(() => expect(w.fc.sends).toBe(1));
    expect(c.waiting(ch)[0]?.state).toBe("waiting");
    w.fc.refuse = null; c.wake();
    await waitFor(() => expect(c.waiting()).toHaveLength(0));
  });
  it("a server without Connect only hides the module", async () => {
    const w = world(); const s = createProductionStore({ backend: w.srv.backend(), pollMs: 0 }); open.push(s);
    await s.signIn("own@example.invalid", "Correct-Horse-9", w.srv.code("own@example.invalid"));
    expect(s.connect?.()).toBeNull();
    expect(s.inbox()?.mode).toBe("resident");
  });
  it("without the live connection the store asks at each poll", async () => {
    const w = world(); const s = await signed(w, "own", { socket: null });
    const ch = w.fc.channel("direct", null, ["mgr", "own"]);
    w.fc.msgs.push({ id: 1, channel: ch, author: "mgr", authorRole: "manager", authorName: null, at: "2027-01-01T10:00:00Z", key: null, hidden: false, body: "polled", attachments: [] });
    await s.sync();
    await waitFor(() => expect(conn(s).unread()).toBe(1));
  });
});

describe("Connect screens", () => {
  const show = async (w: ReturnType<typeof world>, id: string) => { const s = await signed(w, id); render(<App store={s} initialLocale="en" />); return { s, user: userEvent.setup() }; };
  it("a lost hint does not matter: the store asks again by itself, more often after something happened", async () => {
    const w = world();
    const sa = await signed(w, "mgr"); const a = conn(sa); const b = conn(await signed(w, "own"));
    await waitFor(() => expect(a.live() && b.live()).toBe(true));
    const ch = await a.direct("own"); await b.sync(); await a.sync();
    const real = w.fc.hint.bind(w.fc);
    w.fc.hint = (u, what) => { if (u !== "mgr") real(u, what); }; // everything for the manager gets lost from here
    a.send(ch, "Hello");
    await waitFor(() => expect(b.channels.find((c) => c.id === ch)?.unread).toBe(1));
    const got = () => a.channels[0]?.members.find((m) => m.userId === "own")?.delivered;
    expect(got()).toBe(0);
    await sa.sync(); // the timer of the app
    await waitFor(() => expect(got()).toBe(1));
    const pulls = vi.spyOn(a, "sync");
    for (let i = 0; i < 12; i += 1) a.poll();
    expect(pulls.mock.calls.length).toBeLessThanOrEqual(6); // quiet again: every fourth time only
  });
  it("only a company administrator sets how long messages stay, and must confirm that deletion is final", async () => {
    const w = world();
    w.srv.addUser({ id: "adm", email: "adm@example.invalid", password: "Correct-Horse-9", secret: "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP", verified: true });
    w.srv.grant({ userId: "adm", orgId: O, buildingId: B, role: "manager" });
    const { user } = await show(w, "adm");
    const go = async () => { await user.click(await screen.findByRole("button", { name: /^Messages/ })); await user.click(await screen.findByRole("button", { name: "Reports and usage" })); return screen.findByRole("region", { name: "How long messages stay" }); };
    let box = await go();
    expect(within(box).getByText("Nothing is deleted.")).toBeTruthy();
    expect(within(box).queryByRole("button")).toBeNull();
    w.fc.retention.canChange = true;
    await user.click(screen.getByRole("button", { name: "Notification settings" })); box = await go();
    const save = () => within(box).getByRole<HTMLButtonElement>("button", { name: "Save the periods" });
    await user.type(within(box).getByLabelText(/^Delete conversations/), "20"); expect(save().disabled).toBe(true);
    await user.clear(within(box).getByLabelText(/^Delete conversations/)); await user.type(within(box).getByLabelText(/^Delete conversations/), "365"); expect(save().disabled).toBe(true);
    await user.click(within(box).getByLabelText(/cannot be restored/)); await user.click(save());
    await within(box).findByText("Conversations: 365 days. Files: kept.");
    expect(w.fc.retention).toMatchObject({ messageDays: 365, fileDays: null, hold: false });
  });
  it("a resident writes, searches, reports, mutes, blocks and saves preferences; the page has no accessibility error", async () => {
    const w = world(); const ch = w.fc.channel("building", null, ["mgr", "own", "ten"], "mgr");
    const msg = (id: number, author: string, body: string) => w.fc.msgs.push({ id, channel: ch, author, authorRole: "", authorName: null, at: "2027-01-01T10:00:00Z", key: null, hidden: false, body, attachments: [] });
    msg(1, "mgr", "Lift works on Monday"); msg(2, "ten", "Rude words");
    const { user } = await show(w, "own");
    await user.click(screen.getByRole("button", { name: /Building channel/ }));
    const list = await screen.findByRole("list", { name: "Building channel" });
    await within(list).findByText("Lift works on Monday");
    await waitFor(() => expect(w.fc.chans[0]?.members.get("own")?.read).toBe(2));
    await user.type(screen.getByRole("textbox", { name: "Message" }), "Thank you{Control>}{Enter}{/Control}");
    await within(list).findByText("Thank you");
    await user.click(within(list).getAllByRole("button", { name: "Report" })[1] as HTMLElement);
    await user.type(screen.getByLabelText("Why do you report this message?"), "Insult");
    await user.click(screen.getByRole("button", { name: "Send the report" }));
    await screen.findByText("The management received your report.");
    expect(w.fc.reports).toMatchObject([{ message: 2, reason: "Insult" }]);
    await user.click(screen.getByRole("button", { name: "Mute for 8 hours" }));
    await screen.findByRole("button", { name: "Unmute" });
    await user.type(screen.getByRole("searchbox"), "monday");
    await user.click(screen.getByRole("button", { name: "Search" }));
    await screen.findByText(/1 results/);
    expect((await axe.run(document.body, { rules: { "color-contrast": { enabled: false } } })).violations).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Notification settings" }));
    await user.click(screen.getByRole("checkbox", { name: "New statement of charges" }));
    await user.click(screen.getByRole("checkbox", { name: "Quiet hours" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Saved.");
    expect(w.fc.prefs.get("own")).toMatchObject({ off: ["expense"], quietFrom: "22:00", quietTo: "07:30", preview: false });
    expect(screen.getByText(/cannot receive notifications/)).toBeDefined();
    expect((await axe.run(document.body, { rules: { "color-contrast": { enabled: false } } })).violations).toEqual([]);
  });
  it("the management opens a service channel, hides a reported message, sees the limits and sends an urgent notice", async () => {
    const w = world(); const ch = w.fc.channel("group", "Neighbours", ["ten", "mgr"], "ten");
    w.fc.msgs.push({ id: 1, channel: ch, author: "ten", authorRole: "tenant", authorName: null, at: "2027-01-01T10:00:00Z", key: null, hidden: false, body: "Rude words", attachments: [] });
    w.fc.reports.push({ id: 1, message: 1, reason: "Insult", status: "open" });
    const { user } = await show(w, "mgr");
    await user.click(await screen.findByRole("button", { name: /^Messages/ }));
    await user.click(screen.getByLabelText(/Urgent notice/));
    await user.type(screen.getByLabelText(/Message \(4000/), "Gas smell. Leave the building.");
    const posted = vi.spyOn(w.srv.messages, "push");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(posted).toHaveBeenCalled());
    await user.click(screen.getByRole("button", { name: "Reports and usage" }));
    await user.type(await screen.findByLabelText("Reason of the decision"), "Against the rules");
    await user.click(screen.getByRole("button", { name: "Hide the message" }));
    await screen.findByText(/Hidden/);
    expect(w.fc.msgs[0]).toMatchObject({ hidden: true, body: "" });
    expect(screen.getByText("3 / 5000")).toBeDefined();
    expect((await axe.run(document.body, { rules: { "color-contrast": { enabled: false } } })).violations).toEqual([]);
    await user.click(screen.getByRole("button", { name: /^Conversations/ }));
    await user.click(screen.getByRole("button", { name: "New conversation" }));
    await user.selectOptions(screen.getByLabelText("Type"), "service");
    await user.type(screen.getByLabelText("Name"), "Lift repair");
    await user.click(screen.getByRole("checkbox", { name: "Contractor" }));
    await user.click(screen.getByRole("button", { name: "Open" }));
    await screen.findByRole("heading", { name: /Lift repair/ });
    // The community screen has no second chat.
    await user.click(screen.getByRole("button", { name: "Community" }));
    expect(screen.getByRole("button", { name: "Announcements" }).getAttribute("aria-pressed")).toBe("true");
  });
  it("a contractor signs in and sees only the own channels", async () => {
    const w = world(); w.fc.channel("service", "Lift repair", ["mgr", "con"]); w.fc.channel("group", "Residents only", ["own", "ten"]);
    await show(w, "con");
    expect(await screen.findByRole("button", { name: /Lift repair/ })).toBeDefined();
    expect(screen.queryByText(/Residents only/)).toBeNull();
    expect(screen.queryByText(/Statements|Your units/)).toBeNull();
  });
  it("a tapped notification waits for the sign-in and opens the right building and conversation", async () => {
    const w = world(); const ch = w.fc.channel("direct", null, ["mgr", "own"]);
    w.fc.notice("own", "message", { channel: ch });
    openLink(`#go?kind=message&org=${O}&building=${B}&n=1&channel=${ch}`);
    const s = mk(w); open.push(s);
    render(<App store={s} initialLocale="en" />);
    expect(screen.getByLabelText(/Email/)).toBeDefined();
    await login(s, w.srv, "own");
    expect(await screen.findByRole("heading", { name: /Manager/ })).toBeDefined();
    await waitFor(() => expect(w.fc.notices[0]?.read).toBe(true));
    openLink(`#go?kind=message&org=${O}&building=b2&n=9&thread=`);
    await waitFor(() => expect(screen.getByRole("heading", { name: "Second building" })).toBeDefined());
  });
  it("a manager opens an approval from the list of notifications", async () => {
    const w = world(); w.fc.notice("mgr", "approval", { expense: "E1" });
    const { user } = await show(w, "mgr");
    await user.click(await screen.findByRole("button", { name: "Messages (1)" }));
    await user.click(screen.getByRole("button", { name: "Notifications (1)" }));
    await user.click(screen.getByRole("button", { name: /Open: Something waits/ }));
    await screen.findByRole("heading", { name: "Payments, approvals and cash position" });
  });
  it("when the server is away the finance data is hidden, but messages can be read and written", async () => {
    const w = world(); const ch = w.fc.channel("direct", null, ["mgr", "own"]);
    const { s, user } = await show(w, "mgr");
    w.srv.down = true; w.fc.down = true;
    await s.sync();
    await waitFor(() => expect(screen.getByText(/No connection. You can write/)).toBeDefined());
    expect(screen.queryByRole("button", { name: "Payments" })).toBeNull();
    await user.click(screen.getByRole("button", { name: /Owner U1/ }));
    await user.type(screen.getByRole("textbox", { name: "Message" }), "Later");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(screen.getByText("Waiting for the connection")).toBeDefined();
    w.srv.down = false; w.fc.down = false;
    await s.sync();
    await waitFor(() => expect(w.fc.msgs).toMatchObject([{ channel: ch, body: "Later" }]));
    expect(s.status()).toBe("ready");
  });
});
