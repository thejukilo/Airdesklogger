/**
 * Database-backed rate limiting and lockout for authentication endpoints.
 *
 * Serverless functions keep no memory between invocations and run as many
 * parallel instances, so counters live in PostgreSQL (table auth_attempts),
 * one row per (kind, key). A key identifies the thing being protected: an
 * account ("acct:<userId>"), an email address ("email:<address>") or a client
 * IP ("ip:<address>"); keys are stored as SHA-256 hashes, never raw.
 *
 * Each failure (or, for request-type kinds such as password reset, each
 * request) increments the counter. Once it reaches the kind's limit the key is
 * locked for `baseLockSec`, doubling with every further failure up to
 * `maxLockSec` (exponential backoff). The counter resets after `windowSec` of
 * quiet. Per-IP limits are looser than per-account ones, since many users can
 * share an IP. A successful login only clears the account key, never the IP
 * key, so one valid account cannot be used to reset an attacker's IP counter.
 *
 * Usage:
 *   await assertNotRateLimited("login", keys);   // throws RateLimitError (429)
 *   ... on failure: await recordFailure("login", keys);
 *   ... on success: await clearFailures("login", [accountKey]);
 * or for request-type limits:  await consumeRateLimit("password_reset", keys);
 */

import { createHash } from "node:crypto";
import { getPool } from "../db/pool.js";

export type RateLimitKind =
  | "login" // password failures
  | "totp" // second-factor failures: login MFA, MFA activation, admin and sign step-up
  | "reauth" // password re-confirmation (MFA setup, account deletion)
  | "password_reset" // reset-link requests
  | "verify_resend" // verification email resends
  | "verify_email" // verification token submissions (guessing)
  | "register" // registrations
  | "signoff" // public sign-off page: unknown/expired tokens and wrong in-person codes (per IP)
  | "signoff_code"; // in-person sign-off codes sent (per request and per IP)

interface Policy {
  /** Failures before an account/email key locks. */
  limit: number;
  /** Failures before an IP key locks. */
  ipLimit: number;
  /** Seconds of quiet after which the counter resets. */
  windowSec: number;
  baseLockSec: number;
  maxLockSec: number;
}

const POLICIES: Record<RateLimitKind, Policy> = {
  login: { limit: 5, ipLimit: 30, windowSec: 900, baseLockSec: 60, maxLockSec: 3600 },
  totp: { limit: 5, ipLimit: 30, windowSec: 900, baseLockSec: 60, maxLockSec: 3600 },
  reauth: { limit: 5, ipLimit: 30, windowSec: 900, baseLockSec: 60, maxLockSec: 3600 },
  password_reset: { limit: 3, ipLimit: 20, windowSec: 3600, baseLockSec: 900, maxLockSec: 86400 },
  verify_resend: { limit: 3, ipLimit: 20, windowSec: 3600, baseLockSec: 900, maxLockSec: 86400 },
  verify_email: { limit: 20, ipLimit: 30, windowSec: 3600, baseLockSec: 300, maxLockSec: 86400 },
  register: { limit: 3, ipLimit: 10, windowSec: 3600, baseLockSec: 900, maxLockSec: 86400 },
  signoff: { limit: 10, ipLimit: 20, windowSec: 900, baseLockSec: 300, maxLockSec: 3600 },
  signoff_code: { limit: 5, ipLimit: 10, windowSec: 3600, baseLockSec: 900, maxLockSec: 86400 },
};

export class RateLimitError extends Error {
  status = 429;
  retryAfterSec: number;
  constructor(retryAfterSec: number) {
    super("Too many attempts. Please wait a while and try again.");
    this.name = "RateLimitError";
    this.retryAfterSec = Math.max(1, Math.ceil(retryAfterSec));
  }
}

/** Key helpers. Pass any that apply; undefined entries are ignored. */
export const rlKey = {
  account: (userId: string) => `acct:${userId}`,
  email: (email: string) => `email:${email.trim().toLowerCase()}`,
  ip: (ip: string | undefined) => (ip ? `ip:${ip}` : undefined),
};

