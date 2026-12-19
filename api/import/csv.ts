import type { VercelRequest, VercelResponse } from "@vercel/node";
import { requireUser, requireWriteCapability, AuthError } from "../../src/http/auth.js";
import { prepareFlightEntry } from "../../src/http/buildEntry.js";
import { parseFstdRequest } from "../../src/http/parseFstd.js";
import { validateFstdSession } from "../../src/domain/validation.js";
import { RequestError } from "../../src/http/parseEntry.js";
import { createEntry, createFstdEntry } from "../../src/db/repository.js";
import {
  getAircraftForFlight,
  getAircraftByRegistration,
  insertAircraftIfMissing,
  fstdDeviceExists,
  upsertFstdDevice,
} from "../../src/db/referenceRepository.js";
import { parseImportCsv, type DateFormat, type MappedRow } from "../../src/http/importCsv.js";
import { parseCapzlogCsv, mapCapzlogPdfRows, type CapzlogReport } from "../../src/http/capzlog.js";
import {
  extractCapzlogPdf,
  CapzlogTextItemsSchema,
  capzlogPdfRowsSchema,
  MAX_PDF_ITEMS,
} from "../../src/import/capzlogPdf.js";
import { findDuplicateFstdEntry, fstdKeyString } from "../../src/import/fstdDuplicates.js";

// A batch of up to MAX_ROWS rows with DB work per row can take a while; give it
// headroom (the browser sends large PDFs in batches, so each call stays bounded).
export const maxDuration = 60;

/**
 * Self-service CSV logbook import for the signed-in holder.
 *
 *   POST /api/import/csv
 *     { csv, source?, reportType?, timeZone?, dateFormat?, selfName?, commit? }
 *
 * `source` selects the file format: "default" (the Airdesk template) or
 * "capzlog" (capzlog.aero exports). For capzlog, `reportType` names which report
 * the file is (airplane/helicopter/sailplane/balloon/simulator); it is detected
 * from the header when omitted. Both sources map onto the same internal entry
 * shapes and run through the identical prepareFlightEntry / FSTD pipelines.
 *
 * commit=false (default) is a dry run: nothing is written to the logbook, and
 * each row comes back "ready" or "error" with its computed total. commit=true
 * writes only the rows that validate.
 *
 * Aircraft the capzlog file describes but that are not yet on file are added to
 * the aircraft registry on COMMIT only (after the write-capability check), and
 * only when the registration is missing: an import never changes an existing
 * shared aircraft row. Rows it adds are flagged source='import' with the
 * importing user. A dry run never writes the registry; a row whose aircraft is
 * not yet on file comes back "ready" with a note that it will be added. A
 * simulator device is auto-registered on commit. Neither is a logbook entry.
 *
 * FSTD sessions already in the logbook (same device, start and duration) are
 * reported as "duplicate" and not imported again.
 */

const MAX_ROWS = 200;
/** Upper bound on the CSV text (characters); Vercel caps the body at 4.5 MB. */
export const MAX_CSV_CHARS = 4_000_000;
/** Reject bodies larger than this up front (bytes, from Content-Length). */
const MAX_BODY_BYTES = 4_500_000;
const MAX_SELF_NAME = 200;

