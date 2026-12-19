import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { Capacitor } from "@capacitor/core";
import * as api from "./api";
import { runBiometric } from "./lib/biometric";
import { secureSet, secureGet, secureRemove } from "./lib/secureStore";

interface AuthState {
  user: api.SessionUser | null;
  /** Full profile including subscription state. Loaded lazily after sign-in. */
  profile: api.Profile | null;
  mfaEnabled: boolean;
  loading: boolean;
  /** True when the session was dropped because the token expired, for a notice on login. */
  sessionExpired: boolean;
  /** True (native app only) when a restored session is waiting for biometric unlock. */
  locked: boolean;
  /** Whether this device is enrolled for biometric sign-in (a device token is stored). */
  biometricEnabled: boolean;
  login: (email: string, password: string, code?: string) => Promise<{ mfaRequired: boolean }>;
  logout: () => void;
  /**
   * Sign out of every device and browser: the server revokes all sessions and
   * biometric device tokens, then this device signs out too.
   */
  logoutAll: () => Promise<void>;
  /**
   * Permanently close the account (requires the password again). On success the
   * server has anonymised the account; this clears the local session and any
   * on-device biometric enrolment. Throws on failure (e.g. wrong password).
   */
  deleteAccount: (password: string) => Promise<void>;
  setMfaEnabled: (enabled: boolean) => void;
  /**
   * Enrol this device for biometric sign-in: asks the API for a device token
   * and keeps it in the keychain. Requires an active session. Returns success.
   */
  enrollBiometric: () => Promise<boolean>;
  /** Remove biometric sign-in from this device (forget the stored device token). */
  disableBiometric: () => Promise<void>;
  /**
   * Sign in from the stored device token after a biometric prompt (login screen).
   * Returns true on success; on a stale/invalid device token it clears it and
   * returns false so the holder falls back to the password form.
   */
  biometricLogin: () => Promise<boolean>;
  /** Prompt for biometric unlock of a restored session; returns true on success. */
  unlock: () => Promise<boolean>;
  refreshUser: (user: api.SessionUser) => void;
  refreshProfile: () => Promise<void>;
}

const Ctx = createContext<AuthState | null>(null);

const USER_KEY = "airdesk.user";
const MFA_KEY = "airdesk.mfa";
const BIO_KEY = "airdesk.biometric";
/** Keychain key for the long-lived biometric device token (never localStorage). */
const DEVICE_TOKEN_KEY = "airdesk.deviceToken";

