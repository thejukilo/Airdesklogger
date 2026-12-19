import type { VercelRequest, VercelResponse } from "@vercel/node";
import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { dummyVerifyPassword, hashPassword, verifyPassword } from "../../src/auth/passwords.js";
import { signRefresh, verifyRefresh } from "../../src/auth/tokens.js";
import { provisionSigningKeypair, signingAad } from "../../src/auth/signingKeys.js";
import { isRole, type Role } from "../../src/auth/roles.js";
import { assertNotRateLimited, clearFailures, consumeRateLimit, recordFailure, rlKey } from "../../src/auth/rateLimit.js";
import { loadMfaSecret, verifyTotpStepUp } from "../../src/auth/stepUp.js";
import {
  adminExists,
  bumpTokenVersion,
  createUser,
  getUserByEmail,
  getUserById,
  hashOneTimeToken,
  verifyEmailByToken,
  setEmailVerificationToken,
  setPasswordResetToken,
  consumePasswordReset,
  logAccountEvent,
} from "../../src/db/authRepository.js";
import { appBaseUrl, bootstrapTokenPresented, getJwtSecret, getSigningMasterKey, isProduction } from "../../src/config.js";
import {
  clientIp,
  padResponseTime,
  requireUser,
  sendAuthFailure,
  sessionTokenFor,
  AuthError,
} from "../../src/http/auth.js";
import {
  sendVerificationEmail,
  sendPasswordResetEmail,
  sendAccountExistsEmail,
  sendSecurityNoticeEmail,
} from "../../src/http/email.js";

/** Minimum response time for endpoints whose work depends on whether an account exists. */
const UNIFORM_RESPONSE_MS = process.env.NODE_ENV === "test" ? 0 : 2500;

/** The address a verification link points at (APP_BASE_URL; see appBaseUrl). */
function verificationLink(req: VercelRequest, token: string): string {
  return `${appBaseUrl(req)}/verify?token=${encodeURIComponent(token)}`;
}

/** Outside production, log a link that could not be emailed so a developer can finish the flow. */
function devLogLink(what: string, link: string): void {
  if (!isProduction()) console.info(`[dev] ${what} link (email not sent): ${link}`);
}

function ipField(ip: string | undefined): { ip?: string } {
  return ip !== undefined ? { ip } : {};
}

/**
 * Account actions, dispatched by the path segment so they share one serverless
 * function (the Vercel Hobby plan caps the number of functions). The public URLs
 * are unchanged: /api/auth/register, /api/auth/login, /api/auth/verify-email.
 */
export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  try {
    switch (String(req.query.action)) {
      case "register":
        return await register(req, res);
      case "login":
        return await login(req, res);
      case "logout-all":
      case "logout":
        return await logoutAll(req, res);
      case "biometric-enroll":
        return await biometricEnroll(req, res);
      case "biometric-refresh":
        return await biometricRefresh(req, res);
      case "verify-email":
        return await verifyEmail(req, res);
      case "resend-verification":
        return await resendVerification(req, res);
      case "request-password-reset":
        return await requestPasswordReset(req, res);
      case "reset-password":
        return await resetPassword(req, res);
      default:
        res.status(404).json({ error: "Unknown auth action." });
    }
  } catch (err) {
    if (!res.headersSent && sendAuthFailure(res, err)) return;
    // Always answer with JSON, even on an unexpected failure, so the client never
    // has to parse a platform error page. The detail goes to the server log, not
    // the response.
    console.error("auth handler error:", err);
    if (!res.headersSent) {
      res.status(500).json({ error: "Server error. Please try again." });
    }
  }
}

function body(req: VercelRequest): unknown {
  if (typeof req.body !== "string") return req.body;
  try {
    return JSON.parse(req.body);
  } catch {
    return undefined;
  }
}

// ---- register -----------------------------------------------------------------

const RegisterBody = z.object({
  email: z.string().email(),
  password: z.string().min(12),
  firstName: z.string().min(1, "First name is required."),
  lastName: z.string().min(1, "Last name is required."),
  dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date of birth is required (yyyy-mm-dd)."),
  addressStreet: z.string().min(1, "Street and number are required."),
  addressZip: z.string().min(1, "ZIP and place are required."),
  addressCountry: z.string().min(1, "Country is required."),
  licenseNumber: z.string().optional(),
  roles: z.array(z.string()).optional(),
});

/**
 * Registration answers identically whether or not the email already has an
 * account (202 + { ok: true }), so it cannot be used to enumerate users. A new
 * address gets a verification email; an existing one gets a "you already have
 * an account" email instead. The verification token is never returned.
 *
 * The only elevated role that can be requested is ADMIN, and only with the
 * bootstrap token in the X-Admin-Bootstrap header while no administrator
 * exists yet. Signer roles are granted by an administrator after checking the
 * certificate.
 */
