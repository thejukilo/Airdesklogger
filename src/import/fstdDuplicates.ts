/**
 * Duplicate detection for imported FSTD (simulator) sessions.
 *
 * Flights are protected against a re-import by the overlap check (a pilot
 * cannot be on two flights at once), but an FSTD session has no such rule, so
 * importing the same capzlog simulator report twice used to log every session
 * twice. A session is a duplicate of an existing, non-voided one when the same
 * pilot already has a session on the same device (qualification number,
 * compared case- and whitespace-insensitively) starting at the same instant
 * with the same duration.
 */

import { getPool } from "../db/pool.js";

export interface FstdKey {
  pilotId: string;
  qualificationNumber: string;
  /** Session start (UTC instant). */
  date: Date;
  totalMinutes: number;
}

/** In-memory key for spotting duplicates within one import batch. */
export function fstdKeyString(k: FstdKey): string {
  return [
    k.pilotId,
    normalizeDevice(k.qualificationNumber),
    k.date.toISOString(),
    String(k.totalMinutes),
  ].join("|");
}

function normalizeDevice(s: string): string {
  return s.toUpperCase().replace(/\s+/g, "");
}

/** The id of an existing non-voided FSTD entry matching the key, or null. */
export async function findDuplicateFstdEntry(k: FstdKey): Promise<string | null> {
  const { rows } = await getPool().query(
    `SELECT fe.id
       FROM flight_entries fe
       JOIN flight_entry_versions v
         ON v.entry_id = fe.id AND v.version_no = fe.current_version
      WHERE fe.pilot_id = $1
        AND fe.voided = false
        AND v.content->>'kind' = 'FSTD'
        AND upper(regexp_replace(v.content->>'qualificationNumber', '\\s+', '', 'g')) = $2
        AND (v.content->>'date')::timestamptz = $3::timestamptz
        AND (v.content->>'totalMinutes')::int = $4
      LIMIT 1`,
    [k.pilotId, normalizeDevice(k.qualificationNumber), k.date.toISOString(), k.totalMinutes],
  );
  return rows[0]?.id ?? null;
}
