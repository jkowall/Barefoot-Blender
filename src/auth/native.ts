/**
 * Sign-in in the iOS and Android apps (worker/native.ts has the server's half). The provider's page
 * opens in the phone's browser. It ends on a page whose link opens this app with a single-use code, and
 * the app redeems that code with a secret only it holds. The session token stays in the app's own
 * storage and goes with every account request.
 */
import { App } from "@capacitor/app";
import { Browser } from "@capacitor/browser";
import { CapacitorHttp } from "@capacitor/core";
import { startUrl, type FetchLike } from "./client";
import { isAccountOutcome, type AccountOutcome, type Provider } from "./types";

const API = "https://trimix-blender.com/api";
/** Registered in ios/App/App/Info.plist and android/app/src/main/AndroidManifest.xml. */
const RETURN_ADDRESS = "com.trimixblender.barefootblender://account?";
const TOKEN_KEY = "barefoot-blender-account-token";
const PENDING_KEY = "barefoot-blender-sign-in";

/** A sign-in under way. Stored, because the system may close the app while the browser is open. */
type Pending = { readonly secret: string; readonly link: string | null };

const base64Url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

const readPending = (): Pending | null => {
  try {
    const value = JSON.parse(localStorage.getItem(PENDING_KEY) ?? "null") as Partial<Pending> | null;
    if (typeof value?.secret !== "string") return null;
    return { secret: value.secret, link: typeof value.link === "string" ? value.link : null };
  } catch {
    return null;
  }
};

/**
 * `fetch` for the account client, through the phone's own networking: the app's pages are not on the
 * website's origin, and the API answers no other. A token the server no longer knows is forgotten.
 */
export const nativeFetch: FetchLike = async (input, init) => {
  const token = localStorage.getItem(TOKEN_KEY);
  const headers = init.headers as Record<string, string>;
  const answer = await CapacitorHttp.request({
    url: input,
    method: init.method ?? "GET",
    headers: token === null ? headers : { ...headers, authorization: `Bearer ${token}` },
    ...(init.body === undefined ? {} : { data: JSON.parse(init.body as string) as unknown }),
    connectTimeout: 10_000,
    readTimeout: 10_000,
    disableRedirects: true
  });
  const data = answer.data as { signedIn?: unknown } | null;
  // Only the token this request carried: a newer sign-in may have replaced it meanwhile.
  const ended = answer.status === 401 || (answer.status === 200 && data?.signedIn === false);
  if (ended && token !== null && localStorage.getItem(TOKEN_KEY) === token) localStorage.removeItem(TOKEN_KEY);
  return Response.json(answer.data, { status: answer.status });
};

export const nativeClientOptions = { fetch: nativeFetch, base: API };

/** Opens the provider's page. With `linkTo`, the session the screen shows, it links instead. */
export const startNativeSignIn = async (provider: Provider, linkTo?: string): Promise<void> => {
  const secret = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  const pending: Pending = { secret, link: linkTo ?? null };
  localStorage.setItem(PENDING_KEY, JSON.stringify(pending));
  try {
    await Browser.open({ url: `${startUrl(provider, undefined, API)}?native=${base64Url(new Uint8Array(digest))}` });
  } catch (cause) {
    localStorage.removeItem(PENDING_KEY);
    throw cause;
  }
};

const redeem = async (code: string, pending: Pending): Promise<AccountOutcome> => {
  try {
    const response = await nativeFetch(`${API}/auth/native`, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({ code, secret: pending.secret, link: pending.link })
    });
    const answer = (await response.json()) as { outcome?: unknown; token?: unknown } | null;
    if (response.status === 503) return "unavailable";
    if (!isAccountOutcome(answer?.outcome)) return "uncertain";
    if (answer.outcome === "signed-in") {
      if (typeof answer.token !== "string") return "uncertain";
      localStorage.setItem(TOKEN_KEY, answer.token);
    }
    return answer.outcome;
  } catch {
    // The code may have been used although the answer was lost.
    return "uncertain";
  }
};

/**
 * Finishes the sign-in an address came back with, or null for an address that is not one, or for one
 * this app did not start.
 */
export const finishNativeSignIn = async (url: string): Promise<AccountOutcome | null> => {
  if (!url.startsWith(RETURN_ADDRESS)) return null;
  const pending = readPending();
  if (pending === null) return null;
  localStorage.removeItem(PENDING_KEY);
  const query = new URLSearchParams(url.slice(RETURN_ADDRESS.length));
  const code = query.get("code");
  if (code !== null) return redeem(code, pending);
  const outcome = query.get("outcome");
  // An address can be opened by anyone, so it cannot claim a success on its own.
  return isAccountOutcome(outcome) && outcome !== "signed-in" && outcome !== "linked" ? outcome : "failed";
};

/**
 * Listens from the app's start, since the return may be what starts it. `onReturn` gets the outcome, or
 * undefined when the person closed the browser before the sign-in finished.
 */
export const listenForNativeReturn = (onReturn: (outcome: AccountOutcome | undefined) => void): void => {
  void App.addListener("appUrlOpen", ({ url }) => {
    void finishNativeSignIn(url).then((outcome) => {
      if (outcome === null) return;
      // On iOS the browser covers the app until it is closed. There may be none to close.
      Browser.close().catch(() => undefined);
      onReturn(outcome);
    });
  });
  void Browser.addListener("browserFinished", () => {
    // The sign-in stays redeemable: the browser may also report this just before the return arrives.
    if (readPending() !== null) onReturn(undefined);
  });
};
