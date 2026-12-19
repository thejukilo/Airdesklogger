/**
 * Reference checks that need the database (so they live here, not in the pure
 * domain validation). FOCA GM/INFO "Accepted Logbook Formats" 2.3.2/2.3.3:
 * places must be a known ICAO code or the no-location indicator, and the
 * aircraft (and FSTD device) must be selected from the reference database.
 *
 * The aircraft reference is also authoritative for the aircraft's properties:
 * FOCA 2.3.2 lists "pilot mode certification (where applicable), engine type
 * and number, hot-air balloon group" as properties of the common aircraft
 * database, and FOCA 2.3.4 requires the single-/multi-engine and single-/multi-
 * pilot times to be calculated automatically. So engineClass, multiPilot,
 * balloonGroup and make/model/variant are taken from the reference row and any
 * client-supplied values are overwritten (review finding D4, product decision 4).
 */

import { isIcaoFormat, isNoLocationIndicator } from "../domain/icao.js";
import { airportExists, getAircraftForFlight, fstdDeviceExists, getIcaoType } from "../db/referenceRepository.js";
import type { FlightEntryInput, FstdSessionInput } from "../domain/types.js";

export interface ReferenceIssue {
  field: string;
  message: string;
}

const CATEGORY_NAMES: Record<string, string> = {
  AEROPLANE: "aeroplane",
  HELICOPTER: "helicopter",
  SAILPLANE: "sailplane",
  BALLOON: "balloon",
};

/** Places: known ICAO codes or ZZZZ (balloons use free-text places). */
export async function validatePlaceReferences(input: FlightEntryInput): Promise<ReferenceIssue[]> {
  const issues: ReferenceIssue[] = [];
  // Balloons take off and land at ordinary places (a field by a village), not at
  // ICAO aerodromes, so their places are free text and not checked against the
  // airport database.
  if ((input.aircraft.category ?? "AEROPLANE") === "BALLOON") return issues;
  const places = new Set<string>();
  for (const leg of input.legs) {
    places.add(leg.departurePlace);
    places.add(leg.arrivalPlace);
  }
  for (const place of places) {
    if (isNoLocationIndicator(place)) continue;
    if (!isIcaoFormat(place)) {
      issues.push({ field: "legs.place", message: `"${place}" is not a valid ICAO code; use ZZZZ for unknown locations.` });
      continue;
    }
    if (!(await airportExists(place))) {
      issues.push({ field: "legs.place", message: `ICAO "${place}" is not in the airport reference database.` });
    }
  }
  return issues;
}

/**
 * Resolve the aircraft against the reference database (as of the flight date)
 * and adopt its authoritative properties into `input.aircraft` (mutates it).
 */
export async function resolveAircraftReference(input: FlightEntryInput): Promise<ReferenceIssue[]> {
  const issues: ReferenceIssue[] = [];
  const onDate = (input.legs[0]?.departureTime ?? new Date()).toISOString().slice(0, 10);
  const aircraft = await getAircraftForFlight(input.aircraft.registration, onDate);
  if (!aircraft) {
    issues.push({
      field: "aircraft.registration",
      message: `Aircraft ${input.aircraft.registration} is not in the reference database as of ${onDate}; add it first.`,
    });
    return issues;
  }
  // Adopt the reference table's canonical (dashed) form so the stored entry
  // and the PDF show "HB-PNT" even when an importer sent "HBPNT".
  input.aircraft.registration = aircraft.registration;

  // The registration is authoritative for the category. A flight may not be
  // logged under a category the aircraft does not belong to (for example a
  // single-engine aeroplane logged as a balloon). A type that the Doc 8643
  // list allows under more than one category (a motor-glider, as an aeroplane
  // or a sailplane - FOCA 2.2.6) accepts any of them; the pilot's choice stands.
  const selected = input.aircraft.category ?? "AEROPLANE";
  const info = aircraft.icaoType ? await getIcaoType(aircraft.icaoType) : null;
  const allowed = info?.allowedCategories ?? (aircraft.category ? [aircraft.category] : []);
  if (allowed.length > 0 && !allowed.includes(selected)) {
    const allowedNames = allowed.map((c) => CATEGORY_NAMES[c]).join(" or ");
    issues.push({
      field: "aircraft.category",
      message: `${input.aircraft.registration} must be logged as a ${allowedNames}, not a ${CATEGORY_NAMES[selected]}.`,
    });
  }

  // Make, model and variant (AMC1 FCL.050 (a)(2)(iv)) from the reference row.
  const model = (aircraft.model ?? "").trim();
  if (model) {
    const variant = (aircraft.variant ?? "").trim();
    input.aircraft.makeModelVariant = variant && !model.includes(variant) ? `${model} ${variant}` : model;
  }

  // Pilot mode certification: column 6 vs column 5 (AMC1 FCL.050 (c), note (i)(3)).
  input.aircraft.multiPilot = Boolean(aircraft.multiPilot);

  // Engine number -> SE/ME (AMC1 FCL.050 (a)(2)(v): "indication if the aircraft
  // is SE or ME, if applicable"). The registration row wins; the ICAO type
  // designator's engine count is the fallback. For powered categories the
  // value is mandatory: we refuse to guess rather than trust the client.
  const engineCount = aircraft.engineCount ?? info?.engineCount;
  const powered = selected === "AEROPLANE" || selected === "HELICOPTER";
  if (powered) {
    if (engineCount === undefined || engineCount === null || !Number.isFinite(engineCount) || engineCount < 1) {
      issues.push({
        field: "aircraft.engineClass",
        message:
          `The aircraft reference for ${input.aircraft.registration} has no engine count, so single- or multi-engine ` +
          `time cannot be determined. Please ask support to complete the reference record.`,
      });
    } else {
      input.aircraft.engineClass = engineCount >= 2 ? "ME" : "SE";
    }
  } else {
    input.aircraft.engineClass = engineCount !== undefined && engineCount >= 2 ? "ME" : "SE";
  }

  // Hot-air balloon group (FOCA 2.3.2) when the reference has it.
  if (selected === "BALLOON" && aircraft.balloonGroup && aircraft.balloonGroup.trim()) {
    input.aircraft.balloonGroup = aircraft.balloonGroup.trim().toUpperCase();
  }
  return issues;
}

/** Aircraft + place reference checks (mutates input.aircraft, see above). */
export async function validateFlightReferences(input: FlightEntryInput): Promise<ReferenceIssue[]> {
  const placeIssues = await validatePlaceReferences(input);
  const aircraftIssues = await resolveAircraftReference(input);
  return [...placeIssues, ...aircraftIssues];
}

export async function validateFstdReferences(input: FstdSessionInput): Promise<ReferenceIssue[]> {
  if (await fstdDeviceExists(input.qualificationNumber)) return [];
  return [
    {
      field: "qualificationNumber",
      message: `FSTD device ${input.qualificationNumber} is not in the reference database; add it first.`,
    },
  ];
}
