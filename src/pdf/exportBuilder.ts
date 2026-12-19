/**
 * Assembles the FOCA-style logbook export: loads the entries, the opening
 * balances and (for an extract) the totals brought forward, builds the
 * sign-off / attribute / change-log appendix and renders the PDF.
 *
 * This used to live inline in api/export/logbook.ts, while the integration
 * test built its own appendix by hand in an outdated shape - so the real
 * appendix assembly was never exercised and the test crashed in the renderer
 * (review finding D18). The handler and the test now share this code.
 */

import {
  loadLogbookForExport,
  loadDeletionsForExport,
  loadCategoryTotals,
  type ExportEntry,
  type DeletedEntry,
  type ExportRange,
} from "../db/exportRepository.js";
import { currentOpeningTotals, listOpeningTotals } from "../db/openingTotalsRepository.js";
import {
  generateLogbookPdf,
  type AppendixAttributeBlock,
  type AuditAppendix,
  type ChangeLogRow,
  type ChangeLogSnapshot,
  type ExportScope,
  type LogbookEntryForPdf,
  type OpeningBalance,
  type PaperSize,
} from "./logbook.js";
import { formatAttributeRows } from "./attributeLines.js";
import { zonedUtcToWallClock } from "../domain/localTime.js";
import { addInto, zeroTotals, type ColumnTotals } from "../domain/totals.js";
import type { OpeningTotalsRecord } from "../domain/openingTotals.js";
import { getLatestChainHead } from "../db/audit.js";

/**
 * Build a ChangeLogSnapshot from a stored version content payload. When the
 * holder entered the time in local civil time, the stored UTC instant is
 * projected back to wall-clock (L) - the departure time at the departure
 * aerodrome's zone and the arrival time at the arrival aerodrome's zone (D14).
 * Without a zone the stored UTC time is shown with Z; legacy `timesLocal`
 * entries stored wall-clock and are shown as stored with L.
 */
export function snapshotFromContent(content: Record<string, unknown>, depTz?: string, arrTz?: string): ChangeLogSnapshot {
  const cols = (content.columns ?? {}) as Record<string, unknown>;
  const ac = (content.aircraft ?? {}) as { registration?: string; makeModelVariant?: string };
  const timesLocal = Boolean(cols.timesLocal);
  const enteredLocal = Boolean(cols.enteredInLocalTime);
  const hhmm = (m: unknown): string => {
    const n = Number(m ?? 0);
    if (!Number.isFinite(n) || n <= 0) return "00:00";
    return `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;
  };
  const clock = (v: unknown, tz: string | undefined): string => {
    const s = typeof v === "string" ? v : "";
    if (s.length < 16) return "";
    if (timesLocal) return s.slice(11, 16) + "L";
    if (enteredLocal && tz) return zonedUtcToWallClock(s, tz).slice(11, 16) + "L";
    return s.slice(11, 16) + "Z";
  };
  return {
    date: String(cols.date ?? ""),
    aircraft: String(ac.registration ?? ""),
    from: String(cols.departurePlace ?? ""),
    to: String(cols.arrivalPlace ?? ""),
    off: clock(cols.departureTime, depTz),
    on: clock(cols.arrivalTime, arrTz),
    total: hhmm(cols.total),
    pic: String(content.picName ?? ""),
    dayLandings: String(Number(cols.dayLandings ?? 0)),
    nightLandings: String(Number(cols.nightLandings ?? 0)),
    night: hhmm(cols.night),
    ifr: hhmm(cols.ifr),
    remarks: String(content.remarks ?? ""),
  };
}

/** The PDF rows and the appendix (sign-offs, attributes, change log). */
export function assembleExport(
  entries: readonly ExportEntry[],
  deletions: readonly DeletedEntry[],
): { rows: LogbookEntryForPdf[]; audit: AuditAppendix } {
  // An entry is "edited" when it has more than one logged version (a
  // post-48h amendment); pre-48h edits don't appear in the change log, per
  // FOCA 2.3.7, so they don't trigger the EDITED marker either.
  const rows: LogbookEntryForPdf[] = entries.map((e) => ({
    ...e.row,
    ...(e.history.length > 1 ? { edited: true } : {}),
  }));

  const attributeBlocks: AppendixAttributeBlock[] = [];
  const changeLog: ChangeLogRow[] = [];
  const audit: AuditAppendix = { signoffs: [], changeLog };
  entries.forEach((e, index) => {
    const ref = `${e.row.date} #${index + 1}`;
    if (e.signatures.length > 0) {
      audit.signoffs.push({
        entryId: e.entryId,
        entryRef: ref,
        signatures: e.signatures.map((s) => ({
          signerName: s.signerName,
          signerRole: s.signerRole,
          signerLicense: s.signerLicense,
          signedPlace: s.signedPlace,
          signedAt: s.signedAt,
          signatureImage: s.signatureImage,
          valid: s.valid,
          verificationMethod: s.verificationMethod ?? null,
          signerVerified: s.signerVerified ?? null,
          samePartySuspected: Boolean(s.samePartySuspected),
        })),
      });
    }
    const attrRows = formatAttributeRows(e.row.attributes, e.row.attributeDetails);
    if (attrRows.length > 0) {
      attributeBlocks.push({ entryId: e.entryId, entryRef: ref, items: attrRows });
    }
    for (let i = 0; i < e.history.length; i++) {
      const v = e.history[i]!;
      const prev = i > 0 ? e.history[i - 1] : null;
      // v0 is the initial CREATE; later versions are amendments and carry a
      // full before/after snapshot of every column on the AMC1 FCL.050 row.
      const isEdit = prev !== null;
      const before = prev ? snapshotFromContent(prev.content, e.row.airportTz, e.row.arrivalTz) : undefined;
      const after = isEdit ? snapshotFromContent(v.content, e.row.airportTz, e.row.arrivalTz) : undefined;
      changeLog.push({
        entry: ref,
        version: `v${v.versionNo}`,
        at: v.createdAt,
        by: v.createdByName,
        ...(v.changeReason ? { reason: v.changeReason } : {}),
        hash: v.contentHash.slice(0, 12),
        ...(isEdit ? { edited: true } : {}),
        ...(before ? { before } : {}),
        ...(after ? { after } : {}),
      });
    }
  });
  if (attributeBlocks.length > 0) audit.attributes = attributeBlocks;
  // Deletions after the 48-hour window are part of the change log (FOCA 2.3.7).
  for (const d of deletions) {
    changeLog.push({
      entry: `${d.date}${d.aircraft ? ` ${d.aircraft}` : ""}`,
      at: d.voidedAt,
      by: "system",
      reason: "flight deleted",
    });
  }
  return { rows, audit };
}

