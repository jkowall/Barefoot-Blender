import { expect, test } from "vitest";
import android from "../../node_modules/capacitor-secure-storage-plugin/android/src/main/java/com/whitestein/securestorage/PasswordStorageHelper.java?raw";
import ios from "../../node_modules/capacitor-secure-storage-plugin/ios/Sources/SecureStoragePlugin/Keychain.swift?raw";

test("the sign-in token is only ever stored encrypted, and stays on the phone (patches/)", () => {
  // The one use left is for Android 4.2 and older, which the app doesn't run on.
  expect(android.match(/new PasswordStorageHelper_SDK16\(\)/g)).toHaveLength(1);
  expect(ios).toMatch(/kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly\n/);
});
