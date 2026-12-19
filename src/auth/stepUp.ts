/**
 * Second-factor verification shared by every place that accepts a TOTP code
 * (sign-in, MFA enrolment, admin step-up, entry sign-off step-up), plus the
 * admin step-up gate.
 *
 * - verifyTotpOnce: a code is accepted only once. The matched time-step is
 *   stored per account with an atomic compare-and-set (pilots.mfa_last_step),
 *   so replaying a code, even within its validity window, fails.
 * - verifyTotpStepUp: verifyTotpOnce behind the "totp" rate limit (per account
 *   and per IP), recording failures.
 * - loadMfaSecret / loadSigningKey: unwrap with the account-bound associated
 *   data, transparently re-wrapping legacy (no-AAD) values.
 */

import type { Role } from "./roles.js";
import { matchTotpStep } from "./totp.js";
import { isLegacyWrap, mfaAad, signingAad, unwrapPrivateKey, wrapPrivateKey } from "./signingKeys.js";
import { signAdminStepUp, verifyAdminStepUp } from "./tokens.js";
import { assertNotRateLimited, clearFailures, recordFailure, rlKey } from "./rateLimit.js";
import { bootstrapTokenPresented, getJwtSecret, getSigningMasterKey } from "../config.js";
import {
  adminExists,
  consumeTotpStep,
  getUserById,
  logAccountEvent,
  rewrapMfaSecret,
  rewrapSigningKey,
  type UserRow,
} from "../db/authRepository.js";
import { AuthError, clientIp, requireUser, type IncomingLike } from "../http/auth.js";
import type { SessionClaims } from "./tokens.js";

/**
 * Verify `code` against `secret` and atomically mark its time-step as used for
 * the account. Returns false for a wrong code or a replayed/older step.
 */
export async function verifyTotpOnce(userId: string, secret: string, code: string): Promise<boolean> {
  const trimmed = code.trim();
  if (!/^\d{6}$/.test(trimmed)) return false;
  const step = matchTotpStep(trimmed, secret);
  if (step === null) return false;
  return consumeTotpStep(userId, step);
}

/**
 * Rate-limited, single-use TOTP check. Throws RateLimitError (status 429,
 * retryAfterSec) while the account or IP is locked out; otherwise returns
 * whether the code was accepted. Failures count towards the lockout.
 */
export async function verifyTotpStepUp(args: {
  userId: string;
  secret: string;
  code: string;
  ip?: string | undefined;
}): Promise<boolean> {
  const keys = [rlKey.account(args.userId), rlKey.ip(args.ip)];
  await assertNotRateLimited("totp", keys);
  const ok = await verifyTotpOnce(args.userId, args.secret, args.code);
  if (!ok) {
    await recordFailure("totp", keys);
    return false;
  }
  await clearFailures("totp", [rlKey.account(args.userId)]);
  return true;
}

/** Decrypt the account's active TOTP secret (AAD-bound; legacy values are re-wrapped). */
export async function loadMfaSecret(user: Pick<UserRow, "id" | "mfaSecretWrapped">): Promise<string> {
  if (!user.mfaSecretWrapped) throw new Error("No MFA secret on this account.");
  const master = getSigningMasterKey();
  const secret = unwrapPrivateKey(user.mfaSecretWrapped, master, mfaAad(user.id));
  if (isLegacyWrap(user.mfaSecretWrapped)) {
    try {
      await rewrapMfaSecret(user.id, user.mfaSecretWrapped, wrapPrivateKey(secret, master, mfaAad(user.id)));
    } catch (err) {
      console.error("MFA secret rewrap failed:", err);
    }
  }
  return secret;
}

/** Decrypt the account's signing key (AAD-bound; legacy values are re-wrapped). */
export async function loadSigningKey(user: Pick<UserRow, "id" | "signingKeyWrapped">): Promise<string> {
  if (!user.signingKeyWrapped) throw new Error("No signing key on this account.");
  const master = getSigningMasterKey();
  const pem = unwrapPrivateKey(user.signingKeyWrapped, master, signingAad(user.id));
  if (isLegacyWrap(user.signingKeyWrapped)) {
    try {
      await rewrapSigningKey(user.id, user.signingKeyWrapped, wrapPrivateKey(pem, master, signingAad(user.id)));
    } catch (err) {
      console.error("Signing key rewrap failed:", err);
    }
  }
  return pem;
}

function header(req: IncomingLike, name: string): string | undefined {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
}

export interface AdminStepUp {
  claims: SessionClaims & { roles: Role[] };
  user: UserRow;
  /** A fresh 5-minute step-up token when a TOTP code was just verified; send it back in X-Admin-Step-Up. */
  stepUpToken?: string;
}

/**
 * Gate for administrator endpoints:
 *   1. a valid session whose account holds ADMIN in the database;
 *   2. MFA enrolled (428 otherwise, so the SPA can prompt enrolment);
 *   3. either a fresh, single-use TOTP code in X-MFA-Code (rate limited), or a
 *      step-up token (X-Admin-Step-Up) issued within the last 5 minutes after
 *      such a code, for the same account and token_version.
 * Failures throw AuthError with status 403 and { stepUpRequired: true }
 * (403, not 401, so the client does not drop the whole session).
 */
export async function requireAdminStepUp(req: IncomingLike): Promise<AdminStepUp> {
  const claims = await requireUser(req);
  if (!claims.roles.includes("ADMIN")) throw new AuthError("Administrator access required.", 403);
  const user = await getUserById(claims.sub);
  if (!user || user.deletedAt) throw new AuthError("Administrator access required.", 403);
  if (!user.mfaEnabled || !user.mfaSecretWrapped) {
    throw new AuthError("Enroll in two-factor authentication before opening the admin area.", 428);
  }

  const stepUp = header(req, "x-admin-step-up")?.trim();
  if (stepUp) {
    try {
      const t = await verifyAdminStepUp(stepUp, getJwtSecret());
      if (t.sub === user.id && t.tokenVersion === user.tokenVersion) return { claims, user };
    } catch {
      // fall through to the code check
    }
  }

  const code = header(req, "x-mfa-code")?.trim() ?? "";
  const ip = clientIp(req);
  if (!/^\d{6}$/.test(code)) {
    throw new AuthError("Enter the current 6-digit code from your authenticator.", 403, { stepUpRequired: true });
  }
  const ok = await verifyTotpStepUp({ userId: user.id, secret: await loadMfaSecret(user), code, ip });
  if (!ok) {
    await logAccountEvent({ userId: user.id, eventType: "ADMIN_STEP_UP_FAILED", ...(ip ? { ip } : {}) });
    throw new AuthError("That code did not match or was already used. Wait for the next code.", 403, {
      stepUpRequired: true,
    });
  }
  await logAccountEvent({ userId: user.id, eventType: "ADMIN_STEP_UP", ...(ip ? { ip } : {}) });
  return { claims, user, stepUpToken: await signAdminStepUp(user.id, user.tokenVersion, getJwtSecret()) };
}

/**
 * Gate for the reference-data seed/import endpoints: either the bootstrap
 * token in a header (X-Admin-Bootstrap / X-Admin-Token) while NO administrator
 * exists yet (first-deploy seeding), or a full admin step-up.
 */
export async function requireAdminOrBootstrap(
  req: IncomingLike,
): Promise<{ via: "bootstrap" | "admin"; stepUpToken?: string }> {
  if (bootstrapTokenPresented(req) && !(await adminExists())) return { via: "bootstrap" };
  const { stepUpToken } = await requireAdminStepUp(req);
  return stepUpToken ? { via: "admin", stepUpToken } : { via: "admin" };
}
