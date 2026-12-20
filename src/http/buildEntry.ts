/**
 * Shared preparation for a flight entry, used by both create (POST) and amend
 * (PATCH) so an edited entry goes through exactly the same rules as a new one:
 * local-time conversion against the aerodrome timezone, the aircraft reference
 * (which is authoritative for engine class / pilot mode), automatic night time
 * and day/night landing classification, the no-future-date guard, reference
 * checks, the overlap guard, and the cross-column validation.
 */

import { parseEntryRequest, RequestError } from "./parseEntry.js";
import { validateEntry } from "../domain/validation.js";
import { resolveAircraftReference, validatePlaceReferences } from "./validateReferences.js";
import { getAirportCoords } from "../db/referenceRepository.js";
import { findOverlappingFlight } from "../db/repository.js";
import { computeLegsNight, isNightAt, type LatLon, type LegsNight } from "../domain/night.js";
import { zonedWallClockToUtc, LocalTimeError } from "../domain/localTime.js";
import { toUtcIso } from "../domain/time.js";
import { timezoneAt } from "./timezone.js";
import type { DerivedColumns, FlightEntryInput } from "../domain/types.js";

/**
 * Per-token preferences carried in from the Import API. The same prepare
 * function services both the SPA (no token, all defaults) and the import path
 * (token-bound defaults that the body can override case-by-case).
 */
export interface ImportPrefs {
  /** What time zone the importer's leg times are expressed in. */
  sourceTimeZone: "UTC" | "LOCAL";
  /** Whether we display/export in UTC or in local wall-clock. */
  storeTimeZone: "UTC" | "LOCAL";
  /** When the importer marks an aircraft as TMG, which column the hours land in. */
  tmgCategory: "AEROPLANE" | "SAILPLANE";
}

export type PreparedEntry =
  | { ok: true; input: FlightEntryInput; derived: DerivedColumns }
  | { ok: false; status: number; body: unknown };

interface RawLeg {
  departurePlace: string;
  arrivalPlace: string;
  departureTime: string;
  arrivalTime: string;
  [k: string]: unknown;
}

async function timezoneForPlace(icao: string): Promise<string | null> {
  const coords = await getAirportCoords(icao);
  return coords ? timezoneAt(coords.latitude, coords.longitude) : null;
}

/**
 * A wall-clock value for zonedWallClockToUtc, which requires a bare
 * "YYYY-MM-DDTHH:MM(:SS)" with no zone marker. A LOCAL-source time is civil time
 * at the aerodrome, so any trailing Z or numeric offset the caller attached is
 * not a real UTC marker (the SPA sends bare wall-clock; the import paths often
 * append Z) and is dropped before conversion.
 */
function toWallClock(v: unknown): string {
  return String(v).replace(/(Z|[+-]\d{2}:?\d{2})$/, "");
}

async function tzCacheFor(legs: RawLeg[]): Promise<Map<string, string | null>> {
  const cache = new Map<string, string | null>();
  for (const leg of legs) {
    for (const place of [leg.departurePlace, leg.arrivalPlace]) {
      const key = String(place).toUpperCase();
      if (!cache.has(key)) cache.set(key, await timezoneForPlace(key));
    }
  }
  return cache;
}

class UnconvertibleLocalTime extends Error {}

/**
 * Convert a local-time request to true UTC against each aerodrome's timezone
 * (FOCA "Accepted Logbook Formats" 2.2.7: local-time entry must be possible).
 *
 * Review finding D3: when an aerodrome has no time zone on file (no
 * coordinates, ZZZZ, a balloon's free-text field) the old code kept the wall
 * clock and stored it as if it were UTC, so night time, landing classification
 * and the overlap guard all ran on times that were off by the UTC offset. A
 * local time that cannot be converted is now refused; the pilot must enter UTC.
 */
async function resolveLocalLegs(raw: unknown): Promise<RawLeg[]> {
  const legs = Array.isArray((raw as { legs?: unknown })?.legs) ? (raw as { legs: RawLeg[] }).legs : [];
  const tzCache = await tzCacheFor(legs);
  const missing = new Set<string>();
  for (const l of legs) {
    for (const p of [l.departurePlace, l.arrivalPlace]) {
      if (!tzCache.get(String(p).toUpperCase())) missing.add(String(p));
    }
  }
  if (missing.size > 0) {
    throw new UnconvertibleLocalTime(
      `Local time cannot be converted to UTC at ${[...missing].join(", ")}: no time zone is known for that place. ` +
        `Enter the block times in UTC instead.`,
    );
  }
  return legs.map((leg) => {
    const depTz = tzCache.get(String(leg.departurePlace).toUpperCase())!;
    const arrTz = tzCache.get(String(leg.arrivalPlace).toUpperCase())!;
    try {
      return {
        ...leg,
        departureTime: toUtcIso(zonedWallClockToUtc(toWallClock(leg.departureTime), depTz)),
        arrivalTime: toUtcIso(zonedWallClockToUtc(toWallClock(leg.arrivalTime), arrTz)),
      };
    } catch (err) {
      if (err instanceof LocalTimeError) throw new RequestError(err.message);
      throw err;
    }
  });
}

