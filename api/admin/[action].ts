import type { VercelRequest, VercelResponse } from "@vercel/node";
import { bootstrapTokenPresented } from "../../src/config.js";
import { clientIp, requireUser, sendAuthFailure, sessionTokenFor } from "../../src/http/auth.js";
import { requireAdminStepUp } from "../../src/auth/stepUp.js";
import { databaseStats, getUserById, grantBootstrapAdmin, logAccountEvent } from "../../src/db/authRepository.js";
import { fromAircraftCsv, upsertAircraftBatch } from "../../src/db/seedAircraft.js";

// Importing a dataset can take longer than a normal request.
export const maxDuration = 300;

/**
 * Admin actions behind one function, dispatched by the path segment:
 *   POST /api/admin/bootstrap       grant ADMIN to the caller. Needs the
 *                                   bootstrap token in the X-Admin-Bootstrap
 *                                   header and only works while no ADMIN exists.
 *   GET  /api/admin/stats           database size and row counts
 *   POST /api/admin/import-aircraft load the configured aircraft dataset
 * Everything except bootstrap requires ADMIN (from the database) plus a fresh
 * TOTP step-up (X-MFA-Code, or the X-Admin-Step-Up token returned after one).
 * The airport import keeps its own endpoint (/api/admin/import-airports).
 */
export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  try {
    const action = String(req.query.action);

    if (action === "bootstrap") {
      if (req.method !== "POST") {
        res.status(405).json({ error: "Use POST." });
        return;
      }
      const claims = await requireUser(req);
      if (!bootstrapTokenPresented(req) || !(await grantBootstrapAdmin(claims.sub))) {
        res.status(403).json({ error: "Bootstrap is not available." });
        return;
      }
      const ip = clientIp(req);
      await logAccountEvent({ userId: claims.sub, eventType: "ADMIN_BOOTSTRAP", detail: { via: "admin/bootstrap" }, ...(ip ? { ip } : {}) });
      const user = await getUserById(claims.sub);
      if (!user) {
        res.status(404).json({ error: "Account not found." });
        return;
      }
      // The role change revoked the old session; reissue so ADMIN takes effect without a re-login.
      const newToken = await sessionTokenFor(user);
      res.status(200).json({ token: newToken, user: { id: user.id, email: user.email, name: user.name, roles: user.roles } });
      return;
    }

    const { stepUpToken } = await requireAdminStepUp(req);
    if (stepUpToken) res.setHeader("X-Admin-Step-Up", stepUpToken);

    if (action === "stats") {
      if (req.method !== "GET") {
        res.status(405).json({ error: "Use GET." });
        return;
      }
      res.status(200).json(await databaseStats());
      return;
    }

    if (action === "import-aircraft") {
      if (req.method !== "POST") {
        res.status(405).json({ error: "Use POST." });
        return;
      }
      const url = process.env.AIRCRAFT_CSV_URL;
      if (!url) {
        res.status(200).json({
          imported: 0,
          configured: false,
          message:
            "No aircraft dataset is configured. Aircraft are added automatically when a registration is looked up; set AIRCRAFT_CSV_URL to bulk-import a fleet.",
        });
        return;
      }
      const csv = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      if (!csv.ok) {
        console.error(`admin import-aircraft: fetch failed with ${csv.status}`);
        res.status(502).json({ error: "Could not fetch the aircraft dataset." });
        return;
      }
      const records = fromAircraftCsv(await csv.text());
      const imported = await upsertAircraftBatch(records);
      res.status(200).json({ imported, configured: true });
      return;
    }

    res.status(404).json({ error: "Unknown admin action." });
  } catch (err) {
    if (sendAuthFailure(res, err)) return;
    console.error("admin action failed:", err);
    if (!res.headersSent) res.status(500).json({ error: "Admin action failed." });
  }
}
