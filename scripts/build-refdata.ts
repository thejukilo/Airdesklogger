/**
 * Builds the bundled offline reference data for the client (airports, aircraft).
 *
 * The iOS/Android app ships these so the Log-a-flight form can resolve airport
 * names and coordinates and prefill aircraft by registration with no network.
 * To guarantee an entry created offline validates identically when it syncs, the
 * data is produced with the SAME server parsers that seed the reference database
 * (fromOurAirportsCsv, fromAircraftCsv, enrichFromIcaoTypes, fromIcaoTypesCsv),
 * and the per-registration enrichment mirrors the /reference/aircraft handler.
 *
 * Output (web/public/refdata/, served as static assets, bundled into the app):
 *   airports.json  { version, rows: [[icao,name,country,lat,lon,tz], ...] }
 *   aircraft.json  { version, rows: [[reg,model,icaoType,cat,engType,engCount,mp,balloon,subtype,allowed], ...] }
 *   manifest.json  { version, airports, aircraft, builtAt }
 * Categories are encoded as single letters (A/H/S/B) and allowed as a string
 * (e.g. "AS") to keep the files small; the client decodes them.
 *
 * Usage:
 *   tsx scripts/build-refdata.ts [path-to-ourairports-airports.csv]
 * With no path the OurAirports CSV is fetched (the same source the server uses).
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fromOurAirportsCsv } from "../src/db/seedAirports.js";
import { fromAircraftCsv, enrichFromIcaoTypes, type IcaoModelInfo } from "../src/db/seedAircraft.js";
import { fromIcaoTypesCsv } from "../src/db/seedIcaoTypes.js";
import { allowedCategoriesForType } from "../src/data/icaoTypes.js";
import { timezoneAt } from "../src/http/timezone.js";
import type { AircraftRecord } from "../src/db/referenceRepository.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const dataDir = join(root, "src", "data");
const outDir = join(root, "web", "public", "refdata");

const OURAIRPORTS_URL = "https://davidmegginson.github.io/ourairports-data/airports.csv";
const GENERIC_CODES = new Set(["GLID", "BALL"]);

type Category = AircraftRecord["category"];
const CAT_LETTER: Record<Category, string> = { AEROPLANE: "A", HELICOPTER: "H", SAILPLANE: "S", BALLOON: "B" };

/** Richer per-type info: enrichment needs aircraftModel/engineCount/allowedCategories; display needs the rest. */
interface TypeInfo extends IcaoModelInfo {
  description: string;
  engineType: string | null;
}

async function readAirportsCsv(): Promise<string> {
  const argPath = process.argv[2];
  if (argPath && existsSync(argPath)) return readFileSync(argPath, "utf8");
  const res = await fetch(OURAIRPORTS_URL, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`Could not fetch OurAirports (${res.status}).`);
  return res.text();
}

function buildTypeMap(): Map<string, TypeInfo> {
  const seeds = fromIcaoTypesCsv(readFileSync(join(dataDir, "icaoTypes.csv"), "utf8"));
  const map = new Map<string, TypeInfo>();
  for (const s of seeds) {
    map.set(s.code, {
      aircraftModel: s.aircraftModel,
      engineCount: s.engineCount,
      allowedCategories: allowedCategoriesForType(s.description, s.role),
      description: s.description,
      engineType: s.engineType,
    });
  }
  return map;
}

function buildAircraftRows(typeMap: Map<string, TypeInfo>): (string | number)[][] {
  // Load the national registers. A later source overrides an earlier one on the
  // same registration, so the Swiss register (authoritative for HB-) wins.
  const byReg = new Map<string, AircraftRecord>();
  for (const file of ["aircraftEurope.csv", "aircraftSwiss.csv"]) {
    const path = join(dataDir, file);
    if (!existsSync(path)) continue;
    for (const rec of fromAircraftCsv(readFileSync(path, "utf8"))) byReg.set(rec.registration, rec);
  }
  const records = enrichFromIcaoTypes([...byReg.values()], typeMap);

  const rows: (string | number)[][] = [];
  for (const rec of records) {
    let subtype = "";
    let allowed: Category[] = [rec.category];
    let model = rec.model;
    const code = rec.icaoType?.trim().toUpperCase();
    if (code) {
      const info = typeMap.get(code);
      if (info) {
        subtype = info.description ?? "";
        if (info.allowedCategories?.length) allowed = info.allowedCategories;
        const generic = GENERIC_CODES.has(code);
        if (!generic && info.aircraftModel) model = info.aircraftModel;
      }
    }
    rows.push([
      rec.registration,
      model,
      rec.icaoType ?? "",
      CAT_LETTER[rec.category],
      rec.engineType ?? "",
      rec.engineCount ?? 0,
      rec.multiPilot ? 1 : 0,
      rec.balloonGroup ?? "",
      subtype,
      allowed.map((c) => CAT_LETTER[c]).join(""),
    ]);
  }
  rows.sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  return rows;
}

function buildAirportRows(csv: string): (string | number)[][] {
  const airports = fromOurAirportsCsv(csv);
  const rows: (string | number)[][] = [];
  for (const a of airports) {
    const lat = a.latitude ?? "";
    const lon = a.longitude ?? "";
    const tz = a.latitude != null && a.longitude != null ? timezoneAt(a.latitude, a.longitude) ?? "" : "";
    rows.push([a.icao, a.name, a.country ?? "", lat, lon, tz]);
  }
  rows.sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  return rows;
}

function versionOf(...parts: unknown[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 12);
}

async function main(): Promise<void> {
  mkdirSync(outDir, { recursive: true });
  const typeMap = buildTypeMap();
  const aircraft = buildAircraftRows(typeMap);
  const airports = buildAirportRows(await readAirportsCsv());
  const version = versionOf(airports.length, aircraft.length, airports[0], aircraft[0], airports.at(-1), aircraft.at(-1));

  writeFileSync(join(outDir, "airports.json"), JSON.stringify({ version, rows: airports }));
  writeFileSync(join(outDir, "aircraft.json"), JSON.stringify({ version, rows: aircraft }));
  writeFileSync(
    join(outDir, "manifest.json"),
    JSON.stringify({ version, airports: airports.length, aircraft: aircraft.length, builtAt: new Date().toISOString() }, null, 2) + "\n",
  );
  console.log(`refdata ${version}: ${airports.length} airports, ${aircraft.length} aircraft -> ${outDir}`);
}

main().catch((err) => {
  console.error("build-refdata failed:", err);
  process.exitCode = 1;
});
