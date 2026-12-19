import type { VercelRequest, VercelResponse } from "@vercel/node";
import { z } from "zod";
import { sendAuthFailure } from "../../src/http/auth.js";
import { requireAdminStepUp } from "../../src/auth/stepUp.js";
import { listUsersForAdmin } from "../../src/db/subscriptionRepository.js";
import {
  grantSignerRole,
  revokeSignerRole,
  listSignerCredentials,
  RoleChangeError,
} from "../../src/db/roleRepository.js";
import { SIGNER_ROLES } from "../../src/auth/roles.js";

/**
 * Admin: users, and the signer-role workflow (product decision 1).
 *
 *   GET   every user with subscription state, trial countdown, flight count,
 *         last activity, MFA status, roles and the certificate numbers on file.
 *   POST  { action: "grantRole" | "revokeRole", userId, role, certificate?, reason? }
 *         grants or revokes a signer role (INSTRUCTOR, EXAMINER, ATO, DTO, HOT,
 *         AIRPORT) after the admin has checked the certificate. Every change is
 *         recorded in the append-only role_changes table with the admin's id and
 *         the certificate reference checked.
 *
 * Both require the ADMIN role (from the database), enrolled MFA and either a
 * current single-use TOTP code (X-MFA-Code) or the short-lived step-up token
 * issued by a previous successful step-up (X-Admin-Step-Up, 5 minutes).
 */
const RoleBody = z.object({
  action: z.enum(["grantRole", "revokeRole"]),
  userId: z.string().uuid(),
  role: z.enum(SIGNER_ROLES as unknown as [string, ...string[]]),
  certificate: z.string().trim().max(100).optional(),
  reason: z.string().trim().max(500).optional(),
});

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== "GET" && req.method !== "POST") {
    res.status(405).json({ error: "Use GET or POST." });
    return;
  }
  try {
    // ADMIN from the DB, enrolled MFA, and a single-use code (X-MFA-Code) or a
    // still-valid 5-minute step-up token (X-Admin-Step-Up) from a previous call.
    const { user: me, stepUpToken } = await requireAdminStepUp(req);
    if (stepUpToken) res.setHeader("X-Admin-Step-Up", stepUpToken);

    if (req.method === "GET") {
      const [users, creds] = await Promise.all([listUsersForAdmin(), listSignerCredentials()]);
      res.status(200).json({
        users: users.map((u) => ({
          ...u,
          licenseNumber: creds.get(u.id)?.licenseNumber ?? null,
          instructorCertificate: creds.get(u.id)?.instructorCertificate ?? null,
          examinerCertificate: creds.get(u.id)?.examinerCertificate ?? null,
        })),
      });
      return;
    }

    let body: unknown;
    try {
      body = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
    } catch {
      body = {};
    }
    const parsed = RoleBody.safeParse(body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request." });
      return;
    }
    const { action, userId, role, certificate, reason } = parsed.data;
    const roles =
      action === "grantRole"
        ? await grantSignerRole({ userId, role, adminId: me.id, certificate, reason })
        : await revokeSignerRole({ userId, role, adminId: me.id, reason });
    res.status(200).json({ userId, roles });
  } catch (err) {
    if (sendAuthFailure(res, err)) return; // AuthError (incl. stepUpRequired) and RateLimitError (429)
    if (err instanceof RoleChangeError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    console.error("admin users error:", err);
    res.status(500).json({ error: "Could not complete the request." });
  }
}
