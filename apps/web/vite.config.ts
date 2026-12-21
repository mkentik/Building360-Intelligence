import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";
import type { Plugin } from "vite";

const isTest = Boolean(process.env["VITEST"]);

/** Content Security Policy for the built app only (the dev server needs an inline React refresh script).
 *  Same origin only: no external scripts, styles, fonts, images or network calls. frame-ancestors needs an HTTP header and is set by the host. */
export const CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self'", "img-src 'self' data: blob:", "font-src 'self'",
  "connect-src 'self'", "worker-src 'self'", "manifest-src 'self'", "object-src 'none'", "base-uri 'self'", "form-action 'self'",
].join("; ");
const cspPlugin = (): Plugin => ({
  name: "b360-csp",
  apply: "build",
  transformIndexHtml: (html) => html.replace('<meta charset="UTF-8" />', `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`),
});

export default defineConfig({
  plugins: [
    react(),
    cspPlugin(),
    // App-shell precache only. No runtime caching of data: offline financial state is out of scope (PRODUCT.md).
    ...(isTest
      ? []
      : [
          VitePWA({
            registerType: "prompt",
            includeAssets: ["icon.svg"],
            manifest: {
              name: "Building360 Intelligence (DEMO)",
              short_name: "Building360",
              description: "Demo only. Synthetic data. Not a production application.",
              lang: "el",
              start_url: "/",
              display: "standalone",
              theme_color: "#0f766e",
              background_color: "#f8fafc",
              icons: [{ src: "icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" }],
            },
            workbox: { globPatterns: ["**/*.{js,css,html,svg}"], navigateFallback: "index.html" },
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
