import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { clearLink, listenForLinks } from "./deeplink";
import { leaveDevice, pushState, setKeepsPush, turnOff, turnOn, claimDevice, type NativePush } from "./push";
import type { ConnectClient } from "./connectClient";
import { createProductionStore, type ProductionStore } from "./productionStore";
import { FakeConnect } from "./testkit-connect";
import { FakeServer } from "./testkit-prod";

const O = "11111111-1111-1111-1111-111111111111", B = "b1";
const world = () => {
  const srv = new FakeServer();
  srv.buildings.push({ orgId: O, id: B, name: "Synthetic building" });
  srv.addUser({ id: "own", email: "own@example.invalid", password: "Correct-Horse-9", secret: "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP", verified: true });
  srv.grant({ userId: "own", orgId: O, buildingId: B, role: "owner", unit: "U1" });
  return { srv, fc: new FakeConnect(srv, O, B) };
};
const login = async (s: ProductionStore, srv: FakeServer) => { await s.signIn("own@example.invalid", "Correct-Horse-9", srv.code("own@example.invalid")); await waitFor(() => expect(s.connect?.()?.state).toBe("ready")); };

/** A browser with one push subscription. */
const browser = () => {
  let sub: { endpoint: string; unsubscribe: () => Promise<boolean>; toJSON: () => unknown } | null = null;
  const log: string[] = [];
  sub = { endpoint: "https://push.example.invalid/1", unsubscribe: () => { sub = null; log.push("unsubscribe"); return Promise.resolve(true); }, toJSON: () => ({ keys: { p256dh: "k", auth: "a" } }) };
  const shown = [{ tag: "n5", close: () => { log.push("close n5"); } }];
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: { getRegistration: () => Promise.resolve({ pushManager: { getSubscription: () => Promise.resolve(sub) }, getNotifications: () => Promise.resolve(shown) }) } });
  return { log, sub: () => sub };
};
const phone = (configured = true) => {
  const st = { on: false, token: null as string | null, tidied: null as number[] | null, link: null as string | null, fire: (): void => undefined };
  const plugin: NativePush = {
    state: () => Promise.resolve({ configured, on: st.on, denied: false }),
    register: () => { if (!configured) return Promise.resolve({ token: null, denied: false }); st.on = true; st.token = "synthetic-device-address-0001"; return Promise.resolve({ token: st.token, denied: false }); },
    unregister: () => { const token = st.token; st.on = false; st.token = null; return Promise.resolve({ token }); },
    token: () => Promise.resolve({ token: st.token }),
    tidy: (o) => { st.tidied = o.unread; return Promise.resolve(); },
    takeLink: () => { const url = st.link; st.link = null; return Promise.resolve({ url }); },
    addListener: (e, fn) => { if (e === "link") st.fire = () => fn({}); },
  };
  (window as { Capacitor?: unknown }).Capacitor = { isNativePlatform: () => true, Plugins: { B360Push: plugin } };
  return st;
};
const client = () => { const calls: string[] = []; return { calls, c: { addDevice: (p: string, e: string) => { calls.push(`add ${p} ${e}`); return Promise.resolve(); }, removeDevice: (e: string) => { calls.push(`remove ${e}`); return Promise.resolve(); } } as unknown as ConnectClient }; };
afterEach(() => { delete (window as { Capacitor?: unknown }).Capacitor; Reflect.deleteProperty(navigator, "serviceWorker"); setKeepsPush(false); clearLink(); vi.useRealTimers(); });

