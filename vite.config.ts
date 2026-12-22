import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";
import { configDefaults } from "vitest/config";
import { readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import packageJson from "./package.json";

// One switch for both halves: the Worker reads AUTH_ENABLED when it runs, and the app is built with or
// without accounts by the same line of wrangler.jsonc. A native build (VITE_NATIVE_BUILD=true, set by the
// mobile scripts) also needs the switch below, because the stores' privacy answers must be updated first. ACCOUNTS=true or false overrides it, to try the screens locally.
const ACCOUNTS_IN_NATIVE_BUILDS = false;

const isSwitchedOn = (name: "AUTH_ENABLED" | "SYNC_ENABLED"): boolean => {
  const config = readFileSync(new URL("./wrangler.jsonc", import.meta.url), "utf8");
  const value = new RegExp(`^\\s*"${name}":\\s*"(true|false)"`, "m").exec(config)?.[1];
  if (value === undefined) throw new Error(`wrangler.jsonc must set ${name} to "true" or "false"`);
  return value === "true";
};

const hasAccounts = (): boolean => {
  if (process.env.ACCOUNTS !== undefined) return process.env.ACCOUNTS === "true";
  if (process.env.VITE_NATIVE_BUILD === "true" && !ACCOUNTS_IN_NATIVE_BUILDS) return false;
  return isSwitchedOn("AUTH_ENABLED");
};

// Sync needs accounts. SYNC=true or false overrides its line the same way.
const hasSync = (): boolean =>
  hasAccounts() && (process.env.SYNC === undefined ? isSwitchedOn("SYNC_ENABLED") : process.env.SYNC === "true");

// The dev server injects inline scripts (React Refresh preamble) and <style> tags for HMR,
// which the production CSP in index.html blocks. Relax it for `vite` dev only; builds keep it strict.
const relaxCspForDevServer = (): Plugin => ({
  name: "relax-csp-for-dev-server",
  apply: "serve",
  transformIndexHtml: (html) =>
    html
      .replace("script-src 'self' ", "script-src 'self' 'unsafe-inline' ")
      .replace("style-src 'self';", "style-src 'self' 'unsafe-inline';")
      .replace("connect-src 'self' ", "connect-src 'self' ws: wss: ")
});

// The privacy page names a sign-in provider that the App Store copy check keeps out of the iOS app. The
// apps link to the page on the website instead of carrying a copy.
const leavePrivacyPageOnWebsite = (): Plugin => {
  let page = "";
  return {
    name: "leave-privacy-page-on-website",
    apply: "build",
    configResolved: ({ root, build }) => {
      page = resolve(root, build.outDir, "privacy");
    },
    closeBundle: () => {
      if (process.env.VITE_NATIVE_BUILD === "true") rmSync(page, { recursive: true, force: true });
    }
  };
};

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(packageJson.version),
    __ACCOUNTS__: JSON.stringify(hasAccounts()),
    __SYNC__: JSON.stringify(hasSync())
  },
  test: {
    // Claude Code git worktrees live under .claude/worktrees/ with their own src/ copies;
    // without this, `vitest run` and path filters like verify:calc also run those stale tests.
    exclude: [...configDefaults.exclude, ".claude/**"]
  },
  plugins: [
    relaxCspForDevServer(),
    react(),
    leavePrivacyPageOnWebsite(),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["logo.png", "logo-512.png", "logo-192.png", "logo-64.png"],
      workbox: {
        // The default, plus barefoot-design's fonts, and the app switcher's badges, so they show offline too.
        globPatterns: ["**/*.{js,css,html,woff2}", "assets/*.webp"],
        // A sign-in comes back through /api/, which must reach the Worker. Without this, the service worker
        // answers with the app, and sign-in breaks for everyone who has visited before.
        navigateFallbackDenylist: [/^\/api(\/|$)/]
      },
      manifest: {
        name: "Barefoot Blender",
        short_name: "Blender",
        description: "Advanced gas blending planner for scuba diving",
        theme_color: "#0f172a",
        background_color: "#0f172a",
        display: "standalone",
        orientation: "portrait",
        icons: [
          {
            src: "logo-192.png",
            sizes: "192x192",
            type: "image/png"
          },
          {
            src: "logo-512.png",
            sizes: "512x512",
            type: "image/png"
          },
          {
            src: "logo.png",
            sizes: "1024x1024",
            type: "image/png"
          }
        ]
      }
    })
  ]
});
