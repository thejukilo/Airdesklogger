import type { VercelRequest, VercelResponse } from "@vercel/node";
import { seedIcaoTypes } from "../../src/db/seedIcaoTypes.js";
import { sendAuthFailure } from "../../src/http/auth.js";
import { requireAdminOrBootstrap } from "../../src/auth/stepUp.js";

// Seeding ~2600 rows is quick, but allow headroom over a normal request.
export const maxDuration = 60;

/**
 * Load the bundled ICAO Doc 8643 type designator list into the reference table,
 * so a registration lookup can classify an aircraft's category and engines.
 * Idempotent (upsert), so it can be re-run to refresh.
 * Authorised by an admin session with a TOTP step-up (X-MFA-Code), or by the
 * bootstrap token in the X-Admin-Bootstrap header (never the URL) while no
 * admin exists yet.
 */
export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  try {
    // Admin + TOTP step-up, or the bootstrap token (header only) while no admin exists.
    const gate = await requireAdminOrBootstrap(req);
    if (gate.stepUpToken) res.setHeader("X-Admin-Step-Up", gate.stepUpToken);

    const seeded = await seedIcaoTypes();
    res.status(200).json({ seeded });
  } catch (err) {
    if (sendAuthFailure(res, err)) return;
    console.error("seed-icao-types failed:", err);
    if (!res.headersSent) res.status(500).json({ error: "Seeding failed." });
  }
}
