import { beforeEach, describe, expect, it, vi } from "vitest";

const stored = vi.hoisted(() => new Map<string, string>());
const plugins = vi.hoisted(() => ({
  set: vi.fn<(options: { key: string; value: string }) => Promise<{ value: boolean }>>(),
  get: vi.fn<(options: { key: string }) => Promise<{ value: string }>>(),
  open: vi.fn<(options: { url: string }) => Promise<void>>(),
  signIn: vi.fn<(options: { url: string; returnHost: string; returnPath: string }) => Promise<void>>(),
  platform: vi.fn<() => string>(),
  request: vi.fn<(options: { url: string; headers: Record<string, string>; data?: unknown }) => Promise<{ status: number; data: unknown }>>()
}));
const listeners = vi.hoisted(() => new Map<string, (event: { url: string }) => void>());
const addListener = vi.hoisted(() => async (event: string, listener: (event: { url: string }) => void) => {
  listeners.set(event, listener);
  return { remove: async () => void listeners.delete(event) };
});
vi.mock("@capacitor/browser", () => ({ Browser: { open: plugins.open, close: async () => undefined, addListener } }));
vi.mock("@capacitor/app", () => ({ App: { addListener } }));
vi.mock("@capacitor/core", () => ({
  Capacitor: { getPlatform: plugins.platform },
  CapacitorHttp: { request: plugins.request },
  registerPlugin: () => ({ open: plugins.signIn, addListener })
}));

vi.mock("capacitor-secure-storage-plugin", () => ({
  SecureStoragePlugin: {
    set: plugins.set,
    get: plugins.get,
    remove: async ({ key }: { key: string }) => {
      if (!stored.delete(key)) throw new Error("Item with given key does not exist");
      return { value: true };
    }
  }
}));

import { base64UrlEncode } from "../../worker/encoding";
import { createAccountClient } from "./client";
import { finishNativeSignIn, listenForNativeReturn, nativeClientOptions, startNativeSignIn } from "./native";

const RETURN = "https://link.trimix-blender.com/return?";
const token = (): string | undefined => stored.get("barefoot-blender-account-token");
const client = createAccountClient(nativeClientOptions);

const kept = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (key: string) => kept.get(key) ?? null,
  setItem: (key: string, value: string) => void kept.set(key, value)
});

beforeEach(() => {
  stored.clear();
  kept.clear();
  kept.set("barefoot-blender-account-installed", "true");
  plugins.set.mockReset().mockImplementation(async ({ key, value }) => {
    stored.set(key, value);
    return { value: true };
  });
  plugins.get.mockReset().mockImplementation(async ({ key }) => {
    const value = stored.get(key);
    if (value === undefined) throw new Error("Item with given key does not exist");
    return { value };
  });
  listeners.clear();
  plugins.platform.mockReset().mockReturnValue("android");
  plugins.open.mockReset().mockResolvedValue();
  plugins.signIn.mockReset().mockResolvedValue();
  plugins.request.mockReset().mockResolvedValue({ status: 200, data: { outcome: "signed-in", token: "T1" } });
});

