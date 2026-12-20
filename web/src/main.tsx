import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { Capacitor } from "@capacitor/core";
import { AuthProvider } from "./auth";
import { App } from "./App";
import { registerServiceWorker } from "./registerSW";
// Fonts are bundled with the app (no Google Fonts request): keeps visitor IPs
// away from a third party and works offline inside the native app.
import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/500.css";
import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource/ibm-plex-sans/700.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/ibm-plex-mono/600.css";
import "@fontsource/archivo/400.css";
import "@fontsource/archivo/800.css";
import "./index.css";

// Native-only setup: mark the document so CSS can add safe-area insets, and let
// the status bar overlay the WebView (the header reserves space for it via the
// safe-area padding). No-ops on the web.
if (Capacitor.isNativePlatform()) {
  document.documentElement.classList.add("native");
  void import("@capacitor/status-bar").then(({ StatusBar, Style }) => {
    StatusBar.setOverlaysWebView({ overlay: true }).catch(() => {});
    StatusBar.setStyle({ style: Style.Dark }).catch(() => {}); // Style.Dark = light status-bar text, for the night header
  }).catch(() => {});
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <App />
      </AuthProvider>
    </BrowserRouter>
  </React.StrictMode>,
);

// Installable-PWA / offline support for the web build (no-op in the native app
// and in development). Keeps the app openable from a cold start without network.
registerServiceWorker();

// Hide the native splash once the first frame has painted, so the brand splash
// covers the few seconds of WebView + bundle startup instead of a blank screen.
if (Capacitor.isNativePlatform()) {
  void import("@capacitor/splash-screen").then(({ SplashScreen }) => {
    requestAnimationFrame(() => setTimeout(() => void SplashScreen.hide().catch(() => {}), 0));
  }).catch(() => {});
}
