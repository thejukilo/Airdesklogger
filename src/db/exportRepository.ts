/**
 * Loads everything an export needs in the shape the PDF wants.
 *
 * FOCA 2.5 requires an export to carry, beyond the AMC1 FCL.050 columns, the
 * applied attributes, the signatures, and the complete change log; and FOCA
 * 2.4.6 requires entries that need a signature but lack one to be flagged. This
 * module assembles that from the stored versions, signatures and ledger so the
 * PDF can render it. Each stored signature is re-verified here, so the export
 * reflects the cryptographic truth rather than a trusted flag.
 */

import { getPool } from "./pool.js";
import { verifyStoredSignature } from "../domain/signature.js";
import type { SignerRole } from "../domain/signature.js";
import type { DerivedColumns } from "../domain/types.js";
import type { LogbookEntryForPdf } from "../pdf/logbook.js";
import { timezoneAt } from "../http/timezone.js";
import { isNoLocationIndicator } from "../domain/icao.js";
import { rowValues, zeroTotals, addInto, type ColumnTotals } from "../domain/totals.js";

export interface ExportSignature {
  signerName: string;
  signerRole: SignerRole;
  signedAt: string;
  signerLicense: string | null;
  signedPlace: string | null;
  signatureImage: string | null;
  valid: boolean;
  /** fix/sign: how the signer was verified (account_mfa | email_link | in_person | email_otp; null = legacy). */
  verificationMethod?: string | null;
  /** fix/sign: false = platform-attested, email-confirmed (no signer account key). */
  signerKeySigned?: boolean;
  /** fix/sign: the signer email is an admin-verified signer for the capacity. */
  signerVerified?: boolean | null;
  /** fix/sign: anomaly flag (signing IP used by the holder, or same email/domain). */
  samePartySuspected?: boolean;
}

export interface ExportVersion {
  versionNo: number;
  createdAt: string;
  changeReason: string | null;
  createdByName: string;
  contentHash: string;
  /** Full stored content of this version, used to compute the change-log diff. */
  content: Record<string, unknown>;
}

export interface ExportEntry {
  entryId: string;
  row: LogbookEntryForPdf;
  signatures: ExportSignature[];
  history: ExportVersion[];
}

/** Rebuild the derived columns from stored JSON, reviving the two Date fields. */
function reviveColumns(columns: Record<string, unknown>): DerivedColumns {
  return {
    ...(columns as unknown as DerivedColumns),
    departureTime: new Date(columns.departureTime as string),
    arrivalTime: new Date(columns.arrivalTime as string),
  };
}

