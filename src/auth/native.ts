/**
 * Sign-in in the iOS and Android apps (worker/native.ts has the server's half). The provider's page
 * opens in the phone's browser, or on iOS in Apple's sign-in window. It ends on a page whose link opens this app with a single-use code, and
 * the app redeems that code with a secret only it holds. The session token stays in the
 * phone's encrypted storage, the iOS Keychain or Android Keystore, and goes with every account request.
 */
import { App } from "@capacitor/app";
import { Browser } from "@capacitor/browser";
import { Capacitor, CapacitorHttp, registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import { SecureStoragePlugin } from "capacitor-secure-storage-plugin";
import { startUrl, type FetchLike } from "./client";
import { isAccountOutcome, type AccountOutcome, type Provider } from "./types";

const API = "https://trimix-blender.com/api";
/**
 * The phone opens this only in the app its owner signed (worker/appLinks.ts). Registered in
 * ios/App/App/App.entitlements and android/app/src/main/AndroidManifest.xml.
 */
const RETURN_ADDRESS = "https://link.trimix-blender.com/return?";
/** ios/App/App/SignInPlugin.swift, which also says why iOS does not use `Browser`. */
const SignIn = registerPlugin<{
  open(options: { url: string; returnHost: string; returnPath: string }): Promise<void>;
  addListener(event: "closed", listener: () => void): Promise<PluginListenerHandle>;
}>("SignIn");
const isIos = (): boolean => Capacitor.getPlatform() === "ios";

const openPage = (url: string): Promise<void> => {
  if (!isIos()) return Browser.open({ url });
  const { host, pathname } = new URL(RETURN_ADDRESS);
  return SignIn.open({ url, returnHost: host, returnPath: pathname });
};

const TOKEN_KEY = "barefoot-blender-account-token";
const PENDING_KEY = "barefoot-blender-sign-in";
/** Kept outside the encrypted storage, so it goes when the app is deleted. */
const INSTALLED_KEY = "barefoot-blender-account-installed";

/** A sign-in under way. Stored, because the system may close the app while the browser is open. */
type Pending = { readonly secret: string; readonly link: string | null; readonly confirm: string | null };

const base64Url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/**
 * The stored value, or null when there is none. Any other failure is thrown: a phone that has not been
 * unlocked since it started must not read as signed out.
 */
const readSecret = async (key: string): Promise<string | null> => {
  try {
    return (await SecureStoragePlugin.get({ key })).value;
  } catch (cause) {
    if (String((cause as { message?: unknown } | null)?.message ?? cause).includes("does not exist")) return null;
    throw cause;
  }
};

/** Reads the value back, because on Android the plugin reports a failed write as done. */
const storeSecret = async (key: string, value: string): Promise<void> => {
  await SecureStoragePlugin.set({ key, value });
  if ((await readSecret(key)) !== value) throw new Error("secure storage did not keep the value");
};

/** The plugin rejects when there is nothing to remove. */
const forgetSecret = async (key: string): Promise<void> => {
  await SecureStoragePlugin.remove({ key }).catch(() => undefined);
};

/**
 * The iOS Keychain outlives the app. Someone who deletes and reinstalls it, perhaps on a shared phone,
 * expects to be signed out. When that cannot be made sure of, this throws, and the next call tries again.
 */
const forgetEarlierInstall = async (): Promise<void> => {
  if (localStorage.getItem(INSTALLED_KEY) !== null) return;
  for (const key of [TOKEN_KEY, PENDING_KEY]) {
    await forgetSecret(key);
    if ((await readSecret(key)) !== null) throw new Error("secure storage did not forget the value");
  }
  localStorage.setItem(INSTALLED_KEY, "true");
};

const readPending = async (): Promise<Pending | null> => {
  try {
    const value = JSON.parse((await readSecret(PENDING_KEY)) ?? "null") as Partial<Pending> | null;
    if (typeof value?.secret !== "string") return null;
    return { secret: value.secret, link: typeof value.link === "string" ? value.link : null, confirm: typeof value.confirm === "string" ? value.confirm : null };
  } catch {
    return null;
  }
};

/**
 * `fetch` for the account client, through the phone's own networking: the app's pages are not on the
 * website's origin, and the API answers no other. A token the server no longer knows is forgotten.
 */
export const createNativeFetch = (timeoutMs: number): FetchLike => async (input, init) => {
  await forgetEarlierInstall();
  // What the server is called needs no token.
  const token = input === `${API}/health` ? null : await readSecret(TOKEN_KEY);
  const headers = init.headers as Record<string, string>;
  const answer = await CapacitorHttp.request({
    url: input,
    method: init.method ?? "GET",
    headers: token === null ? headers : { ...headers, authorization: `Bearer ${token}` },
    ...(init.body === undefined ? {} : { data: JSON.parse(init.body as string) as unknown }),
    connectTimeout: 10_000,
    readTimeout: timeoutMs,
    disableRedirects: true
  });
  const data = answer.data as { signedIn?: unknown; deleted?: unknown } | null;
  // Only the token this request carried: a newer sign-in may have replaced it meanwhile.
  const ended = answer.status === 401 || (answer.status === 200 && (data?.signedIn === false || data?.deleted === true));
  if (ended && token !== null && (await readSecret(TOKEN_KEY)) === token) await forgetSecret(TOKEN_KEY);
  return Response.json(answer.data, { status: answer.status });
};

export const nativeFetch = createNativeFetch(10_000);

export const nativeClientOptions = { fetch: nativeFetch, base: API };

/** Opens the provider's page. With the session the screen shows, it links to its account or confirms it instead. */
export const startNativeSignIn = async (provider: Provider, { link = null, confirm = null }: { link?: string | null; confirm?: string | null } = {}): Promise<void> => {
  const secret = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  await forgetEarlierInstall();
  const pending: Pending = { secret, link, confirm };
  await storeSecret(PENDING_KEY, JSON.stringify(pending));
  try {
    await openPage(`${startUrl(provider, undefined, API)}?native=${base64Url(new Uint8Array(digest))}`);
  } catch (cause) {
    await forgetSecret(PENDING_KEY);
    throw cause;
  }
};

const redeem = async (code: string, pending: Pending): Promise<AccountOutcome> => {
  try {
    const response = await nativeFetch(`${API}/auth/native`, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({ code, secret: pending.secret, link: pending.link, confirm: pending.confirm })
    });
    const answer = (await response.json()) as { outcome?: unknown; token?: unknown } | null;
    if (response.status === 503) return "unavailable";
    if (!isAccountOutcome(answer?.outcome)) return "uncertain";
    if (answer.outcome === "signed-in" || answer.outcome === "confirmed") {
      if (typeof answer.token !== "string") return "uncertain";
      await storeSecret(TOKEN_KEY, answer.token);
    }
    return answer.outcome;
  } catch {
    // The code may have been used although the answer was lost or the token could not be stored.
    return "uncertain";
  }
};