describe("push and sign-out", () => {
  it("by default sign-out removes the device on the server with the old token, then in the browser, then ends the session", async () => {
    const w = world(); const b = browser(); const order: string[] = [];
    const backend = w.fc.attachTo(w.srv.backend());
    const rpc = backend.connect?.rpc.bind(backend.connect);
    if (!backend.connect || !rpc) throw new Error("no connect");
    backend.connect.rpc = (t, fn, a) => { if (fn === "device_remove") { order.push(`remove ${String(a["p_endpoint"])}`); return Promise.resolve(null); } return rpc(t, fn, a); };
    const out = backend.signOut.bind(backend);
    backend.signOut = (t) => { order.push(`end session, ${b.sub() ? "still subscribed" : "unsubscribed"}`); return out(t); };
    const s = createProductionStore({ backend, pollMs: 0, socket: null, leaveDevice });
    await login(s, w.srv);
    s.signOut();
    expect(s.session()).toBeNull(); // the screen does not wait for the network
    await waitFor(() => expect(order).toEqual(["remove https://push.example.invalid/1", "end session, unsubscribed"]));
    expect(b.log).toEqual(["unsubscribe", "close n5"]);
  });
  it("without a connection the browser still gives up its address", async () => {
    const b = browser();
    await leaveDevice(() => Promise.reject(new Error("offline")));
    expect(b.sub()).toBeNull();
  });
  it("keeps the notifications only after an explicit choice", async () => {
    const b = browser(); setKeepsPush(true);
    const remove = vi.fn(() => Promise.resolve());
    await leaveDevice(remove);
    expect(remove).not.toHaveBeenCalled(); expect(b.sub()).not.toBeNull();
  });
  it("the idle limit found while a screen draws ends the session without a React error and without touching push", async () => {
    const w = world(); let now = Date.now();
    const leave = vi.fn(() => Promise.resolve());
    const s = createProductionStore({ backend: w.fc.attachTo(w.srv.backend()), pollMs: 0, socket: null, now: () => now, leaveDevice: leave });
    await login(s, w.srv);
    render(<App store={s} initialLocale="en" />);
    await screen.findByRole("heading", { name: "Building360 Connect" });
    now += 31 * 60 * 1000;
    act(() => { s.touch(); }); // any redraw after the limit; test-setup fails on "Cannot update a component while rendering"
    await screen.findByLabelText(/^Email/);
    expect(s.endedByTimeout()).toBe(true); expect(leave).not.toHaveBeenCalled();
  });
});

describe("push in the Android package", () => {
  it("registers the device, claims it after sign-in, and removes it", async () => {
    const st = phone(); const { calls, c } = client();
    expect(await pushState()).toBe("off");
    expect(await turnOn(c)).toBe("on");
    await claimDevice(c);
    expect(await turnOff(c)).toBe("off");
    expect(calls).toEqual(["add fcm synthetic-device-address-0001", "add fcm synthetic-device-address-0001", "remove synthetic-device-address-0001"]);
    expect(st.token).toBeNull();
  });
  it("sign-out deletes the address on the phone and clears shown notifications", async () => {
    const st = phone(); const { c } = client(); await turnOn(c);
    const remove = vi.fn(() => Promise.reject(new Error("offline")));
    await leaveDevice(remove);
    expect(remove).toHaveBeenCalledWith("synthetic-device-address-0001"); expect(st.token).toBeNull(); expect(st.tidied).toEqual([]);
  });
  it("a package without Firebase settings says so and never shows a switch that does nothing", async () => {
    phone(false); const { calls, c } = client();
    expect(await pushState()).toBe("native"); expect(await turnOn(c)).toBe("native"); expect(calls).toEqual([]);
  });
  it("a tap on a notification waits for the sign-in and then opens its place", async () => {
    const st = phone(); st.link = `./#go?kind=message&org=${O}&building=${B}`;
    const w = world(); const s = createProductionStore({ backend: w.fc.attachTo(w.srv.backend()), pollMs: 0, socket: null });
    listenForLinks();
    render(<App store={s} initialLocale="en" />);
    expect(await screen.findByText("Sign in to open the notification.")).toBeInTheDocument();
    await login(s, w.srv);
    expect(await screen.findByRole("heading", { name: "Building360 Connect" })).toBeInTheDocument();
    s.signOut();
  });
});
