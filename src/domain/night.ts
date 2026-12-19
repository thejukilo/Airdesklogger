/**
 * Night time, computed rather than typed (FOCA GM/INFO "Accepted Logbook
 * Formats" 2.3.4 requires time values to be calculated automatically).
 *
 * EASA night (Regulation (EU) No 965/2012 Annex I, "night") is the period
 * between the end of evening civil twilight and the beginning of morning civil
 * twilight, i.e. when the geometric centre of the sun is more than 6 degrees
 * below the horizon. Whether it is night therefore depends on the instant AND
 * on where the aircraft is at that instant.
 *
 * Earlier versions computed one dawn/dusk pair per UTC calendar day at the
 * departure aerodrome. That is wrong whenever the local night straddles UTC
 * midnight (e.g. the Americas or Australia: a Sydney flight at 22-23Z in June
 * was counted as 60 min of night although it is 08-09 local) and it ignored the
 * aircraft's movement. This module instead evaluates the sun's elevation
 * directly (NOAA solar-position algorithm, accuracy ~0.01 deg, far better than
 * the 1-minute sampling resolution) at the aircraft's estimated position, which
 * is interpolated along the great circle from the departure to the arrival
 * aerodrome in proportion to elapsed time. The leg is sampled once per minute
 * (at the middle of each minute), so the night figure is a whole number of
 * minutes that can never exceed the (rounded) block time of the leg. Polar day
 * and polar night fall out naturally: the elevation simply never crosses -6.
 */

const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;
/** Civil twilight: the centre of the sun 6 degrees below the horizon. */
export const CIVIL_TWILIGHT_ELEVATION = -6;
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

export interface LatLon {
  latitude: number;
  longitude: number;
}

/**
 * Elevation of the centre of the sun above the (geometric) horizon, in degrees,
 * at a UTC instant and position. NOAA "General Solar Position" equations
 * (Meeus, Astronomical Algorithms, low-precision series); no refraction, since
 * the civil-twilight definition uses the geometric position.
 */
export function solarElevation(instant: Date | number, coords: LatLon): number {
  const ms = typeof instant === "number" ? instant : instant.getTime();
  const jd = ms / DAY_MS + 2440587.5;
  const T = (jd - 2451545.0) / 36525; // Julian centuries since J2000.0

  const L0 = (((280.46646 + T * (36000.76983 + T * 0.0003032)) % 360) + 360) % 360; // mean longitude
  const M = 357.52911 + T * (35999.05029 - 0.0001537 * T); // mean anomaly
  const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T); // orbit eccentricity
  const Mr = M * RAD;
  const C =
    Math.sin(Mr) * (1.914602 - T * (0.004817 + 0.000014 * T)) +
    Math.sin(2 * Mr) * (0.019993 - 0.000101 * T) +
    Math.sin(3 * Mr) * 0.000289; // equation of centre
  const trueLong = L0 + C;
  const omega = 125.04 - 1934.136 * T;
  const lambda = (trueLong - 0.00569 - 0.00478 * Math.sin(omega * RAD)) * RAD; // apparent longitude
  const eps0 = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
  const eps = (eps0 + 0.00256 * Math.cos(omega * RAD)) * RAD; // corrected obliquity
  const decl = Math.asin(Math.sin(eps) * Math.sin(lambda));

  // Equation of time, in minutes.
  const y = Math.tan(eps / 2) ** 2;
  const L0r = L0 * RAD;
  const eqTime =
    4 *
    DEG *
    (y * Math.sin(2 * L0r) -
      2 * e * Math.sin(Mr) +
      4 * e * y * Math.sin(Mr) * Math.cos(2 * L0r) -
      0.5 * y * y * Math.sin(4 * L0r) -
      1.25 * e * e * Math.sin(2 * Mr));

  const minutesOfDay = (((ms % DAY_MS) + DAY_MS) % DAY_MS) / MINUTE_MS;
  const trueSolarMinutes = (((minutesOfDay + eqTime + 4 * coords.longitude) % 1440) + 1440) % 1440;
  const hourAngle = (trueSolarMinutes / 4 - 180) * RAD;

  const lat = coords.latitude * RAD;
  const cosZenith = Math.sin(lat) * Math.sin(decl) + Math.cos(lat) * Math.cos(decl) * Math.cos(hourAngle);
  return 90 - Math.acos(Math.max(-1, Math.min(1, cosZenith))) * DEG;
}

/**
 * The point a fraction (0..1) of the way along the great circle from `from` to
 * `to` (spherical linear interpolation). Handles the antimeridian and the poles
 * because it works on unit vectors rather than on raw lat/lon.
 */
