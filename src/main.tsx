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

ReactDOM.createRoot(root).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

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
