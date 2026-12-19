/**
 * Opening balances carried over from a previous logbook (review finding D11).
 *
 * A pilot who moves from a paper (or another electronic) logbook brings the
 * accumulated totals of every AMC1 FCL.050 column with them: AMC1 FCL.050
 * (a)(2)(vii) requires the "accumulated total time of flight" and (a)(3)(v) the
 * accumulated FSTD time. The opening balance is printed as the first
 * brought-forward line of the category and included in every total.
 *
 * Records are append-only and versioned per pilot and category: a correction
 * is a new version (the previous ones stay visible in the export), so the
 * balance is traceable like any other experience-relevant value (FOCA
 * "Accepted Logbook Formats" 2.3.7).
 */

import type { SummableField } from "./columns.js";

export const OPENING_CATEGORIES = ["AEROPLANE", "HELICOPTER", "SAILPLANE", "BALLOON", "FSTD"] as const;
export type OpeningCategory = (typeof OPENING_CATEGORIES)[number];

const POWERED: readonly SummableField[] = [
  "total", "singleEngine", "multiEngine", "multiPilot", "night", "ifr",
  "pic", "coPilot", "dual", "instructor", "dayLandings", "nightLandings",
];

/** The columns an opening balance carries for each category. */
export const OPENING_FIELDS: Record<OpeningCategory, readonly SummableField[]> = {
  AEROPLANE: POWERED,
  HELICOPTER: POWERED,
  SAILPLANE: ["total", "night", "pic", "dual", "instructor", "dayLandings", "nightLandings"],
  BALLOON: [
    "total", "balloonGroupA", "balloonGroupB", "balloonGroupC", "balloonGroupD", "balloonGas",
    "night", "pic", "dual", "instructor", "dayLandings", "nightLandings",
  ],
  FSTD: ["fstdTotal"],
};

const COUNT_FIELDS: ReadonlySet<SummableField> = new Set(["dayLandings", "nightLandings"]);
/** Sanity cap: 200,000 hours / 1,000,000 landings. */
const MAX_MINUTES = 200_000 * 60;
const MAX_COUNT = 1_000_000;

export interface OpeningTotalsInput {
  category: OpeningCategory;
  totals: Partial<Record<SummableField, number>>;
  /** Where the balance comes from, e.g. "Paper logbook No. 2, last page 46". */
  source: string;
}

export interface OpeningTotalsRecord extends OpeningTotalsInput {
  id: string;
  version: number;
  createdAt: string;
}

export function isOpeningCategory(v: unknown): v is OpeningCategory {
  return typeof v === "string" && (OPENING_CATEGORIES as readonly string[]).includes(v);
}

/** Validate and normalise an opening balance; returns issues or the clean record. */
export function validateOpeningTotals(
  raw: unknown,
): { ok: true; value: OpeningTotalsInput } | { ok: false; issues: Array<{ field: string; message: string }> } {
  const issues: Array<{ field: string; message: string }> = [];
  const b = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  if (!isOpeningCategory(b.category)) {
    return { ok: false, issues: [{ field: "category", message: `Category must be one of ${OPENING_CATEGORIES.join(", ")}.` }] };
  }
  const category = b.category;
  const source = typeof b.source === "string" ? b.source.replace(/[\u0000-\u001f\u007f]/g, " ").trim() : "";
  if (source.length < 3 || source.length > 300) {
    issues.push({ field: "source", message: 'Describe where the balance comes from (3-300 characters), e.g. "Paper logbook No. 2, last page 46".' });
  }
  const inTotals = (b.totals && typeof b.totals === "object" ? b.totals : {}) as Record<string, unknown>;
  const allowed = OPENING_FIELDS[category];
  const totals: Partial<Record<SummableField, number>> = {};
  for (const key of Object.keys(inTotals)) {
    if (!(allowed as readonly string[]).includes(key)) {
      issues.push({ field: `totals.${key}`, message: `"${key}" is not a column of the ${category.toLowerCase()} logbook.` });
    }
  }
  for (const f of allowed) {
    const v = inTotals[f];
    if (v === undefined || v === null || v === "") {
      totals[f] = 0;
      continue;
    }
    const max = COUNT_FIELDS.has(f) ? MAX_COUNT : MAX_MINUTES;
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > max) {
      issues.push({ field: `totals.${f}`, message: `${f} must be a whole number between 0 and ${max}.` });
      continue;
    }
    totals[f] = v;
  }
  if (issues.length === 0 && category !== "FSTD") {
    const t = (f: SummableField) => totals[f] ?? 0;
    const total = t("total");
    for (const f of ["night", "ifr", "pic", "coPilot", "dual", "instructor"] as const) {
      if (t(f) > total) issues.push({ field: `totals.${f}`, message: `${f} cannot exceed the total time.` });
    }
    if (t("pic") + t("coPilot") + t("dual") > total) {
      issues.push({ field: "totals", message: "PIC + co-pilot + dual cannot exceed the total time." });
    }
    if (t("singleEngine") + t("multiEngine") + t("multiPilot") > total) {
      issues.push({ field: "totals", message: "Single-engine + multi-engine + multi-pilot time cannot exceed the total time." });
    }
    const groups = t("balloonGroupA") + t("balloonGroupB") + t("balloonGroupC") + t("balloonGroupD") + t("balloonGas");
    if (groups > total) issues.push({ field: "totals", message: "The balloon group times cannot exceed the total time." });
  }
  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, value: { category, totals, source } };
}
