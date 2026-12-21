import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { resolveMode } from "./mode";
import { openSecureStorage, setSecureStorage } from "./secureStorage";
import { createDemoStore } from "./store";
import "./styles.css";

const mode = resolveMode(import.meta.env["VITE_APP_MODE"] as string | undefined);
const root = document.getElementById("root");
if (!root) throw new Error("root element missing");

async function start(el: HTMLElement) {
  const r = createRoot(el);
  if (!mode.ok) { r.render(<p role="alert" style={{ padding: 16 }}>{mode.reason}</p>); return; }
  // Encrypted storage first: nothing sensitive is read or written before the key is ready.
  const secure = await openSecureStorage(localStorage);
  setSecureStorage(secure);
  const store = createDemoStore(secure);
  r.render(<StrictMode><App store={store} /></StrictMode>);
}
void start(root);
