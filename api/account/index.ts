import type { VercelRequest, VercelResponse } from "@vercel/node";
import { z } from "zod";
import {
  getUserById,
  logAccountEvent,
  pilotHasEntries,
  updateProfile,
  IdentityLockedError,
} from "../../src/db/authRepository.js";
import { getSubscription, type SubscriptionSnapshot } from "../../src/db/subscriptionRepository.js";
import { clientIp, requireUser, sendAuthFailure, sessionTokenFor } from "../../src/http/auth.js";
import { loadMfaSecret, verifyTotpStepUp } from "../../src/auth/stepUp.js";
import { sendSecurityNoticeEmail } from "../../src/http/email.js";
import type { UserRow } from "../../src/db/authRepository.js";

/**
 * The signed-in user's own profile.
 *   GET   returns the profile and roles.
 *   PATCH updates personal details and the professional certificates.
 *         Turning OFF "require a code at sign-in" needs a current TOTP code
 *         (mfaCode). When the update revoked the caller's sessions (MFA or role
 *         change bumps token_version), a fresh token comes back as sessionToken.
 */
const Body = z.object({
  firstName: z.string().optional(),
  lastName: z.string().optional(),
  dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).or(z.literal("")).optional(),
  addressStreet: z.string().optional(),
  addressZip: z.string().optional(),
  addressCountry: z.string().optional(),
  licenseNumber: z.string().optional(),
  instructorCertificate: z.string().optional(),
  examinerCertificate: z.string().optional(),
  paperSize: z.enum(["A4", "LETTER"]).optional(),
  mfaRequiredForLogin: z.boolean().optional(),
  /** Current TOTP code; required to turn mfaRequiredForLogin off. */
  mfaCode: z.string().optional(),
});

function publicProfile(u: UserRow, identityLocked: boolean, subscription: SubscriptionSnapshot | null) {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    firstName: u.firstName,
    lastName: u.lastName,
    dateOfBirth: u.dateOfBirth,
    address: u.address,
    addressStreet: u.addressStreet,
    addressZip: u.addressZip,
    addressCountry: u.addressCountry,
    licenseNumber: u.licenseNumber,
    instructorCertificate: u.instructorCertificate,
    examinerCertificate: u.examinerCertificate,
    paperSize: u.exportPaperSize,
    roles: u.roles,
    mfaEnabled: u.mfaEnabled,
    mfaRequiredForLogin: u.mfaRequiredForLogin,
    identityLocked,
    subscription,
  };
}

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  try {
    const claims = await requireUser(req);

    if (req.method === "GET") {
      const user = await getUserById(claims.sub);
      if (!user) {
        res.status(404).json({ error: "Account not found." });
        return;
      }
      res.status(200).json(publicProfile(user, await pilotHasEntries(claims.sub), await getSubscription(claims.sub)));
      return;
    }

    if (req.method === "PATCH") {
      const parsed = Body.safeParse(typeof req.body === "string" ? JSON.parse(req.body) : req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid profile." });
        return;
      }
      const { mfaCode, ...changes } = parsed.data;
      const before = await getUserById(claims.sub);
      if (!before) {
        res.status(404).json({ error: "Account not found." });
        return;
      }
      const ip = clientIp(req);
      const ipField = ip !== undefined ? { ip } : {};
      const mfaLoginChange =
        changes.mfaRequiredForLogin !== undefined && changes.mfaRequiredForLogin !== before.mfaRequiredForLogin
          ? changes.mfaRequiredForLogin
          : undefined;
      if (mfaLoginChange === undefined) delete changes.mfaRequiredForLogin;

      // Weakening sign-in (dropping the second factor) needs proof of the factor.
      if (mfaLoginChange === false && before.mfaEnabled && before.mfaSecretWrapped) {
        const ok =
          Boolean(mfaCode?.trim()) &&
          (await verifyTotpStepUp({ userId: before.id, secret: await loadMfaSecret(before), code: mfaCode!, ip }));
        if (!ok) {
          await logAccountEvent({ userId: before.id, eventType: "MFA_STEP_UP_FAILED", detail: { action: "mfa_login_off" }, ...ipField });
          res.status(403).json({
            error: "Enter a current code from your authenticator app to turn this off.",
            mfaCodeRequired: true,
          });
          return;
        }
      }

      const updated = await updateProfile(claims.sub, changes);
      if (mfaLoginChange !== undefined) {
        await logAccountEvent({
          userId: before.id,
          eventType: mfaLoginChange ? "MFA_LOGIN_REQUIRED_ON" : "MFA_LOGIN_REQUIRED_OFF",
          ...ipField,
        });
        if (before.email) {
          try {
            await sendSecurityNoticeEmail({
              to: before.email,
              name: before.name,
              change: mfaLoginChange
                ? "A code from your authenticator is now required at sign-in."
                : "A code from your authenticator is no longer required at sign-in.",
            });
          } catch (err) {
            console.error("security notice failed:", err);
          }
        }
      }
      const out: Record<string, unknown> = publicProfile(
        updated,
        await pilotHasEntries(claims.sub),
        await getSubscription(claims.sub),
      );
      // The update may have revoked this session (token_version bump on an MFA
      // or role change); give the caller a fresh one so it stays signed in.
      if (updated.tokenVersion !== (claims.tokenVersion ?? 0) && !updated.deletedAt) {
        out.sessionToken = await sessionTokenFor(updated);
      }
      res.status(200).json(out);
      return;
    }

    res.status(405).json({ error: "Use GET or PATCH." });
  } catch (err) {
    if (sendAuthFailure(res, err)) return;
    if (err instanceof IdentityLockedError) {
      res.status(409).json({ error: err.message });
      return;
    }
    console.error("account handler error:", err);
    if (!res.headersSent) res.status(500).json({ error: "Server error. Please try again." });
  }
}