interface RowResult {
  line: number;
  externalId: string | null;
  date: string;
  route: string;
  aircraft: string;
  function: string;
  status: "ready" | "created" | "duplicate" | "error";
  totalMinutes: number | null;
  entryId?: string;
  issues?: Array<{ field: string; message: string }>;
  /** Informational notes on an otherwise importable row. */
  notes?: string[];
}

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  try {
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      res.status(405).json({ error: "Use POST." });
      return;
    }

    const claims = await requireUser(req);
    const contentLength = Number(req.headers["content-length"] ?? 0);
    if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
      res.status(413).json({ error: "The upload is too large. Please split the file and import it in parts." });
      return;
    }
    const body = ((typeof req.body === "string" ? safeJson(req.body) : req.body) ?? {}) as {
      csv?: unknown;
      items?: unknown;
      rows?: unknown;
      extractOnly?: unknown;
      source?: unknown;
      reportType?: unknown;
      timeZone?: unknown;
      dateFormat?: unknown;
      selfName?: unknown;
      commit?: unknown;
    };

    const source =
      body.source === "capzlog" ? "capzlog" : body.source === "capzlog-pdf" ? "capzlog-pdf" : "default";

    // capzlog PDF import is a two-phase, batched flow so a large multi-page PDF
    // (hundreds of flights) neither exceeds the per-request row cap nor times
    // out: (1) extractOnly turns the pdf.js text items into flight rows (pure,
    // no DB), then (2) the browser sends those rows back in batches to import.
    if (source === "capzlog-pdf" && body.extractOnly === true) {
      if (!Array.isArray(body.items) || body.items.length === 0) {
        res.status(400).json({ error: "No PDF text content was provided." });
        return;
      }
      if (body.items.length > MAX_PDF_ITEMS) {
        res.status(413).json({ error: `This PDF has too much text to import at once (more than ${MAX_PDF_ITEMS} words). Please export it in smaller date ranges.` });
        return;
      }
      const parsedItems = CapzlogTextItemsSchema.safeParse(body.items);
      if (!parsedItems.success) {
        res.status(400).json({ error: "The PDF text content is malformed." });
        return;
      }
      const ex = extractCapzlogPdf(parsedItems.data);
      res.status(200).json({ report: ex.report, holder: ex.holder, rows: ex.rows, warnings: ex.warnings });
      return;
    }

    const csv = typeof body.csv === "string" ? body.csv : "";
    if (csv.length > MAX_CSV_CHARS) {
      res.status(413).json({ error: "This file is too large. Please split it into smaller files." });
      return;
    }
    let pdfRows: ReturnType<ReturnType<typeof capzlogPdfRowsSchema>["parse"]> = [];
    if (source === "capzlog-pdf") {
      if (!Array.isArray(body.rows) || body.rows.length === 0) {
        res.status(400).json({ error: "No flights to import." });
        return;
      }
      if (body.rows.length > MAX_ROWS) {
        res.status(400).json({ error: `Send at most ${MAX_ROWS} flights per request.` });
        return;
      }
      const parsedRows = capzlogPdfRowsSchema(MAX_ROWS).safeParse(body.rows);
      if (!parsedRows.success) {
        res.status(400).json({ error: "The extracted flight rows are malformed." });
        return;
      }
      pdfRows = parsedRows.data;
    } else if (!csv.trim()) {
      res.status(400).json({ error: "No CSV content was provided." });
      return;
    }
    const timeZone: "UTC" | "LOCAL" = body.timeZone === "LOCAL" ? "LOCAL" : "UTC";
    const dateFormat: DateFormat = ["YMD", "DMY", "MDY", "auto"].includes(body.dateFormat as string)
      ? (body.dateFormat as DateFormat)
      : "auto";
    const reportType = ["airplane", "helicopter", "sailplane", "balloon", "simulator"].includes(body.reportType as string)
      ? (body.reportType as CapzlogReport)
      : undefined;
    const selfName = typeof body.selfName === "string" ? body.selfName.slice(0, MAX_SELF_NAME) : null;
    const commit = body.commit === true;

    if (commit) await requireWriteCapability(claims.sub);

    // Parse into normalized rows, per source.
    let rows: MappedRow[];
    let fatal: string | null;
    let dateUsed: string | undefined;
    let reportUsed: CapzlogReport | undefined;
    if (source === "capzlog-pdf") {
      rows = mapCapzlogPdfRows(pdfRows, { selfName });
      fatal = null;
      reportUsed = "airplane";
    } else if (source === "capzlog") {
      const parsed = parseCapzlogCsv(csv, { ...(reportType ? { reportType } : {}), selfName });
      rows = parsed.rows;
      fatal = parsed.fatal;
      reportUsed = parsed.report;
    } else {
      const parsed = parseImportCsv(csv, { dateFormat, selfName });
      rows = parsed.rows;
      fatal = parsed.fatal;
      dateUsed = parsed.dateFormat;
    }

    if (fatal) {
      res.status(400).json({ error: fatal });
      return;
    }
    if (rows.length > MAX_ROWS) {
      res.status(400).json({
        error: `This file has ${rows.length} rows. Please split it into files of at most ${MAX_ROWS} rows and import them one at a time.`,
      });
      return;
    }

    const results: RowResult[] = [];
    const seenFstd = new Set<string>();
    for (const row of rows) {
      results.push(await processRow(row, claims.sub, { timeZone, commit, seenFstd }));
    }

    const summary = {
      total: results.length,
      ready: results.filter((r) => r.status === "ready").length,
      created: results.filter((r) => r.status === "created").length,
      duplicates: results.filter((r) => r.status === "duplicate").length,
      errors: results.filter((r) => r.status === "error").length,
    };

    res.status(200).json({
      committed: commit,
      ...(dateUsed ? { dateFormat: dateUsed } : {}),
      ...(reportUsed ? { report: reportUsed } : {}),
      summary,
      rows: results,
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

/** Fill the aircraft fields left blank (default template) from the reference DB. */
async function resolveAircraft(row: MappedRow): Promise<{ field: string; message: string } | null> {
  const ac = row.entry!.aircraft;
  const onDate = row.entry!.legs[0]!.departureTime.slice(0, 10);
  const rec = await getAircraftForFlight(ac.registration, onDate);
  if (!rec) {
    return {
      field: "aircraft.registration",
      message: `${ac.registration} is not in the reference database, so its type and class could not be filled in automatically. Add the aircraft in the app first, or fill the type, engine_class and category columns for this flight.`,
    };
  }
  if (ac.makeModelVariant === "") ac.makeModelVariant = rec.model;
  if (ac.engineClass === "") ac.engineClass = rec.engineCount && rec.engineCount > 1 ? "ME" : "SE";
  if (ac.multiPilot === null) ac.multiPilot = rec.multiPilot ?? false;
  if (ac.category === "") ac.category = rec.category;
  return null;
}

async function processRow(
  row: MappedRow,
  pilotId: string,
  opts: { timeZone: "UTC" | "LOCAL"; commit: boolean; seenFstd: Set<string> },
): Promise<RowResult> {
  const base: RowResult = {
    line: row.line,
    externalId: row.externalId,
    date: row.summary.date,
    route: row.summary.route,
    aircraft: row.summary.aircraft,
    function: row.summary.function,
    status: "error",
    totalMinutes: null,
  };

  if (!row.ok) {
    return { ...base, issues: row.issues ?? [{ field: "row", message: "Row could not be read." }] };
  }

  try {
    if (row.kind === "FSTD") return await processFstd(row, pilotId, base, opts.commit, opts.seenFstd);
    return await processFlight(row, pilotId, base, opts);
  } catch (err) {
    if (err instanceof RequestError) return { ...base, issues: [{ field: "entry", message: err.message }] };
    // Don't echo internal (e.g. database) error text to the client.
    console.error("import row failed", err);
    return { ...base, issues: [{ field: "entry", message: "Unexpected error while importing this row." }] };
  }
}

async function processFlight(
  row: MappedRow,
  pilotId: string,
  base: RowResult,
  opts: { timeZone: "UTC" | "LOCAL"; commit: boolean },
): Promise<RowResult> {
  if (!row.entry) return { ...base, issues: [{ field: "row", message: "Missing flight body." }] };

  // capzlog carries the aircraft in the file. If the registration is not yet
  // in the shared registry, add it on commit so validation (which requires the
  // aircraft on file) passes for a migrated tail. An existing row is never
  // touched, and a dry run never writes.
  let aircraftPending = false;
  if (row.aircraftSeed) {
    const s = row.aircraftSeed;
    const known = await getAircraftByRegistration(s.registration);
    if (!known) {
      if (opts.commit) {
        await insertAircraftIfMissing(
          {
            registration: s.registration,
            model: s.model,
            category: s.category,
            engineCount: s.engineClass === "ME" ? 2 : 1,
            multiPilot: s.multiPilot,
            ...(s.icaoType ? { icaoType: s.icaoType } : {}),
          },
          { source: "import", createdBy: pilotId },
        );
      } else {
        aircraftPending = true;
      }
    }
    base.aircraft = [s.registration, s.model].filter(Boolean).join(" ");
  } else if (row.needsAircraftLookup) {
    const miss = await resolveAircraft(row);
    if (miss) return { ...base, issues: [miss] };
    base.aircraft = [row.entry.aircraft.registration, row.entry.aircraft.makeModelVariant].filter(Boolean).join(" ");
  }

  const entryBody = { ...row.entry, ...(opts.timeZone === "LOCAL" ? { timeZone: "LOCAL" as const } : {}) };
  const prepared = await prepareFlightEntry(entryBody, pilotId);
  if (!prepared.ok) {
    const issues = (prepared.body as { issues?: Array<{ field: string; message: string }> }).issues;
    if (aircraftPending && issues) {
      // Dry run with an aircraft that is not on file yet: the "aircraft not in
      // the reference database" issue is expected and resolves on commit.
      const rest = issues.filter((i) => !i.field.startsWith("aircraft"));
      if (rest.length === 0) {
        return {
          ...base,
          status: "ready",
          notes: [`${row.aircraftSeed!.registration} is not in the aircraft database yet; it will be added when you import.`],
        };
      }
      return { ...base, issues: rest };
    }
    return { ...base, issues: issues ?? [{ field: "entry", message: "Entry failed validation." }] };
  }

  const total = prepared.derived.total;
  if (!opts.commit) return { ...base, status: "ready", totalMinutes: total };

  const created = await createEntry(
    prepared.input,
    prepared.derived,
    pilotId,
    row.externalId ? `csv-import:${row.externalId}` : "csv-import",
  );
  return { ...base, status: "created", totalMinutes: total, entryId: created.entryId };
}

async function processFstd(
  row: MappedRow,
  pilotId: string,
  base: RowResult,
  commit: boolean,
  seen: Set<string>,
): Promise<RowResult> {
  if (!row.fstd) return { ...base, issues: [{ field: "row", message: "Missing simulator body." }] };
  const input = parseFstdRequest({ ...row.fstd, pilotId });
  const result = validateFstdSession(input);
  if (!result.valid || !result.derived) {
    return { ...base, issues: (result.issues as Array<{ field: string; message: string }>) ?? [{ field: "entry", message: "Session failed validation." }] };
  }

  // Duplicate detection: the same session (device, start, duration) already in
  // the logbook, or earlier in this same file, is skipped rather than logged
  // twice. Re-importing a simulator report is therefore safe.
  const key = { pilotId, qualificationNumber: input.qualificationNumber, date: input.date, totalMinutes: input.totalMinutes };
  const keyStr = fstdKeyString(key);
  const existingId = await findDuplicateFstdEntry(key);
  if (existingId || seen.has(keyStr)) {
    return {
      ...base,
      status: "duplicate",
      totalMinutes: row.fstd.totalMinutes,
      ...(existingId ? { entryId: existingId } : {}),
      notes: [existingId ? "This session is already in your logbook." : "This session appears twice in the file."],
    };
  }
  seen.add(keyStr);
  if (!commit) return { ...base, status: "ready", totalMinutes: row.fstd.totalMinutes };

  // Auto-register the device, mirroring the single-session FSTD endpoint.
  if (!(await fstdDeviceExists(input.qualificationNumber))) {
    await upsertFstdDevice({ qualificationNumber: input.qualificationNumber, deviceKind: "OTHER", aircraftType: input.deviceType });
  }
  const created = await createFstdEntry(input, result.derived, pilotId, "csv-import:capzlog");
  return { ...base, status: "created", totalMinutes: row.fstd.totalMinutes, entryId: created.entryId };
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return {};
  }
}
