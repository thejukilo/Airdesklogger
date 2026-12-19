/**
 * Append-only, versioned opening balances per pilot and category (see
 * src/domain/openingTotals.ts). The table is protected by an immutability
 * trigger (schema.sql, fix/domain block): a correction is a new version.
 */

import { getPool } from "./pool.js";
import type { OpeningCategory, OpeningTotalsInput, OpeningTotalsRecord } from "../domain/openingTotals.js";

function mapRow(r: Record<string, unknown>): OpeningTotalsRecord {
  return {
    id: r.id as string,
    category: r.category as OpeningCategory,
    version: Number(r.version),
    totals: (r.totals as Record<string, number>) ?? {},
    source: r.source as string,
    createdAt: new Date(r.created_at as string).toISOString().replace(/\.\d{3}Z$/, "Z"),
  };
}

/** Every version, oldest first per category. */
export async function listOpeningTotals(pilotId: string): Promise<OpeningTotalsRecord[]> {
  const { rows } = await getPool().query(
    `SELECT id, category, version, totals, source, created_at FROM opening_totals
      WHERE pilot_id = $1 ORDER BY category, version`,
    [pilotId],
  );
  return rows.map(mapRow);
}

/** The effective (latest) version per category. */
export async function currentOpeningTotals(pilotId: string): Promise<OpeningTotalsRecord[]> {
  const { rows } = await getPool().query(
    `SELECT DISTINCT ON (category) id, category, version, totals, source, created_at
       FROM opening_totals WHERE pilot_id = $1
      ORDER BY category, version DESC`,
    [pilotId],
  );
  return rows.map(mapRow);
}

export class OpeningTotalsConflict extends Error {}

/** Append a new version for the category. A concurrent append yields a conflict. */
export async function addOpeningTotals(pilotId: string, input: OpeningTotalsInput): Promise<OpeningTotalsRecord> {
  try {
    const { rows } = await getPool().query(
      `INSERT INTO opening_totals (pilot_id, category, version, totals, source, created_by)
       SELECT $1, $2, COALESCE(MAX(version), 0) + 1, $3::jsonb, $4, $1
         FROM opening_totals WHERE pilot_id = $1 AND category = $2
       RETURNING id, category, version, totals, source, created_at`,
      [pilotId, input.category, JSON.stringify(input.totals), input.source],
    );
    return mapRow(rows[0]);
  } catch (err) {
    if ((err as { code?: string }).code === "23505") {
      throw new OpeningTotalsConflict("Another version was recorded at the same time; reload and try again.");
    }
    throw err;
  }
}