async function register(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Use POST." });
    return;
  }
  const startedAt = Date.now();
  const parsed = RegisterBody.safeParse(body(req));
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request." });
    return;
  }
  const { email, password, firstName, lastName, dateOfBirth, addressStreet, addressZip, addressCountry, licenseNumber } = parsed.data;
  const ip = clientIp(req);
  await consumeRateLimit("register", [rlKey.email(email), rlKey.ip(ip)]);

  // EASA/FOCA 2.1.3 requires the holder's identity (forenames, surname, date of
  // birth, address) saved on the account; the display name is the two names.
  const name = `${firstName} ${lastName}`.trim();

  let roles: Role[] = ["PILOT"];
  const requested = (parsed.data.roles ?? []).filter((r) => r !== "PILOT");
  if (requested.length > 0) {
    if (requested.some((r) => r !== "ADMIN" || !isRole(r))) {
      res.status(403).json({ error: "Only the ADMIN role can be requested at registration." });
      return;
    }
    if (!bootstrapTokenPresented(req) || (await adminExists())) {
      res.status(403).json({ error: "Elevated roles require a valid bootstrap token." });
      return;
    }
    roles = ["PILOT", "ADMIN"];
  }

  // Hash first, for every request, so both outcomes cost the same Argon2 work.
  const passwordHash = await hashPassword(password);
  const existing = await getUserByEmail(email);

  let created = false;
  if (!existing) {
    const id = randomUUID();
    const { publicKey, wrappedPrivateKey } = provisionSigningKeypair(getSigningMasterKey(), signingAad(id));
    const emailVerificationToken = randomBytes(24).toString("base64url");
    try {
      const user = await createUser({
        id,
        email,
        passwordHash,
        name,
        firstName,
        lastName,
        dateOfBirth,
        addressStreet,
        addressZip,
        addressCountry,
        roles,
        emailVerificationToken,
        ...(licenseNumber !== undefined ? { licenseNumber } : {}),
        signingPublicKey: publicKey,
        signingKeyWrapped: wrappedPrivateKey,
      });
      created = true;
      await logAccountEvent({ userId: user.id, email, eventType: "REGISTER", ...ipField(ip) });
      if (roles.includes("ADMIN")) {
        await logAccountEvent({ userId: user.id, email, eventType: "ADMIN_BOOTSTRAP", detail: { via: "register" }, ...ipField(ip) });
      }
      const link = verificationLink(req, emailVerificationToken);
      const emailed = await sendVerificationEmail({ to: email, name: user.name, link });
      if (!emailed) devLogLink("verification", link);
    } catch (err) {
      // A concurrent registration for the same address won the unique index:
      // treat it like an existing account.
      if ((err as { code?: string }).code !== "23505") throw err;
    }
  }

  if (!created) {
    const owner = existing ?? (await getUserByEmail(email));
    await logAccountEvent({ ...(owner ? { userId: owner.id } : {}), email, eventType: "REGISTER_DUPLICATE", ...ipField(ip) });
    const base = appBaseUrl(req);
    await sendAccountExistsEmail({
      to: email,
      name: owner?.name ?? "",
      loginLink: `${base}/login`,
      resetLink: `${base}/forgot`,
    });
  }

  await padResponseTime(startedAt, UNIFORM_RESPONSE_MS);
  res.status(202).json({
    ok: true,
    message: "Check your email to finish creating your account.",
  });
}

// ---- login --------------------------------------------------------------------

const LoginBody = z.object({
  email: z.string().email(),
  password: z.string().min(1),
  code: z.string().optional(),
});