function resolveAircraftCategory(raw: unknown, tmgFiling: "AEROPLANE" | "SAILPLANE"): unknown {
  const body = raw as { aircraft?: { category?: unknown } } | null;
  if (!body || typeof body !== "object" || !body.aircraft) return raw;
  if (body.aircraft.category !== "TMG") return raw;
  return { ...body, aircraft: { ...body.aircraft, category: tmgFiling } };
}

/** Departure/arrival positions per leg (null when unknown: ZZZZ, free text). */
async function legPositions(input: FlightEntryInput): Promise<Array<{ from: LatLon | null; to: LatLon | null }>> {
  const cache = new Map<string, LatLon | null>();
  const lookup = async (place: string): Promise<LatLon | null> => {
    const key = place.toUpperCase();
    if (!cache.has(key)) cache.set(key, await getAirportCoords(key));
    return cache.get(key) ?? null;
  };
  const out: Array<{ from: LatLon | null; to: LatLon | null }> = [];
  for (const leg of input.legs) out.push({ from: await lookup(leg.departurePlace), to: await lookup(leg.arrivalPlace) });
  return out;
}

/**
 * Day/night landing classification (AMC1 FCL.050 column 9; review finding D10).
 *
 * Each leg ends with a landing at its arrival aerodrome, classified at THAT
 * leg's arrival time and position (previously every landing of the entry was
 * classified by the final arrival, so a series crossing dusk was all night).
 * When the entry carries more landings than legs (touch-and-goes, a series of
 * circuits), the extra landings cannot be timed by the server: an explicit
 * day/night split from the pilot is accepted if it is consistent with the
 * computed per-leg arrivals and with the conditions actually flown (extra night
 * landings only on a leg that has night time, extra day landings only on one
 * that has day time); otherwise the extras are apportioned by the night share
 * of the flight time. When there are fewer landings than legs, they are taken
 * to be the final ones.
 */
export function classifyLandings(
  input: FlightEntryInput,
  arrivals: ReadonlyArray<LatLon | null>,
  night: LegsNight,
): { day: number; night: number } {
  const clientDay = input.landings.day || 0;
  const clientNight = input.landings.night || 0;
  const total = clientDay + clientNight;
  if (total === 0) return { day: 0, night: 0 };
  const legs = input.legs;
  const mandatory = Math.min(total, legs.length);
  let mandDay = 0;
  let mandNight = 0;
  for (let i = legs.length - mandatory; i < legs.length; i++) {
    if (isNightAt(legs[i]!.arrivalTime, arrivals[i])) mandNight++;
    else mandDay++;
  }
  const extras = total - mandatory;
  if (extras === 0) return { day: mandDay, night: mandNight };

  const anyDay = night.legs.some((l) => !l.known || l.anyDay);
  const anyNight = night.legs.some((l) => l.anyNight);
  const extraDay = clientDay - mandDay;
  const extraNight = clientNight - mandNight;
  const consistent =
    extraDay >= 0 && extraNight >= 0 && (extraDay === 0 || anyDay) && (extraNight === 0 || anyNight);
  if (consistent) return { day: clientDay, night: clientNight };

  const blockMinutes = legs.reduce(
    (a, l) => a + Math.max(0, Math.round((l.arrivalTime.getTime() - l.departureTime.getTime()) / 60_000)),
    0,
  );
  const share = blockMinutes > 0 ? night.nightMinutes / blockMinutes : 0;
  const nightExtras = Math.round(extras * share);
  return { day: mandDay + extras - nightExtras, night: mandNight + nightExtras };
}