function hashKey(key: string): string {
  return createHash("sha256").update(key, "utf8").digest("hex");
}

function clean(keys: Array<string | undefined>): string[] {
  return Array.from(new Set(keys.filter((k): k is string => typeof k === "string" && k.length > 0)));
}

/** Throw RateLimitError if any of the keys is currently locked for this kind. */
export async function assertNotRateLimited(
  kind: RateLimitKind,
  keys: Array<string | undefined>,
): Promise<void> {
  const list = clean(keys);
  if (list.length === 0) return;
  const { rows } = await getPool().query(
    `SELECT EXTRACT(EPOCH FROM (max(locked_until) - now()))::float8 AS wait
       FROM auth_attempts
      WHERE kind = $1 AND key = ANY($2) AND locked_until > now()`,
    [kind, list.map(hashKey)],
  );
  const wait = rows[0]?.wait as number | null | undefined;
  if (wait != null && wait > 0) throw new RateLimitError(wait);
}

/** Count a failed attempt against every key, locking keys that reach their limit. */
export async function recordFailure(kind: RateLimitKind, keys: Array<string | undefined>): Promise<void> {
  const p = POLICIES[kind];
  const pool = getPool();
  for (const key of clean(keys)) {
    const limit = key.startsWith("ip:") ? p.ipLimit : p.limit;
    // Atomic upsert. The counter restarts after a quiet window (and only when
    // no lock is still running); once at/over the limit the lock length doubles
    // per extra failure, capped.
    await pool.query(
      `INSERT INTO auth_attempts AS a (kind, key, failures, locked_until, updated_at)
       VALUES ($1, $2, 1, CASE WHEN $3::int <= 1 THEN now() + make_interval(secs => $4::float8) END, now())
       ON CONFLICT (kind, key) DO UPDATE SET
         failures = CASE
           WHEN a.updated_at < now() - make_interval(secs => $5::float8)
            AND (a.locked_until IS NULL OR a.locked_until <= now()) THEN 1
           ELSE a.failures + 1 END,
         locked_until = CASE
           WHEN (CASE
                   WHEN a.updated_at < now() - make_interval(secs => $5::float8)
                    AND (a.locked_until IS NULL OR a.locked_until <= now()) THEN 1
                   ELSE a.failures + 1 END) >= $3::int
           THEN now() + make_interval(secs => LEAST($6::float8,
                  $4::float8 * power(2, LEAST(20, (CASE
                   WHEN a.updated_at < now() - make_interval(secs => $5::float8)
                    AND (a.locked_until IS NULL OR a.locked_until <= now()) THEN 1
                   ELSE a.failures + 1 END) - $3::int))))
           ELSE a.locked_until END,
         updated_at = now()`,
      [kind, hashKey(key), limit, p.baseLockSec, p.windowSec, p.maxLockSec],
    );
  }
  // Opportunistic housekeeping: drop long-quiet, unlocked rows.
  if (Math.random() < 0.02) {
    await pool.query(
      `DELETE FROM auth_attempts
        WHERE updated_at < now() - interval '2 days'
          AND (locked_until IS NULL OR locked_until < now())`,
    );
  }
}

/** Forget failures for the given keys (call with the account key after a success). */
export async function clearFailures(kind: RateLimitKind, keys: Array<string | undefined>): Promise<void> {
  const list = clean(keys);
  if (list.length === 0) return;
  await getPool().query("DELETE FROM auth_attempts WHERE kind = $1 AND key = ANY($2)", [
    kind,
    list.map(hashKey),
  ]);
}

/**
 * For request-type limits (password reset, resend, register): reject if
 * locked, otherwise count this request. The request that reaches the limit is
 * still served; the next one is refused until the lock expires.
 */
export async function consumeRateLimit(kind: RateLimitKind, keys: Array<string | undefined>): Promise<void> {
  await assertNotRateLimited(kind, keys);
  await recordFailure(kind, keys);
}
