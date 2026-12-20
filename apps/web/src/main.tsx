import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { resolveMode } from "./mode";
import "./styles.css";

const mode = resolveMode(import.meta.env["VITE_APP_MODE"] as string | undefined);
const root = document.getElementById("root");
if (!root) throw new Error("root element missing");

createRoot(root).render(
  <StrictMode>
    {mode.ok ? <App /> : <p role="alert" style={{ padding: 16 }}>{mode.reason}</p>}
  </StrictMode>,
);