/**
 * Validate and enrich a raw request body into a stored-ready entry. The holder id
 * always comes from the session (or from the resolved import token). `opts.importPrefs`
 * carries the per-token preferences when the call originates from the Import API;
 * when absent (SPA path) the body's own `timeZone` field decides the source.
 * Throws RequestError on a bad body (the caller maps that to a 400).
 *
 * Times are ALWAYS stored as true UTC instants (D3). Time-zone matrix:
 *   sourceTz   storeTz    behaviour
 *   UTC        UTC        legs pass through as ISO Z (default)
 *   LOCAL      any        wall-clock -> UTC via each aerodrome's tz; refused if a
 *                         place has no tz. Flagged enteredInLocalTime, so the
 *                         export prints the local wall-clock with an L.
 *   UTC        LOCAL      UTC kept; flagged enteredInLocalTime so the export
 *                         projects it to local wall-clock (L) where a tz exists.
 * (Earlier versions stored local wall-clock in the UTC fields for UTC->LOCAL and
 * LOCAL->LOCAL; such legacy entries carry `timesLocal` and are still printed
 * as stored.)
 *
 * TMG resolution: when an Import API request carries `aircraft.category="TMG"`,
 * it is rewritten to the token's tmgCategory (AEROPLANE or SAILPLANE) before the
 * normal parser runs, so all downstream rules act on the filed category.
 */
export async function prepareFlightEntry(
  raw: unknown,
  pilotId: string,
  opts: { excludeEntryId?: string; importPrefs?: ImportPrefs } = {},
): Promise<PreparedEntry> {
  const bodyTimeZone = (raw as { timeZone?: unknown } | null)?.timeZone;
  const sourceTz: "UTC" | "LOCAL" =
    bodyTimeZone === "LOCAL" ? "LOCAL" :
    bodyTimeZone === "UTC"   ? "UTC"   :
    opts.importPrefs?.sourceTimeZone ?? "UTC";
  const storeTz: "UTC" | "LOCAL" = opts.importPrefs?.storeTimeZone ?? "UTC";

  // TMG hint resolution runs before any parsing — the rest of the pipeline
  // sees AEROPLANE or SAILPLANE, never TMG.
  let body = opts.importPrefs
    ? resolveAircraftCategory(raw, opts.importPrefs.tmgCategory)
    : raw;

  if (sourceTz === "LOCAL") {
    try {
      body = { ...(body as object), legs: await resolveLocalLegs(body) };
    } catch (err) {
      if (err instanceof UnconvertibleLocalTime) {
        return { ok: false, status: 422, body: { valid: false, issues: [{ field: "legs", message: err.message }] } };
      }
      throw err;
    }
  }

  const input = parseEntryRequest({ ...(body as object), pilotId });
  if (sourceTz === "LOCAL" || storeTz === "LOCAL") input.enteredInLocalTime = true;

  // No-future-date guard (true UTC everywhere now, so 60 s of NTP slack).
  const latestArrival = Math.max(...input.legs.map((l) => l.arrivalTime.getTime()));
  if (latestArrival > Date.now() + 60_000) {
    return { ok: false, status: 422, body: { valid: false, issues: [{ field: "legs", message: "A flight cannot be logged with a date or time in the future." }] } };
  }

  // The aircraft reference is authoritative for engine class, pilot mode,
  // balloon group and make/model (D4) - resolve it before deriving columns.
  const aircraftIssues = await resolveAircraftReference(input);

  // Night time along each leg's great-circle track, and per-leg landings.
  const positions = await legPositions(input);
  const legsNight = computeLegsNight(
    input.legs.map((l, i) => ({
      departureTime: l.departureTime,
      arrivalTime: l.arrivalTime,
      from: positions[i]!.from,
      to: positions[i]!.to,
    })),
  );
  input.conditions.night = legsNight.nightMinutes;
  input.landings = classifyLandings(input, positions.map((p) => p.to), legsNight);

  const result = validateEntry(input);
  const placeIssues = await validatePlaceReferences(input);
  const refIssues = [...placeIssues, ...aircraftIssues];
  if (!result.valid || !result.derived || refIssues.length > 0) {
    return { ok: false, status: 422, body: { valid: false, issues: [...result.issues, ...refIssues] } };
  }
  if (legsNight.pattern) result.derived.dayNightPattern = legsNight.pattern;

  const startIso = new Date(Math.min(...input.legs.map((l) => l.departureTime.getTime()))).toISOString();
  const endIso = new Date(Math.max(...input.legs.map((l) => l.arrivalTime.getTime()))).toISOString();
  const clash = await findOverlappingFlight(pilotId, startIso, endIso, opts.excludeEntryId);
  if (clash) {
    return {
      ok: false,
      status: 422,
      body: {
        valid: false,
        issues: [
          {
            field: "legs",
            code: "OVERLAP",
            message: `This flight overlaps an existing entry on ${clash.date}. A pilot cannot be on two flights at the same time.`,
          },
        ],
        // Structured clash info so an offline client can offer a resolution
        // (keep the existing flight, or replace it with this one).
        overlap: { entryId: clash.entryId, date: clash.date, locked: clash.locked },
      },
    };
  }

  return { ok: true, input, derived: result.derived };
}

