import type { ConnectClient } from "./connectClient";

/** "native": an Android or iOS package without its own push settings (Firebase or Apple keys of the owner). It cannot receive with the app closed. */
export type PushState = "unsupported" | "native" | "install" | "denied" | "off" | "on";
interface NativeState { configured: boolean; on: boolean; denied: boolean }
/** The Android part: packaging/mobile/android/app/src/push. It exists only in the staging and production packages. */
export interface NativePush {
  state(): Promise<NativeState>;
  /** Asks for the permission and returns the address of this device. */
  register(): Promise<{ token: string | null; denied: boolean }>;
  /** Deletes the address at Google, so nothing can arrive any more. Returns the old address. */
  unregister(): Promise<{ token: string | null }>;
  token(): Promise<{ token: string | null }>;
  tidy(o: { unread: number[] }): Promise<void>;
  takeLink(): Promise<{ url: string | null }>;
  addListener(event: "link" | "token", fn: (e: { url?: string }) => void): unknown;
}
const cap = () => (window as { Capacitor?: { isNativePlatform?: () => boolean; Plugins?: { B360Push?: NativePush } } }).Capacitor;
const isNative = () => Boolean(cap()?.isNativePlatform?.());
export const nativePush = (): NativePush | null => (isNative() ? cap()?.Plugins?.B360Push ?? null : null);
/** The choice "keep notifications on this device after I sign out". Off unless the person turns it on. */
const KEEP = "b360-push-keep";
export const keepsPush = (): boolean => { try { return localStorage.getItem(KEEP) === "1"; } catch { return false; } };
export const setKeepsPush = (on: boolean): void => { try { if (on) localStorage.setItem(KEEP, "1"); else localStorage.removeItem(KEEP); } catch { /* storage blocked: the safe default stays */ } };
const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.userAgent.includes("Macintosh") && navigator.maxTouchPoints > 1);
const installed = () => window.matchMedia?.("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
const bytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));
const worker = async (): Promise<ServiceWorkerRegistration | null> => (await navigator.serviceWorker?.getRegistration()) ?? null;

export async function pushState(): Promise<PushState> {
  const n = nativePush();
  if (n) { const s = await n.state(); return !s.configured ? "native" : s.denied ? "denied" : s.on ? "on" : "off"; }
  if (isNative()) return "native";
  if (isIos() && !installed()) return "install"; // Apple gives Web Push only to an app on the Home Screen (iOS 16.4 or later)
  if (!("PushManager" in window) || !("Notification" in window) || !("serviceWorker" in navigator)) return "unsupported";
  if (Notification.permission === "denied") return "denied";
  const r = await worker();
  if (!r) return "unsupported";
  return Notification.permission === "granted" && (await r.pushManager.getSubscription()) ? "on" : "off";
}
const register = async (c: ConnectClient, s: PushSubscription) => {
  const j = s.toJSON();
  await c.addDevice("webpush", s.endpoint, j.keys?.["p256dh"] ?? "", j.keys?.["auth"] ?? "", navigator.platform || "web");
};
/** Must run inside a tap or click: the browser asks for permission. */
export async function turnOn(c: ConnectClient): Promise<PushState> {
  await leaving;
  const n = nativePush();
  if (n) {
    const r = await n.register();
    if (r.denied) return "denied";
    if (!r.token) return "native";
    await c.addDevice("fcm", r.token, null, null, "Android");
    return "on";
  }
  if ((await Notification.requestPermission()) !== "granted") return "denied";
  const key = await c.pushKey();
  const r = await navigator.serviceWorker.ready;
  if (!key) return "unsupported";
  const old = await r.pushManager.getSubscription();
  await register(c, old ?? await r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) }));
  return "on";
}
export async function turnOff(c: ConnectClient): Promise<PushState> {
  const n = nativePush();
  if (n) { const { token } = await n.token(); if (token) await c.removeDevice(token); await n.unregister(); return "off"; }
  const s = await (await worker())?.pushManager.getSubscription();
  if (s) { await c.removeDevice(s.endpoint); await s.unsubscribe(); }
  return "off";
}
let leaving: Promise<void> = Promise.resolve();
/**
 * Sign-out: this device stops receiving, unless the person chose otherwise. Two independent steps, so one is enough: the server
 * forgets the device, and the device gives up its address at the push service. The second one also works without a connection to the server.
 */
export function leaveDevice(remove: (endpoint: string) => Promise<void>): Promise<void> {
  if (keepsPush()) return Promise.resolve();
  const wait = (p: Promise<unknown>) => Promise.race([p, new Promise((r) => setTimeout(r, 4000))]).catch(() => undefined);
  leaving = (async () => {
    const n = nativePush();
    if (n) { const { token } = await n.token(); if (token) { await wait(remove(token)); await n.unregister(); } await n.tidy({ unread: [] }); return; }
    const r = await worker();
    const s = await r?.pushManager?.getSubscription();
    if (s) { await wait(remove(s.endpoint)); await s.unsubscribe(); }
    await tidy(new Set(), 0); // nothing of this person stays on the screen of the device
  })().catch(() => undefined);
  return leaving;
}
/** After sign-in: this device now belongs to this person. It also repairs an address that the browser changed. */
export async function claimDevice(c: ConnectClient): Promise<void> {
  await leaving;
  if ((await pushState()) !== "on") return;
  const n = nativePush();
  if (n) { const { token } = await n.token(); if (token) await c.addDevice("fcm", token, null, null, "Android"); return; }
  const s = await (await worker())?.pushManager.getSubscription();
  if (s) await register(c, s);
}
/** Removes shown notifications of something that was read, and sets the number on the app icon where the system has one. */
export async function tidy(unreadIds: ReadonlySet<number>, count: number): Promise<void> {
  const n = nativePush();
  if (n) { await n.tidy({ unread: [...unreadIds] }); return; }
  const nav = navigator as { setAppBadge?: (n: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
  await (count > 0 ? nav.setAppBadge?.(count) : nav.clearAppBadge?.())?.catch(() => undefined);
  // The service worker does it in one line with the notifications that arrive (see push-sw.js). Without a worker that answers, the page does it.
  const r = await worker();
  if (r?.active && await new Promise<boolean>((done) => {
    const ch = new MessageChannel();
    const late = setTimeout(() => done(false), 4000);
    ch.port1.onmessage = () => { clearTimeout(late); ch.port1.close(); done(true); };
    r.active?.postMessage({ b360tidy: [...unreadIds] }, [ch.port2]);
  })) return;
  for (const n of (await r?.getNotifications?.()) ?? []) { const id = /^n([0-9]+)$/.exec(n.tag)?.[1]; if (id && !unreadIds.has(Number(id))) n.close(); }
}
