/**
 * Derive the 12 column values from an authored entry and enforce the
 * cross-column invariants EASA relies on:
 *   - total time = sum of leg block times;
 *   - single-pilot SE + single-pilot ME + multi-pilot time = total (col 5+6 = 7);
 *   - function times PIC + co-pilot + dual = total (the primary capacity covers
 *     the whole flight);
 *   - night / IFR / instructor time never exceed the total;
 *   - landing counts are non-negative integers.
 */

import type { AircraftCategory, AttributeDetails, DerivedColumns, FlightEntryInput, FstdSessionInput, PilotFunction } from "./types.js";
import { minutesBetween, utcDateKey } from "./time.js";
import { validateMultiFlight } from "./multiFlight.js";
import { functionMinutes } from "./functionTime.js";
import { isValidCrewSize, loggedMinutes } from "./crew.js";
import { attributeAllowedForCategory, isEntryAttribute, requiresSignature, type EntryAttribute } from "./attributes.js";
import { isNoLocationIndicator } from "./icao.js";

function validateAttributes(
  attributes: EntryAttribute[] | undefined,
  issues: ValidationIssue[],
  category?: AircraftCategory,
): EntryAttribute[] {
  const attrs = attributes ?? [];
  for (const a of attrs) {
    if (!isEntryAttribute(a)) {
      issues.push({ field: "attributes", message: `Unknown attribute "${a}".` });
      continue;
    }
    if (category && !attributeAllowedForCategory(a, category)) {
      issues.push({
        field: "attributes",
        message: `"${a}" does not apply to ${category.toLowerCase()} flights.`,
      });
    }
  }
  return attrs.filter(isEntryAttribute);
}

export interface ValidationIssue {
  field: string;
  message: string;
}

export interface ValidationResult {
  valid: boolean;
  issues: ValidationIssue[];
  derived?: DerivedColumns;
}

function isNonNegInt(n: number): boolean {
  return Number.isInteger(n) && n >= 0;
}

