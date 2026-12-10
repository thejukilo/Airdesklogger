/**
 * Session tokens (JWT, HS256).
 *
 * Sessions are short lived and stateless. The secret is passed in rather than
 * read from the environment here, so the functions stay easy to test and the
 * deployment controls where the secret comes from. Tokens carry the user id and
 * the roles, which is enough for the authorisation checks in roles.ts.
 */

import { SignJWT, jwtVerify } from "jose";
import type { Role } from "./roles.js";

export interface SessionClaims {
  sub: string; // user id
  roles: Role[];
  email: string;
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
  return new SignJWT({ roles: claims.roles, email: claims.email })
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
  };
}

/**
 * Mint a long-lived device token for biometric sign-in. It carries only the
 * user id: the refresh endpoint loads the account fresh when exchanging it, so
 * roles, email and subscription state are never stale. Ninety days balances
 * convenience against the window a stolen-but-unlocked device token stays valid.
 */
export async function signRefresh(
  userId: string,
  secret: string,
  expiresIn: string = "90d",
): Promise<string> {
  return new SignJWT({})
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuedAt()
    .setIssuer(ISSUER)
    .setAudience(REFRESH_AUDIENCE)
    .setExpirationTime(expiresIn)
    .sign(keyFrom(secret));
}

/** Verify a device token and return the user id it was issued for. */
export async function verifyRefresh(token: string, secret: string): Promise<{ sub: string }> {
  const { payload } = await jwtVerify(token, keyFrom(secret), {
    issuer: ISSUER,
    audience: REFRESH_AUDIENCE,
  });
  return { sub: String(payload.sub) };
}