describe("sign-in in the iOS and Android apps", () => {
  it("opens the provider with the hash of its secret, and redeems the code with the secret itself", async () => {
    await startNativeSignIn("apple", { link: "session-1" });
    const opened = new URL(plugins.open.mock.calls[0][0].url);
    expect(opened.origin + opened.pathname).toBe("https://trimix-blender.com/api/auth/apple/start");
    expect(await finishNativeSignIn(`${RETURN}code=C`)).toBe("signed-in");
    const sent = plugins.request.mock.calls[0][0].data as { code: string; secret: string; link: string };
    expect(sent).toMatchObject({ code: "C", link: "session-1" });
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(sent.secret));
    expect(opened.searchParams.get("native")).toBe(base64UrlEncode(new Uint8Array(digest)));
    expect(opened.href).not.toContain(sent.secret);
    expect(token()).toBe("T1");
  });

  it("signs in again for the session on the screen, and keeps the token that replaces the old one", async () => {
    stored.set("barefoot-blender-account-token", "T1");
    await startNativeSignIn("google", { confirm: "session-1" });
    // The address alone cannot claim it.
    expect(await finishNativeSignIn(`${RETURN}outcome=confirmed`)).toBe("failed");
    await startNativeSignIn("google", { confirm: "session-1" });
    plugins.request.mockResolvedValue({ status: 200, data: { outcome: "confirmed", token: "T2" } });
    expect(await finishNativeSignIn(`${RETURN}code=C`)).toBe("confirmed");
    expect(plugins.request.mock.lastCall![0].data).toMatchObject({ link: null, confirm: "session-1" });
    expect(token()).toBe("T2");
  });

  it("uses Apple's sign-in window on iOS, because a link in the in-app browser there never opens the app", async () => {
    plugins.platform.mockReturnValue("ios");
    const outcomes: unknown[] = [];
    const stop = listenForNativeReturn((outcome) => outcomes.push(outcome));
    expect([...listeners.keys()].sort()).toEqual(["appUrlOpen", "closed"]);
    await startNativeSignIn("apple");
    expect(plugins.open).not.toHaveBeenCalled();
    expect(plugins.signIn.mock.calls[0][0]).toMatchObject({ returnHost: "link.trimix-blender.com", returnPath: "/return" });
    listeners.get("closed")!({ url: "" });
    await vi.waitFor(() => expect(outcomes).toEqual([undefined]));
    // Closed or not, the return still finishes it.
    listeners.get("appUrlOpen")!({ url: `${RETURN}code=C` });
    await vi.waitFor(() => expect(outcomes).toEqual([undefined, "signed-in"]));
    listeners.get("closed")!({ url: "" });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(outcomes).toHaveLength(2);
    stop();
  });

  it("ignores an address it did not ask for, and uses each sign-in once", async () => {
    expect(await finishNativeSignIn(`${RETURN}code=C`)).toBeNull();
    expect(await finishNativeSignIn("https://trimix-blender.com/?account=signed-in")).toBeNull();
    await startNativeSignIn("apple");
    expect(await finishNativeSignIn("com.trimixblender.barefootblender://account?code=C")).toBeNull();
    expect(await finishNativeSignIn("https://link.trimix-blender.com.evil.example/return?code=C")).toBeNull();
    await finishNativeSignIn(`${RETURN}outcome=cancelled`);
    expect(await finishNativeSignIn(`${RETURN}code=C`)).toBeNull();
    expect(plugins.request).not.toHaveBeenCalled();
  });

  it("redeems a return once when the phone delivers it twice at the same time", async () => {
    await startNativeSignIn("apple");
    const twice = [finishNativeSignIn(`${RETURN}code=C`), finishNativeSignIn(`${RETURN}code=C`)];
    expect(await Promise.all(twice)).toEqual(["signed-in", null]);
    expect(plugins.request).toHaveBeenCalledTimes(1);
    // A failure must not block the next sign-in.
    await startNativeSignIn("apple");
    plugins.get.mockRejectedValueOnce(new Error("Keychain error -25308"));
    await finishNativeSignIn(`${RETURN}code=C`).catch(() => undefined);
    await startNativeSignIn("apple");
    expect(await finishNativeSignIn(`${RETURN}code=C`)).toBe("signed-in");
  });

  it("passes on why a sign-in did not finish, but believes no success without a code", async () => {
    for (const [outcome, shown] of [["cancelled", "cancelled"], ["signed-in", "failed"], ["linked", "failed"], ["other", "failed"]]) {
      await startNativeSignIn("apple");
      expect(await finishNativeSignIn(`${RETURN}outcome=${outcome}`)).toBe(shown);
    }
  });

  it("says the result is not known when the answer is lost", async () => {
    await startNativeSignIn("apple");
    plugins.request.mockRejectedValue(new Error("offline"));
    expect(await finishNativeSignIn(`${RETURN}code=C`)).toBe("uncertain");
    expect(token()).toBeUndefined();
  });

  it("does not start, or claim to be signed in, when the phone did not keep the secret", async () => {
    await startNativeSignIn("apple");
    // Android reports a failed write as done.
    plugins.set.mockResolvedValue({ value: true });
    expect(await finishNativeSignIn(`${RETURN}code=C`)).toBe("uncertain");
    plugins.open.mockClear();
    await expect(startNativeSignIn("apple")).rejects.toThrow();
    expect(plugins.open).not.toHaveBeenCalled();
  });

  it("does not take a locked phone for a signed-out one", async () => {
    stored.set("barefoot-blender-account-token", "T1");
    plugins.get.mockRejectedValue(new Error("Keychain error -25308"));
    expect(await client.session()).toEqual({ ok: false, failure: "offline" });
    expect(plugins.request).not.toHaveBeenCalled();
    expect(token()).toBe("T1");
  });

  it("sends the token, and forgets it once the server does not know it", async () => {
    stored.set("barefoot-blender-account-token", "T1");
    plugins.request.mockResolvedValue({ status: 200, data: { signedIn: false } });
    expect(await client.session()).toEqual({ ok: true, value: { signedIn: false } });
    expect(plugins.request.mock.calls[0][0]).toMatchObject({ url: "https://trimix-blender.com/api/auth/session", headers: { authorization: "Bearer T1" } });
    expect(token()).toBeUndefined();
  });

  it("forgets what an earlier install left in the Keychain, once", async () => {
    kept.clear();
    stored.set("barefoot-blender-account-token", "T1").set("barefoot-blender-sign-in", "{}");
    plugins.request.mockResolvedValue({ status: 200, data: { signedIn: false } });
    await client.session();
    expect(plugins.request.mock.calls[0][0].headers).not.toHaveProperty("authorization");
    expect(stored.size).toBe(0);
    await startNativeSignIn("apple");
    expect(await finishNativeSignIn(`${RETURN}code=C`)).toBe("uncertain");
    plugins.request.mockResolvedValue({ status: 200, data: { outcome: "signed-in", token: "T2" } });
    await startNativeSignIn("apple");
    expect(await finishNativeSignIn(`${RETURN}code=C`)).toBe("signed-in");
    expect(token()).toBe("T2");
  });

  it("asks what the server is called without the token, and forgets it with the account", async () => {
    stored.set("barefoot-blender-account-token", "T1");
    await nativeClientOptions.fetch("https://trimix-blender.com/api/health", { headers: {} });
    expect(plugins.request.mock.calls[0][0].headers).toEqual({});
    plugins.request.mockResolvedValue({ status: 200, data: { deleted: true } });
    await client.deleteAccount("session-1");
    expect(token()).toBeUndefined();
  });

  it("keeps a newer token when a late answer ends the old one", async () => {
    stored.set("barefoot-blender-account-token", "T1");
    plugins.request.mockImplementation(async () => {
      stored.set("barefoot-blender-account-token", "T2");
      return { status: 401, data: { error: "signed-out" } };
    });
    expect(await client.sessions()).toEqual({ ok: false, failure: "signed-out" });
    expect(token()).toBe("T2");
  });
});
