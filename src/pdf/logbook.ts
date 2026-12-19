/**
 * PDF logbook generator.
 *
 * Renders the pilot's data onto the traditional EASA paper logbook layout: a
 * landscape grid whose columns are exactly the 12 mandatory columns of AMC1
 * FCL.050 (with their sub-columns). Each page carries:
 *   - the entry rows for that page;
 *   - the three EASA total rows (this page / brought forward / total time), with
 *     the running grand total threaded across pages;
 *   - a signature block for the pilot to certify the page.
 *
 * Built on pdf-lib (pure JS, standard fonts) so it runs unchanged in Vercel
 * serverless functions, with no runtime font-file reads or native binaries.
 */

import {
  PDFDocument,
  StandardFonts,
  rgb,
  pushGraphicsState,
  popGraphicsState,
  concatTransformationMatrix,
  PDFName,
  PDFArray,
  type PDFFont,
  type PDFPage,
} from "pdf-lib";
import { formatHHMM } from "../domain/duration.js";
import { formatLogbookDate } from "../domain/time.js";
import { zonedUtcToWallClock } from "../domain/localTime.js";
import { paginate, zeroTotals, addInto, type ColumnTotals, type LogbookPage } from "../domain/totals.js";
import type { DerivedColumns } from "../domain/types.js";
import type { SummableField } from "../domain/columns.js";

interface LeafColumn {
  group: string; // top header (column group title)
  sub: string; // sub-header
  width: number;
  value: (e: LogbookEntryForPdf) => string;
  totalKey?: SummableField; // present => summed directly in the totals rows
  totalValue?: (t: ColumnTotals) => string; // present => totals derived from the summed columns
}

const MIN = (m: number) => (m > 0 ? formatHHMM(m) : "");
const NUM = (n: number) => (n > 0 ? String(n) : "");
// HH:MM with Z for UTC, or L for local civil time at the aerodrome (FOCA
// "Accepted Logbook Formats" 2.2.7: exports must clearly indicate local time).
// Review finding D14:
//  - the departure time is shown in the departure aerodrome's zone and the
//    arrival time in the ARRIVAL aerodrome's zone (it used the departure zone
//    for both);
//  - a time that cannot be projected (no zone known for the place) is printed
//    in UTC with Z - it used to be printed as UTC but labelled L;
//  - legacy entries flagged timesLocal stored local wall-clock in the instant
//    and are printed as stored, with L.
const TIME_AT = (d: Date, e: DerivedColumns, tz: string | undefined): string => {
  if (e.timesLocal) return d.toISOString().slice(11, 16) + "L";
  if (e.enteredInLocalTime && tz) {
    return zonedUtcToWallClock(d.toISOString(), tz).slice(11, 16) + "L";
  }
  return d.toISOString().slice(11, 16) + "Z";
};
const DEP_TIME = (e: LogbookEntryForPdf): string => TIME_AT(e.departureTime, e, e.airportTz);
const ARR_TIME = (e: LogbookEntryForPdf): string => TIME_AT(e.arrivalTime, e, e.arrivalTz);
/** Column 1: the date the flight commences, on the same basis as the departure
 * time (local date when the departure time is printed in local time). */
export function dateCell(e: LogbookEntryForPdf): string {
  if (!e.timesLocal && e.enteredInLocalTime && e.airportTz) {
    const [y, m, d] = zonedUtcToWallClock(e.departureTime.toISOString(), e.airportTz).slice(0, 10).split("-");
    return `${d}/${m}/${y}`;
  }
  return formatLogbookDate(e.departureTime);
}

const DEFAULT_COLUMNS: LeafColumn[] = [
  { group: "DATE", sub: "dd/mm/yy", width: 58, value: (e) => dateCell(e) },
  { group: "DEPARTURE", sub: "Place", width: 44, value: (e) => e.departurePlace },
  { group: "DEPARTURE", sub: "Time", width: 38, value: (e) => DEP_TIME(e) },
  { group: "ARRIVAL", sub: "Place", width: 44, value: (e) => e.arrivalPlace },
  { group: "ARRIVAL", sub: "Time", width: 38, value: (e) => ARR_TIME(e) },
  { group: "AIRCRAFT", sub: "Type", width: 72, value: (e) => "" }, // filled from content below
  { group: "AIRCRAFT", sub: "Reg", width: 56, value: () => "" },
  { group: "SINGLE-PILOT", sub: "SE", width: 40, value: (e) => MIN(e.singleEngine), totalKey: "singleEngine" },
  { group: "SINGLE-PILOT", sub: "ME", width: 40, value: (e) => MIN(e.multiEngine), totalKey: "multiEngine" },
  { group: "MULTI-PILOT", sub: "time", width: 54, value: (e) => MIN(e.multiPilot), totalKey: "multiPilot" },
  { group: "TOTAL", sub: "time", width: 50, value: (e) => MIN(e.total), totalKey: "total" },
  { group: "NAME PIC", sub: "", width: 78, value: () => "" },
  { group: "LANDINGS", sub: "Day", width: 30, value: (e) => NUM(e.dayLandings), totalKey: "dayLandings" },
  { group: "LANDINGS", sub: "Ngt", width: 30, value: (e) => NUM(e.nightLandings), totalKey: "nightLandings" },
  { group: "COND. TIME", sub: "Day", width: 38, value: (e) => MIN(e.total - e.night), totalValue: (t) => MIN(t.total - t.night) },
  { group: "COND. TIME", sub: "Night", width: 38, value: (e) => MIN(e.night), totalKey: "night" },
  { group: "COND. TIME", sub: "VFR", width: 38, value: (e) => MIN(e.total - e.ifr), totalValue: (t) => MIN(t.total - t.ifr) },
  { group: "COND. TIME", sub: "IFR", width: 38, value: (e) => MIN(e.ifr), totalKey: "ifr" },
  { group: "FUNCTION TIME", sub: "PIC", width: 40, value: (e) => MIN(e.pic), totalKey: "pic" },
  { group: "FUNCTION TIME", sub: "Co", width: 40, value: (e) => MIN(e.coPilot), totalKey: "coPilot" },
  { group: "FUNCTION TIME", sub: "Dual", width: 40, value: (e) => MIN(e.dual), totalKey: "dual" },
  { group: "FUNCTION TIME", sub: "Instr", width: 40, value: (e) => MIN(e.instructor), totalKey: "instructor" },
  { group: "REMARKS", sub: "& endorsements", width: 150, value: () => "" },
];

// Balloons have no engine class and no multi-pilot operation; instead the
// flight time is split into the four hot-air envelope groups (BFCL.050) plus an
// optional gas column for gas balloons. IFR doesn't apply.
const BALLOON_COLUMNS: LeafColumn[] = [
  { group: "DATE", sub: "dd/mm/yy", width: 58, value: (e) => dateCell(e) },
  { group: "DEPARTURE", sub: "Place", width: 44, value: (e) => e.departurePlace },
  { group: "DEPARTURE", sub: "Time", width: 38, value: (e) => DEP_TIME(e) },
  { group: "ARRIVAL", sub: "Place", width: 44, value: (e) => e.arrivalPlace },
  { group: "ARRIVAL", sub: "Time", width: 38, value: (e) => ARR_TIME(e) },
  { group: "BALLOON", sub: "Reg", width: 64, value: () => "" }, // filled below from content
  { group: "TOTAL", sub: "time", width: 48, value: (e) => MIN(e.total), totalKey: "total" },
  { group: "HOT-AIR GROUP", sub: "A", width: 38, value: (e) => MIN(e.balloonGroupA ?? 0), totalKey: "balloonGroupA" },
  { group: "HOT-AIR GROUP", sub: "B", width: 38, value: (e) => MIN(e.balloonGroupB ?? 0), totalKey: "balloonGroupB" },
  { group: "HOT-AIR GROUP", sub: "C", width: 38, value: (e) => MIN(e.balloonGroupC ?? 0), totalKey: "balloonGroupC" },
  { group: "HOT-AIR GROUP", sub: "D", width: 38, value: (e) => MIN(e.balloonGroupD ?? 0), totalKey: "balloonGroupD" },
  { group: "GAS", sub: "time", width: 40, value: (e) => MIN(e.balloonGas ?? 0), totalKey: "balloonGas" },
  { group: "NAME PIC", sub: "", width: 78, value: () => "" },
  { group: "LANDINGS", sub: "Day", width: 30, value: (e) => NUM(e.dayLandings), totalKey: "dayLandings" },
  { group: "LANDINGS", sub: "Ngt", width: 30, value: (e) => NUM(e.nightLandings), totalKey: "nightLandings" },
  { group: "OP. TIME", sub: "Day", width: 38, value: (e) => MIN(e.total - e.night), totalValue: (t) => MIN(t.total - t.night) },
  { group: "OP. TIME", sub: "Night", width: 38, value: (e) => MIN(e.night), totalKey: "night" },
  { group: "FUNCTION TIME", sub: "PIC", width: 40, value: (e) => MIN(e.pic), totalKey: "pic" },
  { group: "FUNCTION TIME", sub: "Dual", width: 40, value: (e) => MIN(e.dual), totalKey: "dual" },
  { group: "FUNCTION TIME", sub: "Instr", width: 40, value: (e) => MIN(e.instructor), totalKey: "instructor" },
  { group: "REMARKS", sub: "& endorsements", width: 132, value: () => "" },
];

const LAUNCH_METHOD_SHORT: Record<string, string> = {
  WINCH: "Winch",
  AEROTOW: "Aerotow",
  SELF_LAUNCH: "Self",
  BUNGEE: "Bungee",
  CAR_TOW: "Car",
};

// Sailplanes record the launch method on every flight (FOCA 2.2.5), so it gets
// its own column in the table instead of being noted in the remarks.
const SAILPLANE_COLUMNS: LeafColumn[] = [
  { group: "DATE", sub: "dd/mm/yy", width: 58, value: (e) => dateCell(e) },
  { group: "DEPARTURE", sub: "Place", width: 44, value: (e) => e.departurePlace },
  { group: "DEPARTURE", sub: "Time", width: 38, value: (e) => DEP_TIME(e) },
  { group: "ARRIVAL", sub: "Place", width: 44, value: (e) => e.arrivalPlace },
  { group: "ARRIVAL", sub: "Time", width: 38, value: (e) => ARR_TIME(e) },
  { group: "AIRCRAFT", sub: "Type", width: 72, value: () => "" },
  { group: "AIRCRAFT", sub: "Reg", width: 56, value: () => "" },
  { group: "LAUNCH", sub: "method", width: 50, value: (e) => (e.launchMethod ? LAUNCH_METHOD_SHORT[e.launchMethod] ?? e.launchMethod : "") },
  { group: "SINGLE-PILOT", sub: "SE", width: 40, value: (e) => MIN(e.singleEngine), totalKey: "singleEngine" },
  { group: "SINGLE-PILOT", sub: "ME", width: 40, value: (e) => MIN(e.multiEngine), totalKey: "multiEngine" },
  { group: "MULTI-PILOT", sub: "time", width: 54, value: (e) => MIN(e.multiPilot), totalKey: "multiPilot" },
  { group: "TOTAL", sub: "time", width: 50, value: (e) => MIN(e.total), totalKey: "total" },
  { group: "NAME PIC", sub: "", width: 78, value: () => "" },
  { group: "LANDINGS", sub: "Day", width: 30, value: (e) => NUM(e.dayLandings), totalKey: "dayLandings" },
  { group: "LANDINGS", sub: "Ngt", width: 30, value: (e) => NUM(e.nightLandings), totalKey: "nightLandings" },
  { group: "COND. TIME", sub: "Day", width: 38, value: (e) => MIN(e.total - e.night), totalValue: (t) => MIN(t.total - t.night) },
  { group: "COND. TIME", sub: "Night", width: 38, value: (e) => MIN(e.night), totalKey: "night" },
  { group: "FUNCTION TIME", sub: "PIC", width: 40, value: (e) => MIN(e.pic), totalKey: "pic" },
  { group: "FUNCTION TIME", sub: "Co", width: 40, value: (e) => MIN(e.coPilot), totalKey: "coPilot" },
  { group: "FUNCTION TIME", sub: "Dual", width: 40, value: (e) => MIN(e.dual), totalKey: "dual" },
  { group: "FUNCTION TIME", sub: "Instr", width: 40, value: (e) => MIN(e.instructor), totalKey: "instructor" },
  { group: "REMARKS", sub: "& endorsements", width: 112, value: () => "" },
];

