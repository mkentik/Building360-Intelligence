import { useSyncExternalStore } from "react";
import { parseLink, type DeepLink } from "@b360/domain";
import { nativePush } from "./push";

/** The link of a tapped notification waits here until the person has signed in and used it. */
let current: DeepLink | null = null;
const listeners = new Set<() => void>();
const set = (l: DeepLink | null) => { current = l; for (const f of listeners) f(); };
export const clearLink = () => { if (current) set(null); };
export const openLink = (hash: string) => { const l = parseLink(hash); if (l) set(l); };
const fromAddress = () => {
  if (!location.hash.startsWith("#go?")) return;
  openLink(location.hash);
  history.replaceState(null, "", location.pathname + location.search); // a reload must not open it again
};
export function listenForLinks(): void {
  fromAddress();
  window.addEventListener("hashchange", fromAddress);
  const n = nativePush(); // Android package: a tap gives the link to the plugin
  if (n) {
    const take = () => { void n.takeLink().then((x) => { if (x.url) openLink(x.url.replace(/^\.\//, "")); }).catch(() => undefined); };
    n.addListener("link", take); take();
  }
  navigator.serviceWorker?.addEventListener("message", (e: MessageEvent) => { const go = (e.data as { b360go?: unknown } | null)?.b360go; if (typeof go === "string") openLink(go); });
}
export const useLink = (): DeepLink | null => useSyncExternalStore((f) => { listeners.add(f); return () => listeners.delete(f); }, () => current);
