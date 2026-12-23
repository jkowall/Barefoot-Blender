/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

declare const __APP_VERSION__: string;
/** Whether this build has accounts: AUTH_ENABLED in wrangler.jsonc, plus a switch in vite.config.ts for native builds. */
declare const __ACCOUNTS__: boolean;
/** Whether this build syncs: SYNC_ENABLED in wrangler.jsonc, in a build with accounts. */
declare const __SYNC__: boolean;

interface ImportMetaEnv {
  readonly VITE_REVENUECAT_IOS_API_KEY?: string;
  readonly VITE_REVENUECAT_ANDROID_API_KEY?: string;
  readonly VITE_DEBUG_SUBSCRIPTION_BYPASS?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