function bioPref(): boolean {
  return Capacitor.isNativePlatform() && localStorage.getItem(BIO_KEY) === "true";
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<api.SessionUser | null>(null);
  const [profile, setProfile] = useState<api.Profile | null>(null);
  const [mfaEnabled, setMfaEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [locked, setLocked] = useState(false);
  const [biometricEnabled, setBiometricEnabledState] = useState(bioPref());

  async function loadProfile() {
    try {
      const p = await api.getProfile();
      setProfile(p);
    } catch {
      // Profile is non-critical; the banner just won't show until next fetch.
      setProfile(null);
    }
  }

  // Restore the session from storage on first load. The token is validated by
  // the API on the next request; here we only rehydrate the cached identity.
  useEffect(() => {
    const token = api.getToken();
    const cached = localStorage.getItem(USER_KEY);
    if (token && cached) {
      setUser(JSON.parse(cached) as api.SessionUser);
      setMfaEnabled(localStorage.getItem(MFA_KEY) === "true");
      // In the native app, a restored session is locked until biometric unlock.
      // The LockScreen (shown because `locked`) runs the prompt on mount.
      if (bioPref()) setLocked(true);
      void loadProfile();
    }
    setLoading(false);
  }, []);

  // When any authenticated request is rejected with a 401, the token has
  // expired: clear the session so the route guard returns the user to login,
  // and flag it so the login screen can explain why.
  useEffect(() => {
    api.setUnauthorizedHandler(() => {
      api.setToken(null);
      localStorage.removeItem(USER_KEY);
      localStorage.removeItem(MFA_KEY);
      setUser(null);
      setMfaEnabled(false);
      setSessionExpired(true);
    });
    return () => api.setUnauthorizedHandler(null);
  }, []);

  const value = useMemo<AuthState>(
    () => ({
      user,
      profile,
      mfaEnabled,
      loading,
      sessionExpired,
      locked,
      biometricEnabled,
      async login(email, password, code) {
        const res = await api.login(email, password, code);
        if (res.mfaRequired && !res.token) return { mfaRequired: true };
        api.setToken(res.token ?? null);
        localStorage.setItem(USER_KEY, JSON.stringify(res.user));
        localStorage.setItem(MFA_KEY, String(res.mfaEnabled));
        setUser(res.user ?? null);
        setMfaEnabled(Boolean(res.mfaEnabled));
        setSessionExpired(false);
        void loadProfile();
        return { mfaRequired: false };
      },
      logout() {
        api.setToken(null);
        localStorage.removeItem(USER_KEY);
        localStorage.removeItem(MFA_KEY);
        setUser(null);
        setProfile(null);
        setMfaEnabled(false);
        setSessionExpired(false);
        setLocked(false);
      },
      async logoutAll() {
        await api.logoutAll();
        // The device token on this device is revoked as well; forget it.
        try {
          await secureRemove(DEVICE_TOKEN_KEY);
        } catch {
          /* ignore */
        }
        localStorage.removeItem(BIO_KEY);
        setBiometricEnabledState(false);
        api.setToken(null);
        localStorage.removeItem(USER_KEY);
        localStorage.removeItem(MFA_KEY);
        setUser(null);
        setProfile(null);
        setMfaEnabled(false);
        setSessionExpired(false);
        setLocked(false);
      },
      async deleteAccount(password: string) {
        await api.deleteAccount(password);
        // The account is gone: forget the on-device biometric enrolment (its
        // device token no longer resolves to an account) and sign out fully.
        try {
          await secureRemove(DEVICE_TOKEN_KEY);
        } catch {
          /* ignore */
        }
        localStorage.removeItem(BIO_KEY);
        setBiometricEnabledState(false);
        api.setToken(null);
        localStorage.removeItem(USER_KEY);
        localStorage.removeItem(MFA_KEY);
        setUser(null);
        setProfile(null);
        setMfaEnabled(false);
        setSessionExpired(false);
        setLocked(false);
      },
      setMfaEnabled(enabled: boolean) {
        localStorage.setItem(MFA_KEY, String(enabled));
        setMfaEnabled(enabled);
      },
      async enrollBiometric() {
        try {
          const { refreshToken } = await api.biometricEnroll();
          await secureSet(DEVICE_TOKEN_KEY, refreshToken);
          localStorage.setItem(BIO_KEY, "true");
          setBiometricEnabledState(true);
          return true;
        } catch {
          // Leave nothing half-enrolled behind on failure.
          try {
            await secureRemove(DEVICE_TOKEN_KEY);
          } catch {
            /* ignore */
          }
          localStorage.removeItem(BIO_KEY);
          setBiometricEnabledState(false);
          return false;
        }
      },
      async disableBiometric() {
        try {
          await secureRemove(DEVICE_TOKEN_KEY);
        } catch {
          /* ignore */
        }
        localStorage.removeItem(BIO_KEY);
        setBiometricEnabledState(false);
        setLocked(false);
      },
      async biometricLogin() {
        const ok = await runBiometric("Sign in to Airdeck");
        if (!ok) return false;
        let refreshToken: string | null = null;
        try {
          refreshToken = await secureGet(DEVICE_TOKEN_KEY);
        } catch {
          refreshToken = null;
        }
        if (!refreshToken) {
          localStorage.removeItem(BIO_KEY);
          setBiometricEnabledState(false);
          return false;
        }
        try {
          const res = await api.biometricRefresh(refreshToken);
          api.setToken(res.token ?? null);
          localStorage.setItem(USER_KEY, JSON.stringify(res.user));
          localStorage.setItem(MFA_KEY, String(res.mfaEnabled));
          setUser(res.user ?? null);
          setMfaEnabled(Boolean(res.mfaEnabled));
          setSessionExpired(false);
          setLocked(false);
          void loadProfile();
          return true;
        } catch {
          // The device token is no longer accepted (expired or the account is
          // gone): forget it so the stale Face ID button disappears and the
          // holder signs in with their password.
          try {
            await secureRemove(DEVICE_TOKEN_KEY);
          } catch {
            /* ignore */
          }
          localStorage.removeItem(BIO_KEY);
          setBiometricEnabledState(false);
          return false;
        }
      },
      async unlock() {
        const ok = await runBiometric("Unlock your logbook");
        if (ok) setLocked(false);
        return ok;
      },
      refreshUser(next: api.SessionUser) {
        localStorage.setItem(USER_KEY, JSON.stringify(next));
        setUser(next);
      },
      async refreshProfile() {
        await loadProfile();
      },
    }),
    [user, profile, mfaEnabled, loading, sessionExpired, locked, biometricEnabled],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
