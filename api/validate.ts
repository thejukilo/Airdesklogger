import type { VercelRequest, VercelResponse } from "@vercel/node";
import { RequestError } from "../src/http/parseEntry.js";
import { prepareFlightEntry } from "../src/http/buildEntry.js";
import { requireUser, AuthError } from "../src/http/auth.js";
import { toUtcIso } from "../src/domain/time.js";

/**
 * Validate a single logbook entry (dry run) and return the derived
 * twelve-column values, without storing anything.
 *
 * It runs exactly the same pipeline as creating an entry (prepareFlightEntry):
 * local-time conversion, the aircraft reference (authoritative for SE/ME and
 * single/multi-pilot - review finding D4), the computed night time and landing
 * classification, the function-time rules and the overlap guard. The previous
 * stateless version trusted client-supplied engine class, pilot mode and night
 * time and so could report derived columns that the real create path would
 * never produce. Because it needs the reference data and the holder's logbook,
 * it now requires a signed-in user.
 */
export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Use POST with a JSON flight entry." });
    return;
  }
  try {
    const claims = await requireUser(req);
    const prepared = await prepareFlightEntry(req.body, claims.sub);
    if (!prepared.ok) {
      res.status(prepared.status).json(prepared.body);
      return;
    }
    const d = prepared.derived;
    res.status(200).json({
      valid: true,
      issues: [],
      derived: { ...d, departureTime: toUtcIso(d.departureTime), arrivalTime: toUtcIso(d.arrivalTime) },
    });
  } catch (err) {
    if (err instanceof AuthError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    if (err instanceof RequestError) {
      res.status(400).json({ error: err.message });
      return;
    }
    throw err;
  }
}
