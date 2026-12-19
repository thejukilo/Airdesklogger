/**
 * Reads the secrets the auth layer needs from the environment, and fails loudly
 * if they are missing or too weak. Keeping this in one place means a handler
 * never reads process.env directly, and a misconfigured deployment is caught at
 * the first request rather than producing silently insecure behaviour.
 *
 * Required environment variables:
 *   AUTH_JWT_SECRET          at least 32 characters; signs session tokens.
 *   AUTH_SIGNING_MASTER_KEY  64 hex characters (32 bytes); wraps signing keys.
 *   APP_BASE_URL             public origin for email links (required in production).
 *   CRON_SECRET              bearer secret for the cron endpoints (required).
 */

import { createHash, timingSafeEqual } from "node:crypto";

export function getJwtSecret(): string {
  const secret = process.env.AUTH_JWT_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("AUTH_JWT_SECRET is missing or shorter than 32 characters.");
  }
  return secret;
}

export function getSigningMasterKey(): string {
  const key = process.env.AUTH_SIGNING_MASTER_KEY;
  if (!key || !/^[0-9a-fA-F]{64}$/.test(key)) {
    throw new Error("AUTH_SIGNING_MASTER_KEY is missing or not 64 hex characters.");
  }
  return key;
}

/** True on a production deployment (Vercel production or NODE_ENV=production). */
export function isProduction(): boolean {
  return process.env.VERCEL_ENV === "production" || process.env.NODE_ENV === "production";
}

/** Constant-time string comparison (hashes first so lengths never leak). */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a, "utf8").digest();
  const hb = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(ha, hb) && a.length === b.length;
}

interface HeaderBag {
  headers: Record<string, string | string[] | undefined>;
}

function firstHeader(req: HeaderBag, name: string): string | undefined {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
}

const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/i;

/**
 * The public origin used to build links in emails (verification, password
 * reset, sign-off). Never derived from the request's Host header outside
 * local development, because that header is attacker-controlled and would let
 * someone send a genuine reset email whose link points at their own server.
 *
 *   APP_BASE_URL set               -> used (trailing slash trimmed)
 *   production, APP_BASE_URL unset -> throws (misconfiguration)
 *   Vercel preview                 -> https://$VERCEL_URL (set by the platform)
 *   otherwise                      -> the Host header, only if it is localhost
 */
export function appBaseUrl(req?: HeaderBag): string {
  const configured = process.env.APP_BASE_URL?.trim();
  if (configured) return configured.replace(/\/+$/, "");
  if (isProduction()) {
    throw new Error("APP_BASE_URL must be set in production.");
  }
  if (process.env.VERCEL_ENV === "preview" && process.env.VERCEL_URL) {
    return `https://${process.env.VERCEL_URL}`;
  }
  const host = req ? firstHeader(req, "host") : undefined;
  if (host && LOCAL_HOST.test(host)) return `http://${host}`;
  throw new Error("APP_BASE_URL is not set and the request host is not local.");
}

/**
 * Check the ADMIN_BOOTSTRAP_TOKEN presented in a request header
 * (X-Admin-Bootstrap or X-Admin-Token; never the query string or body) in
 * constant time. Whether bootstrap is still permitted at all (no admin exists
 * yet) is checked separately against the database.
 */
export function bootstrapTokenPresented(req: HeaderBag): boolean {
  const expected = process.env.ADMIN_BOOTSTRAP_TOKEN;
  if (!expected || expected.length < 16) return false;
  const presented = firstHeader(req, "x-admin-bootstrap") ?? firstHeader(req, "x-admin-token");
  if (!presented) return false;
  return safeEqual(presented, expected);
}

/**
 * Authorise a cron invocation: Authorization: Bearer $CRON_SECRET, compared in
 * constant time. Fails closed when CRON_SECRET is unset, except under the test
 * runner (NODE_ENV=test).
 */
export function cronAuthorized(req: HeaderBag): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return process.env.NODE_ENV === "test";
  const auth = firstHeader(req, "authorization") ?? "";
  return safeEqual(auth, `Bearer ${secret}`);
}
