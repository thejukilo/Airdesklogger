import type { VercelRequest, VercelResponse } from "@vercel/node";
import { getUserById } from "../../src/db/authRepository.js";
import { buildLogbookExport, type ExportRequest } from "../../src/pdf/exportBuilder.js";
import { requireUser, AuthError } from "../../src/http/auth.js";

/**
 * The holder's logbook as a PDF, in the form FOCA expects for submission: the
 * AMC1 FCL.050 grid with page totals (brought forward from the opening balance
 * and, for a period extract, from all earlier entries), a summary of totals,
 * plus an appendix carrying the sign-offs and the full change log (FOCA 2.5).
 *
 * Reading / exporting is always allowed, whatever the subscription state: a
 * read-only (lapsed) account must still be able to get its records out
 * (review finding D12) - only writes are gated by requireWriteCapability.
 */
export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== "GET" && req.method !== "POST") {
    res.status(405).json({ error: "Use GET or POST." });
    return;
  }
  try {
    const claims = await requireUser(req);
    const user = await getUserById(claims.sub);
    if (!user) {
      res.status(404).json({ error: "Account not found." });
      return;
    }

    // GET exports the full logbook (optional ?from/?to); POST carries a filter
    // body { from?, to?, ids?, description? } from the Logbook filter (ids can
    // be large). Anything narrower than the complete logbook is an EXTRACT.
    const filter: ExportRequest | null =
      req.method === "POST"
        ? parseExportFilter(req.body)
        : {
            from: isoDate(req.query.from),
            to: isoDate(req.query.to),
          };
    if (!filter) {
      // An explicit but empty selection must not silently become a full export.
      res.status(400).json({ error: "No entries selected for the export." });
      return;
    }
    const pdf = await buildLogbookExport(
      claims.sub,
      {
        name: user.name,
        exportPaperSize: user.exportPaperSize,
        licenseNumber: user.licenseNumber,
        address: user.address,
        dateOfBirth: user.dateOfBirth,
      },
      filter,
    );

    const extract = Boolean(filter.from || filter.to || (filter.ids && filter.ids.length > 0));
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${extract ? "logbook-extract.pdf" : "logbook.pdf"}"`);
    res.status(200).send(Buffer.from(pdf));
  } catch (err) {
    if (err instanceof AuthError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    throw err;
  }
}

/** A yyyy-mm-dd string, or undefined. */
function isoDate(v: unknown): string | undefined {
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined;
}

/** Parse the POST filter body into a safe { from, to, ids, description }. */
function parseExportFilter(body: unknown): ExportRequest | null {
  const obj = typeof body === "string" ? safeJson(body) : body;
  if (!obj || typeof obj !== "object") return {};
  const b = obj as Record<string, unknown>;
  // Keep only UUID-shaped ids (the column is uuid) and cap the list so one
  // request cannot ask for an unbounded id array.
  const ids = Array.isArray(b.ids)
    ? b.ids.filter((x): x is string => typeof x === "string" && /^[0-9a-fA-F-]{36}$/.test(x)).slice(0, 20000)
    : undefined;
  if (Array.isArray(b.ids) && (!ids || ids.length === 0)) return null;
  return {
    from: isoDate(b.from),
    to: isoDate(b.to),
    ...(ids && ids.length > 0 ? { ids } : {}),
    ...(typeof b.description === "string" ? { description: b.description } : {}),
  };
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return {};
  }
}
