import { describe, it, expect } from "vitest";
import { nightMinutes, isNightAt, dayNightPattern } from "../src/domain/night.js";

// London Heathrow, used as a representative mid-latitude position.
const LONDON = { latitude: 51.47, longitude: -0.4543 };

describe("night time calculation (FOCA 2.3.4, EASA civil twilight)", () => {
  it("counts no night for a midday summer flight", () => {
    const dep = new Date(Date.UTC(2026, 5, 21, 11, 0));
    const arr = new Date(Date.UTC(2026, 5, 21, 12, 30));
    expect(nightMinutes(dep, arr, LONDON)).toBe(0);
  });

  it("counts a late-evening winter flight as all night", () => {
    const dep = new Date(Date.UTC(2026, 11, 21, 22, 0));
    const arr = new Date(Date.UTC(2026, 11, 21, 23, 0));
    expect(nightMinutes(dep, arr, LONDON)).toBe(60);
  });

  it("counts only the portion after dusk for a flight crossing into night", () => {
    // Winter dusk in London is around 16:30 UTC; an hour from 16:00 to 17:00 is
    // part day, part night, so night is greater than 0 and less than the hour.
    const dep = new Date(Date.UTC(2026, 11, 21, 16, 0));
    const arr = new Date(Date.UTC(2026, 11, 21, 17, 0));
    const n = nightMinutes(dep, arr, LONDON);
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThan(60);
  });

  it("returns zero when no position is known", () => {
    const dep = new Date(Date.UTC(2026, 11, 21, 22, 0));
    const arr = new Date(Date.UTC(2026, 11, 21, 23, 0));
    expect(nightMinutes(dep, arr, null)).toBe(0);
  });

  it("classifies a single instant as day or night for landing classification", () => {
    expect(isNightAt(new Date(Date.UTC(2026, 5, 21, 12, 0)), LONDON)).toBe(false); // summer midday
    expect(isNightAt(new Date(Date.UTC(2026, 11, 21, 22, 0)), LONDON)).toBe(true); // winter night
    expect(isNightAt(new Date(Date.UTC(2026, 11, 21, 22, 0)), null)).toBe(false); // unknown position
  });

  it("describes the day/night pattern of a flight", () => {
    // Summer midday: all day.
    expect(
      dayNightPattern(new Date(Date.UTC(2026, 5, 21, 11, 0)), new Date(Date.UTC(2026, 5, 21, 12, 30)), LONDON),
    ).toBe("D");
    // Winter late evening: all night.
    expect(
      dayNightPattern(new Date(Date.UTC(2026, 11, 21, 22, 0)), new Date(Date.UTC(2026, 11, 21, 23, 0)), LONDON),
    ).toBe("N");
    // Crossing winter dusk: day then night.
    expect(
      dayNightPattern(new Date(Date.UTC(2026, 11, 21, 16, 0)), new Date(Date.UTC(2026, 11, 21, 17, 0)), LONDON),
    ).toBe("D-N");
    // A long winter flight from afternoon to the next morning: day, night, day.
    expect(
      dayNightPattern(new Date(Date.UTC(2026, 11, 21, 15, 0)), new Date(Date.UTC(2026, 11, 22, 9, 0)), LONDON),
    ).toBe("D-N-D");
    // No position: unknown.
    expect(dayNightPattern(new Date(Date.UTC(2026, 11, 21, 16, 0)), new Date(Date.UTC(2026, 11, 21, 17, 0)), null)).toBeNull();
  });

  it("never reports more night than the length of the flight", () => {
    const dep = new Date(Date.UTC(2026, 0, 15, 21, 0));
    const arr = new Date(Date.UTC(2026, 0, 16, 6, 0));
    const total = (arr.getTime() - dep.getTime()) / 60_000;
    const n = nightMinutes(dep, arr, LONDON);
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThanOrEqual(total);
  });
});

// Regression cases for review finding D1/D2. Night is EASA night: the centre of
// the sun more than 6 degrees below the horizon at the aircraft's position. The
// old implementation looked only at the twilight window of the UTC day(s)
// touched at the departure aerodrome, which misclassified any place whose local
// night straddles UTC midnight.
const SYD = { latitude: -33.95, longitude: 151.18 };
const LAX = { latitude: 33.94, longitude: -118.41 };
const HNL = { latitude: 21.32, longitude: -157.92 };
const JFK = { latitude: 40.64, longitude: -73.78 };
const ZRH = { latitude: 47.46, longitude: 8.55 };
const LHR = { latitude: 51.47, longitude: -0.45 };
const NRT = { latitude: 35.77, longitude: 140.39 };
const LYR = { latitude: 78.25, longitude: 15.47 }; // Svalbard, inside the -6 deg polar circle
const at = (iso: string) => new Date(iso);