async function login(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Use POST." });
    return;
  }
  const parsed = LoginBody.safeParse(body(req));
  if (!parsed.success) {
    res.status(400).json({ error: "Email and password are required." });
    return;
  }
  const ip = clientIp(req);
  const emailKey = rlKey.email(parsed.data.email);
  const keys = [emailKey, rlKey.ip(ip)];
  await assertNotRateLimited("login", keys);

  const user = await getUserByEmail(parsed.data.email);
  const passwordOk =
    user && user.passwordHash && !user.deletedAt
      ? await verifyPassword(parsed.data.password, user.passwordHash)
      : await dummyVerifyPassword(parsed.data.password); // same Argon2 cost for unknown emails

  if (!user || !passwordOk) {
    await recordFailure("login", keys);
    await logAccountEvent({ ...(user ? { userId: user.id } : {}), email: parsed.data.email, eventType: "LOGIN_FAILED", ...ipField(ip) });
    res.status(401).json({ error: "Invalid email or password." });
    return;
  }
  await clearFailures("login", [emailKey]);

  // FOCA 2.1.3: a user's identity is confirmed through a verified email address
  // before the account can be used.
  if (!user.emailVerified) {
    await logAccountEvent({ userId: user.id, email: user.email ?? "", eventType: "LOGIN_FAILED", detail: { reason: "unverified" }, ...ipField(ip) });
    res.status(403).json({ error: "Please verify your email address before signing in." });
    return;
  }

  // Optional two-factor at sign-in: when the holder has turned it on, the
  // password alone is not enough. The first request (no code) is answered with a
  // challenge; the client then resubmits with the current authenticator code.
  if (user.mfaEnabled && user.mfaRequiredForLogin) {
    const code = parsed.data.code?.trim();
    if (!code) {
      res.status(200).json({ mfaRequired: true });
      return;
    }
    const ok =
      Boolean(user.mfaSecretWrapped) &&
      (await verifyTotpStepUp({ userId: user.id, secret: await loadMfaSecret(user), code, ip }));
    if (!ok) {
      await logAccountEvent({ userId: user.id, email: user.email ?? "", eventType: "LOGIN_FAILED", detail: { reason: "mfa" }, ...ipField(ip) });
      res.status(401).json({ error: "That second-factor code did not match or was already used." });
      return;
    }
  }

  const token = await sessionTokenFor(user);
  await logAccountEvent({ userId: user.id, email: user.email ?? "", eventType: "LOGIN_SUCCESS", ...ipField(ip) });

  res.status(200).json({
    token,
    user: { id: user.id, email: user.email, name: user.name, roles: user.roles },
    mfaEnabled: user.mfaEnabled,
  });
}

// ---- log out everywhere -------------------------------------------------------

/**
 * Revoke every session and device token of the account (bumps token_version).
 * The calling session is revoked too; the client discards its token.
 */
async function logoutAll(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Use POST." });
    return;
  }
  const claims = await requireUser(req);
  await bumpTokenVersion(claims.sub);
  const ip = clientIp(req);
  await logAccountEvent({ userId: claims.sub, eventType: "LOGOUT_ALL", ...ipField(ip) });
  res.status(200).json({ ok: true });
}

// ---- biometric sign-in --------------------------------------------------------

/**
 * Enrol the calling device for biometric sign-in. The request must carry a valid
 * session (the holder has just signed in with their password, and MFA where it
 * is on), so this is a second step a trusted device takes, never a way in on its
 * own. It returns a long-lived device token the app keeps in the device keychain
 * and later exchanges, after a Face ID / Touch ID prompt, for a fresh session.
 * The device token carries the account's token_version, so a password reset or
 * "log out everywhere" revokes it.
 */
async function biometricEnroll(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed." });
    return;
  }
  let claims;
  try {
    claims = await requireUser(req);
  } catch (err) {
    const status = err instanceof AuthError ? err.status : 401;
    res.status(status).json({ error: "Please sign in again before turning on biometric sign-in." });
    return;
  }
  const refreshToken = await signRefresh(claims.sub, getJwtSecret(), "90d", claims.tokenVersion ?? 0);
  res.status(200).json({ refreshToken });
}

const BiometricRefreshBody = z.object({ refreshToken: z.string().min(1) });

/**
 * Exchange a device token for a fresh session. The device has already proven the
 * holder's presence with a biometric prompt before calling this, and the device
 * token itself is a possession factor, so no password or second-factor code is
 * asked for again. The account is loaded fresh so a deleted, unverified or
 * revoked (stale token_version) device token cannot get back in.
 */
async function biometricRefresh(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed." });
    return;
  }
  const parsed = BiometricRefreshBody.safeParse(body(req));
  if (!parsed.success) {
    res.status(400).json({ error: "A device token is required." });
    return;
  }
  const ip = clientIp(req);

  let sub: string;
  let tokenVersion: number;
  try {
    ({ sub, tokenVersion } = await verifyRefresh(parsed.data.refreshToken, getJwtSecret()));
  } catch {
    res.status(401).json({ error: "This device needs to sign in again." });
    return;
  }

  const user = await getUserById(sub);
  if (!user || user.deletedAt || !user.emailVerified || user.tokenVersion !== tokenVersion) {
    res.status(401).json({ error: "This device needs to sign in again." });
    return;
  }

  const token = await sessionTokenFor(user);
  await logAccountEvent({
    userId: user.id,
    email: user.email ?? "",
    eventType: "LOGIN_SUCCESS",
    detail: { method: "biometric" },
    ...ipField(ip),
  });

  res.status(200).json({
    token,
    user: { id: user.id, email: user.email, name: user.name, roles: user.roles },
    mfaEnabled: user.mfaEnabled,
  });
}