function columnsForCategory(label: string): LeafColumn[] {
  if (label === "Balloon") return BALLOON_COLUMNS;
  if (label === "Sailplane") return SAILPLANE_COLUMNS;
  return DEFAULT_COLUMNS;
}

/** Default array kept for code paths that don't yet know the category. */
const COLUMNS = DEFAULT_COLUMNS;

function fmtIsoDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${(y ?? "").slice(2)}`;
}

/** Remarks cell: free text plus a few entry-wide flags. Structured attributes
 * (HESLO, mountain landings, comments on checks, etc.) move to their own
 * appendix at the back; the row gets a click-through "attributes" tag drawn
 * separately by drawGrid. NVIS time stays in the remarks cell because pilots
 * are used to reading it there. */
export function remarksText(e: LogbookEntryForPdf): string {
  const parts: string[] = [];
  if (e.remarks) parts.push(e.remarks);
  if (e.departurePlaceName) parts.push(`(from: ${e.departurePlaceName})`);
  if (e.arrivalPlaceName) parts.push(`(to: ${e.arrivalPlaceName})`);
  if (e.operatingRole) parts.push(e.operatingRole === "PILOT_FLYING" ? "(PF)" : "(PM)");
  if (e.crewSize > 2) parts.push(`(augmented crew of ${e.crewSize})`);
  if (e.attributes.includes("yz_flight")) parts.push("(IFR/VFR changed in flight)");
  // A cruise-relief co-pilot logs co-pilot time; AMC1 FCL.050 is satisfied by
  // naming the function in the remarks (the time stays in the Co-pilot column).
  if (e.pilotFunction === "CRUISE_RELIEF") parts.push("(cruise-relief co-pilot)");
  if (e.balloonFlightType) parts.push(e.balloonFlightType === "TETHERED" ? "(tethered)" : "(free flight)");
  if (e.inflations) parts.push(`(${e.inflations} inflation${e.inflations === 1 ? "" : "s"})`);
  if (e.instructorPosition && e.instructorPosition !== "PILOT_SEAT") parts.push(`(${e.instructorPosition})`);
  if (e.attributes.includes("nvis") && e.attributeDetails?.nvisMinutes) {
    const m = e.attributeDetails.nvisMinutes;
    parts.push(`(NVIS ${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")})`);
  }
  return parts.join(" ");
}

/** True if the entry has any structured attribute that warrants an appendix block.
 * NVIS and the Y/Z (IFR/VFR changed in flight) flag stay inline in the remarks
 * cell - the IFR portion is already shown in the IFR column - so they do not on
 * their own pull an entry into the appendix. */
function hasAppendixAttributes(e: LogbookEntryForPdf): boolean {
  return e.attributes.some((a) => a !== "nvis" && a !== "yz_flight");
}

const MARGIN = 28;
const HEADER_H = 30; // two-row column header
const ROW_H = 18;
const TOTAL_ROW_H = 16;
const SIG_H = 70;
const GRID_W = COLUMNS.reduce((a, c) => a + c.width, 0);

/**
 * Standard paper sizes, in PDF points, given in portrait. The logbook grid is
 * drawn in landscape, so the dimensions are swapped for the grid pages and used
 * as-is for the portrait appendix pages.
 */
export type PaperSize = "A4" | "LETTER";
const PAGE_PORTRAIT: Record<PaperSize, { w: number; h: number }> = {
  A4: { w: 595.28, h: 841.89 },
  LETTER: { w: 612, h: 792 },
};
const landscape = (d: { w: number; h: number }) => ({ w: d.h, h: d.w });

/** Natural width of the whole grid block including its outer margins. */
const CONTENT_W = GRID_W + 2 * MARGIN;
/** Height of the title / identity / note strip above the grid. */
const HEADER_STRIP_H = 46;
/** Natural height of everything on a grid page apart from the entry rows. */
const PAGE_FIXED_H = HEADER_H + 3 * TOTAL_ROW_H + SIG_H + 3 * MARGIN + 24 + (HEADER_STRIP_H - 36);

/**
 * The grid is scaled to fit the chosen page width, which fixes the scale (and so
 * the text size) regardless of how many rows are on the page. We then choose how
 * many rows to lay out so that the scaled grid fills the page height rather than
 * floating in a sea of white. Every page uses the same count, so the scale is
 * identical from page to page.
 */
function rowsToFillPage(paper: PaperSize): number {
  const land = landscape(PAGE_PORTRAIT[paper]);
  const scale = land.w / CONTENT_W;
  const naturalH = land.h / scale;
  return Math.max(1, Math.floor((naturalH - PAGE_FIXED_H) / ROW_H));
}

const BLACK = rgb(0, 0, 0);
const EXTRACT_RED = rgb(0.75, 0.1, 0.1);
const GREY = rgb(0.45, 0.45, 0.45);
const SHADE = rgb(0.93, 0.93, 0.93);
// Amber palette for the "EDITED" marker. The chip background is a soft amber
// tint (Tailwind amber-100), the foreground is amber-800. The same colors are
// reused in the change-log appendix so an auditor can match each EDITED row
// in the grid with its detail block in the change log.
const EDIT_CHIP_BG = rgb(0.99, 0.91, 0.71);
const EDIT_CHIP_FG = rgb(0.57, 0.34, 0.04);
const EDIT_HILITE = rgb(1.00, 0.95, 0.78);

export interface LogbookEntryForPdf extends DerivedColumns {
  /** The entry's stable id, so a row can link to its block in the sign-offs appendix. */
  entryId?: string;
  aircraftType: string;
  aircraftReg: string;
  picName: string;
  remarks: string;
  /** Whether a valid sign-off exists on the current version. */
  signed?: boolean;
  /** True when the entry needs a signature (required, or invalidated by an edit) but has none. */
  signatureMissing?: boolean;
  /** True when the entry has at least one logged change after creation (post-48h amendment). */
  edited?: boolean;
  /** IANA timezone of the departure aerodrome, used to project stored UTC back to local wall-clock for the L suffix. */
  airportTz?: string;
  /** IANA timezone of the arrival aerodrome (the arrival time is shown in it). */
  arrivalTz?: string;
  /** Primary pilot function, carried so the remarks cell can name the ones that
   * are not a distinct logbook column (e.g. the cruise-relief co-pilot). */
  pilotFunction?: string;
}

export interface PdfOptions {
  pilotName: string;
  /** Printed as "not yet issued" when blank (AMC1 FCL.050 cover page; D17). */
  licenseNumber?: string;
  holderAddress?: string;
  dateOfBirth?: string;
  rowsPerPage?: number;
  /** Page size for the export. Defaults to A4. */
  paperSize?: PaperSize;
  /** What the export covers; anything other than COMPLETE is an EXTRACT. */
  scope?: ExportScope;
  /** Effective opening balances (latest version per category). */
  openingBalances?: OpeningBalance[];
  /** All versions of the opening balances, printed on the summary for traceability. */
  openingHistory?: OpeningBalance[];
  /** Per-category totals of the entries logged before a RANGE extract. */
  priorTotals?: Record<string, ColumnTotals>;
  /** Per-category number of entries before a RANGE extract. */
  priorCounts?: Record<string, number>;
  /** Complete-logbook accumulated totals per category (incl. opening), for a SELECTION extract. */
  completeTotals?: Record<string, ColumnTotals>;
}

/**
 * Scope of an export (review finding D11). FOCA 2.5.1 allows exporting "the
 * complete experience" or "periods relevant for revalidation"; a partial export
 * must never look like the complete logbook.
 *  - COMPLETE: every entry; brought forward = opening balance.
 *  - RANGE: a date period; brought forward = opening balance + every entry
 *    before the period, so TOTAL TIME is the true accumulated total.
 *  - SELECTION: an arbitrary filtered set of entries; totals cover the
 *    selected entries only and are labelled as such.
 * RANGE and SELECTION exports are stamped "EXTRACT" on every page.
 */
export interface ExportScope {
  kind: "COMPLETE" | "RANGE" | "SELECTION";
  /** Human description of the filter, printed on every page of an extract. */
  description?: string;
}

/** One opening-balance record (see src/domain/openingTotals.ts). */
export interface OpeningBalance {
  /** AEROPLANE / HELICOPTER / SAILPLANE / BALLOON / FSTD. */
  category: string;
  totals: Partial<ColumnTotals>;
  source: string;
  version: number;
  /** ISO timestamp the version was recorded. */
  recordedAt: string;
}

/** Appendix content for a FOCA-style export (sign-offs and the change log). */
export interface AppendixSignature {
  signerName: string;
  signerRole: string;
  signerLicense: string | null;
  signedPlace: string | null;
  signedAt: string;
  /** PNG data URL of the drawn signature, when present. */
  signatureImage: string | null;
  valid: boolean;
  /** How the signer was confirmed: account_mfa | email_link | in_person | email_otp (null = legacy). */
  verificationMethod?: string | null;
  /** The signer email belongs to an admin-verified signer for this capacity. */
  signerVerified?: boolean | null;
  /** Anomaly flag: signed from the holder's network, or with the holder's email/domain. */
  samePartySuspected?: boolean;
}

/** How a signature was confirmed, worded for the reader of a printed export. */
export function signatureMethodLabel(method: string | null | undefined): string {
  switch (method) {
    case "account_mfa":
      return "Signed with the signer's personal key (signer account + two-factor code)";
    case "email_link":
      return "Platform-attested signature, confirmed via a link sent to the signer's email";
    case "email_otp":
      return "Platform-attested signature, signed in person with a code sent to the signer's email";
    case "in_person":
      return "Platform-attested signature, drawn in person on the holder's device";
    default:
      return "Signature recorded before signing evidence was captured";
  }
}

export interface AppendixSignoff {
  entryId: string;
  /** Human reference shown in the heading, e.g. "2026-05-28 #4". */
  entryRef: string;
  signatures: AppendixSignature[];
}

/** One block of an entry's structured attributes, printed in its own appendix.
 * Each item is one row in the appendix table: the label is the attribute name
 * (e.g. "HESLO 1") and the detail is the count or comment ("4 cycles"). */