export function greatCirclePosition(from: LatLon, to: LatLon, fraction: number): LatLon {
  const toVec = (p: LatLon): [number, number, number] => {
    const la = p.latitude * RAD;
    const lo = p.longitude * RAD;
    return [Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)];
  };
  const a = toVec(from);
  const b = toVec(to);
  const dot = Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
  const omega = Math.acos(dot);
  if (omega < 1e-9) return { latitude: from.latitude, longitude: from.longitude };
  const s = Math.sin(omega);
  const wa = Math.sin((1 - fraction) * omega) / s;
  const wb = Math.sin(fraction * omega) / s;
  const x = wa * a[0] + wb * b[0];
  const yv = wa * a[1] + wb * b[1];
  const z = wa * a[2] + wb * b[2];
  return {
    latitude: Math.atan2(z, Math.sqrt(x * x + yv * yv)) * DEG,
    longitude: Math.atan2(yv, x) * DEG,
  };
}

/**
 * Whether a single instant falls in night (sun more than 6 degrees below the
 * horizon) at a position. Used to classify a landing as day or night at the
 * arrival aerodrome and arrival time of the leg. Returns false when no position
 * is known.
 */
export function isNightAt(instant: Date, coords: LatLon | null | undefined): boolean {
  if (!coords) return false;
  return solarElevation(instant, coords) < CIVIL_TWILIGHT_ELEVATION;
}

/** The known track of one leg; either end may be unknown (ZZZZ, free text). */
export interface LegTrack {
  departureTime: Date;
  arrivalTime: Date;
  from: LatLon | null | undefined;
  to: LatLon | null | undefined;
}

/**
 * One boolean per whole minute of the leg (true = night), sampled at the middle
 * of each minute at the interpolated position. Null when neither end of the leg
 * has a known position. When only one end is known, that position is used for
 * the whole leg (the best available estimate).
 */
function legSamples(leg: LegTrack): boolean[] | null {
  const from = leg.from ?? leg.to ?? null;
  const to = leg.to ?? leg.from ?? null;
  if (!from || !to) return null;
  const start = leg.departureTime.getTime();
  const end = leg.arrivalTime.getTime();
  if (!(end > start)) return [];
  const n = Math.round((end - start) / MINUTE_MS);
  const out: boolean[] = new Array<boolean>(n);
  const span = end - start;
  for (let i = 0; i < n; i++) {
    const frac = (i + 0.5) / n;
    const t = start + frac * span;
    const pos = greatCirclePosition(from, to, frac);
    out[i] = solarElevation(t, pos) < CIVIL_TWILIGHT_ELEVATION;
  }
  return out;
}

function patternOf(samples: readonly boolean[]): string {
  const seq: string[] = [];
  for (const s of samples) {
    const v = s ? "N" : "D";
    if (seq[seq.length - 1] !== v) seq.push(v);
  }
  return seq.join("-");
}

/**
 * Minutes of the leg [departure, arrival] that fall in night. `from`/`to` are
 * the departure and arrival positions; when `to` is omitted the departure
 * position is used for the whole leg. Returns 0 when no position is known.
 */
export function nightMinutes(
  departure: Date,
  arrival: Date,
  from: LatLon | null | undefined,
  to?: LatLon | null,
): number {
  const samples = legSamples({ departureTime: departure, arrivalTime: arrival, from, to: to === undefined ? from : to });
  return samples ? samples.filter(Boolean).length : 0;
}

/**
 * The day/night pattern of a leg as a dash-joined sequence of D and N segments
 * (e.g. "D", "N", "D-N", "N-D-N"), from the same per-minute samples as
 * nightMinutes so the two always agree. Null when the position is unknown.
 */
export function dayNightPattern(
  departure: Date,
  arrival: Date,
  from: LatLon | null | undefined,
  to?: LatLon | null,
): string | null {
  const samples = legSamples({ departureTime: departure, arrivalTime: arrival, from, to: to === undefined ? from : to });
  if (!samples || samples.length === 0) return null;
  return patternOf(samples);
}

export interface LegNightInfo {
  /** Night minutes on this leg. */
  night: number;
  /** Whether any minute of the leg is day / night. */
  anyDay: boolean;
  anyNight: boolean;
  /** False when neither end of the leg has a known position. */
  known: boolean;
}

export interface LegsNight {
  /** Total night minutes over all legs (ground time between legs excluded). */
  nightMinutes: number;
  /** Day/night pattern over the airborne legs, or null if any leg has no position. */
  pattern: string | null;
  legs: LegNightInfo[];
}

/** Night time and day/night pattern for a whole (possibly multi-leg) entry. */
export function computeLegsNight(legs: readonly LegTrack[]): LegsNight {
  let total = 0;
  let allKnown = true;
  const all: boolean[] = [];
  const perLeg: LegNightInfo[] = [];
  for (const leg of legs) {
    const s = legSamples(leg);
    if (!s) {
      allKnown = false;
      perLeg.push({ night: 0, anyDay: false, anyNight: false, known: false });
      continue;
    }
    const n = s.filter(Boolean).length;
    total += n;
    for (const v of s) all.push(v);
    perLeg.push({ night: n, anyDay: n < s.length, anyNight: n > 0, known: true });
  }
  return {
    nightMinutes: total,
    pattern: allKnown && all.length > 0 ? patternOf(all) : null,
    legs: perLeg,
  };
}
