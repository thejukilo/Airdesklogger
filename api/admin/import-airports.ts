import type { VercelRequest, VercelResponse } from "@vercel/node";
import { fromOurAirportsCsv, upsertAirports } from "../../src/db/seedAirports.js";
import { sendAuthFailure } from "../../src/http/auth.js";
import { requireAdminOrBootstrap } from "../../src/auth/stepUp.js";

// Loading the whole register takes longer than a normal request; allow up to
// five minutes (Pro plan).
export const maxDuration = 300;

const DEFAULT_CSV = "https://davidmegginson.github.io/ourairports-data/airports.csv";

/**
 * One-time import of the full public airport register (OurAirports) into the
 * reference table, so every ICAO code is selectable as FOCA 2.3.3 expects.
 * Runs on the deployment, which has outbound internet.
 * Authorised by an admin session with a TOTP step-up (X-MFA-Code), or by the
 * bootstrap token in the X-Admin-Bootstrap header (never the URL) while no
 * admin exists yet.
 */
export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  try {
    // Admin + TOTP step-up, or the bootstrap token (header only) while no admin exists.
    const gate = await requireAdminOrBootstrap(req);
    if (gate.stepUpToken) res.setHeader("X-Admin-Step-Up", gate.stepUpToken);

    const url = process.env.AIRPORTS_CSV_URL ?? DEFAULT_CSV;
    const csvRes = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    if (!csvRes.ok) {
      res.status(502).json({ error: `Could not fetch the airport dataset (${csvRes.status}).` });
      return;
    }
    const airports = fromOurAirportsCsv(await csvRes.text());
    const imported = await upsertAirports(airports);
    res.status(200).json({ imported, source: url });
  } catch (err) {
    if (sendAuthFailure(res, err)) return;
    console.error("import-airports failed:", err);
    if (!res.headersSent) res.status(500).json({ error: "Import failed." });
  }
}
