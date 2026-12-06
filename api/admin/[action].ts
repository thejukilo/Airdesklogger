import type { VercelRequest, VercelResponse } from "@vercel/node";
import { signSession } from "../../src/auth/tokens.js";
import { getJwtSecret } from "../../src/config.js";
import { requireUser, AuthError } from "../../src/http/auth.js";
import { addRole, databaseStats, getUserById } from "../../src/db/authRepository.js";
import { fromAircraftCsv, upsertAircraftBatch } from "../../src/db/seedAircraft.js";
import { getPool } from "../../src/db/pool.js";
import {
  getAircraftByRegistration,
  normalizeRegistration,
  getIcaoType,
} from "../../src/db/referenceRepository.js";
import { lookupExternalAircraft } from "../../src/http/aircraftLookup.js";

// Importing a dataset can take longer than a normal request.
export const maxDuration = 300;

/**
 * Admin actions behind one function, dispatched by the path segment:
 *   POST /api/admin/bootstrap       grant ADMIN to the caller (bootstrap token)
 *   GET  /api/admin/stats           database size and row counts
 *   POST /api/admin/import-aircraft load the configured aircraft dataset
 * The airport import keeps its own endpoint (/api/admin/import-airports).
 */
export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  try {
    const action = String(req.query.action);

    // Read-only diagnostic for the aircraft lookup path, authorised by the
    // bootstrap token so it can be opened from a browser URL on a device
    // without dev tools:
    //   GET /api/admin/diag?token=YOUR_ADMIN_BOOTSTRAP_TOKEN&reg=OO-EYP
    // Each step is wrapped so a thrown error surfaces as JSON rather than a 500,
    // which is the whole point: it shows exactly which call fails.
    if (action === "diag") {
      const bootstrap = process.env.ADMIN_BOOTSTRAP_TOKEN;
      const presented =
        (typeof req.query.token === "string" ? req.query.token : undefined) ??
        (typeof req.headers["x-admin-token"] === "string" ? (req.headers["x-admin-token"] as string) : undefined);
      if (!bootstrap || presented !== bootstrap) {
        const diagClaims = await requireUser(req);
        const diagMe = await getUserById(diagClaims.sub);
        if (!diagMe || !diagMe.roles.includes("ADMIN")) {
          res.status(403).json({ error: "Administrator access required." });
          return;
        }
      }
      const reg = typeof req.query.reg === "string" && req.query.reg ? req.query.reg : "OO-EYP";
      const out: Record<string, unknown> = { reg, normalized: normalizeRegistration(reg) };
      const step = async (name: string, fn: () => Promise<unknown>): Promise<void> => {
        try {
          out[name] = await fn();
        } catch (e) {
          out[name] = { ERROR: e instanceof Error ? `${e.name}: ${e.message}` : String(e) };
        }
      };
      const pool = getPool();
      await step("aircraftCount", async () => (await pool.query("SELECT count(*)::int AS n FROM aircraft")).rows[0].n);
      await step("icaoTypesCount", async () => (await pool.query("SELECT count(*)::int AS n FROM icao_types")).rows[0].n);
      await step(
        "rawRow",
        async () =>
          (
            await pool.query(
              `SELECT registration, model, icao_type, category, engine_type, engine_count, valid_from
                 FROM aircraft
                WHERE regexp_replace(upper(registration), '[^A-Z0-9]', '', 'g') = $1
                ORDER BY valid_from DESC LIMIT 1`,
              [normalizeRegistration(reg)],
            )
          ).rows[0] ?? null,
      );
      await step("getAircraftByRegistration", () => getAircraftByRegistration(reg));
      await step("getIcaoType", async () => {
        const row = out["rawRow"] as { icao_type?: string } | null;
        return row?.icao_type ? getIcaoType(row.icao_type) : "(no icao_type on row)";
      });
      await step("lookupExternalAircraft", () => lookupExternalAircraft(reg));
      res.status(200).json(out);
      return;
    }

    const claims = await requireUser(req);

    if (action === "bootstrap") {
      if (req.method !== "POST") {
        res.status(405).json({ error: "Use POST." });
        return;
      }
      const body = parseBody(req);
      const token = process.env.ADMIN_BOOTSTRAP_TOKEN;
      if (!token || (body as { token?: string })?.token !== token) {
        res.status(403).json({ error: "Invalid bootstrap token." });
        return;
      }
      await addRole(claims.sub, "ADMIN");
      const user = await getUserById(claims.sub);
      if (!user) {
        res.status(404).json({ error: "Account not found." });
        return;
      }
      // Reissue the session so the new role takes effect without a re-login.
      const newToken = await signSession({ sub: user.id, roles: user.roles, email: user.email ?? "" }, getJwtSecret());
      res.status(200).json({ token: newToken, user: { id: user.id, email: user.email, name: user.name, roles: user.roles } });
      return;
    }

    // All other actions require the caller to actually be an administrator.
    const me = await getUserById(claims.sub);
    if (!me || !me.roles.includes("ADMIN")) {
      res.status(403).json({ error: "Administrator access required." });
      return;
    }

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
        res.status(502).json({ error: `Could not fetch the aircraft dataset (${csv.status}).` });
        return;
      }
      const records = fromAircraftCsv(await csv.text());
      const imported = await upsertAircraftBatch(records);
      res.status(200).json({ imported, configured: true, source: url });
      return;
    }

    res.status(404).json({ error: "Unknown admin action." });
  } catch (err) {
    if (err instanceof AuthError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    res.status(500).json({ error: err instanceof Error ? err.message : "Admin action failed." });
  }
}

function parseBody(req: VercelRequest): unknown {
  if (typeof req.body === "string") {
    try {
      return JSON.parse(req.body);
    } catch {
      return {};
    }
  }
  return req.body;
}