function toBalance(r: OpeningTotalsRecord): OpeningBalance {
  return { category: r.category, totals: r.totals, source: r.source, version: r.version, recordedAt: r.createdAt };
}

function fmtDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

/** Strip control characters and cap a client-supplied filter description. */
export function cleanDescription(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
  return s || undefined;
}

export interface ExportRequest extends ExportRange {
  /** Human description of the filter that produced `ids` (from the client). */
  description?: string | undefined;
}

export interface ExportHolder {
  name: string;
  licenseNumber?: string | null;
  address?: string | null;
  dateOfBirth?: string | null;
  exportPaperSize?: PaperSize;
}

/** Decide the export scope and its printed description (D11). */
export function exportScope(req: ExportRequest, entryCount: number): ExportScope {
  if (req.ids && req.ids.length > 0) {
    const what = `${entryCount} selected entr${entryCount === 1 ? "y" : "ies"}`;
    const filter = cleanDescription(req.description);
    return { kind: "SELECTION", description: filter ? `Filter: ${filter} (${what})` : `Selection of ${what}` };
  }
  if (req.from || req.to) {
    const range = req.from && req.to
      ? `${fmtDate(req.from)} to ${fmtDate(req.to)}`
      : req.from ? `from ${fmtDate(req.from)}` : `up to ${fmtDate(req.to!)}`;
    return { kind: "RANGE", description: `Period ${range}` };
  }
  return { kind: "COMPLETE" };
}

/** Load everything and render the holder's logbook export as a PDF. */
export async function buildLogbookExport(pilotId: string, holder: ExportHolder, req: ExportRequest): Promise<Uint8Array> {
  const range: ExportRange = { from: req.from, to: req.to, ...(req.ids && req.ids.length > 0 ? { ids: req.ids } : {}) };
  const entries = await loadLogbookForExport(pilotId, range);
  const deletions = await loadDeletionsForExport(pilotId, range);
  const { rows, audit } = assembleExport(entries, deletions);
  audit.chainHead = await getLatestChainHead();
  const scope = exportScope(req, entries.length);

  const opening = (await currentOpeningTotals(pilotId)).map(toBalance);
  const history = (await listOpeningTotals(pilotId)).map(toBalance);

  let priorTotals: Record<string, ColumnTotals> | undefined;
  let priorCounts: Record<string, number> | undefined;
  let completeTotals: Record<string, ColumnTotals> | undefined;
  if (scope.kind === "RANGE" && req.from) {
    // Everything logged before the period is brought forward (D11).
    const prior = await loadCategoryTotals(pilotId, { before: req.from });
    priorTotals = prior.totals;
    priorCounts = prior.counts;
  } else if (scope.kind === "SELECTION") {
    // For reference on the summary: the complete logbook incl. opening balances.
    const all = await loadCategoryTotals(pilotId);
    completeTotals = {};
    for (const [k, t] of Object.entries(all.totals)) completeTotals[k] = t;
    for (const o of opening) {
      const acc = completeTotals[o.category] ?? (completeTotals[o.category] = zeroTotals());
      addInto(acc, o.totals);
    }
  }

  return generateLogbookPdf(
    rows,
    {
      pilotName: holder.name,
      ...(holder.exportPaperSize ? { paperSize: holder.exportPaperSize } : {}),
      ...(holder.licenseNumber ? { licenseNumber: holder.licenseNumber } : {}),
      ...(holder.address ? { holderAddress: holder.address } : {}),
      ...(holder.dateOfBirth ? { dateOfBirth: holder.dateOfBirth } : {}),
      scope,
      openingBalances: opening,
      openingHistory: history,
      ...(priorTotals ? { priorTotals } : {}),
      ...(priorCounts ? { priorCounts } : {}),
      ...(completeTotals ? { completeTotals } : {}),
    },
    audit,
  );
}
