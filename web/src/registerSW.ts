import { Capacitor } from "@capacitor/core";

/**
 * Register the service worker so the installed web app opens offline from a cold
 * start (app shell + reference data served from the cache when the network is
 * gone), and so pilots can add it to the Home Screen as a standalone PWA.
 *
 * Deliberately a no-op in two cases:
 *  - the native iOS app, which already bakes the whole bundle into the IPA and
 *    needs no cache layer (a service worker there would only add confusion);
 *  - development, where the Vite dev server serves modules directly and a cached
 *    shell would mask code changes.
 *
 * `registerType: "autoUpdate"` in the Vite config means a new deployment takes
 * over on the next load without a prompt.
 */
export function registerServiceWorker(): void {
  if (Capacitor.isNativePlatform()) return;
  if (!import.meta.env.PROD) return;
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  void import("virtual:pwa-register")
    .then(({ registerSW }) => {
      registerSW({ immediate: true });
    })
    .catch(() => {
      // A failed registration must never break the app; online use is unaffected.
    });
}
