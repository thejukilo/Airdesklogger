import type { VercelRequest, VercelResponse } from "@vercel/node";
import { verifyAndCheckpoint } from "../../src/db/audit.js";
import { sendAuthFailure } from "../../src/http/auth.js";
import { requireAdminStepUp } from "../../src/auth/stepUp.js";

/**
 * Verify the integrity of the whole audit trail (administrators only; the
 * ledger spans every holder's activity). Beyond the hash chain this recomputes
 * every version's content hash, matches the ledger to versions and signatures,
 * re-verifies every signature against the signer's registered key, re-derives
 * the entries' head state from the ledger and checks signed checkpoints for
 * tail truncation. When everything is intact a new signed checkpoint of the
 * chain head is recorded. The response includes the head (seq + hash) so it
 * can be noted outside the system as an external anchor.
 */
export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== "GET" && req.method !== "POST") {
    res.status(405).json({ error: "Use GET or POST." });
    return;
  }
  try {
    // ADMIN from the database plus an MFA step-up (code or 5-minute step-up token).
    const { stepUpToken } = await requireAdminStepUp(req);
    if (stepUpToken) res.setHeader("X-Admin-Step-Up", stepUpToken);
    const result = await verifyAndCheckpoint("admin-verify");
    res.status(200).json(result);
  } catch (err) {
    if (sendAuthFailure(res, err)) return;
    console.error("audit verify error:", err);
    res.status(500).json({ error: "Could not verify the audit trail." });
  }
}