describe("night time - civil twilight at the aircraft position (D1/D2)", () => {
  it("Sydney 2025-06-21 22:00-23:00Z (08-09 local) has no night", () => {
    expect(nightMinutes(at("2025-06-21T22:00Z"), at("2025-06-21T23:00Z"), SYD, SYD)).toBe(0);
  });
  it("Los Angeles 2025-06-21 01:00-02:00Z (18-19 local) has no night", () => {
    expect(nightMinutes(at("2025-06-21T01:00Z"), at("2025-06-21T02:00Z"), LAX, LAX)).toBe(0);
  });
  it("Honolulu 2025-06-21 02:00-03:00Z (16-17 local) has no night and lands by day", () => {
    expect(nightMinutes(at("2025-06-21T02:00Z"), at("2025-06-21T03:00Z"), HNL, HNL)).toBe(0);
    expect(isNightAt(at("2025-06-21T03:00Z"), HNL)).toBe(false);
  });
  it("New York 2025-06-21: civil dusk is ~01:03Z (sunset ~00:31Z)", () => {
    // 00:10-00:50Z ends between sunset and the end of civil twilight, so it is
    // still day under the EASA definition (the review brief's "~19 min" assumed
    // night starts at sunset). 00:40-01:20Z has ~17 min after civil dusk.
    expect(nightMinutes(at("2025-06-21T00:10Z"), at("2025-06-21T00:50Z"), JFK, JFK)).toBe(0);
    const late = nightMinutes(at("2025-06-21T00:40Z"), at("2025-06-21T01:20Z"), JFK, JFK);
    expect(late).toBeGreaterThanOrEqual(15);
    expect(late).toBeLessThanOrEqual(19);
    expect(isNightAt(at("2025-06-21T01:20Z"), JFK)).toBe(true);
  });
  it("Zurich 2025-12-21 17:00-18:00Z is all night", () => {
    expect(nightMinutes(at("2025-12-21T17:00Z"), at("2025-12-21T18:00Z"), ZRH, ZRH)).toBe(60);
  });
  it("long-haul LHR->LAX follows the sun along the great circle", () => {
    // Leaving London at 11:00Z in December and flying west, the aircraft keeps
    // up with the daylight all the way to Los Angeles (14:00 local): no night,
    // although London itself is dark from ~16:40Z.
    expect(nightMinutes(at("2025-12-15T11:00Z"), at("2025-12-15T22:00Z"), LHR, LAX)).toBe(0);
    expect(nightMinutes(at("2025-12-15T11:00Z"), at("2025-12-15T22:00Z"), LHR)).toBeGreaterThan(300);
    // An evening departure arriving at 22:00 LA time is night throughout.
    expect(nightMinutes(at("2025-12-15T19:00Z"), at("2025-12-16T06:00Z"), LHR, LAX)).toBe(660);
  });
  it("a flight crossing midnight UTC is handled continuously", () => {
    // Zurich in June: 23:30-00:30Z is 01:30-02:30 local, deep night.
    expect(nightMinutes(at("2025-06-20T23:30Z"), at("2025-06-21T00:30Z"), ZRH, ZRH)).toBe(60);
    // LAX->HNL leaving 15:00 local in December, landing after Hawaiian dusk.
    const n = nightMinutes(at("2025-12-21T23:00Z"), at("2025-12-22T04:30Z"), LAX, HNL);
    expect(n).toBeGreaterThan(10);
    expect(n).toBeLessThan(40);
    expect(dayNightPattern(at("2025-12-21T23:00Z"), at("2025-12-22T04:30Z"), LAX, HNL)).toBe("D-N");
  });
  it("a date-line crossing (NRT->HNL) interpolates across the antimeridian", () => {
    // Departing Tokyo at 19:00 local, arriving Honolulu at 07:00 local: night
    // first, then the sunrise over the Pacific.
    const dep = at("2025-12-21T10:00Z");
    const arr = at("2025-12-21T17:00Z");
    const n = nightMinutes(dep, arr, NRT, HNL);
    expect(n).toBeGreaterThan(360);
    expect(n).toBeLessThan(420);
    expect(dayNightPattern(dep, arr, NRT, HNL)).toBe("N-D");
    expect(isNightAt(arr, HNL)).toBe(false);
  });
  it("polar night and polar day keep working", () => {
    expect(nightMinutes(at("2025-12-21T11:00Z"), at("2025-12-21T12:00Z"), LYR, LYR)).toBe(60);
    expect(nightMinutes(at("2025-06-21T23:00Z"), at("2025-06-22T01:00Z"), LYR, LYR)).toBe(0);
    expect(isNightAt(at("2025-12-21T12:00Z"), LYR)).toBe(true);
    expect(isNightAt(at("2025-06-22T00:00Z"), LYR)).toBe(false);
  });
  it("uses the known end when only one aerodrome has a position", () => {
    expect(nightMinutes(at("2025-12-21T17:00Z"), at("2025-12-21T18:00Z"), null, ZRH)).toBe(60);
  });
});