/** Keep only the attribute refinements that are actually set and well-formed. */
function cleanAttributeDetails(
  d: AttributeDetails | undefined,
  issues: ValidationIssue[],
): AttributeDetails | undefined {
  if (!d) return undefined;
  const out: AttributeDetails = {};
  // Legacy single-HESLO/HEC and low-visibility landing fields.
  if (d.hesloLevel !== undefined) out.hesloLevel = d.hesloLevel;
  if (d.hecLevel !== undefined) out.hecLevel = d.hecLevel;
  if (d.mountainLandingGear !== undefined) out.mountainLandingGear = d.mountainLandingGear;
  if (d.lowVisibilityLandingType !== undefined && d.lowVisibilityLandingType.trim() !== "") {
    out.lowVisibilityLandingType = d.lowVisibilityLandingType.trim();
  }
  if (d.hoistCycles !== undefined) {
    if (!isNonNegInt(d.hoistCycles)) {
      issues.push({ field: "attributeDetails.hoistCycles", message: "Number of cycles must be a non-negative integer." });
    } else if (d.hoistCycles > 0) {
      out.hoistCycles = d.hoistCycles;
    }
  }
  // Per-level counts and helicopter / aeroplane manoeuvre counts.
  const counts: Array<[keyof AttributeDetails, number | undefined]> = [
    ["mountainLandings", d.mountainLandings],
    ["mountainLandingsOfficial", d.mountainLandingsOfficial],
    ["mountainLandingsAbove2000", d.mountainLandingsAbove2000],
    ["mountainLandingsAbove2700", d.mountainLandingsAbove2700],
    ["goArounds", d.goArounds],
    ["touchAndGo", d.touchAndGo],
    ["hdfTakeoffs", d.hdfTakeoffs],
    ["nvisMinutes", d.nvisMinutes],
    ["heslo1Cycles", d.heslo1Cycles],
    ["heslo2Cycles", d.heslo2Cycles],
    ["heslo3Cycles", d.heslo3Cycles],
    ["heslo4Cycles", d.heslo4Cycles],
    ["hec1Cycles", d.hec1Cycles],
    ["hec2Cycles", d.hec2Cycles],
    ["hhoCycles", d.hhoCycles],
  ];
  for (const [field, value] of counts) {
    if (value === undefined) continue;
    if (!isNonNegInt(value)) {
      issues.push({ field: `attributeDetails.${field}`, message: `${field} must be a non-negative integer.` });
    } else if (value > 0) {
      (out as Record<string, unknown>)[field] = value;
    }
  }
  if (d.aerobaticLevel !== undefined) out.aerobaticLevel = d.aerobaticLevel;
  const comments: Array<[keyof AttributeDetails, string | undefined]> = [
    ["skillTestComment", d.skillTestComment],
    ["proficiencyCheckComment", d.proficiencyCheckComment],
    ["licenceProficiencyCheckComment", d.licenceProficiencyCheckComment],
    ["languageProficiencyComment", d.languageProficiencyComment],
    ["aocComment", d.aocComment],
    ["demoFlightComment", d.demoFlightComment],
  ];
  for (const [field, value] of comments) {
    if (value && value.trim() !== "") (out as Record<string, unknown>)[field] = value.trim();
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Primary functions that are trainee / supervised capacities. */
const TRAINEE_FUNCTIONS: ReadonlySet<PilotFunction> = new Set(["DUAL", "PICUS", "SPIC"]);

/**
 * Pilot-function and operational-condition rules (review findings D5-D9).
 * Sources: AMC1 FCL.050 (Part-FCL, ED Decision 2020/005/R) and FOCA GM/INFO
 * "Logging of Flight Time" ISS 2 REV 1 (cited "LOFT").
 */
function validateFunctionRules(
  input: FlightEntryInput,
  category: AircraftCategory,
  blockTime: number,
  issues: ValidationIssue[],
): void {
  const fn = input.function;
  const primary = fn.primary;
  const multiPilot = Boolean(input.aircraft.multiPilot);
  const unpowered = category === "SAILPLANE" || category === "BALLOON";
  const attrs = input.attributes ?? [];

  // D5 - AMC1 FCL.050 (b)(1)(v): PICUS may be logged by "a co-pilot acting as
  // PICUS on an aircraft on which more than one pilot is required under the
  // type certification of the aircraft or as required by operational
  // requirements"; LOFT 2.3.1 repeats it. The pilot-mode certification comes
  // from the aircraft reference database (product decision 4).
  if (primary === "PICUS" && (!multiPilot || unpowered)) {
    issues.push({ field: "function.primary", message: "PICUS can only be logged on a multi-pilot aircraft (AMC1 FCL.050 (b)(1)(v))." });
  }
  // D5 - AMC1 FCL.050 (b)(2): co-pilot time "on an aircraft on which more than
  // one pilot is required"; (b)(3) the cruise-relief co-pilot exists only on an
  // augmented multi-pilot crew.
  if ((primary === "CO_PILOT" || primary === "CRUISE_RELIEF") && (!multiPilot || unpowered)) {
    issues.push({
      field: "function.primary",
      message: "Co-pilot time can only be logged on an aircraft that requires more than one pilot (AMC1 FCL.050 (b)(2)/(b)(3)).",
    });
  }
  // D5 - LOFT 1.6 note: "The SPIC function is used exclusively within an
  // integrated training course, such as ATPL, MPL and CPL" - aeroplanes and
  // helicopters only; there is no SPIC on sailplanes or balloons.
  if (primary === "SPIC" && unpowered) {
    issues.push({ field: "function.primary", message: "SPIC applies only to aeroplane and helicopter integrated training courses (LOFT 1.6)." });
  }

  // D6 - instructor / examiner positions (FOCA "Accepted Logbook Formats" 2.2.4).
  const pos = fn.instructorPosition;
  if (pos !== undefined) {
    // A trainee capacity cannot at the same time be the instructor or examiner:
    // LOFT 2.3.2 assigns "Dual"/"PIC" to the student and "PIC & Instructor" or
    // "None" to the instructor - never both to the same pilot.
    if (TRAINEE_FUNCTIONS.has(primary) || primary === "SAFETY_PILOT" || primary === "CRUISE_RELIEF") {
      issues.push({
        field: "function.instructorPosition",
        message: `An instructor or examiner position cannot be combined with ${primary.replace("_", " ")} time (LOFT 2.3.2).`,
      });
    }
    // AMC1 FCL.050 (b)(1)(iii)/(iv): the instructor / examiner in a pilot seat
    // logs PIC. LOFT 2.3.2: the instructor supervising a solo/SPIC flight logs
    // "None"; the entry is recorded with no time (primary stays PIC).
    else if (pos !== "JUMP_SEAT" && primary !== "PIC") {
      issues.push({
        field: "function.primary",
        message: "An instructor or examiner in a pilot seat logs the flight as PIC (AMC1 FCL.050 (b)(1)(iii)/(iv)).",
      });
    }
  }

  // D7 - LOFT 2.3.5: "A safety pilot ... may log only the flight time in the
  // event he/she has taken control." The time in control must be stated.
  if (primary === "SAFETY_PILOT") {
    if (fn.tookControl) {
      const t = fn.timeInControl;
      if (t === undefined || !isNonNegInt(t) || t < 1 || t > blockTime) {
        issues.push({
          field: "function.timeInControl",
          message: "A safety pilot who took control must enter the time in control (1 minute up to the block time) (LOFT 2.3.5).",
        });
      }
    } else if (fn.timeInControl !== undefined && fn.timeInControl > 0) {
      issues.push({ field: "function.timeInControl", message: "Time in control requires that the safety pilot took control." });
    }
  } else if (fn.timeInControl !== undefined && fn.timeInControl > 0) {
    issues.push({ field: "function.timeInControl", message: "Time in control applies only to a safety pilot." });
  }

  // D8 - IFR time (AMC1 FCL.050 (a)(5), column 9 "operational condition time").
  const ifr = input.conditions.ifr;
  if (ifr > 0 && unpowered) {
    // AMC1 SFCL.050 / AMC1 BFCL.050 define no IFR condition time for sailplanes
    // and balloons (sailplane cloud flying is a privilege, not IFR).
    issues.push({ field: "conditions.ifr", message: `IFR time does not apply to ${category.toLowerCase()} flights.` });
  }
  // The flight-rules indication of the model is the `yz_flight` attribute (an
  // ICAO Y/Z flight that changed between IFR and VFR in flight, FOCA LOFT
  // 2.3.4 "IFR time" counts only the IFR portion). A partial IFR time on a
  // single flight is only plausible for such a flight; a series of flights or
  // a multi-leg entry may legitimately mix IFR and VFR legs.
  const mixedAllowed = attrs.includes("yz_flight") || attrs.includes("series_of_flights") || input.legs.length > 1;
  if (ifr > 0 && ifr < blockTime && !mixedAllowed) {
    issues.push({
      field: "conditions.ifr",
      message: "A partial IFR time requires the flight to be marked as changing between IFR and VFR (Y/Z flight).",
    });
  }
  if (attrs.includes("yz_flight") && input.legs.length === 1 && (ifr <= 0 || ifr >= blockTime)) {
    issues.push({
      field: "conditions.ifr",
      message: "A Y/Z flight (IFR/VFR changed in flight) must log the IFR portion only: more than 0 and less than the block time.",
    });
  }

  // D9 - solo: LOFT 1.6 "'Solo flight time' means flight time during which a
  // student pilot is the sole occupant of an aircraft" - so the pilot is PIC and
  // no instructor is on board. AMC1 FCL.050 (b)(1)(ii) / LOFT 2.3.1: solo time
  // is creditable as PIC only when countersigned by the instructor; the
  // signature requirement is set from the attribute (attributes.ts).
  if (attrs.includes("solo")) {
    if (primary !== "PIC" || pos !== undefined) {
      issues.push({ field: "attributes", message: "A solo flight is logged as PIC with no instructor on board (LOFT 1.6)." });
    }
  }
}

export function validateEntry(input: FlightEntryInput): ValidationResult {
  const issues: ValidationIssue[] = [];

  const mf = validateMultiFlight(input.legs);
  for (const v of mf.violations) {
    issues.push({ field: `legs[${v.legIndex ?? "*"}]`, message: v.message });
  }
  if (input.legs.length === 0) {
    return { valid: false, issues };
  }

  const first = input.legs[0]!;
  const last = input.legs[input.legs.length - 1]!;
  // Block time is the real time aloft; the logged time may be a crew share of it.
  const blockTime = input.legs.reduce(
    (acc, leg) => acc + Math.max(0, minutesBetween(leg.departureTime, leg.arrivalTime)),
    0,
  );

  const crewSize = input.crewSize ?? 2;
  if (!isValidCrewSize(crewSize)) {
    issues.push({ field: "crewSize", message: "Crew size must be 2, 3 or 4." });
  }
  if (crewSize > 2 && !input.aircraft.multiPilot) {
    issues.push({
      field: "crewSize",
      message: "Augmented crew (3 or 4 pilots) applies only to multi-pilot operations.",
    });
  }

  // Conditions are validated against actual block time, before the crew share.
  if (!isNonNegInt(input.conditions.night) || input.conditions.night > blockTime) {
    issues.push({ field: "conditions.night", message: "Night time must be 0..block time." });
  }
  if (!isNonNegInt(input.conditions.ifr) || input.conditions.ifr > blockTime) {
    issues.push({ field: "conditions.ifr", message: "IFR time must be 0..block time." });
  }

  // Jump-seat rule (FOCA 2.2.4 and Logging of Flight Time 2.3.2): time on the
  // jump seat cannot be logged as PIC. (Instructor time is derived from the
  // function below and is never credited from the jump seat.)
  if (input.function.instructorPosition === "JUMP_SEAT") {
    if (input.function.primary === "PIC" || input.function.primary === "PICUS" || input.function.primary === "SPIC") {
      issues.push({ field: "function.primary", message: "PIC time cannot be logged from the jump seat." });
    }
  }

  // Sailplane launch method only applies to sailplanes (FOCA 2.2.5).
  const category = input.aircraft.category ?? "AEROPLANE";

  validateFunctionRules(input, category, blockTime, issues);
  if (input.launchMethod !== undefined && category !== "SAILPLANE") {
    issues.push({ field: "launchMethod", message: "Launch method applies only to sailplanes." });
  }
  // Free/tethered and the inflation count are balloon-only (BFCL.050).
  if (input.balloonFlightType !== undefined && category !== "BALLOON") {
    issues.push({ field: "balloonFlightType", message: "Free/tethered applies only to balloons." });
  }
  if (input.inflations !== undefined) {
    if (category !== "BALLOON") {
      issues.push({ field: "inflations", message: "Number of inflations applies only to balloons." });
    } else if (!isNonNegInt(input.inflations)) {
      issues.push({ field: "inflations", message: "Number of inflations must be a non-negative integer." });
    }
  }

  // Column 9.
  if (!isNonNegInt(input.landings.day)) {
    issues.push({ field: "landings.day", message: "Day landings must be a non-negative integer." });
  }
  if (!isNonNegInt(input.landings.night)) {
    issues.push({
      field: "landings.night",
      message: "Night landings must be a non-negative integer.",
    });
  }

  if (!input.picName || input.picName.trim() === "") {
    issues.push({ field: "picName", message: "Name of PIC is required (use SELF if applicable)." });
  }

  // On a dual flight the trainee is not the pilot in command, so the PIC is the
  // instructor: SELF (or a blank) is not acceptable, a real name is required.
  if (input.function.primary === "DUAL") {
    const pic = (input.picName ?? "").trim();
    if (pic === "" || pic.toUpperCase() === "SELF") {
      issues.push({
        field: "picName",
        message: "On a dual flight the pilot in command is the instructor; enter the instructor's name, not SELF.",
      });
    }
  }

  // FOCA 2.3.3: when the place is the ZZZZ no-location indicator, the name of the
  // aerodrome or place has to be given in free text.
  input.legs.forEach((leg, i) => {
    if (isNoLocationIndicator(leg.departurePlace) && !leg.departurePlaceName?.trim()) {
      issues.push({ field: `legs[${i}].departurePlaceName`, message: "Name the departure place when using ZZZZ." });
    }
    if (isNoLocationIndicator(leg.arrivalPlace) && !leg.arrivalPlaceName?.trim()) {
      issues.push({ field: `legs[${i}].arrivalPlaceName`, message: "Name the arrival place when using ZZZZ." });
    }
  });

  const attributes = validateAttributes(input.attributes, issues, category);
  const attributeDetails = cleanAttributeDetails(input.attributeDetails, issues);

  const safeCrew = crewSize as 2 | 3 | 4;

  // The automatically calculated loggable time for the whole flight, with the
  // augmented-crew share already applied (FOCA 2.3.4). This is the ceiling the
  // pilot may reduce below, but never exceed.
  const autoTotal = loggedMinutes(blockTime, safeCrew);

  // FOCA 2.3.5: an automatically calculated time may be reduced (never raised)
  // when the entry qualifies - a series of flights logged as one entry, or an
  // augmented-crew operation (for example a relief pilot who operated less than
  // their share). The reduced figure is the final logged time.
  const augmentedCrew = safeCrew > 2;
  const reductionAllowed = attributes.includes("series_of_flights") || augmentedCrew;
  let loggedTotal = autoTotal;
  if (input.flightTimeMinutes !== undefined) {
    if (!reductionAllowed) {
      issues.push({ field: "flightTimeMinutes", message: "A reduced flight time can only be entered for a series of flights or an augmented-crew operation." });
    } else if (!isNonNegInt(input.flightTimeMinutes) || input.flightTimeMinutes < 1) {
      issues.push({ field: "flightTimeMinutes", message: "Logged flight time must be a positive whole number of minutes." });
    } else if (input.flightTimeMinutes > autoTotal) {
      issues.push({ field: "flightTimeMinutes", message: "Logged flight time may only be reduced below the calculated time, not raised above it." });
    } else {
      loggedTotal = input.flightTimeMinutes;
    }
  }

  // FOCA 2.3.5: a flight that changed between IFR and VFR in flight (an ICAO Y or
  // Z flight) logs only the portion flown under IFR, which the form captures as a
  // partial IFR time and marks with the `yz_flight` attribute. IFR is capped at
  // the block time below; the form is where a partial value is gated to Y/Z.
  const ifrInput = input.conditions.ifr;

  // NVIS minutes record the portion of the flight flown on night-vision goggles
  // and so can never exceed the logged total time.
  if (attributeDetails?.nvisMinutes !== undefined && attributeDetails.nvisMinutes > loggedTotal) {
    issues.push({
      field: "attributeDetails.nvisMinutes",
      message: "NVIS time cannot exceed the total flight time.",
    });
  }

  if (issues.length > 0) return { valid: false, issues };

  // FOCA GM/INFO "Logging of Flight Time" 2.3.5: "A safety pilot ... may log
  // only the flight time in the event he/she has taken control." The time in
  // control is entered explicitly (validated above) and logged in command;
  // without control the flight is recorded with no creditable time at all.
  // LOFT 2.3.2: an instructor supervising a solo / SPIC flight logs "None" (and
  // from the ground there is no flight time to log), so SUPERVISING records the
  // flight with zero time as well (review finding D6).
  const isSafety = input.function.primary === "SAFETY_PILOT";
  const safetyNoControl = isSafety && !input.function.tookControl;
  const supervising = input.function.instructorPosition === "SUPERVISING";
  const noFlightTime = safetyNoControl || supervising;
  const effectivePrimary: PilotFunction = isSafety
    ? input.function.tookControl
      ? "PIC"
      : "SAFETY_PILOT"
    : input.function.primary;

  // The final logged total: the crew share applied, then reduced where the pilot
  // lowered it. Landings are counts, not time, and are never scaled.
  const safetyControl = isSafety && input.function.tookControl ? Math.min(input.function.timeInControl ?? 0, loggedTotal) : null;
  const total = noFlightTime ? 0 : safetyControl ?? loggedTotal;

  // Columns 5 & 6: single-pilot SE/ME vs multi-pilot, exhaustively from the
  // logged total. These aeroplane/helicopter columns are left blank for balloons
  // and sailplanes, whose time sits in the total column only.
  const poweredAircraft = category === "AEROPLANE" || category === "HELICOPTER";
  const multiPilot = poweredAircraft && input.aircraft.multiPilot ? total : 0;
  const singleEngine =
    poweredAircraft && !input.aircraft.multiPilot && input.aircraft.engineClass === "SE" ? total : 0;
  const multiEngine =
    poweredAircraft && !input.aircraft.multiPilot && input.aircraft.engineClass === "ME" ? total : 0;

  // Night and IFR carry the crew share and are then capped at the logged total,
  // so a reduced entry never shows a portion larger than the time logged.
  const night = noFlightTime ? 0 : Math.min(loggedMinutes(Math.min(input.conditions.night, blockTime), safeCrew), total);
  const ifr = noFlightTime ? 0 : Math.min(loggedMinutes(Math.min(ifrInput, blockTime), safeCrew), total);

  // Column 11. Instructor time: AMC1 FCL.050 (b)(1)(iii)/(iv) and LOFT 2.3.1 -
  // an instructor (or examiner) "may log as PIC all flight time during which he
  // or she occupies a pilot's seat and acts as an instructor [examiner]", and
  // LOFT 2.3.2 gives "PIC & Instructor" for the instructor in a pilot seat. The
  // jump seat credits neither (LOFT 2.3.1), and supervising logs nothing (above).
  // It carries the crew share and is capped at the logged total.
  const pos = input.function.instructorPosition;
  const instructsAsPilot = pos === "PILOT_SEAT" || pos === "EXAMINER";
  const instructor = noFlightTime ? 0 : Math.min(loggedMinutes(instructsAsPilot ? blockTime : 0, safeCrew), total);
  const fm = functionMinutes({ primary: effectivePrimary, instructor }, total);

  // Balloon time splits: a gas balloon goes into its own column, otherwise the
  // hot-air time goes into the envelope-volume group (A/B/C/D) the balloon
  // belongs to. Gas is detected from the make/model since the registry uses
  // one ICAO code for all balloons; explicit "gas" wording in the model wins.
  const isGasBalloon = category === "BALLOON" && /\bgas\b/i.test(input.aircraft.makeModelVariant);
  const balloonGroup = category === "BALLOON" && !isGasBalloon ? (input.aircraft.balloonGroup ?? "").toUpperCase() : "";
  const balloonGas = isGasBalloon ? total : 0;
  const balloonGroupA = balloonGroup === "A" ? total : 0;
  const balloonGroupB = balloonGroup === "B" ? total : 0;
  const balloonGroupC = balloonGroup === "C" ? total : 0;
  const balloonGroupD = balloonGroup === "D" ? total : 0;

  const derived: DerivedColumns = {
    kind: "FLIGHT",
    attributes,
    ...(attributeDetails !== undefined ? { attributeDetails } : {}),
    enteredInLocalTime: input.enteredInLocalTime ?? false,
    ...(input.timesLocal ? { timesLocal: true } : {}),
    signatureRequired: requiresSignature(attributes, effectivePrimary),
    crewSize,
    category,
    ...(input.launchMethod !== undefined ? { launchMethod: input.launchMethod } : {}),
    ...(input.balloonFlightType !== undefined ? { balloonFlightType: input.balloonFlightType } : {}),
    ...(balloonGroupA ? { balloonGroupA } : {}),
    ...(balloonGroupB ? { balloonGroupB } : {}),
    ...(balloonGroupC ? { balloonGroupC } : {}),
    ...(balloonGroupD ? { balloonGroupD } : {}),
    ...(balloonGas ? { balloonGas } : {}),
    ...(input.inflations !== undefined ? { inflations: input.inflations } : {}),
    ...(input.flightTimeMinutes !== undefined ? { flightTimeMinutes: input.flightTimeMinutes } : {}),
    ...(input.function.instructorPosition !== undefined ? { instructorPosition: input.function.instructorPosition } : {}),
    ...(input.operatingRole !== undefined ? { operatingRole: input.operatingRole } : {}),
    date: utcDateKey(first.departureTime),
    departurePlace: first.departurePlace,
    departureTime: first.departureTime,
    arrivalPlace: last.arrivalPlace,
    arrivalTime: last.arrivalTime,
    ...(input.counters !== undefined ? { counters: input.counters } : {}),
    ...(input.track !== undefined ? { track: input.track } : {}),
    ...(first.departurePlaceName !== undefined ? { departurePlaceName: first.departurePlaceName } : {}),
    ...(last.arrivalPlaceName !== undefined ? { arrivalPlaceName: last.arrivalPlaceName } : {}),
    singleEngine,
    multiEngine,
    multiPilot,
    total,
    dayLandings: input.landings.day,
    nightLandings: input.landings.night,
    night,
    ifr,
    pic: fm.pic,
    coPilot: fm.coPilot,
    dual: fm.dual,
    instructor,
    isMultiFlight: mf.isMultiFlight,
  };

  return { valid: true, issues: [], derived };
}

/**
 * Validate a synthetic training session. An FSTD row carries no flight time; the
 * flight columns are all zero and only the FSTD column and remarks are filled.
 */
export function validateFstdSession(input: FstdSessionInput): ValidationResult {
  const issues: ValidationIssue[] = [];
  if (!input.deviceType.trim()) {
    issues.push({ field: "deviceType", message: "Device type is required (aircraft type, or FNPT I/II)." });
  }
  if (!input.qualificationNumber.trim()) {
    issues.push({ field: "qualificationNumber", message: "Device qualification number is required." });
  }
  if (!isNonNegInt(input.totalMinutes) || input.totalMinutes === 0) {
    issues.push({ field: "totalMinutes", message: "Total time of session must be a positive whole number of minutes." });
  }
  if (Number.isNaN(input.date.getTime())) {
    issues.push({ field: "date", message: "A valid session date is required." });
  }
  const dayLandings = input.landings?.day ?? 0;
  const nightLandings = input.landings?.night ?? 0;
  if (!isNonNegInt(dayLandings) || !isNonNegInt(nightLandings)) {
    issues.push({ field: "landings", message: "Landings must be non-negative whole numbers." });
  }
  const attributes = validateAttributes(input.attributes, issues);

  if (issues.length > 0) return { valid: false, issues };

  const date = utcDateKey(input.date);
  const derived: DerivedColumns = {
    kind: "FSTD",
    attributes,
    enteredInLocalTime: input.enteredInLocalTime ?? false,
    signatureRequired: requiresSignature(attributes),
    crewSize: 2,
    category: "AEROPLANE",
    date,
    departurePlace: "",
    departureTime: input.date,
    arrivalPlace: "",
    arrivalTime: input.date,
    singleEngine: 0,
    multiEngine: 0,
    multiPilot: 0,
    total: 0,
    dayLandings,
    nightLandings,
    night: 0,
    ifr: 0,
    pic: 0,
    coPilot: 0,
    dual: 0,
    instructor: 0,
    isMultiFlight: false,
    fstd: {
      date,
      deviceType: input.deviceType,
      qualificationNumber: input.qualificationNumber,
      ...(input.qualification ? { qualification: input.qualification } : {}),
      ...(input.pilotFunction ? { pilotFunction: input.pilotFunction } : {}),
      instruction: input.instruction,
      totalMinutes: input.totalMinutes,
    },
  };
  return { valid: true, issues: [], derived };
}