export interface AppendixAttributeItem {
  label: string;
  detail: string;
}
export interface AppendixAttributeBlock {
  entryId: string;
  entryRef: string;
  items: AppendixAttributeItem[];
}

/** One row in the change-log table at the back of the export. */
/** Single column's value, rendered in the change-log mini-table. */
export interface ChangeLogSnapshot {
  date: string;
  aircraft: string;
  from: string;
  to: string;
  off: string;
  on: string;
  total: string;
  pic: string;
  dayLandings: string;
  nightLandings: string;
  night: string;
  ifr: string;
  remarks: string;
}

export interface ChangeLogRow {
  entry: string;
  version?: string;
  at: string;
  by: string;
  reason?: string;
  hash?: string;
  /** True for any row that records an edit (post-CREATE, non-deletion). Drives the amber EDITED chip. */
  edited?: boolean;
  /** Full prior-version snapshot, when the row is an edit. */
  before?: ChangeLogSnapshot;
  /** Full new-version snapshot, when the row is an edit. */
  after?: ChangeLogSnapshot;
}

export interface AuditAppendix {
  signoffs: AppendixSignoff[];
  attributes?: AppendixAttributeBlock[];
  changeLog: ChangeLogRow[];
  /** Head of the audit ledger when the export was made (an anchor an inspector can check with the provider). */
  chainHead?: { seq: number; recordHash: string; recordedAt: string } | null;
}

/** Aircraft categories print on their own pages, since the columns differ. */
const CATEGORY_ORDER = ["AEROPLANE", "HELICOPTER", "SAILPLANE", "BALLOON"] as const;
const CATEGORY_LABEL: Record<string, string> = {
  AEROPLANE: "Aeroplane",
  HELICOPTER: "Helicopter",
  SAILPLANE: "Sailplane",
  BALLOON: "Balloon",
};

function groupByCategory(
  entries: readonly LogbookEntryForPdf[],
): Array<{ label: string; entries: LogbookEntryForPdf[] }> {
  const byCat = new Map<string, LogbookEntryForPdf[]>();
  for (const e of entries) {
    const cat = e.category && CATEGORY_LABEL[e.category] ? e.category : "AEROPLANE";
    const list = byCat.get(cat) ?? [];
    list.push(e);
    byCat.set(cat, list);
  }
  const groups: Array<{ label: string; entries: LogbookEntryForPdf[] }> = [];
  for (const cat of CATEGORY_ORDER) {
    if (byCat.has(cat)) groups.push({ label: CATEGORY_LABEL[cat]!, entries: byCat.get(cat)! });
  }
  for (const [cat, list] of byCat) {
    if (!CATEGORY_ORDER.includes(cat as (typeof CATEGORY_ORDER)[number])) groups.push({ label: cat, entries: list });
  }
  return groups;
}

/** Category key of a PDF row, matching groupByCategory and the opening balances. */
function categoryKeyOf(label: string): string {
  const hit = Object.entries(CATEGORY_LABEL).find(([, l]) => l === label);
  return hit ? hit[0] : label;
}

/** Per-category totals summary carried from the grids to the summary page. */
interface CategorySummary {
  key: string;
  label: string;
  /** Totals of the rows printed in this export. */
  printed: ColumnTotals;
  /** Brought forward onto the first page (opening + prior, per scope). */
  initial: ColumnTotals;
  /** Accumulated: initial + printed. */
  accumulated: ColumnTotals;
}

function isExtract(opts: PdfOptions): boolean {
  return Boolean(opts.scope && opts.scope.kind !== "COMPLETE");
}

/** Brought-forward totals for a category's first page, per the export scope. */
function initialFor(key: string, opts: PdfOptions): ColumnTotals {
  const t = zeroTotals();
  if (opts.scope?.kind === "SELECTION") return t; // selection: extract-only totals
  const opening = opts.openingBalances?.find((o) => o.category === key);
  if (opening) addInto(t, opening.totals);
  if (opts.scope?.kind === "RANGE") {
    const prior = opts.priorTotals?.[key];
    if (prior) addInto(t, prior);
  }
  return t;
}

/** One-line description of what was brought forward onto a category's first page. */
function broughtForwardNote(key: string, opts: PdfOptions): string {
  if (opts.scope?.kind === "SELECTION") {
    return "EXTRACT - totals below cover the selected entries only, not the complete logbook (see the summary page).";
  }
  const parts: string[] = [];
  const opening = opts.openingBalances?.find((o) => o.category === key);
  if (opening) {
    parts.push(`opening balance "${opening.source}" (v${opening.version}, recorded ${opening.recordedAt.slice(0, 10)})`);
  }
  if (opts.scope?.kind === "RANGE") {
    const n = opts.priorCounts?.[key] ?? 0;
    parts.push(`${n} entr${n === 1 ? "y" : "ies"} logged before this period`);
  }
  return parts.length > 0 ? `Brought forward on the first page: ${parts.join(" + ")}.` : "";
}

export async function generateLogbookPdf(
  entries: readonly LogbookEntryForPdf[],
  opts: PdfOptions,
  audit?: AuditAppendix,
): Promise<Uint8Array> {
  const paper = opts.paperSize ?? "A4";
  const rowsPerPage = opts.rowsPerPage ?? rowsToFillPage(paper);
  const resolved: PdfOptions = { ...opts, paperSize: paper, rowsPerPage };
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  // Rows print in the order the flights were flown (D15): by departure time,
  // not by the day the entry was created. Stable for equal instants.
  const ordered = entries
    .map((e, i) => ({ e, i }))
    .sort((a, b) => a.e.departureTime.getTime() - b.e.departureTime.getTime() || a.i - b.i)
    .map((x) => x.e);

  // Flights print in the category grids; synthetic training sessions are kept
  // out of those tables and listed separately afterwards.
  const flights = ordered.filter((e) => e.kind !== "FSTD");
  const fstdSessions = ordered.filter((e) => e.kind === "FSTD");

  // Each aircraft category prints as its own run of pages, with its own
  // page-by-page totals, since their columns and rules differ. Page numbers run
  // continuously through the whole document (D16) and are stamped at the end.
  // The link context collects per-row "signed" rects and per-entry appendix
  // targets, so we can wire one-click jumps from the row to the appendix.
  const linkCtx: SignedLinkContext = { rowRects: new Map(), appendixTargets: new Map(), attrRowRects: new Map(), attrTargets: new Map() };
  const groups = groupByCategory(flights);
  const summaries: CategorySummary[] = [];
  if (groups.length === 0 && fstdSessions.length === 0) {
    drawPage(doc, font, bold, emptyPage(), resolved, "", linkCtx, "");
  } else {
    for (const group of groups) {
      const key = categoryKeyOf(group.label);
      const initial = initialFor(key, resolved);
      const groupRemarksW = columnsForCategory(group.label).find((c) => c.group === "REMARKS")?.width ?? 150;
      const paginated = paginate(
        group.entries,
        rowsPerPage,
        (e) => entryUnits(remarkLines(e as LogbookEntryForPdf, groupRemarksW, font).length),
        initial,
      );
      const list = paginated.pages.length > 0 ? paginated.pages : [emptyPage()];
      const note = broughtForwardNote(key, resolved);
      list.forEach((page, idx) => {
        drawPage(doc, font, bold, page, resolved, group.label, linkCtx, idx === 0 ? note : "");
      });
      const printed = zeroTotals();
      addInto(printed, paginated.grandTotal);
      for (const f of Object.keys(initial) as Array<keyof ColumnTotals>) printed[f] -= initial[f];
      summaries.push({ key, label: group.label, printed, initial, accumulated: paginated.grandTotal });
    }
  }

  // A category with an opening balance but no entries in this export still
  // contributes to the accumulated totals (complete / period exports).
  for (const o of resolved.openingBalances ?? []) {
    if (o.category === "FSTD" || summaries.some((s) => s.key === o.category)) continue;
    if (resolved.scope?.kind === "SELECTION") continue;
    const initial = initialFor(o.category, resolved);
    summaries.push({ key: o.category, label: CATEGORY_LABEL[o.category] ?? o.category, printed: zeroTotals(), initial, accumulated: initial });
  }
  if (resolved.scope?.kind === "RANGE") {
    for (const [key, prior] of Object.entries(resolved.priorTotals ?? {})) {
      if (key === "FSTD" || summaries.some((s) => s.key === key)) continue;
      const initial = initialFor(key, resolved);
      summaries.push({ key, label: CATEGORY_LABEL[key] ?? key, printed: zeroTotals(), initial, accumulated: initial });
      void prior;
    }
  }

  const fstdInitial = initialFor("FSTD", resolved);
  const hasFstd = fstdSessions.length > 0 || fstdInitial.fstdTotal > 0;
  if (fstdSessions.length > 0) {
    const fstdPrinted = drawFstdSection(doc, font, bold, fstdSessions, resolved, PAGE_PORTRAIT[paper], fstdInitial);
    const acc = zeroTotals();
    addInto(acc, fstdInitial);
    addInto(acc, fstdPrinted);
    summaries.push({ key: "FSTD", label: "FSTD", printed: fstdPrinted, initial: fstdInitial, accumulated: acc });
  } else if (hasFstd) {
    summaries.push({ key: "FSTD", label: "FSTD", printed: zeroTotals(), initial: fstdInitial, accumulated: fstdInitial });
  }

  if (summaries.length > 0) {
    drawSummaryPage(doc, font, bold, summaries, resolved, PAGE_PORTRAIT[paper]);
  }

  if (audit) {
    const portrait = PAGE_PORTRAIT[paper];
    if (audit.signoffs.length > 0) {
      await drawSignoffsAppendix(doc, font, bold, audit.signoffs, opts.pilotName, portrait, linkCtx);
      // Now both ends of each "signed" hyperlink are placed; attach the
      // annotations so the row tag jumps to the appendix block.
      for (const [entryId, source] of linkCtx.rowRects) {
        const target = linkCtx.appendixTargets.get(entryId);
        if (target) addInternalLink(doc, source.page, source.rect, target.page, target.y);
      }
    }
    if (audit.attributes && audit.attributes.length > 0) {
      drawAttributesAppendix(doc, font, bold, audit.attributes, opts.pilotName, portrait, linkCtx);
      for (const [entryId, source] of linkCtx.attrRowRects) {
        const target = linkCtx.attrTargets.get(entryId);
        if (target) addInternalLink(doc, source.page, source.rect, target.page, target.y);
      }
    }
    // The change log is a mandatory part of the export (FOCA 2.3.7).
    drawChangeLogAppendix(doc, font, bold, audit.changeLog, opts.pilotName, portrait, audit.chainHead ?? null);
  }

  // Stamp, once the document is fully laid out, on every page: the generation
  // timestamp, a continuous "Page n of N" (D16), and for a partial export the
  // EXTRACT banner with the filter description (D11).
  const generatedLabel = `Generated ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC`;
  const pages = doc.getPages();
  const extractLabel = isExtract(resolved)
    ? winAnsi(`EXTRACT - not a complete logbook${resolved.scope?.description ? `. ${resolved.scope.description}` : ""}`)
    : "";
  pages.forEach((p, i) => {
    const { width, height } = p.getSize();
    const w = font.widthOfTextAtSize(generatedLabel, 7);
    p.drawText(generatedLabel, { x: (width - w) / 2, y: 12, size: 7, font, color: GREY });
    const pageLabel = `Page ${i + 1} of ${pages.length}`;
    p.drawText(pageLabel, { x: width - 20 - font.widthOfTextAtSize(pageLabel, 8), y: 12, size: 8, font, color: BLACK });
    if (extractLabel) {
      const clipped = clip(extractLabel, width - 40, 8, bold);
      p.drawText(clipped, { x: 20, y: height - 13, size: 8, font: bold, color: EXTRACT_RED });
    }
  });

  return doc.save();
}

