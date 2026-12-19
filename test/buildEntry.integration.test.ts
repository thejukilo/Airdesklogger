/**
 * prepareFlightEntry against a real database: the aircraft reference is
 * authoritative (D4), local times are converted or refused (D3), night is
 * computed along the route (D2) and landings are classified per leg (D10).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { migrate } from "../src/db/migrate.js";
import { closePool } from "../src/db/pool.js";
import { upsertAirport, upsertAircraft } from "../src/db/referenceRepository.js";
import { prepareFlightEntry } from "../src/http/buildEntry.js";

const hasDb = Boolean(process.env.DATABASE_URL || process.env.PGHOST);
const reg = () => `HB-${Math.random().toString(36).slice(2, 5).toUpperCase()}`;

function body(registration: string, legs: Array<[string, string, string, string]>, over: Record<string, unknown> = {}) {
  return {
    aircraft: { makeModelVariant: "client says", registration, engineClass: "SE", multiPilot: false },
    legs: legs.map(([dp, dt, ap, at]) => ({ departurePlace: dp, departureTime: dt, arrivalPlace: ap, arrivalTime: at })),
    picName: "SELF",
    landings: { day: legs.length, night: 0 },
    conditions: { night: 0, ifr: 0 },
    function: { primary: "PIC", instructor: 0 },
    remarks: "",
    ...over,
  };
}

describe.skipIf(!hasDb)("prepareFlightEntry (integration)", () => {
  beforeAll(async () => {
    await migrate();
    await upsertAirport({ icao: "LSZH", name: "Zurich", latitude: 47.4647, longitude: 8.5492 });
    await upsertAirport({ icao: "LSGG", name: "Geneva", latitude: 46.2381, longitude: 6.1089 });
    await upsertAirport({ icao: "LSZB", name: "Bern", latitude: 46.9141, longitude: 7.4971 });
    await upsertAirport({ icao: "XNOC", name: "No coordinates" });
  });
  afterAll(async () => {
    await closePool();
  });

  it("D4: engine class and pilot mode come from the aircraft reference, not the client", async () => {
    const twin = reg();
    await upsertAircraft({ registration: twin, model: "Piper PA-34", category: "AEROPLANE", engineCount: 2, multiPilot: false });
    const r = await prepareFlightEntry(body(twin, [["LSZH", "2026-03-01T09:00:00Z", "LSGG", "2026-03-01T10:00:00Z"]]), randomUUID());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.input.aircraft.engineClass).toBe("ME");
    expect(r.input.aircraft.makeModelVariant).toBe("Piper PA-34");
    expect(r.derived.multiEngine).toBe(60);
    expect(r.derived.singleEngine).toBe(0);

    const mpa = reg();
    await upsertAircraft({ registration: mpa, model: "Airbus A320", category: "AEROPLANE", engineCount: 2, multiPilot: true });
    const m = await prepareFlightEntry(
      body(mpa, [["LSZH", "2026-03-02T09:00:00Z", "LSGG", "2026-03-02T10:00:00Z"]], { function: { primary: "CO_PILOT", instructor: 0 } }),
      randomUUID(),
    );
    expect(m.ok).toBe(true);
    if (m.ok) expect(m.derived.multiPilot).toBe(60);

    // Co-pilot on a single-pilot aircraft is refused even if the client claims multi-pilot.
    const single = reg();
    await upsertAircraft({ registration: single, model: "Cessna 172", category: "AEROPLANE", engineCount: 1 });
    const lie = await prepareFlightEntry(
      body(single, [["LSZH", "2026-03-03T09:00:00Z", "LSGG", "2026-03-03T10:00:00Z"]], {
        aircraft: { makeModelVariant: "x", registration: single, engineClass: "ME", multiPilot: true },
        function: { primary: "CO_PILOT", instructor: 0 },
      }),
      randomUUID(),
    );
    expect(lie.ok).toBe(false);

    // A powered aircraft without a known engine count cannot be logged.
    const unknown = reg();
    await upsertAircraft({ registration: unknown, model: "Mystery", category: "AEROPLANE" });
    const u = await prepareFlightEntry(body(unknown, [["LSZH", "2026-03-04T09:00:00Z", "LSGG", "2026-03-04T10:00:00Z"]]), randomUUID());
    expect(u.ok).toBe(false);
    if (!u.ok) expect(JSON.stringify(u.body)).toContain("aircraft.engineClass");
  });

  it("D3: local times are converted to UTC, or refused when no time zone is known", async () => {
    const r1 = reg();
    await upsertAircraft({ registration: r1, model: "Cessna 172", category: "AEROPLANE", engineCount: 1 });
    // 18:00-19:00 local in Zurich on 21 Dec is 17:00-18:00Z: all night.
    const ok = await prepareFlightEntry(
      { ...body(r1, [["LSZH", "2025-12-21T18:00", "LSZB", "2025-12-21T19:00"]]), timeZone: "LOCAL" },
      randomUUID(),
    );
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    expect(ok.input.legs[0]!.departureTime.toISOString()).toBe("2025-12-21T17:00:00.000Z");
    expect(ok.derived.enteredInLocalTime).toBe(true);
    expect(ok.derived.timesLocal).toBeUndefined();
    expect(ok.derived.night).toBe(60);

    // ZZZZ / an aerodrome without coordinates has no time zone: refuse.
    const zzzz = await prepareFlightEntry(
      { ...body(r1, [["LSZH", "2025-12-22T10:00", "ZZZZ", "2025-12-22T11:00"]]), timeZone: "LOCAL", legs: [{ departurePlace: "LSZH", departureTime: "2025-12-22T10:00", arrivalPlace: "ZZZZ", arrivalPlaceName: "Field", arrivalTime: "2025-12-22T11:00" }] },
      randomUUID(),
    );
    expect(zzzz.ok).toBe(false);
    if (!zzzz.ok) expect(JSON.stringify(zzzz.body)).toContain("Enter the block times in UTC");

    // Import "store in local time": the stored instants stay true UTC, so the
    // night time is computed on the real times (it used to be computed on
    // local wall-clock stored as if it were UTC).
    const imp = await prepareFlightEntry(
      body(r1, [["LSZH", "2025-12-23T15:30:00Z", "LSZB", "2025-12-23T16:30:00Z"]]),
      randomUUID(),
      { importPrefs: { sourceTimeZone: "UTC", storeTimeZone: "LOCAL", tmgCategory: "AEROPLANE" } },
    );
    expect(imp.ok).toBe(true);
    if (!imp.ok) return;
    expect(imp.input.legs[0]!.departureTime.toISOString()).toBe("2025-12-23T15:30:00.000Z");
    expect(imp.derived.enteredInLocalTime).toBe(true);
    // Zurich civil dusk on 23 Dec is ~16:25Z: roughly 5 of the 60 minutes are night.
    expect(imp.derived.night).toBeGreaterThan(0);
    expect(imp.derived.night).toBeLessThan(15);
  });

  it("D10: landings are classified at each leg's own arrival", async () => {
    const r1 = reg();
    await upsertAircraft({ registration: r1, model: "Cessna 172", category: "AEROPLANE", engineCount: 1 });
    // A series of two local flights: leg 1 lands at 15:40Z (day), leg 2 at
    // 17:00Z (night) on 21 Dec at Zurich (civil dusk ~16:25Z).
    const twoLegs = body(r1, [
      ["LSZH", "2025-12-21T15:00:00Z", "LSZH", "2025-12-21T15:40:00Z"],
      ["LSZH", "2025-12-21T16:00:00Z", "LSZH", "2025-12-21T17:00:00Z"],
    ]);
    const r = await prepareFlightEntry(twoLegs, randomUUID());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.derived.dayLandings).toBe(1);
    expect(r.derived.nightLandings).toBe(1); // previously 0 day / 2 night
    expect(r.derived.dayNightPattern).toBe("D-N");

    // A single leg crossing dusk with 4 landings: the final one is at night;
    // the pilot's split (3 day / 1 night) is consistent and kept.
    const series = body(r1, [["LSZH", "2025-12-22T15:30:00Z", "LSZH", "2025-12-22T17:00:00Z"]], {
      landings: { day: 3, night: 1 },
      attributes: ["series_of_flights"],
    });
    const s = await prepareFlightEntry(series, randomUUID());
    expect(s.ok).toBe(true);
    if (s.ok) expect([s.derived.dayLandings, s.derived.nightLandings]).toEqual([3, 1]);

    // An inconsistent split (all day although the final landing is at night)
    // is not trusted: the final landing is night and the extras are apportioned.
    const wrong = await prepareFlightEntry({ ...series, landings: { day: 4, night: 0 } }, randomUUID());
    expect(wrong.ok).toBe(true);
    if (wrong.ok) {
      expect(wrong.derived.nightLandings).toBeGreaterThanOrEqual(1);
      expect(wrong.derived.dayLandings + wrong.derived.nightLandings).toBe(4);
    }

    // A daytime flight cannot carry night landings.
    const day = await prepareFlightEntry(
      body(r1, [["LSZH", "2025-12-24T10:00:00Z", "LSZH", "2025-12-24T11:00:00Z"]], { landings: { day: 0, night: 3 } }),
      randomUUID(),
    );
    expect(day.ok).toBe(true);
    if (day.ok) expect([day.derived.dayLandings, day.derived.nightLandings]).toEqual([3, 0]);
  });
});
