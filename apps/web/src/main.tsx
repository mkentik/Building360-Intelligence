import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { DEMO_BUILD, defaultStore } from "@demo-ui";
import { App } from "./App";
import { listenForLinks } from "./deeplink";
import { resolveMode } from "./mode";
import { leaveDevice } from "./push";
import { readProdConfig } from "./prodConfig";
import { createProductionStore } from "./productionStore";
import { openSecureStorage, setSecureStorage } from "./secureStorage";
import { createSupabaseBackend } from "./supabaseBackend";
import "./styles.css";

const mode = resolveMode(import.meta.env["VITE_APP_MODE"] as string | undefined);
const root = document.getElementById("root");
if (!root) throw new Error("root element missing");

const refuse = (el: HTMLElement, text: string) => { createRoot(el).render(<p role="alert" style={{ padding: 16 }}>{text}</p>); };

async function start(el: HTMLElement) {
  if (!mode.ok) { refuse(el, mode.reason); return; }
  // The build and the mode must agree. A production bundle has no demo code and a demo bundle never talks to a server.
  if ((mode.mode === "demo") !== DEMO_BUILD) { refuse(el, "This build and APP_MODE do not match. It cannot start."); return; }
  if (mode.mode === "production") {
    // Some hosts cannot send the header "frame-ancestors". Another site must not show the sign-in inside its own page.
    if (window.top !== window.self) { refuse(el, "Open this app in its own window."); return; }
    const cfg = readProdConfig({ url: import.meta.env["VITE_SUPABASE_URL"] as string | undefined, anonKey: import.meta.env["VITE_SUPABASE_ANON_KEY"] as string | undefined });
    if (!cfg.ok) { refuse(el, `This build has no valid server settings (${cfg.reason}). It cannot be used.`); return; }
    listenForLinks();
    // The only data on this device: messages that wait for the network, encrypted with a key that the page cannot read out.
    const storage = await openSecureStorage(localStorage).catch(() => null);
    const store = createProductionStore({ backend: createSupabaseBackend(cfg.config), storage, leaveDevice });
    window.addEventListener("online", () => { void store.sync(); store.connect?.()?.wake(); });
    createRoot(el).render(<StrictMode><App store={store} /></StrictMode>);
    return;
  }
  // Demo: encrypted storage first, so nothing sensitive is read or written before the key is ready.
  setSecureStorage(await openSecureStorage(localStorage));
  createRoot(el).render(<StrictMode><App store={defaultStore()} /></StrictMode>);
}
void start(root);