/**
 * Summary of totals (D11): the accumulated total per category and the combined
 * flight time across all categories (FSTD time is shown separately - it is not
 * flight time). For an extract the totals of the printed entries are shown
 * next to the accumulated / complete-logbook totals, and every opening-balance
 * version is listed so a correction stays traceable.
 */
function drawSummaryPage(
  doc: PDFDocument,
  font: PDFFont,
  bold: PDFFont,
  summaries: readonly CategorySummary[],
  opts: PdfOptions,
  page: { w: number; h: number },
): void {
  const p = doc.addPage([page.w, page.h]);
  const top = page.h - MARGIN;
  p.drawText("SUMMARY OF TOTALS", { x: MARGIN, y: top - 12, size: 12, font: bold, color: BLACK });
  p.drawText(winAnsi(`Holder: ${opts.pilotName}    Licence: ${licenceText(opts)}    Times in hours:minutes`), {
    x: MARGIN, y: top - 26, size: 8, font, color: GREY,
  });

  type Col = { title: string; w: number; get: (t: ColumnTotals) => string };
  const cols: Col[] = [
    { title: "Total", w: 44, get: (t) => MIN(t.total) },
    { title: "SE", w: 38, get: (t) => MIN(t.singleEngine) },
    { title: "ME", w: 38, get: (t) => MIN(t.multiEngine) },
    { title: "MP", w: 38, get: (t) => MIN(t.multiPilot) },
    { title: "Night", w: 38, get: (t) => MIN(t.night) },
    { title: "IFR", w: 38, get: (t) => MIN(t.ifr) },
    { title: "PIC", w: 40, get: (t) => MIN(t.pic) },
    { title: "Co-pilot", w: 40, get: (t) => MIN(t.coPilot) },
    { title: "Dual", w: 38, get: (t) => MIN(t.dual) },
    { title: "Instr", w: 38, get: (t) => MIN(t.instructor) },
    { title: "Ldg D", w: 30, get: (t) => NUM(t.dayLandings) },
    { title: "Ldg N", w: 30, get: (t) => NUM(t.nightLandings) },
  ];
  const labelW = 78;
  let y = top - 50;

  const table = (title: string, list: readonly CategorySummary[], pick: (s: CategorySummary) => ColumnTotals) => {
    p.drawText(title, { x: MARGIN, y, size: 9, font: bold, color: BLACK });
    y -= 14;
    let x = MARGIN + labelW;
    p.drawRectangle({ x: MARGIN, y: y - 3, width: labelW + cols.reduce((a, c) => a + c.w, 0), height: 12, color: SHADE });
    for (const c of cols) {
      p.drawText(c.title, { x: x + 2, y, size: 7, font: bold, color: BLACK });
      x += c.w;
    }
    y -= 13;
    const flightRows = list.filter((s) => s.key !== "FSTD");
    const combined = zeroTotals();
    for (const s of flightRows) {
      addInto(combined, pick(s));
      drawRow(s.label, pick(s), false);
    }
    if (flightRows.length > 0) drawRow("All categories", combined, true);
    const fstd = list.find((s) => s.key === "FSTD");
    if (fstd) {
      const t = pick(fstd);
      p.drawText("FSTD sessions", { x: MARGIN + 2, y, size: 7.5, font, color: BLACK });
      p.drawText(MIN(t.fstdTotal) || "00:00", { x: MARGIN + labelW + 2, y, size: 7.5, font, color: BLACK });
      p.drawText("(synthetic training, not flight time)", { x: MARGIN + labelW + cols[0]!.w + 2, y, size: 7, font, color: GREY });
      y -= 12;
    }
    y -= 10;
  };
  const drawRow = (label: string, t: ColumnTotals, strong: boolean) => {
    const f = strong ? bold : font;
    p.drawText(label, { x: MARGIN + 2, y, size: 7.5, font: f, color: BLACK });
    let x = MARGIN + labelW;
    for (const c of cols) {
      p.drawText(c.get(t), { x: x + 2, y, size: 7.5, font: f, color: BLACK });
      x += c.w;
    }
    hline(p, MARGIN, MARGIN + labelW + cols.reduce((a, c) => a + c.w, 0), y - 3, GREY, 0.3);
    y -= 12;
  };

  const kind = opts.scope?.kind ?? "COMPLETE";
  if (kind === "COMPLETE") {
    table("Accumulated totals (including opening balances)", summaries, (s) => s.accumulated);
  } else if (kind === "RANGE") {
    table("Totals of the entries in this extract", summaries, (s) => s.printed);
    table("Accumulated totals at the end of the extract (opening balances + all earlier entries)", summaries, (s) => s.accumulated);
  } else {
    table("Totals of the selected entries in this extract", summaries, (s) => s.printed);
    const complete = opts.completeTotals ?? {};
    const order = [...CATEGORY_ORDER, "FSTD"] as string[];
    const keys = Object.keys(complete).sort((a, b) => order.indexOf(a) - order.indexOf(b));
    if (keys.length > 0) {
      const completeSummaries: CategorySummary[] = keys.map((k) => ({
        key: k, label: k === "FSTD" ? "FSTD" : CATEGORY_LABEL[k] ?? k, printed: complete[k]!, initial: zeroTotals(), accumulated: complete[k]!,
      }));
      table("Complete logbook totals (all entries, including opening balances) - for reference", completeSummaries, (s) => s.accumulated);
    }
  }

  const history = opts.openingHistory ?? opts.openingBalances ?? [];
  if (history.length > 0) {
    p.drawText("Opening balances brought forward from previous logbooks (all recorded versions)", { x: MARGIN, y, size: 9, font: bold, color: BLACK });
    y -= 13;
    const effective = new Set((opts.openingBalances ?? []).map((o) => `${o.category}:${o.version}`));
    for (const o of history) {
      if (y < MARGIN + 30) break;
      const status = effective.has(`${o.category}:${o.version}`) ? "in effect" : "superseded";
      const t = o.category === "FSTD" ? `FSTD ${MIN(o.totals.fstdTotal ?? 0) || "00:00"}` : `total ${MIN(o.totals.total ?? 0) || "00:00"}`;
      const line = `${CATEGORY_LABEL[o.category] ?? o.category} v${o.version} (${status}, recorded ${o.recordedAt.slice(0, 16).replace("T", " ")} UTC): ${t} - ${o.source}`;
      p.drawText(clip(winAnsi(line), page.w - 2 * MARGIN, 7.5, font), { x: MARGIN, y, size: 7.5, font, color: BLACK });
      y -= 11;
    }
  }
}

function licenceText(opts: PdfOptions): string {
  const l = (opts.licenseNumber ?? "").trim();
  return l ? l : "not yet issued";
}

/** A scaled-grid drawing context shares state for the row->appendix back-link.
 * Two independent maps so a row can jump to its sign-off block or its
 * structured-attributes block without one knowing about the other. */
interface SignedLinkContext {
  /** A row's "signed" cell, in the page's PDF coordinate space. */
  rowRects: Map<string, { page: PDFPage; rect: [number, number, number, number] }>;
  /** Where in the sign-offs appendix that entry's block starts. */
  appendixTargets: Map<string, { page: PDFPage; y: number }>;
  /** A row's "attributes" cell, in PDF coordinate space. */
  attrRowRects: Map<string, { page: PDFPage; rect: [number, number, number, number] }>;
  /** Where in the attributes appendix that entry's block starts. */
  attrTargets: Map<string, { page: PDFPage; y: number }>;
}

const SIGNOFF_ROLE_LABELS: Record<string, string> = {
  INSTRUCTOR: "Instructor",
  EXAMINER: "Examiner",
  SUPERVISING_PIC: "Supervising PIC",
  ATO: "ATO",
  DTO: "DTO",
  HOT: "Head of training",
  AIRPORT: "Airport",
  OTHER: "Other",
};

/** Sign-offs appendix: one block per entry showing signer, place, date and image. */
async function drawSignoffsAppendix(
  doc: PDFDocument,
  font: PDFFont,
  bold: PDFFont,
  signoffs: ReadonlyArray<AppendixSignoff>,
  pilotName: string,
  page: { w: number; h: number },
  ctx: SignedLinkContext,
): Promise<void> {
  const top = page.h - MARGIN;
  const bottom = MARGIN + 20;
  const drawHeader = (p: PDFPage) => {
    p.drawText("SIGN-OFFS", { x: MARGIN, y: top - 12, size: 12, font: bold, color: BLACK });
    p.drawText(`Holder: ${pilotName}    All times UTC`, { x: MARGIN, y: top - 26, size: 8, font, color: GREY });
  };

  let p = doc.addPage([page.w, page.h]);
  drawHeader(p);
  let y = top - 48;

  for (const so of signoffs) {
    // Block height: heading (16) + per-signature (40) + spacing.
    const blockH = 16 + so.signatures.length * 40 + 6;
    if (y - blockH < bottom) {
      p = doc.addPage([page.w, page.h]);
      drawHeader(p);
      y = top - 48;
    }
    // Record the back-link target before drawing this entry's heading.
    ctx.appendixTargets.set(so.entryId, { page: p, y: y + 14 });

    p.drawText(so.entryRef, { x: MARGIN, y, size: 10, font: bold, color: BLACK });
    hline(p, MARGIN, page.w - MARGIN, y - 3, GREY, 0.4);
    y -= 16;

    for (const s of so.signatures) {
      // Embed and draw the signature image on the right, if there is one.
      if (s.signatureImage && s.signatureImage.startsWith("data:image/")) {
        try {
          const b64 = s.signatureImage.split(",")[1] ?? "";
          const isPng = s.signatureImage.startsWith("data:image/png");
          const img = isPng ? await doc.embedPng(b64) : await doc.embedJpg(b64);
          const targetH = 30;
          const scale = targetH / img.height;
          const w = img.width * scale;
          p.drawImage(img, { x: page.w - MARGIN - w - 4, y: y - 28, width: w, height: targetH });
        } catch {
          // Bad/unsupported image data: skip silently rather than break the export.
        }
      }
      const role = SIGNOFF_ROLE_LABELS[s.signerRole] ?? s.signerRole;
      p.drawText(`${role}: ${s.signerName}`, { x: MARGIN + 8, y, size: 9, font: bold, color: BLACK });
      const meta: string[] = [];
      if (s.signerLicense) meta.push(`Licence ${s.signerLicense}`);
      if (s.signedPlace) meta.push(`at ${s.signedPlace}`);
      meta.push(`on ${s.signedAt.slice(0, 10)}`);
      if (!s.valid) meta.push("INVALID");
      if (s.signerVerified) meta.push("VERIFIED SIGNER");
      p.drawText(meta.join("  -  "), { x: MARGIN + 8, y: y - 12, size: 7.5, font, color: GREY });
      // FOCA 2.4.3/2.4.4: state plainly how the signature was confirmed, and flag anomalies.
      let how = signatureMethodLabel(s.verificationMethod);
      if (s.samePartySuspected) how += "  -  CHECK: signed from the holder's network or with the holder's email";
      p.drawText(how, { x: MARGIN + 8, y: y - 22, size: 6.5, font, color: s.samePartySuspected ? BLACK : GREY });
      y -= 40;
    }
    y -= 6;
  }
}

