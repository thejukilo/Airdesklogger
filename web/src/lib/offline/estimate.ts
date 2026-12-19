/**
 * Builds a best-effort EntryRow for an entry logged offline, so it appears in the
 * logbook and contributes to totals before it has ever reached the server.
 *
 * The authoritative columns (night time from sun position, day/night landing
 * classification, local-to-UTC conversion, the overlap and reference checks) are
 * computed server-side and depend on data this device does not have offline
 * (aerodrome coordinates and timezones). Reproducing that here would duplicate
 * regulated logic and risk diverging from the server, so instead we estimate only
 * the unambiguous parts: block time, the pilot-entered landings and conditions,
 * and the obvious engine/function mapping. The entry is flagged pending; when it
 * syncs, the server's authoritative row replaces this estimate wholesale.
 */

import type { EntryColumns, EntryContent, EntryRow, NewEntryRequest } from "../../api";

/** Minutes between two leg time strings. Tolerant of 'Z'/offset or bare wall-clock. */
function blockMinutes(departureTime: string, arrivalTime: string): number {
  const dep = Date.parse(withZone(departureTime));
  const arr = Date.parse(withZone(arrivalTime));
  if (Number.isNaN(dep) || Number.isNaN(arr)) return 0;
  let mins = Math.round((arr - dep) / 60000);
  if (mins < 0) mins += 24 * 60; // crossed midnight within the leg
  return mins;
}

/** A bare wall-clock string has no zone; treat it as UTC just so Date.parse works. */
function withZone(s: string): string {
  return /(Z|[+-]\d{2}:?\d{2})$/.test(s) ? s : `${s}Z`;
}

function dateOf(s: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  return m ? m[1] : new Date().toISOString().slice(0, 10);
}

function functionHours(primary: string, total: number): { pic: number; coPilot: number; dual: number } {
  switch (primary) {
    case "PIC":
    case "PICUS":
    case "SPIC":
      return { pic: total, coPilot: 0, dual: 0 };
    case "CO_PILOT":
    case "CRUISE_RELIEF":
      return { pic: 0, coPilot: total, dual: 0 };
    case "DUAL":
      return { pic: 0, coPilot: 0, dual: total };
    default:
      return { pic: 0, coPilot: 0, dual: 0 };
  }
}

/** Construct the EntryRow shown for a pending, offline-created flight. */
export function estimateEntryRow(
  entryId: string,
  input: NewEntryRequest,
  opts: { pilotId: string; deviceCreatedAt: string },
): EntryRow {
  const first = input.legs[0];
  const last = input.legs[input.legs.length - 1];
  const blockTotal = input.legs.reduce((sum, l) => sum + blockMinutes(l.departureTime, l.arrivalTime), 0);
  const total = typeof input.flightTimeMinutes === "number" ? input.flightTimeMinutes : blockTotal;
  const { pic, coPilot, dual } = functionHours(input.function.primary, total);
  const isSE = input.aircraft.engineClass === "SE";

  const columns: EntryColumns = {
    kind: "FLIGHT",
    date: dateOf(first.departureTime),
    departurePlace: first.departurePlace,
    arrivalPlace: last.arrivalPlace,
    departurePlaceName: first.departurePlaceName,
    arrivalPlaceName: last.arrivalPlaceName,
    departureTime: first.departureTime,
    arrivalTime: last.arrivalTime,
    singleEngine: isSE ? total : 0,
    multiEngine: isSE ? 0 : total,
    multiPilot: input.aircraft.multiPilot ? total : 0,
    total,
    dayLandings: input.landings.day,
    nightLandings: input.landings.night,
    night: input.conditions.night,
    ifr: input.conditions.ifr,
    pic,
    coPilot,
    dual,
    instructor: input.function.instructor,
    category: input.aircraft.category,
    operatingRole: input.operatingRole,
    launchMethod: input.launchMethod,
    balloonFlightType: input.balloonFlightType,
    inflations: input.inflations,
    flightTimeMinutes: input.flightTimeMinutes,
    instructorPosition: input.function.instructorPosition,
    attributes: input.attributes,
    attributeDetails: input.attributeDetails,
    isMultiFlight: input.legs.length > 1,
  };

  const content: EntryContent = {
    pilotId: opts.pilotId,
    picName: input.picName,
    remarks: input.remarks,
    operatingRole: input.operatingRole,
    aircraft: {
      makeModelVariant: input.aircraft.makeModelVariant,
      registration: input.aircraft.registration,
      engineClass: input.aircraft.engineClass,
      multiPilot: input.aircraft.multiPilot,
      category: input.aircraft.category,
      balloonGroup: input.aircraft.balloonGroup,
    },
    function: {
      primary: input.function.primary,
      instructor: input.function.instructor,
      tookControl: input.function.tookControl,
    },
    columns,
  };

  return { id: entryId, locked: false, content };
}
