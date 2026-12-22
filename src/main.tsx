import React from "react";
import ReactDOM from "react-dom/client";
import { Capacitor } from "@capacitor/core";
import "barefoot-design/styles.css";
import App from "./App";
import { startAppearance } from "./utils/appearance";
import { startKeyboardInset } from "./utils/keyboardInset";
import { logger } from "./utils/logger";
import "./index.css";

const root = document.getElementById("root");

if (!root) {
  throw new Error("Root element not found");
}

startAppearance();
startKeyboardInset();

const render = (): void =>
  ReactDOM.createRoot(root).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );

if (__SYNC__) {
  // Before the first render, so the app never shows a value and then replaces it. The app works without it.
  void import("./sync")
    .then(({ startSync }) => startSync())
    .catch((error) => logger.error("Failed to start sync", error))
    .finally(render);
} else {
  render();
  if (localStorage.getItem("barefoot-blender-records") !== null) {
    void import("./sync/whileOff").then(({ listChangesWhileOff }) => listChangesWhileOff());
  }
}

if ("serviceWorker" in navigator && !Capacitor.isNativePlatform()) {
  void import("virtual:pwa-register")
    .then(({ registerSW }) => {
      registerSW({ immediate: true });
    })
    .catch((error) => {
      // Surface registration issues for troubleshooting while keeping build targets compatible.
      logger.error("Failed to register service worker", error);
    });
}