/** Attributes appendix: one block per entry listing every structured attribute
 * with its count, time, level or comment. Mirrors the sign-offs appendix layout
 * so the export reads consistently and the row->appendix back-link works the
 * same way. */
/** Generic table renderer used by both appendices. Walks the rows top-down,
 * draws zebra-striping behind alternating rows, a header strip, and a thin
 * vertical line between columns. Returns the page each row landed on so the
 * caller can wire row->row hyperlinks (used by the attributes appendix). */
interface TableColumn<T> {
  title: string;
  width: number;
  /** Pixel padding inside the cell. */
  pad?: number;
  bold?: boolean;
  /** Render value from row. */
  value: (row: T) => string;
}
function drawTable<T>(
  doc: PDFDocument,
  font: PDFFont,
  bold: PDFFont,
  title: string,
  cols: ReadonlyArray<TableColumn<T>>,
  rows: ReadonlyArray<T>,
  pilotName: string,
  page: { w: number; h: number },
  onRowDrawn?: (row: T, p: PDFPage, y: number) => void,
): void {
  const top = page.h - MARGIN;
  const bottom = MARGIN + 24;
  const lineH = 13;
  const headerY = 18;
  const tableLeft = MARGIN;
  const tableWidth = cols.reduce((a, c) => a + c.width, 0);
  const tableRight = tableLeft + tableWidth;

  const drawPageHeader = (p: PDFPage) => {
    p.drawText(title, { x: MARGIN, y: top - 12, size: 12, font: bold, color: BLACK });
    p.drawText(`Holder: ${pilotName}    All times UTC`, { x: MARGIN, y: top - 26, size: 8, font, color: GREY });
  };
  const drawTableHeader = (p: PDFPage, y: number) => {
    p.drawRectangle({ x: tableLeft, y: y - 4, width: tableWidth, height: headerY, color: SHADE });
    hline(p, tableLeft, tableRight, y + headerY - 4, GREY, 0.5);
    hline(p, tableLeft, tableRight, y - 4, GREY, 0.5);
    let x = tableLeft;
    cols.forEach((c) => {
      p.drawText(c.title, { x: x + (c.pad ?? 6), y: y + 4, size: 8, font: bold, color: BLACK });
      x += c.width;
    });
    // vertical column separators that span the header
    let vx = tableLeft;
    for (let i = 0; i <= cols.length; i++) {
      vline(p, vx, y - 4, y + headerY - 4, GREY, 0.4);
      vx += cols[i]?.width ?? 0;
    }
  };

  if (rows.length === 0) {
    const p = doc.addPage([page.w, page.h]);
    drawPageHeader(p);
    p.drawText("None recorded.", { x: MARGIN, y: top - 60, size: 9, font, color: GREY });
    return;
  }

  let p = doc.addPage([page.w, page.h]);
  drawPageHeader(p);
  let y = top - 48 - headerY;
  drawTableHeader(p, y);
  let zebra = false;
  for (const row of rows) {
    y -= lineH;
    if (y < bottom) {
      p = doc.addPage([page.w, page.h]);
      drawPageHeader(p);
      y = top - 48 - headerY;
      drawTableHeader(p, y);
      y -= lineH;
      zebra = false;
    }
    if (zebra) {
      p.drawRectangle({ x: tableLeft, y: y - 3, width: tableWidth, height: lineH, color: rgb(0.97, 0.97, 0.97) });
    }
    zebra = !zebra;
    let x = tableLeft;
    cols.forEach((c) => {
      const text = c.value(row);
      if (text) {
        const innerW = c.width - 2 * (c.pad ?? 6);
        p.drawText(clip(text, innerW, 8, c.bold ? bold : font), { x: x + (c.pad ?? 6), y: y + 1, size: 8, font: c.bold ? bold : font, color: BLACK });
      }
      x += c.width;
    });
    let vx = tableLeft;
    for (let i = 0; i <= cols.length; i++) {
      vline(p, vx, y - 3, y + lineH - 3, GREY, 0.4);
      vx += cols[i]?.width ?? 0;
    }
    hline(p, tableLeft, tableRight, y - 3, GREY, 0.3);
    if (onRowDrawn) onRowDrawn(row, p, y + lineH);
  }
}

/** Attributes appendix: table of Flight / Attribute / Detail rows. The Flight
 * cell is only drawn on the first row of each entry so the visual reads as
 * grouped per flight; every row of the same entry still anchors to the same
 * appendix Y, so the row->appendix hyperlink lands at the entry's first line. */
function drawAttributesAppendix(
  doc: PDFDocument,
  font: PDFFont,
  bold: PDFFont,
  blocks: ReadonlyArray<AppendixAttributeBlock>,
  pilotName: string,
  page: { w: number; h: number },
  ctx: SignedLinkContext,
): void {
  type Row = { entryId: string; firstOfBlock: boolean; flight: string; label: string; detail: string };
  const rows: Row[] = [];
  for (const b of blocks) {
    b.items.forEach((it, i) => {
      rows.push({
        entryId: b.entryId,
        firstOfBlock: i === 0,
        flight: b.entryRef,
        label: it.label,
        detail: it.detail,
      });
    });
  }
  const cols: TableColumn<Row>[] = [
    { title: "Flight", width: 110, bold: true, value: (r) => (r.firstOfBlock ? r.flight : "") },
    { title: "Attribute", width: 200, value: (r) => r.label },
    { title: "Detail", width: 200, value: (r) => r.detail },
  ];
  drawTable(doc, font, bold, "ATTRIBUTES & ENDORSEMENTS", cols, rows, pilotName, page, (row, p, y) => {
    if (row.firstOfBlock) ctx.attrTargets.set(row.entryId, { page: p, y });
  });
}

/** Change log appendix: a structured table the auditor can scan column by
 * column. Each amendment, sign-off or deletion is one row. */
