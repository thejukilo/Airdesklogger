import { describe, it, expect } from "vitest";
import { validateEntry } from "../src/domain/validation.js";
import type { FlightEntryInput } from "../src/domain/types.js";

function baseEntry(over: Partial<FlightEntryInput> = {}): FlightEntryInput {
  return {
    pilotId: "p1",
    aircraft: { makeModelVariant: "Cessna 172S", registration: "G-ABCD", engineClass: "SE", multiPilot: false },
    legs: [
      {
        departurePlace: "EGKB",
        departureTime: new Date("2026-05-25T08:00:00Z"),
        arrivalPlace: "LFAT",
        arrivalTime: new Date("2026-05-25T09:30:00Z"),
      },
    ],
    picName: "SELF",
    landings: { day: 1, night: 0 },
    // A full IFR flight. (Was a partial 30 min without a Y/Z flag, which the
    // server now rejects - review finding D8.)
    conditions: { night: 0, ifr: 90 },
    function: { primary: "PIC", instructor: 0 },
    remarks: "",
    ...over,
  };
}

describe("entry validation & column derivation", () => {
  it("rejects a dual flight whose PIC is SELF (the instructor must be named)", () => {
    const self = validateEntry(baseEntry({ function: { primary: "DUAL", instructor: 0 }, picName: "SELF" }));
    expect(self.valid).toBe(false);
    expect(self.issues.some((i) => i.field === "picName")).toBe(true);

    const named = validateEntry(baseEntry({ function: { primary: "DUAL", instructor: 0 }, picName: "Jane Doe" }));
    expect(named.valid).toBe(true);
  });

  it("logs a balloon with its flight type and no SE/ME/MP columns", () => {
    const r = validateEntry(
      baseEntry({
        aircraft: { makeModelVariant: "Cameron Z-90", registration: "HB-QXX", engineClass: "SE", multiPilot: false, category: "BALLOON" },
        conditions: { night: 0, ifr: 0 },
        balloonFlightType: "TETHERED",
      }),
    );
    expect(r.valid).toBe(true);
    const d = r.derived!;
    expect(d.total).toBe(90);
    expect(d.singleEngine).toBe(0);
    expect(d.multiEngine).toBe(0);
    expect(d.multiPilot).toBe(0);
    expect(d.balloonFlightType).toBe("TETHERED");
  });

  it("leaves the SE/ME columns blank for a sailplane but keeps its launch method", () => {
    const r = validateEntry(
      baseEntry({
        aircraft: { makeModelVariant: "ASK 21", registration: "HB-3XXX", engineClass: "SE", multiPilot: false, category: "SAILPLANE" },
        conditions: { night: 0, ifr: 0 },
        launchMethod: "WINCH",
      }),
    );
    expect(r.valid).toBe(true);
    expect(r.derived!.singleEngine).toBe(0);
    expect(r.derived!.total).toBe(90);
    expect(r.derived!.launchMethod).toBe("WINCH");
  });

  it("rejects a free/tethered flight type on a non-balloon", () => {
    const r = validateEntry(baseEntry({ balloonFlightType: "FREE" }));
    expect(r.valid).toBe(false);
    expect(r.issues.some((i) => i.field === "balloonFlightType")).toBe(true);
  });

  it("records the number of inflations for a balloon", () => {
    const r = validateEntry(
      baseEntry({
        aircraft: { makeModelVariant: "Cameron Z-90", registration: "HB-QXX", engineClass: "SE", multiPilot: false, category: "BALLOON" },
        conditions: { night: 0, ifr: 0 },
        balloonFlightType: "FREE",
        inflations: 2,
      }),
    );
    expect(r.valid).toBe(true);
    expect(r.derived!.inflations).toBe(2);
  });

  it("rejects inflations on a non-balloon", () => {
    const r = validateEntry(baseEntry({ inflations: 1 }));
    expect(r.valid).toBe(false);
    expect(r.issues.some((i) => i.field === "inflations")).toBe(true);
  });

  it("derives the 12 columns for a single-engine PIC flight", () => {
    const r = validateEntry(baseEntry());
    expect(r.valid).toBe(true);
    const d = r.derived!;
    expect(d.date).toBe("2026-05-25");
    expect(d.total).toBe(90);
    expect(d.singleEngine).toBe(90);
    expect(d.multiEngine).toBe(0);
    expect(d.multiPilot).toBe(0);
    expect(d.pic).toBe(90);
    expect(d.ifr).toBe(90);
    expect(d.isMultiFlight).toBe(false);
  });

  it("routes a multi-pilot aircraft's time to the multi-pilot column", () => {
    const r = validateEntry(
      baseEntry({
        aircraft: { makeModelVariant: "A320", registration: "G-EZAB", engineClass: "ME", multiPilot: true },
        function: { primary: "CO_PILOT", instructor: 0 },
      }),
    );
    expect(r.valid).toBe(true);
    expect(r.derived!.multiPilot).toBe(90);
    expect(r.derived!.singleEngine).toBe(0);
    expect(r.derived!.coPilot).toBe(90);
  });

  it("sums leg block times for a multi-flight entry of local flights", () => {
    const r = validateEntry(
      baseEntry({
        legs: [
          {
            departurePlace: "EGKB",
            departureTime: new Date("2026-05-25T09:00:00Z"),
            arrivalPlace: "EGKB",
            arrivalTime: new Date("2026-05-25T09:40:00Z"),
          },
          {
            departurePlace: "EGKB",
            departureTime: new Date("2026-05-25T10:00:00Z"),
            arrivalPlace: "EGKB",
            arrivalTime: new Date("2026-05-25T10:45:00Z"),
          },
        ],
        conditions: { night: 0, ifr: 0 },
      }),
    );
    expect(r.valid).toBe(true);
    expect(r.derived!.total).toBe(85);
    expect(r.derived!.isMultiFlight).toBe(true);
    expect(r.derived!.departurePlace).toBe("EGKB");
    expect(r.derived!.arrivalPlace).toBe("EGKB");
  });

  it("rejects night time exceeding total", () => {
    const r = validateEntry(baseEntry({ conditions: { night: 999, ifr: 0 } }));
    expect(r.valid).toBe(false);
    expect(r.issues.some((i) => i.field === "conditions.night")).toBe(true);
  });

  it("derives instructor time from the function and logs it as PIC too", () => {
    const onSeat = validateEntry(
      baseEntry({ function: { primary: "PIC", instructor: 0, instructorPosition: "PILOT_SEAT" } }),
    );
    expect(onSeat.valid).toBe(true);
    expect(onSeat.derived!.pic).toBe(90);
    expect(onSeat.derived!.instructor).toBe(90);
  });

  it("logs no instructor time for a plain PIC and ignores any supplied value", () => {
    const r = validateEntry(baseEntry({ function: { primary: "PIC", instructor: 999 } }));
    expect(r.valid).toBe(true);
    expect(r.derived!.instructor).toBe(0);
  });

  it("does not credit instructor time from the jump seat", () => {
    const r = validateEntry(
      baseEntry({
        aircraft: { makeModelVariant: "A320", registration: "G-EZAB", engineClass: "ME", multiPilot: true },
        function: { primary: "CO_PILOT", instructor: 0, instructorPosition: "JUMP_SEAT" },
      }),
    );
    expect(r.valid).toBe(true);
    expect(r.derived!.instructor).toBe(0);
  });

  it("requires a PIC name", () => {
    const r = validateEntry(baseEntry({ picName: "  " }));
    expect(r.valid).toBe(false);
    expect(r.issues.some((i) => i.field === "picName")).toBe(true);
  });

  it("rejects PIC time logged from the jump seat", () => {
    const r = validateEntry(
      baseEntry({ function: { primary: "PIC", instructor: 0, instructorPosition: "JUMP_SEAT" } }),
    );
    expect(r.valid).toBe(false);
    expect(r.issues.some((i) => i.field === "function.primary")).toBe(true);
  });

  it("logs a safety pilot's time only when they took control (FOCA 2.3.5)", () => {
    // Took control: only the explicit time in control is logged, as PIC (the old
    // behaviour credited the whole block time - review finding D7).
    const tookControl = validateEntry(
      baseEntry({ function: { primary: "SAFETY_PILOT", instructor: 0, tookControl: true, timeInControl: 25 } }),
    );
    expect(tookControl.valid).toBe(true);
    expect(tookControl.derived!.total).toBe(25);
    expect(tookControl.derived!.pic).toBe(25);
    expect(tookControl.derived!.ifr).toBeLessThanOrEqual(25);

    const missing = validateEntry(
      baseEntry({ function: { primary: "SAFETY_PILOT", instructor: 0, tookControl: true } }),
    );
    expect(missing.valid).toBe(false);
    expect(missing.issues.some((i) => i.field === "function.timeInControl")).toBe(true);

    const noControl = validateEntry(
      baseEntry({ function: { primary: "SAFETY_PILOT", instructor: 0, tookControl: false } }),
    );
    expect(noControl.valid).toBe(true);
    expect(noControl.derived!.total).toBe(0); // no creditable time
    expect(noControl.derived!.pic).toBe(0);
  });

  it("records the operating role", () => {
    const r = validateEntry(baseEntry({ operatingRole: "PILOT_MONITORING" }));
    expect(r.valid).toBe(true);
    expect(r.derived!.operatingRole).toBe("PILOT_MONITORING");
  });

  it("allows a launch method only for a sailplane", () => {
    const onAeroplane = validateEntry(baseEntry({ launchMethod: "WINCH" }));
    expect(onAeroplane.valid).toBe(false);
    expect(onAeroplane.issues.some((i) => i.field === "launchMethod")).toBe(true);

    const onSailplane = validateEntry(
      baseEntry({
        aircraft: { makeModelVariant: "ASK-21", registration: "G-GLID", engineClass: "SE", multiPilot: false, category: "SAILPLANE" },
        conditions: { night: 0, ifr: 0 },
        launchMethod: "WINCH",
      }),
    );
    expect(onSailplane.valid).toBe(true);
    expect(onSailplane.derived!.launchMethod).toBe("WINCH");
    expect(onSailplane.derived!.category).toBe("SAILPLANE");
  });

  it("logs a reduced flight time for a series of flights and caps the portions", () => {
    // 90-minute block (08:00-09:30); a series logged as 60 minutes.
    const r = validateEntry(baseEntry({ attributes: ["series_of_flights"], flightTimeMinutes: 60 }));
    expect(r.valid).toBe(true);
    expect(r.derived!.total).toBe(60);
    expect(r.derived!.singleEngine).toBe(60);
    expect(r.derived!.flightTimeMinutes).toBe(60);
    // IFR was the full 90 minutes; it is capped at the reduced total.
    expect(r.derived!.ifr).toBe(60);
  });

  it("rejects a reduced flight time without the series-of-flights attribute", () => {
    const r = validateEntry(baseEntry({ flightTimeMinutes: 60 }));
    expect(r.valid).toBe(false);
    expect(r.issues.some((i) => i.field === "flightTimeMinutes")).toBe(true);
  });

  it("rejects a flight time that exceeds the calculated block time", () => {
    const r = validateEntry(baseEntry({ attributes: ["series_of_flights"], flightTimeMinutes: 120 }));
    expect(r.valid).toBe(false);
    expect(r.issues.some((i) => i.field === "flightTimeMinutes")).toBe(true);
  });

  it("logs a cruise-relief co-pilot in the co-pilot column (AMC1 FCL.050)", () => {
    const r = validateEntry(
      baseEntry({
        aircraft: { makeModelVariant: "A320", registration: "G-EZAB", engineClass: "ME", multiPilot: true },
        function: { primary: "CRUISE_RELIEF", instructor: 0 },
      }),
    );
    expect(r.valid).toBe(true);
    expect(r.derived!.coPilot).toBe(r.derived!.total);
    expect(r.derived!.pic).toBe(0);
  });

  it("logs only the IFR portion of a Y/Z flight that changed rules in flight", () => {
    // 90-minute block; 40 minutes flown under IFR, marked as a Y/Z flight.
    const r = validateEntry(baseEntry({ attributes: ["yz_flight"], conditions: { night: 0, ifr: 40 } }));
    expect(r.valid).toBe(true);
    expect(r.derived!.ifr).toBe(40);
    expect(r.derived!.total).toBe(90);
  });

  // ---- Function-time rules (review findings D5-D9) ----
  const MPA = { makeModelVariant: "A320", registration: "G-EZAB", engineClass: "ME" as const, multiPilot: true };
  const GLIDER = { makeModelVariant: "ASK 21", registration: "HB-3XXX", engineClass: "SE" as const, multiPilot: false, category: "SAILPLANE" as const };
  const BALLOON = { makeModelVariant: "Cameron Z-90", registration: "HB-QXX", engineClass: "SE" as const, multiPilot: false, category: "BALLOON" as const };
  const fieldOf = (r: ReturnType<typeof validateEntry>) => r.issues.map((i) => i.field);

  it("D5: PICUS and co-pilot only on a multi-pilot aircraft", () => {
    for (const primary of ["PICUS", "CO_PILOT", "CRUISE_RELIEF"] as const) {
      const sp = validateEntry(baseEntry({ function: { primary, instructor: 0 } }));
      expect(sp.valid, primary).toBe(false);
      expect(fieldOf(sp)).toContain("function.primary");
      const mp = validateEntry(baseEntry({ aircraft: MPA, function: { primary, instructor: 0 } }));
      expect(mp.valid, primary).toBe(true);
    }
  });

  it("D5: no PICUS / co-pilot / SPIC / IFR on sailplanes and balloons", () => {
    for (const aircraft of [GLIDER, BALLOON]) {
      for (const primary of ["PICUS", "CO_PILOT", "SPIC"] as const) {
        const r = validateEntry(baseEntry({ aircraft, conditions: { night: 0, ifr: 0 }, function: { primary, instructor: 0 } }));
        expect(r.valid, `${aircraft.category} ${primary}`).toBe(false);
      }
      const ifr = validateEntry(baseEntry({ aircraft, conditions: { night: 0, ifr: 90 } }));
      expect(ifr.valid).toBe(false);
      expect(fieldOf(ifr)).toContain("conditions.ifr");
    }
  });

  it("D6: a supervising instructor logs no time (LOFT 2.3.2)", () => {
    const r = validateEntry(baseEntry({ function: { primary: "PIC", instructor: 0, instructorPosition: "SUPERVISING" } }));
    expect(r.valid).toBe(true);
    expect(r.derived!.total).toBe(0);
    expect(r.derived!.pic).toBe(0);
    expect(r.derived!.instructor).toBe(0);
    expect(r.derived!.ifr).toBe(0);
  });

  it("D6: DUAL (or another trainee capacity) cannot be combined with an instructor position", () => {
    for (const pos of ["PILOT_SEAT", "SUPERVISING", "EXAMINER", "JUMP_SEAT"] as const) {
      const r = validateEntry(baseEntry({ picName: "Jane Doe", function: { primary: "DUAL", instructor: 0, instructorPosition: pos } }));
      expect(r.valid, pos).toBe(false);
      expect(fieldOf(r)).toContain("function.instructorPosition");
    }
    const spic = validateEntry(baseEntry({ function: { primary: "SPIC", instructor: 0, instructorPosition: "PILOT_SEAT" } }));
    expect(spic.valid).toBe(false);
  });

  it("D6: an examiner in a pilot seat logs PIC and instructor time", () => {
    const r = validateEntry(baseEntry({ function: { primary: "PIC", instructor: 0, instructorPosition: "EXAMINER" } }));
    expect(r.valid).toBe(true);
    expect(r.derived!.pic).toBe(90);
    expect(r.derived!.instructor).toBe(90);
  });

  it("D7: time in control is capped by the block time and only for a safety pilot", () => {
    const over = validateEntry(baseEntry({ function: { primary: "SAFETY_PILOT", instructor: 0, tookControl: true, timeInControl: 91 } }));
    expect(over.valid).toBe(false);
    const notSafety = validateEntry(baseEntry({ function: { primary: "PIC", instructor: 0, timeInControl: 10 } }));
    expect(notSafety.valid).toBe(false);
    const noControl = validateEntry(baseEntry({ function: { primary: "SAFETY_PILOT", instructor: 0, tookControl: false, timeInControl: 10 } }));
    expect(noControl.valid).toBe(false);
  });

  it("D8: IFR time is validated server-side", () => {
    // Partial IFR on a single flight needs the Y/Z indication.
    const partial = validateEntry(baseEntry({ conditions: { night: 0, ifr: 30 } }));
    expect(partial.valid).toBe(false);
    expect(fieldOf(partial)).toContain("conditions.ifr");
    // A Y/Z flight must have a partial value.
    const yzFull = validateEntry(baseEntry({ attributes: ["yz_flight"], conditions: { night: 0, ifr: 90 } }));
    expect(yzFull.valid).toBe(false);
    // More than the block time is rejected.
    const tooMuch = validateEntry(baseEntry({ conditions: { night: 0, ifr: 91 } }));
    expect(tooMuch.valid).toBe(false);
    // A VFR flight is fine.
    expect(validateEntry(baseEntry({ conditions: { night: 0, ifr: 0 } })).valid).toBe(true);
  });

  it("D9: solo is PIC with no instructor and needs the instructor's countersignature", () => {
    const solo = validateEntry(baseEntry({ attributes: ["solo"] }));
    expect(solo.valid).toBe(true);
    expect(solo.derived!.signatureRequired).toBe(true);
    const dualSolo = validateEntry(baseEntry({ picName: "Jane Doe", attributes: ["solo"], function: { primary: "DUAL", instructor: 0 } }));
    expect(dualSolo.valid).toBe(false);
    const training = validateEntry(baseEntry({ attributes: ["training_flight"] }));
    expect(training.derived!.signatureRequired).toBe(true);
  });
});
