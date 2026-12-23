import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";
import type { Plugin } from "vite";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const isTest = Boolean(process.env["VITEST"]);
/** `VITE_APP_MODE=production` builds the production client: the demo module is replaced by an empty stub, so no demo data or password is bundled. */
const production = process.env["VITE_APP_MODE"] === "production" && !isTest;
/** The folder of the web address, for example "/Building360-Intelligence/" on GitHub Pages. The apps and an own domain use "/". */
const base = process.env["B360_BASE"] || "/";
if (!/^\/([A-Za-z0-9._-]+\/)*$/.test(base)) throw new Error("B360_BASE must start and end with /");

/** Content Security Policy for the built app only (the dev server needs an inline React refresh script).
 *  Same origin only: no external scripts, styles, fonts, images or network calls. frame-ancestors needs an HTTP header and is set by the host. */
export const cspFor = (backendOrigin?: string): string => [
  "default-src 'self'", "script-src 'self'", "style-src 'self'", "img-src 'self' data: blob:", "font-src 'self'",
  `connect-src 'self'${backendOrigin ? ` ${backendOrigin} ${backendOrigin.replace(/^http/, "ws")}` : ""}`, "worker-src 'self'", "manifest-src 'self'", "object-src 'none'", "base-uri 'self'", "form-action 'self'",
].join("; ");
/** Demo: same origin only. Production: the same plus exactly one server, the Supabase project from VITE_SUPABASE_URL (https, and wss for Realtime). */
const backendOrigin = (): string | undefined => {
  if (!production) return undefined;
  try { const u = new URL(process.env["VITE_SUPABASE_URL"] ?? ""); return u.protocol === "https:" || /^(127\.0\.0\.1|localhost)$/.test(u.hostname) ? u.origin : undefined; } catch { return undefined; }
};
export const CSP = cspFor(backendOrigin());
/** Production only: the push part of the service worker, and the same policy in the header file (a header without the server would block it). */
const pushPlugin = (): Plugin => ({
  name: "b360-push",
  apply: "build",
  generateBundle() { if (production) this.emitFile({ type: "asset", fileName: "push-sw.js", source: readFileSync(new URL("./src/push-sw.js", import.meta.url), "utf8") }); },
  writeBundle(o) {
    const f = join(o.dir ?? "", "_headers");
    if (production && existsSync(f)) writeFileSync(f, readFileSync(f, "utf8").replace(/Content-Security-Policy: .*/, `Content-Security-Policy: ${CSP}; frame-ancestors 'none'`));
  },
});
const cspPlugin = (): Plugin => ({
  name: "b360-csp",
  apply: "build",
  transformIndexHtml: (html) => {
    const withCsp = html.replace('<meta charset="UTF-8" />', `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`);
    return production ? withCsp.replace("Building360 Intelligence (DEMO)", "Building360 Intelligence").replace("<title>", `<meta name="robots" content="noindex, nofollow" />\n    <title>`) : withCsp;
  },
});

export default defineConfig({
  base,
  resolve: { alias: { "@demo-ui": fileURLToPath(new URL(production ? "./src/demo-ui.stub.tsx" : "./src/demo-ui.tsx", import.meta.url)) } },
  plugins: [
    react(),
    cspPlugin(),
    pushPlugin(),
    // App-shell precache only. No runtime caching of data: offline financial state is out of scope (PRODUCT.md).
    ...(isTest
      ? []
      : [
          VitePWA({
            registerType: "prompt",
            includeAssets: ["icon.svg", "icon-192.png", "icon-512.png", "badge.png"],
            manifest: {
              name: production ? "Building360 Intelligence" : "Building360 Intelligence (DEMO)",
              short_name: "Building360",
              description: production ? "Residential building management." : "Demo only. Synthetic data. Not a production application.",
              lang: "el",
              start_url: base,
              display: "standalone",
              theme_color: "#0f766e",
              background_color: "#f8fafc",
              icons: [{ src: "icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" }, { src: "icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" }, { src: "icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" }],
            },
            workbox: { globPatterns: ["**/*.{js,css,html,svg}"], globIgnores: ["push-sw.js"], navigateFallback: "index.html", ...(production ? { importScripts: ["push-sw.js"] } : {}) },
          }),
        ]),
  ],
  build: {
    // Vendor code in its own file: the app chunk stays small and the vendor file is cached across releases.
    rolldownOptions: { output: { codeSplitting: { groups: [{ name: "react-vendor", test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ }] } } },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test-setup.ts"],
    css: false,
  },
});