function drawChangeLogAppendix(
  doc: PDFDocument,
  font: PDFFont,
  bold: PDFFont,
  rows: ReadonlyArray<ChangeLogRow>,
  pilotName: string,
  page: { w: number; h: number },
  chainHead: { seq: number; recordHash: string; recordedAt: string } | null = null,
): void {
  // Header strip ("Flight | Version | When | By | Reason | Hash") plus the
  // EDITED chip column for edit rows. The before/after mini-table is drawn
  // separately under each edit row.
  const cols: TableColumn<ChangeLogRow>[] = [
    { title: "Flight", width: 80, bold: true, value: (r) => r.entry },
    { title: "Version", width: 36, value: (r) => r.version ?? "" },
    { title: "Edit", width: 36, value: () => "" }, // EDITED chip slot
    { title: "When (UTC)", width: 100, value: (r) => r.at },
    { title: "By", width: 90, value: (r) => r.by },
    { title: "Reason", width: 110, value: (r) => r.reason ?? "" },
    { title: "Hash", width: 80, value: (r) => r.hash ?? "" },
  ];

  // Sub-table for the before/after snapshot, drawn under each edit row. Sized
  // to exactly match the main change-log table's tableWidth so the appendix
  // stays inside the page on portrait A4 / Letter.
  type SnapCol = { title: string; width: number; field: keyof ChangeLogSnapshot; align?: "center" };
  const snapCols: SnapCol[] = [
    { title: "Date",    width: 50, field: "date" },
    { title: "A/C",     width: 50, field: "aircraft" },
    { title: "From",    width: 34, field: "from", align: "center" },
    { title: "To",      width: 34, field: "to", align: "center" },
    { title: "Off",     width: 32, field: "off", align: "center" },
    { title: "On",      width: 32, field: "on", align: "center" },
    { title: "Total",   width: 32, field: "total", align: "center" },
    { title: "PIC",     width: 50, field: "pic" },
    { title: "D ldg",   width: 22, field: "dayLandings", align: "center" },
    { title: "N ldg",   width: 22, field: "nightLandings", align: "center" },
    { title: "Night",   width: 32, field: "night", align: "center" },
    { title: "IFR",     width: 32, field: "ifr", align: "center" },
    { title: "Remarks", width: 80, field: "remarks" },
  ];
  const SNAP_LABEL_W = 30;
  // 30 + 502 == 532, matches the main header strip below.
  const snapTableWidth = SNAP_LABEL_W + snapCols.reduce((a, c) => a + c.width, 0);

  const top = page.h - MARGIN;
  const bottom = MARGIN + 24;
  const lineH = 13;
  const snapHeaderH = 12;
  const snapRowH = 12;
  const headerY = 18;
  const tableLeft = MARGIN;
  const tableWidth = cols.reduce((a, c) => a + c.width, 0);
  const tableRight = tableLeft + tableWidth;

  const drawPageHeader = (p: PDFPage) => {
    p.drawText("CHANGE LOG", { x: MARGIN, y: top - 12, size: 12, font: bold, color: BLACK });
    const anchor = chainHead
      ? `    Audit chain head at export: #${chainHead.seq} ${chainHead.recordHash.slice(0, 16)} (${chainHead.recordedAt.slice(0, 16).replace("T", " ")}Z)`
      : "";
    p.drawText(`Holder: ${pilotName}    All times UTC${anchor}`, { x: MARGIN, y: top - 26, size: 8, font, color: GREY });
  };
  const drawTableHeader = (p: PDFPage, y: number) => {
    p.drawRectangle({ x: tableLeft, y: y - 4, width: tableWidth, height: headerY, color: SHADE });
    hline(p, tableLeft, tableRight, y + headerY - 4, GREY, 0.5);
    hline(p, tableLeft, tableRight, y - 4, GREY, 0.5);
    let x = tableLeft;
    cols.forEach((c) => {
      p.drawText(c.title, { x: x + (c.pad ?? 6), y: y + 4, size: 8, font: bold, color: BLACK });
      x += c.width;
    });
    let vx = tableLeft;
    for (let i = 0; i <= cols.length; i++) {
      vline(p, vx, y - 4, y + headerY - 4, GREY, 0.4);
      vx += cols[i]?.width ?? 0;
    }
  };

  if (rows.length === 0) {
    const p = doc.addPage([page.w, page.h]);
    drawPageHeader(p);
    p.drawText("None recorded.", { x: MARGIN, y: top - 60, size: 9, font, color: GREY });
    return;
  }

  const drawSnap = (
    p: PDFPage,
    yTop: number,
    before: ChangeLogSnapshot,
    after: ChangeLogSnapshot,
  ): number => {
    // Header row.
    p.drawRectangle({ x: tableLeft, y: yTop - snapHeaderH, width: snapTableWidth, height: snapHeaderH, color: SHADE });
    let sx = tableLeft + SNAP_LABEL_W;
    snapCols.forEach((c) => {
      const tw = bold.widthOfTextAtSize(c.title, 6.5);
      const innerX = c.align === "center" ? sx + (c.width - tw) / 2 : sx + 3;
      p.drawText(c.title, { x: innerX, y: yTop - snapHeaderH + 3, size: 6.5, font: bold, color: BLACK });
      sx += c.width;
    });

    // Before + After rows. yRowBottom is the y of the row's BOTTOM edge in
    // PDF coords (y increases upward); the text baseline sits 3pt above that.
    const drawDataRow = (yRowBottom: number, label: string, snap: ChangeLogSnapshot, isAfter: boolean) => {
      p.drawText(label, { x: tableLeft + 4, y: yRowBottom + 3, size: 7, font: bold, color: isAfter ? BLACK : GREY });
      let cx = tableLeft + SNAP_LABEL_W;
      snapCols.forEach((c) => {
        const text = winAnsi(String(snap[c.field] ?? ""));
        const innerW = c.width - 4;
        const changed = before[c.field] !== after[c.field];
        if (changed) {
          p.drawRectangle({ x: cx + 1, y: yRowBottom + 1, width: c.width - 2, height: snapRowH - 2, color: EDIT_HILITE });
        }
        const clipped = clip(text, innerW, 6.5, isAfter && changed ? bold : font);
        const tw = (isAfter && changed ? bold : font).widthOfTextAtSize(clipped, 6.5);
        const tx = c.align === "center" ? cx + (c.width - tw) / 2 : cx + 3;
        p.drawText(clipped, {
          x: tx, y: yRowBottom + 3, size: 6.5,
          font: isAfter && changed ? bold : font, color: BLACK,
        });
        cx += c.width;
      });
    };

    // Bottom edges of each row, descending from the top of the snap block.
    const beforeBottom = yTop - snapHeaderH - snapRowH;
    const afterBottom = beforeBottom - snapRowH;
    drawDataRow(beforeBottom, "Before", before, false);
    drawDataRow(afterBottom, "After", after, true);

    // Borders.
    hline(p, tableLeft, tableLeft + snapTableWidth, yTop, GREY, 0.4);
    hline(p, tableLeft, tableLeft + snapTableWidth, yTop - snapHeaderH, GREY, 0.4);
    hline(p, tableLeft, tableLeft + snapTableWidth, yTop - snapHeaderH - snapRowH, GREY, 0.3);
    hline(p, tableLeft, tableLeft + snapTableWidth, yTop - snapHeaderH - 2 * snapRowH, GREY, 0.4);
    let vx = tableLeft;
    vline(p, vx, yTop - snapHeaderH - 2 * snapRowH, yTop, GREY, 0.4); vx += SNAP_LABEL_W;
    vline(p, vx, yTop - snapHeaderH - 2 * snapRowH, yTop, GREY, 0.4);
    snapCols.forEach((c) => { vx += c.width; vline(p, vx, yTop - snapHeaderH - 2 * snapRowH, yTop, GREY, 0.4); });
    return yTop - snapHeaderH - 2 * snapRowH;
  };

  let p = doc.addPage([page.w, page.h]);
  drawPageHeader(p);
  let y = top - 48 - headerY;
  drawTableHeader(p, y);
  let zebra = false;
  for (const row of rows) {
    const hasSnap = row.before && row.after;
    const snapH = hasSnap ? snapHeaderH + 2 * snapRowH + 6 : 0;
    const blockH = lineH + snapH;
    if (y - blockH < bottom) {
      p = doc.addPage([page.w, page.h]);
      drawPageHeader(p);
      y = top - 48 - headerY;
      drawTableHeader(p, y);
      zebra = false;
    }
    y -= lineH;
    if (zebra) {
      p.drawRectangle({ x: tableLeft, y: y - 3, width: tableWidth, height: lineH, color: rgb(0.97, 0.97, 0.97) });
    }
    zebra = !zebra;

    // Row cells (with the dedicated chip slot)
    let x = tableLeft;
    cols.forEach((c) => {
      if (c.title === "Edit") {
        if (row.edited) {
          const label = "EDITED";
          const lw = bold.widthOfTextAtSize(label, 6);
          const chipW = lw + 6;
          const chipX = x + (c.width - chipW) / 2;
          p.drawRectangle({ x: chipX, y: y - 1, width: chipW, height: 10, color: EDIT_CHIP_BG });
          p.drawText(label, { x: chipX + 3, y: y + 1, size: 6, font: bold, color: EDIT_CHIP_FG });
        }
      } else {
        const text = winAnsi(c.value(row));
        if (text) {
          const innerW = c.width - 2 * (c.pad ?? 6);
          p.drawText(clip(text, innerW, 8, c.bold ? bold : font), { x: x + (c.pad ?? 6), y: y + 1, size: 8, font: c.bold ? bold : font, color: BLACK });
        }
      }
      x += c.width;
    });
    let vx = tableLeft;
    for (let i = 0; i <= cols.length; i++) {
      vline(p, vx, y - 3, y + lineH - 3, GREY, 0.4);
      vx += cols[i]?.width ?? 0;
    }
    hline(p, tableLeft, tableRight, y - 3, GREY, 0.3);

    // Mini before/after snapshot, indented under the row.
    if (hasSnap && row.before && row.after) {
      y -= 4;
      y = drawSnap(p, y, row.before, row.after);
      y -= 2;
    }
  }
}

/**
 * Synthetic training (FSTD) sessions, on their own portrait table, kept apart
 * from the flight grids. AMC1 FCL.050 (a)(3): type and qualification number of
 * the device, FSTD instruction, date, total time of session and accumulated
 * total time. Review finding D13: the section now carries the page-by-page
 * totals with carry-forward like the flight grids (starting from the FSTD
 * opening balance / earlier sessions), prints the "Instruction" field, wraps
 * the remarks instead of clipping them, and states the date basis correctly
 * (FSTD rows carry a date only; L marks a date entered in local time).
 * Returns the totals of the printed sessions.
 */
function drawFstdSection(
  doc: PDFDocument,
  font: PDFFont,
  bold: PDFFont,
  sessions: readonly LogbookEntryForPdf[],
  opts: PdfOptions,
  page: { w: number; h: number },
  initial: ColumnTotals,
): ColumnTotals {
  const lineH = 11;
  const rowPad = 5;
  const size = 7.5;
  const left = MARGIN;
  const right = page.w - MARGIN;
  const top = page.h - MARGIN;
  const bottom = MARGIN + 24;
  const selection = opts.scope?.kind === "SELECTION";
  const fnLabel = (v?: string) => (v === "SFI_SFE" ? "SFI/SFE" : v === "TRAINEE" ? "Trainee" : "");
  const fixed = [
    { title: "Date", w: 52, get: (e: LogbookEntryForPdf) => (e.fstd ? fmtIsoDate(e.fstd.date) + (e.enteredInLocalTime ? " L" : "") : "") },
    { title: "Model", w: 62, get: (e: LogbookEntryForPdf) => e.fstd?.deviceType ?? "" },
    { title: "EASA code", w: 70, get: (e: LogbookEntryForPdf) => e.fstd?.qualificationNumber ?? "" },
    { title: "Type", w: 52, get: (e: LogbookEntryForPdf) => e.fstd?.qualification ?? "" },
    { title: "Function", w: 40, get: (e: LogbookEntryForPdf) => fnLabel(e.fstd?.pilotFunction) },
    { title: "Instruction", w: 80, get: (e: LogbookEntryForPdf) => e.fstd?.instruction ?? "" },
    { title: "Total", w: 36, get: (e: LogbookEntryForPdf) => (e.fstd ? MIN(e.fstd.totalMinutes) : "") },
    {
      title: "Ldg",
      w: 28,
      get: (e: LogbookEntryForPdf) => (e.dayLandings + e.nightLandings > 0 ? `${e.dayLandings}/${e.nightLandings}` : ""),
    },
  ];
  const fixedW = fixed.reduce((a, c) => a + c.w, 0);
  const remarksX = left + fixedW;
  const remarksW = right - remarksX;
  const totalIdx = fixed.findIndex((c) => c.title === "Total");
  const totalX = left + fixed.slice(0, totalIdx).reduce((a, c) => a + c.w, 0);
  const instrIdx = fixed.findIndex((c) => c.title === "Instruction");
  const instrX = left + fixed.slice(0, instrIdx).reduce((a, c) => a + c.w, 0);

  // Lay out each session: the instruction and remarks wrap, never clip.
  const layout = sessions.map((e) => {
    const remarks = wrapRemark(remarksText(e), font, size, remarksW - 4);
    const instr = wrapRemark(e.fstd?.instruction ?? "", font, size, fixed[instrIdx]!.w - 4);
    const lines = Math.max(1, remarks.length, instr.length);
    return { e, remarks, instr, h: lines * lineH + rowPad };
  });

  const printed = zeroTotals();
  let broughtForward = initial.fstdTotal;
  const totalsBlockH = 3 * 13 + 8;
  let i = 0;
  const extract = isExtract(opts);
  do {
    const p = doc.addPage([page.w, page.h]);
    p.drawText(`SYNTHETIC TRAINING DEVICES (FSTD)${extract ? "  -  EXTRACT" : ""}`, { x: left, y: top - 12, size: 12, font: bold, color: extract ? EXTRACT_RED : BLACK });
    p.drawText(winAnsi(`Holder: ${opts.pilotName}    Licence: ${licenceText(opts)}    Dates in UTC unless marked L (entered in local time)`), {
      x: left, y: top - 26, size: 8, font, color: GREY,
    });

    let y = top - 46;
    let hx = left;
    for (const c of fixed) {
      p.drawText(c.title, { x: hx + 2, y, size: 7, font: bold, color: BLACK });
      hx += c.w;
    }
    p.drawText("Remarks & endorsements", { x: remarksX + 2, y, size: 7, font: bold, color: BLACK });
    y -= 4;
    hline(p, left, right, y);

    let pageTotal = 0;
    let pageRows = 0;
    while (i < layout.length) {
      const row = layout[i]!;
      // Always place at least one row per page, even a very tall one.
      if (pageRows > 0 && y - row.h < bottom + totalsBlockH) break;
      pageRows++;
      const baseY = y - lineH + 2;
      let x = left;
      fixed.forEach((c, ci) => {
        if (ci !== instrIdx) leftText(p, winAnsi(c.get(row.e)), x, c.w, baseY, size, font);
        x += c.w;
      });
      row.instr.forEach((ln, li) => p.drawText(ln, { x: instrX + 2, y: baseY - li * lineH, size, font, color: BLACK }));
      row.remarks.forEach((ln, li) => p.drawText(ln, { x: remarksX + 2, y: baseY - li * lineH, size, font, color: BLACK }));
      y -= row.h;
      hline(p, left, right, y + 1, GREY, 0.3);
      const minutes = row.e.fstd?.totalMinutes ?? 0;
      pageTotal += minutes;
      printed.fstdTotal += minutes;
      printed.dayLandings += row.e.dayLandings;
      printed.nightLandings += row.e.nightLandings;
      i++;
    }

    // Page totals with carry-forward (AMC1 FCL.050 (a)(3)(iv)-(v)).
    const rowsT: Array<[string, number]> = selection
      ? [["TOTAL THIS PAGE", pageTotal], ["EXTRACT: PREVIOUS PAGES", broughtForward], ["EXTRACT TOTAL (SELECTED ENTRIES ONLY)", broughtForward + pageTotal]]
      : [["TOTAL THIS PAGE", pageTotal], ["TOTAL FROM PREVIOUS PAGES", broughtForward], ["TOTAL FSTD TIME", broughtForward + pageTotal]];
    y -= 4;
    hline(p, left, right, y);
    for (const [label, v] of rowsT) {
      y -= 13;
      p.drawRectangle({ x: left, y: y - 3, width: right - left, height: 13, color: SHADE });
      p.drawText(label, { x: left + 2, y, size: 7.5, font: bold, color: BLACK });
      p.drawText(formatHHMM(v), { x: totalX + 2, y, size: 7.5, font: bold, color: BLACK });
    }
    broughtForward += pageTotal;
  } while (i < layout.length);
  return printed;
}