const finish = async (url: string): Promise<AccountOutcome | null> => {
  if (!url.startsWith(RETURN_ADDRESS)) return null;
  const pending = await readPending();
  if (pending === null) return null;
  await forgetSecret(PENDING_KEY);
  const query = new URLSearchParams(url.slice(RETURN_ADDRESS.length));
  const code = query.get("code");
  if (code !== null) return redeem(code, pending);
  const outcome = query.get("outcome");
  // An address can be opened by anyone, so it cannot claim a success on its own.
  return isAccountOutcome(outcome) && !["signed-in", "linked", "confirmed"].includes(outcome) ? outcome : "failed";
};

let earlier: Promise<unknown> = Promise.resolve();

/**
 * Finishes the sign-in an address came back with, or null for an address that is not one, or for one
 * this app did not start. One at a time: Android can deliver the same return twice when it starts the
 * app, and the second must find the sign-in taken instead of redeeming the code again.
 */
export const finishNativeSignIn = (url: string): Promise<AccountOutcome | null> => {
  const result = earlier.then(() => finish(url));
  earlier = result.catch(() => undefined);
  return result;
};

/**
 * Listens from the app's start, since the return may be what starts it. `onReturn` gets the outcome, or
 * undefined when the person closed the browser before the sign-in finished. Returns how to stop.
 */
export const listenForNativeReturn = (onReturn: (outcome: AccountOutcome | undefined) => void): (() => void) => {
  // Set at once when the return arrives, so a browser that reports closing just after it is not taken
  // for a sign-in given up.
  let returning = false;
  const closed = (): void => {
    // The sign-in stays redeemable: the browser may also report this just before the return arrives.
    void readPending().then((pending) => {
      if (pending !== null && !returning) onReturn(undefined);
    });
  };
  const listeners = [
    App.addListener("appUrlOpen", ({ url }) => {
      returning = url.startsWith(RETURN_ADDRESS);
      void finishNativeSignIn(url).then((outcome) => {
        returning = false;
        if (outcome === null) return;
        // On iOS the sign-in window has closed itself. Elsewhere there may be none to close.
        if (!isIos()) Browser.close().catch(() => undefined);
        onReturn(outcome);
      });
    }),
    isIos() ? SignIn.addListener("closed", closed) : Browser.addListener("browserFinished", closed)
  ];
  return () => {
    for (const listener of listeners) void listener.then(({ remove }) => remove());
  };
};
