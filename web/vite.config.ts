import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";

// In development, set VITE_API_PROXY to the URL of a running API (for example a
// Vercel deployment or a local server) and calls to /api are proxied there. In
// production the SPA and the API are served from the same origin, so no proxy
// is needed.
export default defineConfig(({ mode }) => {
  const proxyTarget = process.env.VITE_API_PROXY;
  // VERCEL_ENV ("production" | "preview") is set during the Vercel build; it is
  // baked into the bundle so the app can tell which deployment it is, correctly,
  // regardless of which URL opens it. A local `--mode staging` build (the staging
  // native app) is tagged "preview" so it shows the staging marker; otherwise a
  // local build falls back to "development".
  const deployEnv = process.env.VERCEL_ENV || (mode === "staging" ? "preview" : "development");
  return {
    plugins: [
      react(),
      // Installable PWA + offline cache for the web build. The native app does
      // not register the generated worker (see src/registerSW.ts); it bakes the
      // bundle into the IPA and needs no cache layer.
      VitePWA({
        registerType: "autoUpdate",
        // We register the worker ourselves, guarded for native and dev.
        injectRegister: false,
        includeAssets: [
          "airdeck-mark.svg",
          "apple-touch-icon-180x180.png",
        ],
        manifest: {
          name: "Airdeck Log",
          short_name: "Airdeck",
          description: "EASA/FOCA pilot flight logbook. Log flights offline; they sync when back online.",
          lang: "en",
          start_url: "/",
          scope: "/",
          display: "standalone",
          orientation: "portrait",
          background_color: "#0c1522",
          theme_color: "#0c1522",
          icons: [
            { src: "pwa-192x192.png", sizes: "192x192", type: "image/png", purpose: "any" },
            { src: "pwa-512x512.png", sizes: "512x512", type: "image/png", purpose: "any" },
            { src: "pwa-maskable-512x512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
          ],
        },
        workbox: {
          // Precache the app shell. Reference-data JSON is deliberately excluded
          // (it is large and runtime-cached below), so install stays light.
          globPatterns: ["**/*.{js,css,html,svg,ico,png,woff,woff2}"],
          maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
          navigateFallback: "index.html",
          // API calls must never be answered with the cached HTML shell.
          navigateFallbackDenylist: [/^\/api\//],
          cleanupOutdatedCaches: true,
          clientsClaim: true,
          runtimeCaching: [
            {
              // On-device reference data (airports + aircraft register). Served
              // from the cache once fetched, so a cold offline open still has it
              // even if IndexedDB was evicted. Refreshed when the app updates.
              urlPattern: ({ url }) => url.pathname.includes("/refdata/"),
              handler: "CacheFirst",
              options: {
                cacheName: "airdeck-refdata",
                expiration: { maxEntries: 8, maxAgeSeconds: 60 * 60 * 24 * 180 },
                cacheableResponse: { statuses: [0, 200] },
              },
            },
          ],
        },
        // The dev server serves modules directly; no worker in development.
        devOptions: { enabled: false },
      }),
    ],
    define: {
      __DEPLOY_ENV__: JSON.stringify(deployEnv),
    },
    server: proxyTarget
      ? { proxy: { "/api": { target: proxyTarget, changeOrigin: true, secure: true } } }
      : {},
  };
});
