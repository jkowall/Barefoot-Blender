import { beforeEach, describe, expect, it, vi } from "vitest";

const plugins = vi.hoisted(() => ({
  open: vi.fn<(options: { url: string }) => Promise<void>>(),
  request: vi.fn<(options: { url: string; headers: Record<string, string>; data?: unknown }) => Promise<{ status: number; data: unknown }>>()
}));
vi.mock("@capacitor/browser", () => ({ Browser: { open: plugins.open } }));
vi.mock("@capacitor/app", () => ({ App: {} }));
vi.mock("@capacitor/core", () => ({ CapacitorHttp: { request: plugins.request } }));

import { base64UrlEncode } from "../../worker/encoding";
import { createAccountClient } from "./client";
import { finishNativeSignIn, nativeClientOptions, startNativeSignIn } from "./native";

const RETURN = "com.trimixblender.barefootblender://account?";
const stored = new Map<string, string>();
const token = (): string | undefined => stored.get("barefoot-blender-account-token");
const client = createAccountClient(nativeClientOptions);

beforeEach(() => {
  stored.clear();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key)
  });
  plugins.open.mockReset().mockResolvedValue();
  plugins.request.mockReset().mockResolvedValue({ status: 200, data: { outcome: "signed-in", token: "T1" } });
});

describe("sign-in in the iOS and Android apps", () => {
  it("opens the provider with the hash of its secret, and redeems the code with the secret itself", async () => {
    await startNativeSignIn("apple", "session-1");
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

  it("ignores an address it did not ask for, and uses each sign-in once", async () => {
    expect(await finishNativeSignIn(`${RETURN}code=C`)).toBeNull();
    expect(await finishNativeSignIn("https://trimix-blender.com/?account=signed-in")).toBeNull();
    await startNativeSignIn("apple");
    await finishNativeSignIn(`${RETURN}outcome=cancelled`);
    expect(await finishNativeSignIn(`${RETURN}code=C`)).toBeNull();
    expect(plugins.request).not.toHaveBeenCalled();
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

  it("sends the token, and forgets it once the server does not know it", async () => {
    stored.set("barefoot-blender-account-token", "T1");
    plugins.request.mockResolvedValue({ status: 200, data: { signedIn: false } });
    expect(await client.session()).toEqual({ ok: true, value: { signedIn: false } });
    expect(plugins.request.mock.calls[0][0]).toMatchObject({ url: "https://trimix-blender.com/api/auth/session", headers: { authorization: "Bearer T1" } });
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
