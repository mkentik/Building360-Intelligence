import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";

const isTest = Boolean(process.env["VITEST"]);

export default defineConfig({
  plugins: [
    react(),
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
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test-setup.ts"],
    css: false,
  },
});
