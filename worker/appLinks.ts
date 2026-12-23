/**
 * The address the browser leaves through to get back to the iOS or Android app. Apple and Android each
 * read a file here that names the app and who signed it, and then open RETURN_PATH in that app only
 * (Universal Links, App Links).
 *
 * It is a host of its own because both systems keep a link in the browser when it leads to the host the
 * browser is already on. Nothing else is served here, and no account request is answered.
 */
import type { Env } from "./env";
import { error, json, page } from "./http";

/** Also in ios/App/App/App.entitlements, android/app/src/main/AndroidManifest.xml and src/auth/native.ts. */
export const RETURN_PATH = "/return";

const ANDROID_PACKAGE = "com.trimixblender.barefootblender";

/** The fingerprints as Android compares them. Anything that is not one is left out, so it opens no app. */
const fingerprints = (value: string | undefined): string[] =>
  (value ?? "").split(",").map((part) => part.trim().toUpperCase()).filter((part) => /^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/.test(part));

export function routeAppLinks(env: Env, url: URL): Response {
  if (url.pathname === "/.well-known/apple-app-site-association" && env.APPLE_APP_ID) {
    // Apple's sign-in window hands an https address back to the app only under `webcredentials`.
    return json({
      applinks: { details: [{ appIDs: [env.APPLE_APP_ID], components: [{ "/": RETURN_PATH }] }] },
      webcredentials: { apps: [env.APPLE_APP_ID] },
    });
  }
  if (url.pathname === "/.well-known/assetlinks.json") {
    const signers = fingerprints(env.ANDROID_SIGNERS);
    const target = { namespace: "android_app", package_name: ANDROID_PACKAGE, sha256_cert_fingerprints: signers };
    if (signers.length > 0) return json([{ relation: ["delegate_permission/common.handle_all_urls"], target }]);
  }
  // Only seen when the phone did not open the app: it is not installed, or its link is not verified.
  if (url.pathname === RETURN_PATH) {
    return page("Barefoot Blender did not open", "<p>The app did not open, so the sign-in is not finished.</p>\n<p>Close this page, open Barefoot Blender, and sign in again.</p>");
  }
  return error(404, "not-found");
}
