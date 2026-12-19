import type { VercelRequest, VercelResponse } from "@vercel/node";
import { applyBalloonGroupsFromCsv } from "../../src/db/seedAircraft.js";
import { sendAuthFailure } from "../../src/http/auth.js";
import { requireAdminOrBootstrap } from "../../src/auth/stepUp.js";

export const maxDuration = 60;

/**
 * One-off backfill: set the balloon_group column on existing balloon aircraft
 * from a posted CSV (registration,balloon_group pairs; extra columns ignored).
 * Authorised by an admin session with a TOTP step-up (X-MFA-Code), or by the
 * bootstrap token in the X-Admin-Bootstrap header while no admin exists yet.
 */
export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  try {
    if (req.method !== "POST") {
      res.status(405).json({ error: "Use POST." });
      return;
    }

    // Admin + TOTP step-up, or the bootstrap token (header only) while no admin exists.
    const gate = await requireAdminOrBootstrap(req);
    if (gate.stepUpToken) res.setHeader("X-Admin-Step-Up", gate.stepUpToken);

    // Vercel may parse the body for us based on content-type; the CSV form
    // arrives as a string. Fall back to a JSON {csv: "..."} envelope.
    let csv: string | undefined;
    if (typeof req.body === "string") csv = req.body;
    else if (req.body && typeof (req.body as { csv?: string }).csv === "string") csv = (req.body as { csv: string }).csv;
    if (!csv) {
      res.status(400).json({ error: "POST a CSV body (registration,balloon_group)." });
      return;
    }

    const updated = await applyBalloonGroupsFromCsv(csv);
    res.status(200).json({ updated });
  } catch (err) {
    if (sendAuthFailure(res, err)) return;
    console.error("apply-balloon-groups failed:", err);
    if (!res.headersSent) res.status(500).json({ error: "Apply failed." });
  }
}
