import type { ConnectClient } from "./connectClient";

/** "native": inside the Android or iOS package. The system web view has no Web Push; it needs Firebase or Apple keys of the owner. */
export type PushState = "unsupported" | "native" | "install" | "denied" | "off" | "on";
const isNative = () => Boolean((window as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.());
const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.userAgent.includes("Macintosh") && navigator.maxTouchPoints > 1);
const installed = () => window.matchMedia?.("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
const bytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));
const worker = async (): Promise<ServiceWorkerRegistration | null> => (await navigator.serviceWorker?.getRegistration()) ?? null;

export async function pushState(): Promise<PushState> {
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
  if ((await Notification.requestPermission()) !== "granted") return "denied";
  const key = await c.pushKey();
  const r = await navigator.serviceWorker.ready;
  if (!key) return "unsupported";
  const old = await r.pushManager.getSubscription();
  await register(c, old ?? await r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) }));
  return "on";
}
export async function turnOff(c: ConnectClient): Promise<PushState> {
  const s = await (await worker())?.pushManager.getSubscription();
  if (s) { await c.removeDevice(s.endpoint); await s.unsubscribe(); }
  return "off";
}
/** After sign-in: this device now belongs to this person. It also repairs an address that the browser changed. */
export async function claimDevice(c: ConnectClient): Promise<void> {
  if (isNative() || (await pushState()) !== "on") return;
  const s = await (await worker())?.pushManager.getSubscription();
  if (s) await register(c, s);
}
/** Removes shown notifications of something that was read, and sets the number on the app icon where the system has one. */
export async function tidy(unreadIds: ReadonlySet<number>, count: number): Promise<void> {
  const nav = navigator as { setAppBadge?: (n: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
  await (count > 0 ? nav.setAppBadge?.(count) : nav.clearAppBadge?.())?.catch(() => undefined);
  for (const n of (await (await worker())?.getNotifications?.()) ?? []) { const id = /^n([0-9]+)$/.exec(n.tag)?.[1]; if (id && !unreadIds.has(Number(id))) n.close(); }
}