function emptyPage(): LogbookPage {
  const zero = Object.fromEntries(COLUMNS.filter((c) => c.totalKey).map((c) => [c.totalKey!, 0])) as ColumnTotals;
  return { pageNumber: 1, rows: [], thisPage: zero, broughtForward: zero, carriedForward: zero };
}

function drawPage(
  doc: PDFDocument,
  font: PDFFont,
  bold: PDFFont,
  page: LogbookPage,
  opts: PdfOptions,
  categoryLabel = "",
  linkCtx?: SignedLinkContext,
  note = "",
): void {
  const paper = opts.paperSize ?? "A4";
  const rowsPerPage = opts.rowsPerPage ?? rowsToFillPage(paper);
  const gridH = HEADER_H + rowsPerPage * ROW_H + 3 * TOTAL_ROW_H;
  // Balloon pages have a different column block, so the grid width differs.
  const cols = columnsForCategory(categoryLabel);
  const gridW = cols.reduce((a, c) => a + c.width, 0);
  const contentW = gridW + 2 * MARGIN;
  const contentH = gridH + SIG_H + 3 * MARGIN + 24 + (HEADER_STRIP_H - 36);

  // The grid is drawn at its natural size, then scaled to fit a standard
  // landscape page (A4 or US Letter) and centred. Drawing everything inside one
  // graphics-state transform keeps every page at the same scale.
  const land = landscape(PAGE_PORTRAIT[paper]);
  const p = doc.addPage([land.w, land.h]);
  const scale = Math.min(land.w / contentW, land.h / contentH);
  const tx = (land.w - contentW * scale) / 2;
  const ty = (land.h - contentH * scale) / 2;
  p.pushOperators(pushGraphicsState(), concatTransformationMatrix(scale, 0, 0, scale, tx, ty));

  // Title / identity strip, in natural (pre-scale) coordinates. The licence
  // number is always printed ("not yet issued" for a student - D17). Page
  // numbers run continuously across the document and are stamped at the end.
  const top = contentH - MARGIN;
  const extract = isExtract(opts);
  p.drawText(
    `EASA FLIGHT CREW LOGBOOK  -  AMC1 FCL.050${categoryLabel ? `  -  ${categoryLabel}` : ""}${extract ? "  -  EXTRACT" : ""}`,
    { x: MARGIN, y: top - 10, size: 11, font: bold, color: extract ? EXTRACT_RED : BLACK },
  );
  p.drawText(
    clip(
      winAnsi(
        `Holder: ${opts.pilotName}${opts.dateOfBirth ? `    DOB: ${opts.dateOfBirth}` : ""}` +
          `    Licence: ${licenceText(opts)}` +
          `${opts.holderAddress ? `    Address: ${opts.holderAddress}` : ""}    Times: Z = UTC, L = local time at the aerodrome`,
      ),
      contentW - 2 * MARGIN,
      8,
      font,
    ),
    { x: MARGIN, y: top - 24, size: 8, font, color: GREY },
  );
  if (note) {
    p.drawText(clip(winAnsi(note), contentW - 2 * MARGIN, 7, bold), { x: MARGIN, y: top - 36, size: 7, font: bold, color: extract ? EXTRACT_RED : BLACK });
  }

  const gridTop = top - HEADER_STRIP_H;
  // Mapper from natural (pre-scale) coords to PDF page coords, for the link
  // annotations that wire a row's "signed" cell back to the appendix.
  const toPdfRect = (x: number, y: number, w: number, h: number): [number, number, number, number] => [
    x * scale + tx,
    y * scale + ty,
    (x + w) * scale + tx,
    (y + h) * scale + ty,
  ];
  drawGrid(p, font, bold, gridTop, page, rowsPerPage, cols, gridW, linkCtx, toPdfRect, opts.scope?.kind === "SELECTION");
  drawSignatureBlock(p, font, bold, gridTop - gridH - 14, contentW, opts.pilotName);

  p.pushOperators(popGraphicsState());
}

function colX(cols: LeafColumn[], index: number): number {
  let x = MARGIN;
  for (let i = 0; i < index; i++) x += cols[i]!.width;
  return x;
}

function centeredText(p: PDFPage, text: string, x: number, w: number, y: number, size: number, font: PDFFont, color = BLACK): void {
  if (!text) return;
  const clipped = clip(text, w - 4, size, font);
  const tw = font.widthOfTextAtSize(clipped, size);
  p.drawText(clipped, { x: x + (w - tw) / 2, y, size, font, color });
}

function leftText(p: PDFPage, text: string, x: number, w: number, y: number, size: number, font: PDFFont, color = BLACK): void {
  if (!text) return;
  p.drawText(clip(text, w - 4, size, font), { x: x + 2, y, size, font, color });
}

/**
 * Drop any character pdf-lib's standard WinAnsi font cannot render. Standard
 * pdf-lib fonts throw on the first non-WinAnsi codepoint; on the change-log
 * appendix we want a clean export over a perfect glyph, since the values come
 * from arbitrary user-typed content (Remarks, etc.).
 */
function winAnsi(s: string): string {
  let out = "";
  for (const c of s) {
    const code = c.charCodeAt(0);
    // WinAnsi has gaps at 0x81, 0x8D, 0x8F, 0x90, 0x9D; everything else in
    // 0x20..0xFF (printable Latin-1 + the Windows-1252 add-ons at 0x80..0x9F)
    // is encodable. Outside that range we use "?" so the layout stays aligned.
    if (code === 0x09 || code === 0x0A || code === 0x0D) out += " ";
    else if (code < 0x20) continue;
    else if (code <= 0xFF && code !== 0x81 && code !== 0x8D && code !== 0x8F && code !== 0x90 && code !== 0x9D) out += c;
    else if (c === "→") out += "->";
    else if (c === "•") out += "•"; // bullet IS in WinAnsi (0x95)
    else out += "?";
  }
  return out;
}

function clip(text: string, maxW: number, size: number, font: PDFFont): string {
  if (font.widthOfTextAtSize(text, size) <= maxW) return text;
  let s = text;
  while (s.length > 1 && font.widthOfTextAtSize(s + "...", size) > maxW) s = s.slice(0, -1);
  return s + "...";
}

// Remarks wrapping. The remarks cell is the one free-text column that can
// overflow, so it wraps onto as many lines as it needs rather than clipping -
// a logbook must never drop information. Two wrapped lines fit in one ROW_H
// unit; an entry that needs more lines grows in whole units (see paginate).
const REMARK_SIZE = 6.5;
const REMARK_LINE_H = 8;
const REMARK_LINES_PER_UNIT = 2;

/** Width reserved at the right of the remarks cell for the signed / attributes
 * / EDITED tags, so wrapped text never runs under them. */
function remarksTagWidth(e: LogbookEntryForPdf): number {
  const signTagW = e.signed ? 36 : e.signatureMissing ? 56 : 0;
  const attrTagW = hasAppendixAttributes(e) ? 38 : 0;
  const editTagW = e.edited ? 36 : 0;
  return signTagW + attrTagW + editTagW;
}

/** Word-wrap a remarks string to `maxW`. An over-long single word (rare in
 * remarks, e.g. a URL) is hard-broken so nothing is ever clipped. */
