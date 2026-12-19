/**
 * Unit tests for the auth hardening (fix/auth): AAD-bound secret wrapping,
 * client IP extraction, APP_BASE_URL, cron/bootstrap secret checks, database
 * TLS settings, TOTP step matching and token versions.
 */

import { afterEach, describe, expect, it } from "vitest";
import {
  isLegacyWrap,
  mfaAad,
  signingAad,
  unwrapPrivateKey,
  wrapPrivateKey,
} from "../src/auth/signingKeys.js";
import { clientIp } from "../src/http/auth.js";
import { appBaseUrl, bootstrapTokenPresented, cronAuthorized, safeEqual } from "../src/config.js";
import { connectionConfigFor } from "../src/db/pool.js";
import { generateTotpSecret, hotp, matchTotpStep } from "../src/auth/totp.js";
import { signRefresh, signSession, verifyRefresh, verifySession } from "../src/auth/tokens.js";

const MASTER = "0".repeat(64);
const SECRET = "this-is-a-test-session-secret-of-sufficient-length";
const savedEnv = { ...process.env };

afterEach(() => {
  for (const k of Object.keys(process.env)) if (!(k in savedEnv)) delete process.env[k];
  Object.assign(process.env, savedEnv);
});

describe("A12: AES-GCM wrapping with associated data", () => {
  it("round-trips with the same AAD", () => {
    const w = wrapPrivateKey("JBSWY3DPEHPK3PXP", MASTER, mfaAad("user-1"));
    expect(w.startsWith("v2:")).toBe(true);
    expect(isLegacyWrap(w)).toBe(false);
    expect(unwrapPrivateKey(w, MASTER, mfaAad("user-1"))).toBe("JBSWY3DPEHPK3PXP");
  });

  it("fails for another user, another purpose, or no AAD", () => {
    const w = wrapPrivateKey("secret", MASTER, mfaAad("user-1"));
    expect(() => unwrapPrivateKey(w, MASTER, mfaAad("user-2"))).toThrow();
    expect(() => unwrapPrivateKey(w, MASTER, signingAad("user-1"))).toThrow();
    expect(() => unwrapPrivateKey(w, MASTER)).toThrow();
  });

  it("still unwraps legacy (no AAD) values, with or without an AAD argument", () => {
    const legacy = wrapPrivateKey("old-secret", MASTER);
    expect(legacy.startsWith("v1:")).toBe(true);
    expect(isLegacyWrap(legacy)).toBe(true);
    expect(unwrapPrivateKey(legacy, MASTER)).toBe("old-secret");
    expect(unwrapPrivateKey(legacy, MASTER, mfaAad("anyone"))).toBe("old-secret");
  });
});

describe("A11: clientIp", () => {
  it("prefers x-real-ip, then x-vercel-forwarded-for", () => {
    expect(clientIp({ headers: { "x-real-ip": "1.1.1.1", "x-forwarded-for": "6.6.6.6, 2.2.2.2" } })).toBe("1.1.1.1");
    expect(clientIp({ headers: { "x-vercel-forwarded-for": "3.3.3.3", "x-forwarded-for": "6.6.6.6" } })).toBe("3.3.3.3");
  });
  it("uses the rightmost x-forwarded-for entry, never the client-chosen first one", () => {
    expect(clientIp({ headers: { "x-forwarded-for": "6.6.6.6, 10.0.0.1, 4.4.4.4" } })).toBe("4.4.4.4");
  });
  it("falls back to the socket address", () => {
    expect(clientIp({ headers: {}, socket: { remoteAddress: "5.5.5.5" } })).toBe("5.5.5.5");
  });
});

describe("A10: appBaseUrl", () => {
  it("uses APP_BASE_URL when set", () => {
    process.env.APP_BASE_URL = "https://log.example.com/";
    expect(appBaseUrl({ headers: { host: "evil.example" } })).toBe("https://log.example.com");
  });
  it("is required in production", () => {
    delete process.env.APP_BASE_URL;
    process.env.VERCEL_ENV = "production";
    expect(() => appBaseUrl({ headers: { host: "localhost:3000" } })).toThrow(/APP_BASE_URL/);
  });
  it("never trusts a non-local Host header", () => {
    delete process.env.APP_BASE_URL;
    delete process.env.VERCEL_ENV;
    process.env.NODE_ENV = "development";
    expect(() => appBaseUrl({ headers: { host: "evil.example" } })).toThrow();
    expect(appBaseUrl({ headers: { host: "localhost:5173" } })).toBe("http://localhost:5173");
  });
});