function minutesToHHMM(m: number): string {
  const n = Number(m) || 0;
  if (n <= 0) return "00:00";
  return `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;
}

function clockZ(v: unknown): string {
  const s = v instanceof Date ? v.toISOString() : typeof v === "string" ? v : "";
  return s.length >= 16 ? `${s.slice(11, 16)}Z` : "";
}

export interface FieldChange {
  label: string;
  before: string;
  after: string;
}

/**
 * Structured diff between two stored entry-content payloads (the shape
 * buildVersionContent produces: { picName, remarks, aircraft, columns, ... }).
 * Returns only the fields that actually changed; an unchanged entry returns
 * an empty list. Used by the PDF change-log appendix to show a clear
 * before/after under each version row.
 */
export function diffEntryContent(
  oldContent: {
    columns?: Record<string, unknown>;
    picName?: string;
    remarks?: string;
    aircraft?: { registration?: string; makeModelVariant?: string };
  } | null,
  newContent: {
    columns?: Record<string, unknown>;
    picName?: string;
    remarks?: string;
    aircraft?: { registration?: string; makeModelVariant?: string };
  } | null,
): FieldChange[] {
  const oc = (oldContent?.columns ?? {}) as Record<string, unknown>;
  const nc = (newContent?.columns ?? {}) as Record<string, unknown>;
  const category = String(nc.category ?? oc.category ?? "AEROPLANE");
  const offLabel = category === "HELICOPTER" ? "Rotor start" : category === "BALLOON" ? "Departure time" : "Block off";
  const onLabel = category === "HELICOPTER" ? "Rotor stop" : category === "BALLOON" ? "Arrival time" : "Block on";
  const pairs: FieldChange[] = [];
  const add = (label: string, before: string, after: string) => {
    if (before !== after) pairs.push({ label, before, after });
  };
  add("Date", String(oc.date ?? ""), String(nc.date ?? ""));
  add("From", String(oc.departurePlace ?? ""), String(nc.departurePlace ?? ""));
  add("To", String(oc.arrivalPlace ?? ""), String(nc.arrivalPlace ?? ""));
  add(offLabel, clockZ(oc.departureTime), clockZ(nc.departureTime));
  add(onLabel, clockZ(oc.arrivalTime), clockZ(nc.arrivalTime));
  add("Total time", minutesToHHMM(Number(oc.total ?? 0)), minutesToHHMM(Number(nc.total ?? 0)));
  add("PIC", String(oldContent?.picName ?? ""), String(newContent?.picName ?? ""));
  add("Aircraft", String(oldContent?.aircraft?.registration ?? ""), String(newContent?.aircraft?.registration ?? ""));
  add("Day landings", String(Number(oc.dayLandings ?? 0)), String(Number(nc.dayLandings ?? 0)));
  add("Night landings", String(Number(oc.nightLandings ?? 0)), String(Number(nc.nightLandings ?? 0)));
  add("Night", minutesToHHMM(Number(oc.night ?? 0)), minutesToHHMM(Number(nc.night ?? 0)));
  add("IFR", minutesToHHMM(Number(oc.ifr ?? 0)), minutesToHHMM(Number(nc.ifr ?? 0)));
  add("Remarks", String(oldContent?.remarks ?? ""), String(newContent?.remarks ?? ""));
  return pairs;
}

/** A human-readable list of what changed, for the notice sent to a signer. */
export function summarizeChanges(
  oldContent: { columns?: Record<string, unknown>; picName?: string } | null,
  oldPicName: string,
  newDerived: DerivedColumns,
  newPicName: string,
): string[] {
  const oldForDiff = oldContent ? { ...oldContent, picName: oldPicName } : null;
  const newForDiff = {
    picName: newPicName,
    columns: {
      ...newDerived,
      departureTime: toUtcIso(newDerived.departureTime),
      arrivalTime: toUtcIso(newDerived.arrivalTime),
    } as unknown as Record<string, unknown>,
  };
  return diffEntryContent(oldForDiff, newForDiff).map(
    (c) => `${c.label}: ${c.before || "(empty)"} to ${c.after || "(empty)"}`,
  );
}
