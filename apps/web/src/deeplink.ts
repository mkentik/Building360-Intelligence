import { useSyncExternalStore } from "react";
import { parseLink, type DeepLink } from "@b360/domain";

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
  navigator.serviceWorker?.addEventListener("message", (e: MessageEvent) => { const go = (e.data as { b360go?: unknown } | null)?.b360go; if (typeof go === "string") openLink(go); });
}
export const useLink = (): DeepLink | null => useSyncExternalStore((f) => { listeners.add(f); return () => listeners.delete(f); }, () => current);