describe("A8: cron secret", () => {
  it("fails closed when CRON_SECRET is unset outside tests", () => {
    delete process.env.CRON_SECRET;
    process.env.NODE_ENV = "production";
    expect(cronAuthorized({ headers: {} })).toBe(false);
    expect(cronAuthorized({ headers: { authorization: "Bearer " } })).toBe(false);
  });
  it("checks the bearer secret", () => {
    process.env.CRON_SECRET = "cron-secret-value";
    expect(cronAuthorized({ headers: { authorization: "Bearer cron-secret-value" } })).toBe(true);
    expect(cronAuthorized({ headers: { authorization: "Bearer cron-secret-valuX" } })).toBe(false);
    expect(cronAuthorized({ headers: {} })).toBe(false);
  });
  it("safeEqual compares exactly", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });
});

describe("A4: bootstrap token presentation", () => {
  it("accepts the token only from a header", () => {
    process.env.ADMIN_BOOTSTRAP_TOKEN = "bootstrap-token-0123456789";
    expect(bootstrapTokenPresented({ headers: { "x-admin-bootstrap": "bootstrap-token-0123456789" } })).toBe(true);
    expect(bootstrapTokenPresented({ headers: { "x-admin-token": "bootstrap-token-0123456789" } })).toBe(true);
    expect(bootstrapTokenPresented({ headers: { "x-admin-bootstrap": "wrong" } })).toBe(false);
    expect(bootstrapTokenPresented({ headers: {} })).toBe(false);
  });
  it("is disabled when unset or too short", () => {
    delete process.env.ADMIN_BOOTSTRAP_TOKEN;
    expect(bootstrapTokenPresented({ headers: { "x-admin-bootstrap": "" } })).toBe(false);
    process.env.ADMIN_BOOTSTRAP_TOKEN = "short";
    expect(bootstrapTokenPresented({ headers: { "x-admin-bootstrap": "short" } })).toBe(false);
  });
});

describe("A7: database TLS", () => {
  const remote = "postgresql://u:p@db.example.com:6543/postgres";
  it("verifies certificates for remote hosts by default", () => {
    const c = connectionConfigFor(remote, {});
    expect(c.ssl).toEqual({ rejectUnauthorized: true });
  });
  it("uses a CA from DATABASE_CA_CERT", () => {
    const c = connectionConfigFor(remote, { DATABASE_CA_CERT: "-----BEGIN CERTIFICATE-----\\nabc\\n-----END CERTIFICATE-----" });
    expect(c.ssl?.rejectUnauthorized).toBe(true);
    expect(c.ssl?.ca).toBe("-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----");
  });
  it("strips sslmode from the URL so it cannot downgrade verification", () => {
    const c = connectionConfigFor(`${remote}?sslmode=no-verify&application_name=x`, {});
    expect(c.connectionString).not.toMatch(/sslmode/);
    expect(c.connectionString).toMatch(/application_name=x/);
    expect(c.ssl?.rejectUnauthorized).toBe(true);
  });
  it("allows the insecure opt-out only outside production", () => {
    expect(connectionConfigFor(remote, { DATABASE_SSL_INSECURE: "true" }).ssl).toEqual({ rejectUnauthorized: false });
    expect(() => connectionConfigFor(remote, { DATABASE_SSL_INSECURE: "true", NODE_ENV: "production" })).toThrow();
  });
  it("keeps local connections without TLS", () => {
    expect(connectionConfigFor("postgresql://dev:dev@localhost/x", {}).ssl).toBeUndefined();
  });
});

describe("TOTP step matching", () => {
  it("returns the matched counter, or null", () => {
    const secret = generateTotpSecret();
    const now = 1_700_000_000_000;
    const counter = Math.floor(now / 30_000);
    expect(matchTotpStep(hotp(secret, counter), secret, { nowMs: now })).toBe(counter);
    expect(matchTotpStep(hotp(secret, counter - 1), secret, { nowMs: now })).toBe(counter - 1);
    expect(matchTotpStep(hotp(secret, counter - 5), secret, { nowMs: now })).toBeNull();
  });
});

describe("A1: token versions in tokens", () => {
  it("embeds the version in session and device tokens", async () => {
    const s = await signSession({ sub: "u1", roles: ["PILOT"], email: "a@b.c", tokenVersion: 7 }, SECRET);
    expect((await verifySession(s, SECRET)).tokenVersion).toBe(7);
    const r = await signRefresh("u1", SECRET, "90d", 3);
    expect(await verifyRefresh(r, SECRET)).toEqual({ sub: "u1", tokenVersion: 3 });
  });
  it("treats tokens without a version as version 0", async () => {
    const s = await signSession({ sub: "u1", roles: ["PILOT"], email: "a@b.c" }, SECRET);
    expect((await verifySession(s, SECRET)).tokenVersion).toBe(0);
  });
});
