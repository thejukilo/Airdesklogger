/**
 * Request-side authentication helpers.
 *
 * requireUser pulls the bearer token off the request, verifies it, loads the
 * account (one query) and returns the session claims with the roles and email
 * FROM THE DATABASE. A token for a deleted account, or whose token_version is
 * older than the account's (password reset, log out everywhere, MFA or role
 * change), is rejected. Handlers call it at the top and let an AuthError turn
 * into the right HTTP status. The request type is kept as a minimal structural shape
 * so this stays testable without constructing a full framework request.
 */

import { signSession, verifySession, type SessionClaims } from "../auth/tokens.js";
import type { Role } from "../auth/roles.js";
import { getJwtSecret } from "../config.js";
import { userCanWrite } from "../db/subscriptionRepository.js";
import { getAuthState } from "../db/authRepository.js";
import { RateLimitError } from "../auth/rateLimit.js";

export interface IncomingLike {
  headers: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string | undefined } | undefined;
}

export class AuthError extends Error {
  status: number;
  /** Extra JSON fields for the response body (e.g. { stepUpRequired: true }). */
  extra: Record<string, unknown> | undefined;
  constructor(message: string, status = 401, extra?: Record<string, unknown>) {
    super(message);
    this.name = "AuthError";
    this.status = status;
    this.extra = extra;
  }
}

function header(req: IncomingLike, name: string): string | undefined {
  const value = req.headers[name] ?? req.headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

export function bearerToken(req: IncomingLike): string | null {
  const auth = header(req, "authorization");
  if (!auth) return null;
  const match = /^Bearer\s+(.+)$/i.exec(auth);
  return match ? match[1]!.trim() : null;
}

export async function requireUser(req: IncomingLike): Promise<SessionClaims> {
  const token = bearerToken(req);
  if (!token) throw new AuthError("Missing bearer token.");
  let claims: SessionClaims;
  try {
    claims = await verifySession(token, getJwtSecret());
  } catch {
    throw new AuthError("Invalid or expired session.");
  }
  const state = await getAuthState(claims.sub);
  if (!state || state.deletedAt || (claims.tokenVersion ?? 0) !== state.tokenVersion) {
    throw new AuthError("Invalid or expired session.");
  }
  return { sub: state.id, roles: state.roles, email: state.email ?? "", tokenVersion: state.tokenVersion };
}

/** Mint a session token for an account at its current token_version. */
export async function sessionTokenFor(user: {
  id: string;
  roles: Role[];
  email: string | null;
  tokenVersion: number;
}): Promise<string> {
  return signSession(
    { sub: user.id, roles: user.roles, email: user.email ?? "", tokenVersion: user.tokenVersion },
    getJwtSecret(),
  );
}

/**
 * Throws AuthError 402 (Payment Required) when the holder's subscription
 * state does not allow writes. Called by every write endpoint at the same
 * point as requireUser. Read endpoints and DELETE-as-void are intentionally
 * not gated - the holder can always view and clean up their own data.
 */
export async function requireWriteCapability(userId: string): Promise<void> {
  const ok = await userCanWrite(userId);
  if (!ok) {
    throw new AuthError(
      "Your trial has ended. Subscribe to keep logging flights.",
      402,
    );
  }
}

/**
 * Client IP for the security log and rate limiting. Prefers the headers the
 * platform sets itself (x-real-ip / x-vercel-forwarded-for on Vercel), which a
 * client cannot forge. Otherwise uses the RIGHTMOST x-forwarded-for entry (the
 * one appended by the nearest proxy); the leftmost entries are whatever the
 * client chose to send.
 */
export function clientIp(req: IncomingLike): string | undefined {
  const real = header(req, "x-real-ip")?.trim();
  if (real) return real;
  const vercel = header(req, "x-vercel-forwarded-for");
  if (vercel) {
    const first = vercel.split(",")[0]!.trim();
    if (first) return first;
  }
  const fwd = header(req, "x-forwarded-for");
  if (fwd) {
    const parts = fwd.split(",").map((p) => p.trim()).filter(Boolean);
    if (parts.length > 0) return parts[parts.length - 1];
  }
  return req.socket?.remoteAddress;
}

interface ResponseLike {
  headersSent?: boolean;
  setHeader(name: string, value: string): unknown;
  status(code: number): { json(body: unknown): unknown };
}

/**
 * Answer an AuthError or RateLimitError (429 + Retry-After). Returns false for
 * any other error so the caller can handle it (generic 500, details logged).
 */
export function sendAuthFailure(res: ResponseLike, err: unknown): boolean {
  if (err instanceof AuthError) {
    res.status(err.status).json({ error: err.message, ...(err.extra ?? {}) });
    return true;
  }
  if (err instanceof RateLimitError) {
    res.setHeader("Retry-After", String(err.retryAfterSec));
    res.status(429).json({ error: err.message, retryAfterSec: err.retryAfterSec });
    return true;
  }
  return false;
}

/**
 * Wait until at least `minMs` have passed since `startedAt`. Used by endpoints
 * whose work differs depending on whether an account exists (password reset,
 * verification resend, registration) so response time does not reveal it.
 */
export async function padResponseTime(startedAt: number, minMs: number): Promise<void> {
  const wait = startedAt + minMs - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
}
