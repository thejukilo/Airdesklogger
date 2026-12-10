import { Capacitor } from "@capacitor/core";

/**
 * Small wrapper over the native secure storage (iOS Keychain). Used to keep the
 * biometric device token out of the WebView's localStorage, where the rest of
 * the session lives: the device token is long lived, so it belongs in the
 * keychain, bound to this device and left out of iCloud backups.
 *
 * On the web there is no keychain (and no biometrics), so it falls back to
 * localStorage under a namespaced key. The biometric sign-in UI is gated on
 * native + biometry availability, so the web path is only ever a harmless no-op
 * safety net that keeps the bundle building.
 */

const WEB_PREFIX = "airdesk.secure.";

export async function secureSet(key: string, value: string): Promise<void> {
  if (!Capacitor.isNativePlatform()) {
    try {
      localStorage.setItem(WEB_PREFIX + key, value);
    } catch {
      /* storage unavailable (private mode) — ignore */
    }
    return;
  }
  const { SecureStorage, KeychainAccess } = await import("@aparajita/capacitor-secure-storage");
  // whenUnlockedThisDeviceOnly: readable only while the device is unlocked and
  // never copied to another device or an iCloud backup.
  await SecureStorage.set(key, value, undefined, undefined, KeychainAccess.whenUnlockedThisDeviceOnly);
}

export async function secureGet(key: string): Promise<string | null> {
  if (!Capacitor.isNativePlatform()) {
    try {
      return localStorage.getItem(WEB_PREFIX + key);
    } catch {
      return null;
    }
  }
  const { SecureStorage } = await import("@aparajita/capacitor-secure-storage");
  const value = await SecureStorage.get(key);
  return typeof value === "string" ? value : value == null ? null : String(value);
}

export async function secureRemove(key: string): Promise<void> {
  if (!Capacitor.isNativePlatform()) {
    try {
      localStorage.removeItem(WEB_PREFIX + key);
    } catch {
      /* ignore */
    }
    return;
  }
  const { SecureStorage } = await import("@aparajita/capacitor-secure-storage");
  await SecureStorage.remove(key);
}
