import type { VercelRequest, VercelResponse } from "@vercel/node";
import { cronAuthorized } from "../../src/config.js";
import { expireFinishedTrials } from "../../src/db/subscriptionRepository.js";

/**
 * Daily cron: flip every trial whose trial_ends_at has passed to read_only.
 * Vercel Cron invokes this endpoint with a header carrying CRON_SECRET; we
 * reject anything else so a public hit can't trigger the sweep.
 */
export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== "POST" && req.method !== "GET") {
    res.status(405).json({ error: "Use POST or GET." });
    return;
  }
  // Vercel attaches Authorization: Bearer <CRON_SECRET> for a crons[] entry.
  // Fails closed: with CRON_SECRET unset every call is refused (except under
  // the test runner). Compared in constant time.
  if (!cronAuthorized(req)) {
    res.status(401).json({ error: "Unauthorized." });
    return;
  }
  try {
    const expired = await expireFinishedTrials();
    res.status(200).json({ ok: true, expired, ranAt: new Date().toISOString() });
  } catch (err) {
    console.error("cron failed:", err);
    res.status(500).json({ ok: false, error: "Cron run failed." });
  }
}
