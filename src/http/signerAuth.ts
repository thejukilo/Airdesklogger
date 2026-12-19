/**
 * Helpers for the signing endpoints: evidence capture for every signature, and
 * the step-up for account-based signing (api/entries/[id]/sign.ts): a registered
 * signer with MFA presents a current TOTP code, the attempt is recorded in the
 * security log, and the signer's persistent registered key is unwrapped only
 * for this request.
 */

import { verifyTotpStepUp, loadMfaSecret, loadSigningKey } from "../auth/stepUp.js";
import { canSignAs, type SignerCapacity } from "../auth/roles.js";
import { logAccountEvent, type UserRow } from "../db/authRepository.js";
import type { RequestSigner, SigningContext } from "../db/repository.js";
import { clientIp, type IncomingLike } from "./auth.js";
import type { SignerRole } from "../domain/signature.js";

export class SignerAuthError extends Error {
  status: number;
  constructor(message: string, status = 403) {
    super(message);
    this.name = "SignerAuthError";
    this.status = status;
  }
}

/**
 * Evidence about the signing request: client IP (as the auth layer derives it),
 * user agent and the coarse geolocation Vercel attaches (URL-encoded headers).
 */
export function signingContext(req: IncomingLike): SigningContext {
  const header = (name: string): string | null => {
    const v = req.headers[name];
    const s = Array.isArray(v) ? v[0] : v;
    if (!s) return null;
    try {
      return decodeURIComponent(s).slice(0, 200);
    } catch {
      return s.slice(0, 200);
    }
  };
  const ua = req.headers["user-agent"];
  return {
    ip: clientIp(req) ?? null,
    userAgent: (Array.isArray(ua) ? ua[0] : ua)?.slice(0, 500) ?? null,
    geoCountry: header("x-vercel-ip-country"),
    geoRegion: header("x-vercel-ip-country-region"),
    geoCity: header("x-vercel-ip-city"),
  };
}

/**
 * Check the signer's account can sign at all, verify the TOTP code, record the
 * step-up and return the keys plus the signer context for the repository.
 */
export async function stepUpSigner(
  user: UserRow,
  code: string,
  detail: Record<string, unknown>,
  ip?: string,
): Promise<{ signer: RequestSigner; keys: { privateKey: string; publicKey: string } }> {
  const ipField = ip !== undefined ? { ip } : {};
  if (user.deletedAt) throw new SignerAuthError("This account has been closed.");
  if (!user.emailVerified) throw new SignerAuthError("Verify your email address before signing.");
  if (!user.mfaEnabled || !user.mfaSecretWrapped) {
    throw new SignerAuthError("Enable two-factor authentication on your account before signing.");
  }
  if (!user.signingKeyWrapped || !user.signingPublicKey) {
    throw new SignerAuthError("No signing key is provisioned for this account.", 409);
  }
  // Single-use (replay-protected) and rate-limited step-up; throws RateLimitError (429).
  const ok = await verifyTotpStepUp({ userId: user.id, secret: await loadMfaSecret(user), code, ...ipField });
  if (!ok) {
    await logAccountEvent({ userId: user.id, eventType: "SIGN_STEP_UP_FAILED", detail, ...ipField });
    throw new SignerAuthError("Second-factor code did not match.");
  }
  await logAccountEvent({ userId: user.id, eventType: "SIGN_STEP_UP", detail, ...ipField });

  const signer: RequestSigner = {
    id: user.id,
    name: user.name,
    email: user.email,
    canSignAs: (capacity: SignerRole) => canSignAs(user.roles, capacity as SignerCapacity),
    // Record the licence appropriate to the capacity being signed.
    licenseFor: (capacity: SignerRole) =>
      capacity === "EXAMINER"
        ? user.examinerCertificate
        : capacity === "INSTRUCTOR"
          ? user.instructorCertificate ?? user.examinerCertificate
          : user.licenseNumber,
  };
  return {
    signer,
    keys: { privateKey: await loadSigningKey(user), publicKey: user.signingPublicKey },
  };
}
