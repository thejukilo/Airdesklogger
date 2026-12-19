/**
 * Session tokens (JWT, HS256).
 *
 * Sessions are short lived and stateless. The secret is passed in rather than
 * read from the environment here, so the functions stay easy to test and the
 * deployment controls where the secret comes from. Tokens carry the user id,
 * the roles at issue time (informational only: requireUser reloads the roles
 * from the database) and the account's token_version, which lets the server
 * revoke every outstanding session by bumping the version.
 */

import { SignJWT, jwtVerify } from "jose";
import type { Role } from "./roles.js";

export interface SessionClaims {
  sub: string; // user id
  roles: Role[];
  email: string;
  /**
   * The account's token_version when the token was issued. Absent on tokens
   * minted before revocation existed; those are treated as version 0.
   */
  tokenVersion?: number;
}

const ISSUER = "airdesklogger";
const AUDIENCE = "airdesklogger:api";
/**
 * Device ("refresh") tokens carry a distinct audience so a session token can
 * never be used where a device token is expected, or vice versa. A device token
 * is long lived and lets a trusted device mint a fresh session after biometric
 * unlock; it is kept in the device keychain, never in the app's web storage.
 */
const REFRESH_AUDIENCE = "airdesklogger:refresh";

function keyFrom(secret: string): Uint8Array {
  if (secret.length < 32) {
    throw new Error("Session secret must be at least 32 characters.");
  }
  return new TextEncoder().encode(secret);
}

export async function signSession(
  claims: SessionClaims,
  secret: string,
  expiresIn: string = "8h",
): Promise<string> {
  return new SignJWT({ roles: claims.roles, email: claims.email, tv: claims.tokenVersion ?? 0 })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(claims.sub)
    .setIssuedAt()
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setExpirationTime(expiresIn)
    .sign(keyFrom(secret));
}

export async function verifySession(token: string, secret: string): Promise<SessionClaims> {
  const { payload } = await jwtVerify(token, keyFrom(secret), {
    issuer: ISSUER,
    audience: AUDIENCE,
  });
  return {
    sub: String(payload.sub),
    roles: (payload.roles as Role[]) ?? [],
    email: String(payload.email ?? ""),
    tokenVersion: typeof payload.tv === "number" ? payload.tv : 0,
  };
}

/**
 * Mint a long-lived device token for biometric sign-in. It carries only the
 * user id and the token_version: the refresh endpoint loads the account fresh
 * when exchanging it, so roles, email and subscription state are never stale,
 * and a bumped version (password reset, log out everywhere) revokes it. Ninety days balances
 * convenience against the window a stolen-but-unlocked device token stays valid.
 */
export async function signRefresh(
  userId: string,
  secret: string,
  expiresIn: string = "90d",
  tokenVersion: number = 0,
): Promise<string> {
  return new SignJWT({ tv: tokenVersion })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuedAt()
    .setIssuer(ISSUER)
    .setAudience(REFRESH_AUDIENCE)
    .setExpirationTime(expiresIn)
    .sign(keyFrom(secret));
}

/** Verify a device token and return the user id and token version it was issued for. */
export async function verifyRefresh(
  token: string,
  secret: string,
): Promise<{ sub: string; tokenVersion: number }> {
  const { payload } = await jwtVerify(token, keyFrom(secret), {
    issuer: ISSUER,
    audience: REFRESH_AUDIENCE,
  });
  return { sub: String(payload.sub), tokenVersion: typeof payload.tv === "number" ? payload.tv : 0 };
}

/**
 * Admin step-up ("sudo") tokens. After an administrator presents a fresh TOTP
 * code, the server issues one of these for a few minutes so a run of admin
 * actions does not need a new code each time (a code can only be used once).
 * Distinct audience; bound to the user and token_version.
 */
const STEP_UP_AUDIENCE = "airdesklogger:admin-step-up";

export async function signAdminStepUp(
  userId: string,
  tokenVersion: number,
  secret: string,
  expiresIn: string = "5m",
): Promise<string> {
  return new SignJWT({ tv: tokenVersion })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuedAt()
    .setIssuer(ISSUER)
    .setAudience(STEP_UP_AUDIENCE)
    .setExpirationTime(expiresIn)
    .sign(keyFrom(secret));
}

export async function verifyAdminStepUp(
  token: string,
  secret: string,
): Promise<{ sub: string; tokenVersion: number }> {
  const { payload } = await jwtVerify(token, keyFrom(secret), {
    issuer: ISSUER,
    audience: STEP_UP_AUDIENCE,
  });
  return { sub: String(payload.sub), tokenVersion: typeof payload.tv === "number" ? payload.tv : 0 };
}
