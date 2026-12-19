import type { VercelRequest, VercelResponse } from "@vercel/node";
import { z } from "zod";
import { generateTotpSecret, otpauthUri } from "../../../src/auth/totp.js";
import { mfaAad, unwrapPrivateKey, wrapPrivateKey } from "../../../src/auth/signingKeys.js";
import { verifyPassword } from "../../../src/auth/passwords.js";
import { assertNotRateLimited, clearFailures, recordFailure, rlKey } from "../../../src/auth/rateLimit.js";
import { loadMfaSecret, verifyTotpStepUp } from "../../../src/auth/stepUp.js";
import {
  activateMfa,
  getUserById,
  logAccountEvent,
  promotePendingMfa,
  setPendingMfaSecret,
} from "../../../src/db/authRepository.js";
import { getSigningMasterKey } from "../../../src/config.js";
import { clientIp, requireUser, sendAuthFailure, sessionTokenFor } from "../../../src/http/auth.js";
import { sendSecurityNoticeEmail } from "../../../src/http/email.js";

/**
 * Multi-factor enrolment, dispatched by the path segment so the two steps share
 * one serverless function. Public URLs unchanged: /api/auth/mfa/setup and
 * /api/auth/mfa/activate.
 *
 * setup     requires the current password and, when MFA is already enabled, a
 *           current code from the existing authenticator. The new secret is
 *           stored as PENDING; the active secret keeps working.
 * activate  confirms the pending secret with a code from it; only then does it
 *           replace the active one. All sessions are revoked (token_version
 *           bump) and a fresh session token is returned as `sessionToken`.
 */
export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Use POST." });
    return;
  }
  try {
    const claims = await requireUser(req);
    switch (String(req.query.action)) {
      case "setup":
        return await setup(claims.sub, req, res);
      case "activate":
        return await activate(claims.sub, req, res);
      default:
        res.status(404).json({ error: "Unknown MFA action." });
    }
  } catch (err) {
    if (sendAuthFailure(res, err)) return;
    console.error("mfa handler error:", err);
    if (!res.headersSent) res.status(500).json({ error: "Server error. Please try again." });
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

/** Best-effort security notice; never fails the request. */
async function notify(email: string | null, name: string, change: string): Promise<void> {
  if (!email) return;
  try {
    await sendSecurityNoticeEmail({ to: email, name, change });
  } catch (err) {
    console.error("security notice failed:", err);
  }
}

const SetupBody = z.object({
  password: z.string().min(1),
  code: z.string().optional(),
});

async function setup(userId: string, req: VercelRequest, res: VercelResponse): Promise<void> {
  const parsed = SetupBody.safeParse(body(req));
  if (!parsed.success) {
    res.status(400).json({ error: "Enter your current password to set up two-factor authentication." });
    return;
  }
  const user = await getUserById(userId);
  if (!user || user.deletedAt) {
    res.status(404).json({ error: "Account not found." });
    return;
  }
  const ip = clientIp(req);
  const ipField = ip !== undefined ? { ip } : {};

  // Re-authenticate with the password (rate limited like a login).
  const reauthKeys = [rlKey.account(user.id), rlKey.ip(ip)];
  await assertNotRateLimited("reauth", reauthKeys);
  if (!user.passwordHash || !(await verifyPassword(parsed.data.password, user.passwordHash))) {
    await recordFailure("reauth", reauthKeys);
    // 403 (not 401) so the client does not drop the session.
    res.status(403).json({ error: "That password is incorrect." });
    return;
  }
  await clearFailures("reauth", [rlKey.account(user.id)]);

  // Replacing an active authenticator also needs a code from the current one.
  if (user.mfaEnabled && user.mfaSecretWrapped) {
    const code = parsed.data.code?.trim() ?? "";
    const ok = code !== "" && (await verifyTotpStepUp({ userId: user.id, secret: await loadMfaSecret(user), code, ip }));
    if (!ok) {
      await logAccountEvent({ userId: user.id, eventType: "MFA_STEP_UP_FAILED", detail: { action: "setup" }, ...ipField });
      res.status(403).json({
        error: "Enter a current code from your existing authenticator app to replace it.",
        mfaCodeRequired: true,
      });
      return;
    }
  }

  const secret = generateTotpSecret();
  await setPendingMfaSecret(user.id, wrapPrivateKey(secret, getSigningMasterKey(), mfaAad(user.id)));
  await logAccountEvent({ userId: user.id, eventType: "MFA_SETUP", detail: { reenrol: user.mfaEnabled }, ...ipField });
  res.status(200).json({
    secret,
    otpauthUri: otpauthUri(secret, user.email ?? user.id, "Airdeck Log"),
    note: "Add this to an authenticator app, then confirm a code at /api/auth/mfa/activate.",
  });
}

const ActivateBody = z.object({ code: z.string().min(6).max(8) });

async function activate(userId: string, req: VercelRequest, res: VercelResponse): Promise<void> {
  const parsed = ActivateBody.safeParse(body(req));
  if (!parsed.success) {
    res.status(400).json({ error: "A 'code' from the authenticator app is required." });
    return;
  }
  const user = await getUserById(userId);
  if (!user || user.deletedAt) {
    res.status(404).json({ error: "Account not found." });
    return;
  }
  const ip = clientIp(req);
  const ipField = ip !== undefined ? { ip } : {};
  const master = getSigningMasterKey();

  const pending = user.mfaPendingSecretWrapped;
  // Legacy: a setup started before pending secrets existed left the new secret
  // in mfa_secret_wrapped with MFA disabled.
  const legacyInProgress = !pending && !user.mfaEnabled && user.mfaSecretWrapped;
  if (!pending && !legacyInProgress) {
    res.status(409).json({ error: "Start MFA setup first." });
    return;
  }
  const secret = pending ? unwrapPrivateKey(pending, master, mfaAad(user.id)) : await loadMfaSecret(user);
  if (!(await verifyTotpStepUp({ userId: user.id, secret, code: parsed.data.code, ip }))) {
    await logAccountEvent({ userId: user.id, eventType: "MFA_STEP_UP_FAILED", detail: { action: "activate" }, ...ipField });
    res.status(400).json({ error: "That code did not match or was already used." });
    return;
  }
  if (pending) {
    const version = await promotePendingMfa(user.id, pending);
    if (version === null) {
      res.status(409).json({ error: "MFA setup changed meanwhile. Start again." });
      return;
    }
  } else {
    await activateMfa(user.id);
  }
  await logAccountEvent({ userId: user.id, eventType: "MFA_ACTIVATED", detail: { reenrol: user.mfaEnabled }, ...ipField });
  await notify(
    user.email,
    user.name,
    user.mfaEnabled ? "Your authenticator app was replaced and other devices were signed out." : "Two-factor authentication was turned on.",
  );

  // The MFA change revoked every session; hand this one a fresh token.
  const fresh = (await getUserById(user.id))!;
  res.status(200).json({ mfaEnabled: true, sessionToken: await sessionTokenFor(fresh) });
}
