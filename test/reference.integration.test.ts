/**
 * Integration test for the reference databases and the reference validation
 * (FOCA 2.3.2, 2.3.3). Skipped unless a database connection is configured.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { migrate } from "../src/db/migrate.js";
import { closePool } from "../src/db/pool.js";
import {
  upsertAirport,
  airportExists,
  upsertAircraft,
  getAircraftForFlight,
  upsertFstdDevice,
  fstdDeviceExists,
  upsertIcaoTypes,
  getIcaoType,
} from "../src/db/referenceRepository.js";
import { validateFlightReferences, validateFstdReferences } from "../src/http/validateReferences.js";
import type { FlightEntryInput, FstdSessionInput } from "../src/domain/types.js";

const hasDb = Boolean(process.env.DATABASE_URL || process.env.PGHOST);
const reg = () => `G-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

function flight(registration: string, dep: string, arr: string): FlightEntryInput {
  return {
    pilotId: "p1",
    aircraft: { makeModelVariant: "C172", registration, engineClass: "SE", multiPilot: false },
    legs: [
      {
        departurePlace: dep,
        departureTime: new Date("2026-05-25T08:00:00Z"),
        arrivalPlace: arr,
        arrivalTime: new Date("2026-05-25T09:00:00Z"),
      },
    ],
    picName: "SELF",
    landings: { day: 1, night: 0 },
    conditions: { night: 0, ifr: 0 },
    function: { primary: "PIC", instructor: 0 },
    remarks: "",
  };
}

describe.skipIf(!hasDb)("reference data and validation (integration)", () => {
  beforeAll(async () => {
    await migrate();
  });
  afterAll(async () => {
    await closePool();
  });

  it("stores and looks up airports", async () => {
    await upsertAirport({ icao: "EGKB", name: "London Biggin Hill" });
    expect(await airportExists("EGKB")).toBe(true);
    expect(await airportExists("egkb")).toBe(true); // normalised
    expect(await airportExists("ZZZZ")).toBe(false);
  });

  it("returns the aircraft record valid at the flight date", async () => {
    const registration = reg();
    await upsertAircraft({ registration, model: "Cessna 172S", category: "AEROPLANE", validFrom: "2020-01-01" });
    const found = await getAircraftForFlight(registration, "2026-05-25");
    expect(found?.model).toBe("Cessna 172S");
    expect(await getAircraftForFlight(registration, "2019-01-01")).toBeNull();
  });

  it("accepts a flight whose airports and aircraft are known, plus ZZZZ", async () => {
    const registration = reg();
    await upsertAirport({ icao: "EGKB", name: "Biggin Hill" });
    // The engine count is required now: SE/ME comes from the reference (D4).
    await upsertAircraft({ registration, model: "C172", category: "AEROPLANE", engineCount: 1 });
    expect(await validateFlightReferences(flight(registration, "EGKB", "EGKB"))).toEqual([]);
    // ZZZZ (no-location indicator) is allowed without being in the database.
    expect(await validateFlightReferences(flight(registration, "EGKB", "ZZZZ"))).toEqual([]);
  });

  it("rejects an unknown ICAO and an unknown aircraft", async () => {
    const registration = reg(); // never inserted
    const issues = await validateFlightReferences(flight(registration, "EGKB", "XXXX"));
    const fields = issues.map((i) => i.field);
    expect(fields).toContain("legs.place"); // XXXX not in DB
    expect(fields).toContain("aircraft.registration"); // not registered
  });

  it("rejects a flight logged under the wrong category for its registration", async () => {
    const registration = reg();
    await upsertAirport({ icao: "EGKB", name: "Biggin Hill" });
    await upsertAircraft({ registration, model: "Cessna 172S", category: "AEROPLANE" });
    const asBalloon = flight(registration, "EGKB", "EGKB");
    asBalloon.aircraft.category = "BALLOON";
    const issues = await validateFlightReferences(asBalloon);
    expect(issues.map((i) => i.field)).toContain("aircraft.category");
  });

  it("classifies an ICAO type designator, including a dual-category motor-glider", async () => {
    await upsertIcaoTypes([
      { code: "EC35", description: "Helicopter", role: "Helicopter", engineType: "Turboprop", engineCount: 2 },
      { code: "BALL", description: "Balloon", role: "Balloon", engineType: null, engineCount: null },
      { code: "DIMO", description: "Landplane", role: "Motor-Glider", engineType: "Piston", engineCount: 1 },
    ]);
    const heli = await getIcaoType("ec35"); // case-insensitive
    expect(heli).toMatchObject({ category: "HELICOPTER", description: "Helicopter", engineCount: 2 });
    expect(heli?.allowedCategories).toEqual(["HELICOPTER"]);
    expect((await getIcaoType("BALL"))?.category).toBe("BALLOON");
    const tmg = await getIcaoType("DIMO");
    expect(tmg?.category).toBe("AEROPLANE");
    expect(tmg?.allowedCategories).toEqual(["AEROPLANE", "SAILPLANE"]);
    expect(await getIcaoType("NOPE")).toBeNull();
  });

  it("validates FSTD devices against the reference database", async () => {
    const qual = `Q-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
    const fstd: FstdSessionInput = {
      pilotId: "p1",
      deviceType: "B737-800",
      qualificationNumber: qual,
      instruction: "OPC",
      date: new Date("2026-05-25T16:00:00Z"),
      totalMinutes: 200,
      remarks: "",
    };
    expect((await validateFstdReferences(fstd)).length).toBe(1); // not yet known
    await upsertFstdDevice({ qualificationNumber: qual, deviceKind: "FFS", level: "D" });
    expect(await fstdDeviceExists(qual)).toBe(true);
    expect(await validateFstdReferences(fstd)).toEqual([]);
  });
});
