import type { VercelRequest, VercelResponse } from "@vercel/node";
import { requireUser, requireWriteCapability, AuthError } from "../../src/http/auth.js";
import {
  addOpeningTotals,
  currentOpeningTotals,
  listOpeningTotals,
  OpeningTotalsConflict,
} from "../../src/db/openingTotalsRepository.js";
import { OPENING_FIELDS, validateOpeningTotals } from "../../src/domain/openingTotals.js";

/**
 * Opening balances carried over from a previous (paper) logbook (review
 * finding D11). Append-only and versioned per category.
 *   GET   { current: latest version per category, history: every version, fields }
 *   POST  { category, totals, source } records a NEW version (a correction never
 *         overwrites the previous one; all versions are printed on the export).
 */
export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  try {
    const claims = await requireUser(req);
    if (req.method === "GET") {
      const [current, history] = await Promise.all([currentOpeningTotals(claims.sub), listOpeningTotals(claims.sub)]);
      res.status(200).json({ current, history, fields: OPENING_FIELDS });
      return;
    }
    if (req.method === "POST") {
      await requireWriteCapability(claims.sub);
      const body = typeof req.body === "string" ? safeJson(req.body) : req.body;
      const checked = validateOpeningTotals(body);
      if (!checked.ok) {
        res.status(422).json({ valid: false, issues: checked.issues });
        return;
      }
      try {
        const record = await addOpeningTotals(claims.sub, checked.value);
        res.status(201).json({ record });
      } catch (err) {
        if (err instanceof OpeningTotalsConflict) {
          res.status(409).json({ error: err.message });
          return;
        }
        throw err;
      }
      return;
    }
    res.status(405).json({ error: "Use GET or POST." });
  } catch (err) {
    if (err instanceof AuthError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    throw err;
  }
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return {};
  }
}
