/**
 * Client-side civil twilight classification. Same math as src/domain/night.ts
 * on the server: the sun's elevation (NOAA solar-position equations) at the
 * aircraft's position, interpolated along the great circle between the
 * departure and arrival aerodromes; night = centre of the sun more than 6
 * degrees below the horizon. (The previous helper used one dawn/dusk pair per
 * UTC day, which was wrong wherever the local night straddles UTC midnight -
 * review finding D1.) Used to decide whether the Log-a-flight form should
 * expose a single "Landings" field or split it into day and night when the
 * flight crosses twilight.
 */

const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;
const CIVIL_TWILIGHT = -6;
const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;

export interface LatLon { latitude: number; longitude: number }

/** Solar elevation (degrees, geometric) at a UTC instant and position. */
export function solarElevation(ms: number, c: LatLon): number {
  const jd = ms / DAY_MS + 2440587.5;
  const T = (jd - 2451545.0) / 36525;
  const L0 = (((280.46646 + T * (36000.76983 + T * 0.0003032)) % 360) + 360) % 360;
  const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
  const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
  const Mr = M * RAD;
  const C =
    Math.sin(Mr) * (1.914602 - T * (0.004817 + 0.000014 * T)) +
    Math.sin(2 * Mr) * (0.019993 - 0.000101 * T) +
    Math.sin(3 * Mr) * 0.000289;
  const omega = 125.04 - 1934.136 * T;
  const lambda = (L0 + C - 0.00569 - 0.00478 * Math.sin(omega * RAD)) * RAD;
  const eps0 = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
  const eps = (eps0 + 0.00256 * Math.cos(omega * RAD)) * RAD;
  const decl = Math.asin(Math.sin(eps) * Math.sin(lambda));
  const y = Math.tan(eps / 2) ** 2;
  const L0r = L0 * RAD;
  const eqTime = 4 * DEG * (y * Math.sin(2 * L0r) - 2 * e * Math.sin(Mr) + 4 * e * y * Math.sin(Mr) * Math.cos(2 * L0r)
    - 0.5 * y * y * Math.sin(4 * L0r) - 1.25 * e * e * Math.sin(2 * Mr));
  const minutesOfDay = (((ms % DAY_MS) + DAY_MS) % DAY_MS) / MINUTE_MS;
  const tst = (((minutesOfDay + eqTime + 4 * c.longitude) % 1440) + 1440) % 1440;
  const ha = (tst / 4 - 180) * RAD;
  const lat = c.latitude * RAD;
  const cosZ = Math.sin(lat) * Math.sin(decl) + Math.cos(lat) * Math.cos(decl) * Math.cos(ha);
  return 90 - Math.acos(Math.max(-1, Math.min(1, cosZ))) * DEG;
}

/** Point a fraction of the way along the great circle from `a` to `b`. */
export function greatCirclePosition(a: LatLon, b: LatLon, f: number): LatLon {
  const v = (p: LatLon) => [Math.cos(p.latitude * RAD) * Math.cos(p.longitude * RAD), Math.cos(p.latitude * RAD) * Math.sin(p.longitude * RAD), Math.sin(p.latitude * RAD)];
  const va = v(a);
  const vb = v(b);
  const dot = Math.max(-1, Math.min(1, va[0]! * vb[0]! + va[1]! * vb[1]! + va[2]! * vb[2]!));
  const w = Math.acos(dot);
  if (w < 1e-9) return a;
  const s = Math.sin(w);
  const ka = Math.sin((1 - f) * w) / s;
  const kb = Math.sin(f * w) / s;
  const x = ka * va[0]! + kb * vb[0]!;
  const yv = ka * va[1]! + kb * vb[1]!;
  const z = ka * va[2]! + kb * vb[2]!;
  return { latitude: Math.atan2(z, Math.sqrt(x * x + yv * yv)) * DEG, longitude: Math.atan2(yv, x) * DEG };
}

/** True when the given UTC instant is night (sun below -6 deg) at the position. */
export function isNightAt(instant: Date, coords: LatLon | null | undefined): boolean {
  if (!coords) return false;
  return solarElevation(instant.getTime(), coords) < CIVIL_TWILIGHT;
}

/**
 * Convert a wall-clock string ("YYYY-MM-DDTHH:MM" or with seconds) interpreted
 * at a given IANA timezone into the corresponding UTC instant. Mirrors the
 * server-side zonedWallClockToUtc in src/domain/localTime.ts so the SPA's
 * day/night judgement matches what classifyLandings will compute on save when
 * the form is in local-time mode.
 */
const WALL_CLOCK = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

function offsetMs(timeZone: string, instantMs: number): number {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  const map: Record<string, string> = {};
  for (const p of dtf.formatToParts(new Date(instantMs))) {
    if (p.type !== "literal") map[p.type] = p.value;
  }
  const asUtc = Date.UTC(
    Number(map.year), Number(map.month) - 1, Number(map.day),
    Number(map.hour), Number(map.minute), Number(map.second),
  );
  return asUtc - instantMs;
}

export function zonedWallClockToUtc(wallClock: string, timeZone: string): Date | null {
  const m = WALL_CLOCK.exec(wallClock.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m;
  const guess = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s ?? "0"));
  let off = offsetMs(timeZone, guess);
  let utc = guess - off;
  const off2 = offsetMs(timeZone, utc);
  if (off2 !== off) utc = guess - off2;
  const result = new Date(utc);
  return Number.isNaN(result.getTime()) ? null : result;
}

/**
 * Whether the flight contains both day and night minutes, sampled once per
 * minute along the great-circle route exactly like the server does. When true
 * the form exposes two landing inputs; the server keeps the pilot's split as
 * long as the final landing falls in the bucket computed for the arrival.
 */
export function spansTwilight(
  departure: Date,
  arrival: Date,
  departureCoords: LatLon | null | undefined,
  arrivalCoords: LatLon | null | undefined,
): boolean {
  const from = departureCoords ?? arrivalCoords;
  const to = arrivalCoords ?? departureCoords;
  if (!from || !to) return false;
  const start = departure.getTime();
  const end = arrival.getTime();
  if (!(end > start)) return false;
  const n = Math.round((end - start) / MINUTE_MS);
  let day = false;
  let night = false;
  for (let i = 0; i < n && !(day && night); i++) {
    const frac = (i + 0.5) / n;
    if (solarElevation(start + frac * (end - start), greatCirclePosition(from, to, frac)) < CIVIL_TWILIGHT) night = true;
    else day = true;
  }
  return day && night;
}
