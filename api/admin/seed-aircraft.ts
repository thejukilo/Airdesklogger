import type { VercelRequest, VercelResponse } from "@vercel/node";
import { seedAircraft } from "../../src/db/seedAircraft.js";
import { sendAuthFailure } from "../../src/http/auth.js";
import { requireAdminOrBootstrap } from "../../src/auth/stepUp.js";

// Importing ~3000 rows is quick, but allow headroom over a normal request.
export const maxDuration = 60;

/**
 * Load the bundled national aircraft register into the reference table, taking
 * each specific type's model and engine count from icao_types (so seed the ICAO
 * types first). Idempotent (upsert by registration).
 * Authorised by an admin session with a TOTP step-up (X-MFA-Code), or by the
 * bootstrap token in the X-Admin-Bootstrap header (never the URL) while no
 * admin exists yet.
 */
export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  try {
    // Admin + TOTP step-up, or the bootstrap token (header only) while no admin exists.
    const gate = await requireAdminOrBootstrap(req);
    if (gate.stepUpToken) res.setHeader("X-Admin-Step-Up", gate.stepUpToken);

    const seeded = await seedAircraft();
    res.status(200).json({ seeded });
  } catch (err) {
    if (sendAuthFailure(res, err)) return;
    console.error("seed-aircraft failed:", err);
    if (!res.headersSent) res.status(500).json({ error: "Seeding failed." });
  }
}