// ---- verify-email -------------------------------------------------------------

const VerifyBody = z.object({ token: z.string().min(1).max(200) });

async function verifyEmail(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Use POST." });
    return;
  }
  const parsed = VerifyBody.safeParse(body(req));
  if (!parsed.success) {
    res.status(400).json({ error: "A verification token is required." });
    return;
  }
  const ip = clientIp(req);
  await assertNotRateLimited("verify_email", [rlKey.ip(ip)]);
  const userId = await verifyEmailByToken(parsed.data.token);
  if (!userId) {
    await recordFailure("verify_email", [rlKey.ip(ip)]);
    res.status(400).json({ error: "This verification link is invalid or has expired. Request a new one." });
    return;
  }
  await logAccountEvent({ userId, eventType: "EMAIL_VERIFIED", ...ipField(ip) });
  res.status(200).json({ emailVerified: true });
}

// ---- resend-verification ------------------------------------------------------

const ResendBody = z.object({ email: z.string().email() });

async function resendVerification(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Use POST." });
    return;
  }
  const startedAt = Date.now();
  const parsed = ResendBody.safeParse(body(req));
  if (!parsed.success) {
    res.status(400).json({ error: "A valid email address is required." });
    return;
  }
  const ip = clientIp(req);
  await consumeRateLimit("verify_resend", [rlKey.email(parsed.data.email), rlKey.ip(ip)]);
  // Issue a new token (the previous one stops working) and email it, but only
  // for an account that exists and is not yet verified. The response (content
  // and timing) is the same either way so the endpoint cannot be used to
  // discover which addresses have accounts.
  const user = await getUserByEmail(parsed.data.email);
  if (user && !user.emailVerified && !user.deletedAt) {
    const token = randomBytes(24).toString("base64url");
    await setEmailVerificationToken(user.id, token);
    const link = verificationLink(req, token);
    const emailed = await sendVerificationEmail({ to: parsed.data.email, name: user.name, link });
    if (!emailed) devLogLink("verification", link);
  }
  await padResponseTime(startedAt, UNIFORM_RESPONSE_MS);
  res.status(200).json({ ok: true });
}

// ---- password reset -----------------------------------------------------------

const ResetRequestBody = z.object({ email: z.string().email() });

async function requestPasswordReset(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Use POST." });
    return;
  }
  const startedAt = Date.now();
  const parsed = ResetRequestBody.safeParse(body(req));
  if (!parsed.success) {
    res.status(400).json({ error: "A valid email address is required." });
    return;
  }
  const ip = clientIp(req);
  await consumeRateLimit("password_reset", [rlKey.email(parsed.data.email), rlKey.ip(ip)]);
  // Issue a single-use token only for an existing account, but answer the same
  // way (content and timing) regardless so the endpoint cannot reveal which
  // addresses have accounts.
  const user = await getUserByEmail(parsed.data.email);
  if (user && !user.deletedAt) {
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + 3_600_000).toISOString(); // one hour
    await setPasswordResetToken(user.id, hashOneTimeToken(token), expiresAt);
    const link = `${appBaseUrl(req)}/reset?token=${encodeURIComponent(token)}`;
    const emailed = await sendPasswordResetEmail({ to: parsed.data.email, name: user.name, link });
    if (!emailed) devLogLink("password reset", link);
    await logAccountEvent({ userId: user.id, email: user.email ?? "", eventType: "PASSWORD_RESET_REQUEST", ...ipField(ip) });
  }
  await padResponseTime(startedAt, UNIFORM_RESPONSE_MS);
  res.status(200).json({ ok: true });
}

const ResetBody = z.object({ token: z.string().min(1).max(200), password: z.string().min(12) });

async function resetPassword(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Use POST." });
    return;
  }
  const parsed = ResetBody.safeParse(body(req));
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "A token and a password of at least 12 characters are required." });
    return;
  }
  // consumePasswordReset also bumps token_version: every existing session and
  // biometric device token is revoked.
  const userId = await consumePasswordReset(hashOneTimeToken(parsed.data.token), await hashPassword(parsed.data.password));
  if (!userId) {
    res.status(400).json({ error: "This reset link is invalid or has expired. Request a new one." });
    return;
  }
  const ip = clientIp(req);
  const user = await getUserById(userId);
  await logAccountEvent({ userId, ...(user?.email ? { email: user.email } : {}), eventType: "PASSWORD_RESET", ...ipField(ip) });
  if (user?.email) {
    await clearFailures("login", [rlKey.email(user.email)]);
    await sendSecurityNoticeEmail({
      to: user.email,
      name: user.name,
      change: "Your password was reset and all devices were signed out.",
    });
  }
  res.status(200).json({ ok: true });
}
