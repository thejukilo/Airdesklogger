import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { extractCapzlogPdf, type CapzlogTextItem } from "../src/import/capzlogPdf.js";
import { mapCapzlogPdfRows } from "../src/http/capzlog.js";

// Positioned text items captured from a real capzlog "Airplane Flights Report"
// PDF (27 flights). The report prints its own totals, which we assert against.
const here = dirname(fileURLToPath(import.meta.url));
const items = JSON.parse(
  readFileSync(join(here, "fixtures/capzlog-airplane-items.json"), "utf8"),
) as CapzlogTextItem[];

const blockMinutes = (iso1: string, iso2: string) =>
  Math.round((Date.parse(iso2) - Date.parse(iso1)) / 60000);

describe("capzlog Airplane PDF import", () => {
  const extract = extractCapzlogPdf(items);

  it("detects the airplane report and extracts all 27 flights", () => {
    expect(extract.report).toBe("airplane");
    expect(extract.rows.length).toBe(27);
    expect(extract.holder).toBe("Lode Van de Velde");
  });

  it("maps every row to a valid flight entry with no issues", () => {
    const mapped = mapCapzlogPdfRows(extract.rows, {});
    expect(mapped).toHaveLength(27);
    expect(mapped.every((r) => r.ok)).toBe(true);
    expect(mapped.every((r) => r.kind === "FLIGHT")).toBe(true);
  });

  it("reproduces the totals the report prints (block 20:59, 85 landings, all Dual)", () => {
    const mapped = mapCapzlogPdfRows(extract.rows, {});
    const totalBlock = mapped.reduce((s, r) => {
      const leg = r.entry!.legs[0];
      return s + blockMinutes(leg.departureTime, leg.arrivalTime);
    }, 0);
    const totalLandings = mapped.reduce((s, r) => s + r.entry!.landings.day, 0);
    expect(totalBlock).toBe(20 * 60 + 59); // 20:59 = 1259 min
    expect(totalLandings).toBe(85);
    expect(mapped.every((r) => r.entry!.function.primary === "DUAL")).toBe(true);
  });

  it("maps aircraft, route, times and PIC correctly on the first flight", () => {
    const e = mapCapzlogPdfRows(extract.rows, {})[0].entry!;
    expect(e.aircraft.registration).toBe("HB-SGZ");
    expect(e.aircraft.makeModelVariant).toBe("A210");
    expect(e.aircraft.engineClass).toBe("SE");
    expect(e.aircraft.category).toBe("AEROPLANE");
    expect(e.legs[0]).toMatchObject({
      departurePlace: "LSZN",
      arrivalPlace: "LSZN",
      departureTime: "2024-09-06T09:15:00Z",
      arrivalTime: "2024-09-06T10:04:00Z",
    });
    expect(e.picName).toBe("Epp Sascha");
    expect(e.landings.day).toBe(1);
  });

  it("warns when a report has a section title but no readable entries", () => {
    const empty = extractCapzlogPdf([{ str: "Airplane FSTD Sessions Report", x: 22, y: 75, w: 120 }]);
    expect(empty.report).toBe("unknown");
    expect(empty.rows).toHaveLength(0);
    expect(empty.warnings[0]).toMatch(/does not look like|no entries/i);
  });
});

describe("capzlog combined (multi-category) PDF import", () => {
  const combined = JSON.parse(
    readFileSync(join(here, "fixtures/capzlog-combined-items.json"), "utf8"),
  ) as CapzlogTextItem[];
  const ex = extractCapzlogPdf(combined);

  it("extracts every category — flights and FSTD — from a 13-page combined report, skipping references", () => {
    expect(ex.rows).toHaveLength(7);
    const byCat = ex.rows.reduce<Record<string, number>>((m, r) => {
      m[r.category] = (m[r.category] ?? 0) + 1;
      return m;
    }, {});
    expect(byCat).toEqual({ airplane: 3, helicopter: 1, sailplane: 1, balloon: 1, simulator: 1 });
    // Everything in the export is now imported, so there is nothing to warn about.
    expect(ex.warnings).toHaveLength(0);
  });

  it("maps each flight to the right aircraft category, none mangled", () => {
    const mapped = mapCapzlogPdfRows(ex.rows, {});
    expect(mapped).toHaveLength(7);
    expect(mapped.every((r) => r.ok)).toBe(true);
    const flights = mapped.filter((r) => r.kind === "FLIGHT");
    expect(flights).toHaveLength(6);
    const cats = flights.map((r) => r.entry!.aircraft.category).sort();
    expect(cats).toEqual(["AEROPLANE", "AEROPLANE", "AEROPLANE", "BALLOON", "HELICOPTER", "SAILPLANE"]);
    // Balloon places are free-text names, not ICAO codes.
    const balloon = flights.find((r) => r.entry!.aircraft.category === "BALLOON")!;
    expect(balloon.entry!.legs[0].departurePlace).toBe("Hausen");
    // Sailplane carries its human model text and the GLID designator.
    const glider = flights.find((r) => r.entry!.aircraft.category === "SAILPLANE")!;
    expect(glider.entry!.aircraft.makeModelVariant).toBe("ASG 32");
  });

  it("maps the simulator section to an FSTD session, not a flight", () => {
    const mapped = mapCapzlogPdfRows(ex.rows, {});
    const sims = mapped.filter((r) => r.kind === "FSTD");
    expect(sims).toHaveLength(1);
    const sim = sims[0]!;
    expect(sim.ok).toBe(true);
    expect(sim.entry).toBeUndefined();
    expect(sim.fstd).toMatchObject({
      deviceType: "B738",
      qualificationNumber: "1168",
      totalMinutes: 150, // 2:30
      pilotFunction: "TRAINEE",
    });
  });
});

describe("capzlog PDF input caps (B4)", async () => {
  const mod = await import("../src/import/capzlogPdf.js");

  it("handles very large item arrays without a stack overflow (no Math.max spread)", () => {
    const items = Array.from({ length: 200_000 }, (_, i) => ({ str: "w", x: 500, y: i % 700, page: 1 }));
    expect(() => mod.extractCapzlogPdf(items)).not.toThrow();
  });

  it("rejects malformed or oversized items and rows", () => {
    expect(mod.CapzlogTextItemsSchema.safeParse([{ str: "a", x: 1, y: 2 }]).success).toBe(true);
    expect(mod.CapzlogTextItemsSchema.safeParse([{ str: "a", x: Infinity, y: 2 }]).success).toBe(false);
    expect(mod.CapzlogTextItemsSchema.safeParse([{ str: "a".repeat(mod.MAX_ITEM_STR + 1), x: 1, y: 2 }]).success).toBe(false);
    expect(mod.CapzlogTextItemsSchema.safeParse(Array.from({ length: mod.MAX_PDF_ITEMS + 1 }, () => ({ str: "a", x: 1, y: 1 }))).success).toBe(false);
    const rows = mod.capzlogPdfRowsSchema(2);
    expect(rows.safeParse([{ category: "airplane", cells: { date: "1/1/2026" } }]).success).toBe(true);
    expect(rows.safeParse([{ category: "airplane", cells: { date: 5 } }]).success).toBe(false);
    expect(rows.safeParse([{ category: "airplane", cells: {} }, { category: "airplane", cells: {} }, { category: "airplane", cells: {} }]).success).toBe(false);
    const manyCells = Object.fromEntries(Array.from({ length: mod.MAX_CELLS_PER_ROW + 1 }, (_, i) => [`c${i}`, "x"]));
    expect(rows.safeParse([{ category: "airplane", cells: manyCells }]).success).toBe(false);
  });
});