function normReg(r: string): string {
  return r.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function toRow(
  entryId: string,
  content: Record<string, unknown>,
  signed: boolean,
  signatureMissing: boolean,
  icaoTypeByReg: Map<string, string>,
  airportTzByIcao: Map<string, string>,
): LogbookEntryForPdf {
  const columns = reviveColumns(content.columns as Record<string, unknown>);
  const aircraft = content.aircraft as { makeModelVariant?: string; registration?: string } | undefined;
  // AMC1 FCL.050 expects the standardised ICAO type designator in the Type
  // column (e.g. C172, A320, EC35) rather than the manufacturer's marketing
  // name. We resolve it from the reference table by registration (dash- and
  // case-insensitive, same as the import lookup). The long makeModelVariant
  // stays as a fallback when the reference table has no match.
  const registration = aircraft?.registration ?? "";
  const icaoType = registration ? icaoTypeByReg.get(normReg(registration)) : undefined;
  // IANA timezone of the departure aerodrome, so the PDF can project the
  // stored UTC instant back to local wall-clock when the holder originally
  // entered the time in local civil time. ZZZZ legs have no tz.
  const tz = airportTzByIcao.get(String(columns.departurePlace ?? "").toUpperCase());
  // The arrival time is shown in the ARRIVAL aerodrome's local time (D14).
  const arrTz = airportTzByIcao.get(String(columns.arrivalPlace ?? "").toUpperCase());
  const primaryFunction = (content.function as { primary?: string } | undefined)?.primary;
  return {
    ...columns,
    entryId,
    aircraftType: icaoType ?? aircraft?.makeModelVariant ?? "",
    aircraftReg: registration,
    picName: (content.picName as string) ?? "",
    remarks: (content.remarks as string) ?? "",
    ...(primaryFunction ? { pilotFunction: primaryFunction } : {}),
    signed,
    ...(tz ? { airportTz: tz } : {}),
    ...(arrTz ? { arrivalTz: arrTz } : {}),
    signatureMissing,
  };
}

export interface ExportRange {
  from?: string | undefined; // yyyy-mm-dd inclusive
  to?: string | undefined; // yyyy-mm-dd inclusive
  /**
   * Explicit entry ids to include. When set, the export is narrowed to exactly
   * these entries (the Logbook filter passes the matched, visible entries), on
   * top of any date range. Voided entries are still excluded.
   */
  ids?: string[] | undefined;
}

export interface DeletedEntry {
  date: string;
  aircraft: string;
  voidedAt: string;
}

/**
 * Flights deleted after the 48-hour window (void_logged), which FOCA 2.3.7
 * requires to appear in the export change log even though the flight itself no
 * longer counts.
 */
export async function loadDeletionsForExport(pilotId: string, range: ExportRange = {}): Promise<DeletedEntry[]> {
  // A narrowed (by-id) export is a selection of visible, non-voided entries, so
  // deleted entries are not part of it. The full export still lists them.
  if (range.ids && range.ids.length > 0) return [];
  const { rows } = await getPool().query(
    `SELECT e.voided_at,
            v.content->'columns'->>'date' AS date,
            COALESCE(v.content->'aircraft'->>'registration', '') AS reg
       FROM flight_entries e
       JOIN flight_entry_versions v ON v.entry_id = e.id AND v.version_no = e.current_version
      WHERE e.pilot_id = $1 AND e.voided = true AND e.void_logged = true
        AND v.content->'columns'->>'date' >= COALESCE($2, '0000-01-01')
        AND v.content->'columns'->>'date' <= COALESCE($3, '9999-12-31')
      ORDER BY v.content->'columns'->>'date' ASC`,
    [pilotId, range.from ?? null, range.to ?? null],
  );
  return rows.map((r) => ({
    date: (r.date as string) ?? "",
    aircraft: (r.reg as string) ?? "",
    voidedAt: r.voided_at ? new Date(r.voided_at).toISOString().replace(/\.\d{3}Z$/, "Z") : "",
  }));
}

export async function loadLogbookForExport(
  pilotId: string,
  range: ExportRange = {},
): Promise<ExportEntry[]> {
  const pool = getPool();

  // Dates are stored as yyyy-mm-dd strings, so a lexicographic comparison is a
  // correct date comparison. A range lets an export cover just a revalidation
  // period (FOCA 2.5.1).
  const filterIds = range.ids && range.ids.length > 0 ? range.ids : null;
  const { rows: entryRows } = await pool.query(
    `SELECT e.id, e.locked, e.current_version,
            v.content
       FROM flight_entries e
       JOIN flight_entry_versions v ON v.entry_id = e.id AND v.version_no = e.current_version
      WHERE e.pilot_id = $1 AND e.voided = false
        AND v.content->'columns'->>'date' >= COALESCE($2, '0000-01-01')
        AND v.content->'columns'->>'date' <= COALESCE($3, '9999-12-31')
        AND ($4::uuid[] IS NULL OR e.id = ANY($4::uuid[]))
      ORDER BY COALESCE(v.content->'columns'->>'departureTime', v.content->'columns'->>'date') ASC, e.created_at ASC`,
    [pilotId, range.from ?? null, range.to ?? null, filterIds],
  );
  if (entryRows.length === 0) return [];

  const ids = entryRows.map((r) => r.id as string);

  const { rows: sigRows } = await pool.query(
    `SELECT s.entry_id, s.version_no, s.signer_role, s.content_hash, s.signature, s.public_key, s.signed_at,
            s.signer_id, s.payload_signer_id, s.signature_image, s.payload_version, s.signer_email,
            s.verification_method, s.signer_verified, s.same_party_suspected, s.signer_ip, s.signer_user_agent,
            s.signer_geo_country, s.signer_geo_region, s.signer_geo_city, s.attestation_key_id,
            s.signer_name AS raw_signer_name, COALESCE(p.signing_public_key, p.public_key) AS registered_key,
            COALESCE(s.signer_name, p.name) AS signer_name, s.signer_license, s.signed_place
       FROM signatures s LEFT JOIN pilots p ON p.id = s.signer_id
      WHERE s.entry_id = ANY($1::uuid[])
      ORDER BY s.signed_at ASC`,
    [ids],
  );
  const currentVersionByEntry = new Map<string, number>(entryRows.map((r) => [r.id as string, Number(r.current_version)]));

  const { rows: histRows } = await pool.query(
    `SELECT v.entry_id, v.version_no, v.change_reason, v.content_hash, v.content, v.created_at, p.name AS by_name
       FROM flight_entry_versions v JOIN pilots p ON p.id = v.created_by
      WHERE v.entry_id = ANY($1::uuid[]) AND v.logged = true
      ORDER BY v.entry_id, v.version_no ASC`,
    [ids],
  );

  const signaturesByEntry = new Map<string, ExportSignature[]>();
  const anySignature = new Set<string>();
  const currentValid = new Set<string>();
  for (const s of sigRows) {
    anySignature.add(s.entry_id);
    // Rebuild the exact signed payload (v1 or v2) from the row and verify it
    // against the trusted key: the signer's REGISTERED key, or the platform
    // attestation key for account-less signers (fix/sign S8/S9).
    const valid = verifyStoredSignature({ ...s, signer_name: s.raw_signer_name });
    // Only a signature on the current version counts as a present sign-off; a
    // signature on a superseded version was invalidated by a later edit.
    const isCurrent = Number(s.version_no) === currentVersionByEntry.get(s.entry_id);
    if (isCurrent && valid) currentValid.add(s.entry_id);
    if (!isCurrent) continue;
    const list = signaturesByEntry.get(s.entry_id) ?? [];
    list.push({
      signerName: s.signer_name,
      signerRole: s.signer_role,
      signedAt: new Date(s.signed_at).toISOString().replace(/\.\d{3}Z$/, "Z"),
      signerLicense: (s.signer_license as string) ?? null,
      signedPlace: (s.signed_place as string) ?? null,
      signatureImage: (s.signature_image as string) ?? null,
      valid,
      verificationMethod: (s.verification_method as string) ?? null,
      signerKeySigned: Boolean(s.signer_id),
      signerVerified: s.signer_verified === null ? null : Boolean(s.signer_verified),
      samePartySuspected: Boolean(s.same_party_suspected),
    });
    signaturesByEntry.set(s.entry_id, list);
  }

  const historyByEntry = new Map<string, ExportVersion[]>();
  for (const h of histRows) {
    const list = historyByEntry.get(h.entry_id) ?? [];
    list.push({
      versionNo: Number(h.version_no),
      createdAt: new Date(h.created_at).toISOString().replace(/\.\d{3}Z$/, "Z"),
      changeReason: h.change_reason ?? null,
      createdByName: h.by_name,
      contentHash: h.content_hash,
      content: (h.content as Record<string, unknown>) ?? {},
    });
    historyByEntry.set(h.entry_id, list);
  }

  // One bulk lookup over the aircraft reference table for every distinct
  // registration in the export, so toRow can resolve the ICAO type designator
  // in O(1) per entry instead of querying once per row.
  const normRegs = Array.from(new Set(
    entryRows
      .map((e) => normReg((e.content as { aircraft?: { registration?: string } }).aircraft?.registration ?? ""))
      .filter((r) => r.length > 0),
  ));
  const icaoTypeByReg = new Map<string, string>();
  if (normRegs.length > 0) {
    const { rows: acRows } = await pool.query(
      `SELECT regexp_replace(upper(registration), '[^A-Z0-9]', '', 'g') AS norm, icao_type
         FROM aircraft
        WHERE regexp_replace(upper(registration), '[^A-Z0-9]', '', 'g') = ANY($1::text[])
          AND icao_type IS NOT NULL`,
      [normRegs],
    );
    for (const r of acRows) icaoTypeByReg.set(String(r.norm), String(r.icao_type));
  }

  // Same trick for aerodrome timezones: gather every distinct departure and
  // arrival ICAO appearing on a stored column, pull its coords from the
  // airports table in one query, then resolve to an IANA timezone via the
  // existing tz-lookup wrapper. The PDF uses this to project stored UTC back to
  // local wall-clock when the holder entered the time in local civil time.
  const icaos = Array.from(new Set(
    entryRows
      .flatMap((e) => {
        const c = (e.content as { columns?: { departurePlace?: string; arrivalPlace?: string } }).columns;
        return [String(c?.departurePlace ?? "").toUpperCase(), String(c?.arrivalPlace ?? "").toUpperCase()];
      })
      .filter((i) => i.length === 4 && !isNoLocationIndicator(i)),
  ));
  const airportTzByIcao = new Map<string, string>();
  if (icaos.length > 0) {
    const { rows: apRows } = await pool.query(
      `SELECT icao, latitude, longitude FROM airports
        WHERE icao = ANY($1::text[]) AND latitude IS NOT NULL AND longitude IS NOT NULL`,
      [icaos],
    );
    for (const r of apRows) {
      const tz = timezoneAt(Number(r.latitude), Number(r.longitude));
      if (tz) airportTzByIcao.set(String(r.icao).toUpperCase(), tz);
    }
  }

  return entryRows.map((e) => {
    const signatures = signaturesByEntry.get(e.id) ?? [];
    const signed = currentValid.has(e.id);
    const columns = (e.content as { columns?: { signatureRequired?: boolean } }).columns ?? {};
    // Flag a missing signature when the entry needs one (a check/test attribute)
    // or was previously signed and the sign-off has since been invalidated.
    const signatureMissing = (Boolean(columns.signatureRequired) || anySignature.has(e.id)) && !signed;
    return {
      entryId: e.id as string,
      row: toRow(e.id as string, e.content, signed, signatureMissing, icaoTypeByReg, airportTzByIcao),
      signatures,
      history: historyByEntry.get(e.id) ?? [],
    };
  });
}

/** The totals key of a stored entry: its aircraft category, or FSTD. */
export function totalsCategory(columns: { kind?: string; category?: string } | undefined): string {
  if (columns?.kind === "FSTD") return "FSTD";
  return String(columns?.category ?? "AEROPLANE");
}

/**
 * Per-category sums of every summable column over the holder's non-voided
 * entries, optionally only those dated strictly before `before` (yyyy-mm-dd).
 * Used for the brought-forward line of a period extract (D11) and for the
 * complete-logbook totals printed on a selection extract's summary.
 */
export async function loadCategoryTotals(
  pilotId: string,
  opts: { before?: string | undefined } = {},
): Promise<{ totals: Record<string, ColumnTotals>; counts: Record<string, number> }> {
  const { rows } = await getPool().query(
    `SELECT v.content->'columns' AS columns
       FROM flight_entries e
       JOIN flight_entry_versions v ON v.entry_id = e.id AND v.version_no = e.current_version
      WHERE e.pilot_id = $1 AND e.voided = false
        AND ($2::text IS NULL OR v.content->'columns'->>'date' < $2::text)`,
    [pilotId, opts.before ?? null],
  );
  const totals: Record<string, ColumnTotals> = {};
  const counts: Record<string, number> = {};
  for (const r of rows) {
    const cols = (r.columns ?? {}) as Record<string, unknown>;
    const key = totalsCategory(cols as { kind?: string; category?: string });
    const acc = totals[key] ?? (totals[key] = zeroTotals());
    addInto(acc, rowValues(cols as unknown as DerivedColumns));
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return { totals, counts };
}