export function wrapRemark(text: string, font: PDFFont, size: number, maxW: number): string[] {
  const clean = winAnsi(text).trim();
  if (!clean) return [];
  const w = Math.max(8, maxW);
  const fits = (s: string) => font.widthOfTextAtSize(s, size) <= w;
  const breakLong = (word: string, lines: string[]): string => {
    let rest = word;
    while (!fits(rest) && rest.length > 1) {
      let n = rest.length;
      while (n > 1 && !fits(rest.slice(0, n))) n--;
      lines.push(rest.slice(0, n));
      rest = rest.slice(n);
    }
    return rest;
  };
  const lines: string[] = [];
  let cur = "";
  for (const word of clean.split(/\s+/)) {
    const candidate = cur ? `${cur} ${word}` : word;
    if (!cur) {
      cur = breakLong(word, lines);
    } else if (fits(candidate)) {
      cur = candidate;
    } else {
      lines.push(cur);
      cur = breakLong(word, lines);
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

/** The wrapped remark lines for an entry, given the remarks column width. */
function remarkLines(e: LogbookEntryForPdf, remarksWidth: number, font: PDFFont): string[] {
  return wrapRemark(remarksText(e), font, REMARK_SIZE, remarksWidth - remarksTagWidth(e) - 4);
}

/** How many ROW_H units an entry occupies, from its wrapped remark line count. */
function entryUnits(lineCount: number): number {
  return Math.max(1, Math.ceil(lineCount / REMARK_LINES_PER_UNIT));
}

/** Draw the remarks cell: the wrapped free text on the left and the signed /
 * sign-off-req. / attributes / EDITED tags on the right of the first line. */
function drawRemarksCell(
  p: PDFPage,
  font: PDFFont,
  bold: PDFFont,
  e: LogbookEntryForPdf,
  x: number,
  width: number,
  entryTop: number,
  stdY: number,
  lines: string[],
  linkCtx?: SignedLinkContext,
  toPdfRect?: (x: number, y: number, w: number, h: number) => [number, number, number, number],
): void {
  const LINK = rgb(0.13, 0.32, 0.78);
  const MISSING = rgb(0.70, 0.12, 0.12);

  // One line sits on the standard baseline (aligned with the other cells);
  // several lines stack downward from the top of the (taller) entry.
  if (lines.length <= 1) {
    if (lines[0]) p.drawText(lines[0], { x: x + 2, y: stdY, size: REMARK_SIZE, font, color: BLACK });
  } else {
    lines.forEach((ln, i) => {
      p.drawText(ln, { x: x + 2, y: entryTop - REMARK_LINE_H * (i + 1) + 1, size: REMARK_SIZE, font, color: BLACK });
    });
  }

  const hasAttrs = hasAppendixAttributes(e);
  const signTagW = e.signed ? 36 : e.signatureMissing ? 56 : 0;
  const attrTagW = hasAttrs ? 38 : 0;
  const editTagW = e.edited ? 36 : 0;
  const y = stdY;
  let rightCursor = x + width;
  if (e.edited) {
    const label = "EDITED";
    const lw = bold.widthOfTextAtSize(label, 6);
    const chipW = lw + 6;
    const chipX = rightCursor - editTagW + (editTagW - chipW) / 2;
    p.drawRectangle({ x: chipX, y: y - 1, width: chipW, height: 10, color: EDIT_CHIP_BG });
    p.drawText(label, { x: chipX + 3, y: y + 1, size: 6, font: bold, color: EDIT_CHIP_FG });
    rightCursor -= editTagW;
  }
  if (e.signed) {
    const label = "signed";
    const lw = bold.widthOfTextAtSize(label, 6.5);
    const lx = rightCursor - signTagW + 2;
    p.drawText(label, { x: lx, y, size: 6.5, font: bold, color: LINK });
    p.drawLine({ start: { x: lx, y: y - 1 }, end: { x: lx + lw, y: y - 1 }, color: LINK, thickness: 0.4 });
    if (linkCtx && toPdfRect && e.entryId) {
      linkCtx.rowRects.set(e.entryId, { page: p, rect: toPdfRect(lx - 1, y - 2, lw + 2, 9) });
    }
    rightCursor -= signTagW;
  } else if (e.signatureMissing) {
    const label = "sign-off req.";
    const lx = rightCursor - signTagW + 2;
    p.drawText(label, { x: lx, y, size: 6.5, font: bold, color: MISSING });
    rightCursor -= signTagW;
  }
  if (hasAttrs) {
    const label = "attributes";
    const lw = bold.widthOfTextAtSize(label, 6.5);
    const lx = rightCursor - attrTagW + 2;
    p.drawText(label, { x: lx, y, size: 6.5, font: bold, color: LINK });
    p.drawLine({ start: { x: lx, y: y - 1 }, end: { x: lx + lw, y: y - 1 }, color: LINK, thickness: 0.4 });
    if (linkCtx && toPdfRect && e.entryId) {
      linkCtx.attrRowRects.set(e.entryId, { page: p, rect: toPdfRect(lx - 1, y - 2, lw + 2, 9) });
    }
  }
}

function hline(p: PDFPage, x1: number, x2: number, y: number, color = BLACK, thickness = 0.5): void {
  p.drawLine({ start: { x: x1, y }, end: { x: x2, y }, color, thickness });
}
function vline(p: PDFPage, x: number, y1: number, y2: number, color = BLACK, thickness = 0.5): void {
  p.drawLine({ start: { x, y: y1 }, end: { x, y: y2 }, color, thickness });
}

function drawGrid(
  p: PDFPage,
  font: PDFFont,
  bold: PDFFont,
  gridTop: number,
  page: LogbookPage,
  rowsPerPage: number,
  cols: LeafColumn[],
  gridW: number,
  linkCtx?: SignedLinkContext,
  toPdfRect?: (x: number, y: number, w: number, h: number) => [number, number, number, number],
  selectionExtract = false,
): void {
  const bodyTop = gridTop - HEADER_H;
  const bodyBottom = bodyTop - rowsPerPage * ROW_H;
  const totalsBottom = bodyBottom - 3 * TOTAL_ROW_H;

  // Header shading.
  p.drawRectangle({ x: MARGIN, y: bodyTop, width: gridW, height: HEADER_H, color: SHADE });

  // Group header row (merge adjacent leaves sharing a group label).
  let i = 0;
  while (i < cols.length) {
    const group = cols[i]!.group;
    let span = 1;
    while (i + span < cols.length && cols[i + span]!.group === group) span++;
    const x = colX(cols, i);
    const w = cols.slice(i, i + span).reduce((a, c) => a + c.width, 0);
    centeredText(p, group, x, w, bodyTop + HEADER_H - 11, 6.5, bold);
    i += span;
  }
  // Sub-header row.
  cols.forEach((c, idx) => {
    if (c.sub) centeredText(p, c.sub, colX(cols, idx), c.width, bodyTop + 4, 6, font, GREY);
  });

  // Vertical lines. Group boundaries (and outer edges) run the full height;
  // internal sub-column boundaries start below the group-header band so they do
  // not slice through the merged group labels.
  const midDivider = bodyTop + 13;
  for (let k = 0; k <= cols.length; k++) {
    const isGroupBoundary =
      k === 0 || k === cols.length || cols[k - 1]!.group !== cols[k]!.group;
    vline(p, colX(cols, k), isGroupBoundary ? gridTop : midDivider, totalsBottom);
  }
  // Mid-header divider (between group row and sub-header row).
  hline(p, MARGIN, MARGIN + gridW, midDivider);

  // Lay each entry out first: wrap its remarks and size it in whole ROW_H units,
  // so the horizontal rules fall on entry boundaries and never cut through a
  // wrapped remark.
  const remarksW = cols.find((c) => c.group === "REMARKS")?.width ?? 150;
  const layout = page.rows.map((row) => {
    const e = row as LogbookEntryForPdf;
    const lines = remarkLines(e, remarksW, font);
    return { e, lines, units: entryUnits(lines.length) };
  });

  // Horizontal lines: top, header bottom, a rule after each entry, then a rule
  // after each empty padding row down to the body bottom.
  hline(p, MARGIN, MARGIN + gridW, gridTop);
  hline(p, MARGIN, MARGIN + gridW, bodyTop);
  const ruleUnits = new Set<number>();
  let usedUnits = 0;
  for (const { units } of layout) {
    usedUnits = Math.min(usedUnits + units, rowsPerPage);
    ruleUnits.add(usedUnits);
  }
  for (let u = usedUnits; u <= rowsPerPage; u++) ruleUnits.add(u);
  for (const u of ruleUnits) hline(p, MARGIN, MARGIN + gridW, bodyTop - u * ROW_H);

  // Entry rows. Flight rows only; FSTD sessions are listed in their own table.
  // Each entry is drawn at its (possibly multi-unit) height; the remarks cell
  // wraps its free text rather than clipping it (drawRemarksCell).
  let cursorUnits = 0;
  layout.forEach(({ e, lines, units }) => {
    const entryTop = bodyTop - cursorUnits * ROW_H;
    const stdY = entryTop - ROW_H + 5; // baseline of the single-line cells (top unit)
    cols.forEach((c, idx) => {
      const x = colX(cols, idx);
      if (c.group === "REMARKS") {
        drawRemarksCell(p, font, bold, e, x, c.width, entryTop, stdY, lines, linkCtx, toPdfRect);
        return;
      }
      let text = "";
      if (c.group === "DATE") {
        text = dateCell(e);
      } else if (c.group === "AIRCRAFT" && c.sub === "Type") {
        text = e.aircraftType ?? "";
      } else if (c.group === "AIRCRAFT" && c.sub === "Reg") {
        text = e.aircraftReg ?? "";
      } else if (c.group === "BALLOON" && c.sub === "Reg") {
        // Balloons drop the model entirely - only the registration appears in
        // the Reg cell; the model lives in the appendix if anywhere.
        text = e.aircraftReg ?? "";
      } else if (c.group === "NAME PIC") {
        text = e.picName ?? "";
      } else {
        text = c.value(e);
      }
      const leftAligned =
        c.group === "NAME PIC" || c.group === "AIRCRAFT" || c.group === "BALLOON" || c.group === "DATE";
      if (leftAligned) leftText(p, text, x, c.width, stdY, 6.5, font);
      else centeredText(p, text, x, c.width, stdY, 6.5, font);
    });
    cursorUnits += units;
  });

  // Totals block.
  // A selection extract carries only the selected rows, so its running totals
  // are labelled as extract totals, never as the logbook's TOTAL TIME (D11).
  const totalRows: Array<{ label: string; totals: ColumnTotals }> = selectionExtract
    ? [
        { label: "TOTAL THIS PAGE", totals: page.thisPage },
        { label: "EXTRACT: PREVIOUS PAGES", totals: page.broughtForward },
        { label: "EXTRACT TOTAL (SELECTED ENTRIES ONLY)", totals: page.carriedForward },
      ]
    : [
        { label: "TOTAL THIS PAGE", totals: page.thisPage },
        { label: "TOTAL FROM PREVIOUS PAGES", totals: page.broughtForward },
        { label: "TOTAL TIME", totals: page.carriedForward },
      ];
  totalRows.forEach((tr, idx) => {
    const rowTop = bodyBottom - idx * TOTAL_ROW_H;
    const y = rowTop - TOTAL_ROW_H + 5;
    p.drawRectangle({ x: MARGIN, y: rowTop - TOTAL_ROW_H, width: gridW, height: TOTAL_ROW_H, color: SHADE });
    hline(p, MARGIN, MARGIN + gridW, rowTop);
    p.drawText(tr.label, { x: MARGIN + 4, y, size: 7, font: bold, color: BLACK });
    cols.forEach((c, ci) => {
      if (c.totalKey) centeredText(p, MIN_OR_NUM(c.totalKey, tr.totals[c.totalKey]), colX(cols, ci), c.width, y, 6.5, bold);
      else if (c.totalValue) centeredText(p, c.totalValue(tr.totals), colX(cols, ci), c.width, y, 6.5, bold);
    });
  });
  hline(p, MARGIN, MARGIN + gridW, totalsBottom);
}

// Landings are counts; everything else summable is minutes.
function MIN_OR_NUM(key: SummableField, v: number): string {
  return key === "dayLandings" || key === "nightLandings" ? NUM(v) : MIN(v);
}

function drawSignatureBlock(
  p: PDFPage,
  font: PDFFont,
  bold: PDFFont,
  topY: number,
  pageW: number,
  pilotName: string,
): void {
  const x = MARGIN;
  const w = pageW - 2 * MARGIN;
  p.drawRectangle({ x, y: topY - SIG_H, width: w, height: SIG_H, borderColor: BLACK, borderWidth: 0.5 });
  p.drawText("I certify that the entries in this log are a true record of the flights shown on this page.", {
    x: x + 8,
    y: topY - 16,
    size: 8,
    font,
    color: BLACK,
  });

  const lineY = topY - 48;
  // Pilot signature line.
  hline(p, x + 8, x + 220, lineY);
  p.drawText("Pilot signature", { x: x + 8, y: lineY - 11, size: 7, font, color: GREY });
  p.drawText(pilotName, { x: x + 12, y: lineY + 4, size: 8, font, color: BLACK });
  // Date line.
  hline(p, x + 250, x + 360, lineY);
  p.drawText("Date (UTC)", { x: x + 250, y: lineY - 11, size: 7, font, color: GREY });
  // Certifying/examiner line (for signed-off training pages).
  hline(p, x + 400, x + w - 8, lineY);
  p.drawText("Instructor / Examiner signature & licence no. (if applicable)", {
    x: x + 400,
    y: lineY - 11,
    size: 7,
    font,
    color: GREY,
  });
  void bold;
}

/**
 * Attach a PDF Link annotation pointing from a rect on the source page to a
 * specific y on the target page. Used to jump from a row's "signed" tag in the
 * remarks column to that entry's block in the sign-offs appendix.
 */
function addInternalLink(
  doc: PDFDocument,
  sourcePage: PDFPage,
  rect: [number, number, number, number],
  targetPage: PDFPage,
  targetY: number,
): void {
  const linkDict = doc.context.obj({
    Type: "Annot",
    Subtype: "Link",
    Rect: rect,
    Border: [0, 0, 0],
    Dest: [targetPage.ref, "XYZ", null, targetY, null],
  });
  const linkRef = doc.context.register(linkDict);
  const existing = sourcePage.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
  if (existing) {
    existing.push(linkRef);
  } else {
    sourcePage.node.set(PDFName.of("Annots"), doc.context.obj([linkRef]));
  }
}
