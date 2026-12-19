import { describe, it, expect } from "vitest";
import { PDFDocument } from "pdf-lib";
import { StandardFonts } from "pdf-lib";
import { inflateSync } from "node:zlib";
import { generateLogbookPdf, remarksText, wrapRemark, type LogbookEntryForPdf } from "../src/pdf/logbook.js";
import { validateEntry, validateFstdSession } from "../src/domain/validation.js";
import type { FlightEntryInput } from "../src/domain/types.js";

function toPdfRow(input: FlightEntryInput): LogbookEntryForPdf {
  const d = validateEntry(input).derived!;
  return {
    ...d,
    aircraftType: input.aircraft.makeModelVariant,
    aircraftReg: input.aircraft.registration,
    picName: input.picName,
    remarks: input.remarks,
  };
}

function sampleInput(hourOffset: number): FlightEntryInput {
  const dep = new Date(Date.UTC(2026, 4, 25, 8 + hourOffset, 0, 0));
  const arr = new Date(dep.getTime() + 90 * 60000);
  return {
    pilotId: "p1",
    aircraft: { makeModelVariant: "Cessna 172S", registration: "G-ABCD", engineClass: "SE", multiPilot: false },
    legs: [{ departurePlace: "EGKB", departureTime: dep, arrivalPlace: "LFAT", arrivalTime: arr }],
    picName: "SELF",
    landings: { day: 1, night: 0 },
    conditions: { night: 0, ifr: 0 }, // partial IFR needs a Y/Z flag now (D8)
    function: { primary: "PIC", instructor: 0 },
    remarks: "training",
  };
}

describe("PDF logbook generation", () => {
  it("produces a valid PDF with the expected page count and carry-over", async () => {
    const rows = Array.from({ length: 7 }, (_, i) => toPdfRow(sampleInput(i)));
    const bytes = await generateLogbookPdf(rows, { pilotName: "A. Pilot", licenseNumber: "UK.FCL.123", rowsPerPage: 3 });

    expect(bytes.length).toBeGreaterThan(1000);
    expect(Buffer.from(bytes.slice(0, 5)).toString()).toBe("%PDF-");

    const doc = await PDFDocument.load(bytes);
    // 7 rows / 3 per page = 3 grid pages, plus the summary-of-totals page (D11).
    expect(doc.getPageCount()).toBe(4);
  });

  it("names the cruise-relief co-pilot and the Y/Z flag in the remarks (FOCA)", () => {
    const base = toPdfRow(sampleInput(0));
    // AMC1 FCL.050: cruise-relief co-pilot is named in remarks; time stays co-pilot.
    expect(remarksText({ ...base, pilotFunction: "CRUISE_RELIEF" })).toContain("(cruise-relief co-pilot)");
    // A Y/Z flight shows the flag inline (the IFR portion is in the IFR column).
    // (A Y/Z flight must log a partial IFR time - review finding D8.)
    const yz = toPdfRow({ ...sampleInput(0), attributes: ["yz_flight"], conditions: { night: 0, ifr: 40 } });
    expect(remarksText(yz)).toContain("(IFR/VFR changed in flight)");
    // A plain co-pilot flight carries neither flag.
    expect(remarksText({ ...base, pilotFunction: "CO_PILOT" })).not.toContain("cruise-relief");
  });

  it("wraps long remarks onto multiple lines without ever truncating them", async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const size = 6.5;
    const width = 110;
    const text =
      "This is a deliberately very long remark (augmented crew of 4) (IFR/VFR changed in flight) (cruise-relief co-pilot) that must wrap";
    const lines = wrapRemark(text, font, size, width);

    expect(lines.length).toBeGreaterThan(1);
    // No line is ever an ellipsis-truncated fragment, and none overflows.
    for (const ln of lines) {
      expect(ln).not.toContain("...");
      expect(font.widthOfTextAtSize(ln, size)).toBeLessThanOrEqual(width);
    }
    // Every word survives the wrap (nothing is dropped).
    const original = text.split(/\s+/).join(" ");
    expect(lines.join(" ").replace(/\s+/g, " ")).toBe(original);

    // A single word wider than the cell is hard-broken, never clipped.
    const broken = wrapRemark("Supercalifragilisticexpialidocious", font, size, 20);
    expect(broken.length).toBeGreaterThan(1);
    expect(broken.join("")).toBe("Supercalifragilisticexpialidocious");
  });

  it("produces a single page for an empty logbook", async () => {
    const bytes = await generateLogbookPdf([], { pilotName: "A. Pilot" });
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(1);
  });

  it("lists FSTD sessions on their own page, not in the flight grid", async () => {
    const fstd = validateFstdSession({
      pilotId: "p1",
      deviceType: "A320-200",
      qualificationNumber: "AT-FFS-1112",
      qualification: "FFS Level D",
      pilotFunction: "TRAINEE",
      instruction: "",
      date: new Date(Date.UTC(2026, 4, 25, 9, 0, 0)),
      totalMinutes: 120,
      landings: { day: 2, night: 1 },
      remarks: "approaches",
    }).derived!;
    expect(fstd.fstd?.qualification).toBe("FFS Level D");
    expect(fstd.dayLandings).toBe(2);
    const fstdRow: LogbookEntryForPdf = { ...fstd, aircraftType: "", aircraftReg: "", picName: "", remarks: "approaches" };

    // One aeroplane flight + one FSTD session: one flight page, one FSTD page,
    // plus the summary-of-totals page (D11).
    const bytes = await generateLogbookPdf([toPdfRow(sampleInput(0)), fstdRow], { pilotName: "A. Pilot", rowsPerPage: 5 });
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(3);

    // An FSTD-only logbook produces the FSTD page (no empty flight grid) + summary.
    const fstdOnly = await generateLogbookPdf([fstdRow], { pilotName: "A. Pilot" });
    expect((await PDFDocument.load(fstdOnly)).getPageCount()).toBe(2);
  });

  // ---- Export findings D11-D17 ----
  const hex = (t: string) => Buffer.from(t, "latin1").toString("hex").toUpperCase();
  // pdf-lib flate-compresses the page content streams; inflate them all so the
  // hex-encoded text operators can be searched.
  const contents = (bytes: Uint8Array): string => {
    const raw = Buffer.from(bytes);
    const latin = raw.toString("latin1");
    let out = "";
    const re = /stream\r?\n/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(latin))) {
      const start = m.index + m[0].length;
      const end = latin.indexOf("endstream", start);
      if (end < 0) break;
      try {
        out += inflateSync(raw.subarray(start, end)).toString("latin1");
      } catch {
        out += latin.slice(start, end);
      }
      re.lastIndex = end + "endstream".length;
    }
    return out;
  };
  const pdfHas = (bytes: Uint8Array, t: string) => contents(bytes).includes(hex(t));
  const pdfCount = (bytes: Uint8Array, t: string) => contents(bytes).split(hex(t)).length - 1;

  it("D14: arrival time in the arrival zone, Z when no zone, legacy timesLocal as L", async () => {
    // Zurich 08:00Z (10:00 CEST) to London 09:30Z (10:30 BST), entered in local time.
    const base = toPdfRow(sampleInput(0));
    const local: LogbookEntryForPdf = { ...base, enteredInLocalTime: true, airportTz: "Europe/Zurich", arrivalTz: "Europe/London" };
    const bytes = await generateLogbookPdf([local], { pilotName: "A. Pilot", rowsPerPage: 5 });
    expect(pdfHas(bytes, "10:00L")).toBe(true);
    expect(pdfHas(bytes, "10:30L")).toBe(true); // was 11:30L (arrival shown in the departure zone)
    // No zone known for either place: printed as UTC, labelled Z (was labelled L).
    const noTz = await generateLogbookPdf([{ ...base, enteredInLocalTime: true }], { pilotName: "A. Pilot", rowsPerPage: 5 });
    expect(pdfHas(noTz, "08:00Z")).toBe(true);
    expect(pdfHas(noTz, "08:00L")).toBe(false);
    // Legacy entry whose stored instant is local wall-clock.
    const legacy = await generateLogbookPdf([{ ...base, timesLocal: true }], { pilotName: "A. Pilot", rowsPerPage: 5 });
    expect(pdfHas(legacy, "08:00L")).toBe(true);
  });

  it("D14: the date column follows the local departure date when times are local", async () => {
    // 23:30Z on 24 May is 01:30 on 25 May in Zurich.
    const row = toPdfRow({
      ...sampleInput(0),
      legs: [{ departurePlace: "LSZH", departureTime: new Date("2026-05-24T23:30:00Z"), arrivalPlace: "LSZH", arrivalTime: new Date("2026-05-25T00:30:00Z") }],
    });
    const bytes = await generateLogbookPdf([{ ...row, enteredInLocalTime: true, airportTz: "Europe/Zurich", arrivalTz: "Europe/Zurich" }], { pilotName: "A", rowsPerPage: 5 });
    expect(pdfHas(bytes, "25/05/2026")).toBe(true);
    expect(pdfHas(bytes, "01:30L")).toBe(true);
  });

  it("D15: rows are printed in the order flown, not the order given", async () => {
    const late = toPdfRow({ ...sampleInput(5), remarks: "LATEFLIGHT" });
    const early = toPdfRow({ ...sampleInput(0), remarks: "EARLYFLIGHT" });
    const bytes = contents(await generateLogbookPdf([late, early], { pilotName: "A", rowsPerPage: 5 }));
    expect(bytes.indexOf(hex("EARLYFLIGHT"))).toBeGreaterThan(0);
    expect(bytes.indexOf(hex("EARLYFLIGHT"))).toBeLessThan(bytes.indexOf(hex("LATEFLIGHT")));
  });

  it("D16: page numbers run continuously across categories and appendices", async () => {
    const aero = Array.from({ length: 4 }, (_, i) => toPdfRow(sampleInput(i)));
    const heli = Array.from({ length: 4 }, (_, i) => ({ ...toPdfRow(sampleInput(i + 6)), category: "HELICOPTER" as const }));
    const bytes = await generateLogbookPdf([...aero, ...heli], { pilotName: "A", rowsPerPage: 2 }, { signoffs: [], changeLog: [] });
    const n = (await PDFDocument.load(bytes)).getPageCount();
    // 2 + 2 grid pages, summary, change log.
    expect(n).toBe(6);
    for (let i = 1; i <= n; i++) expect(pdfHas(bytes, `Page ${i} of ${n}`)).toBe(true);
    expect(pdfHas(bytes, "Page 1 of 2")).toBe(false);
  });

  it("D17: a blank licence number prints as not yet issued", async () => {
    const bytes = await generateLogbookPdf([toPdfRow(sampleInput(0))], { pilotName: "A", rowsPerPage: 5 });
    expect(pdfHas(bytes, "Licence: not yet issued")).toBe(true);
  });

  it("D11: an extract is stamped EXTRACT on every page with its description", async () => {
    const rows = Array.from({ length: 5 }, (_, i) => toPdfRow(sampleInput(i)));
    const bytes = await generateLogbookPdf(rows, {
      pilotName: "A",
      rowsPerPage: 2,
      scope: { kind: "SELECTION", description: "Filter: aircraft G-ABCD (5 selected entries)" },
    });
    const n = (await PDFDocument.load(bytes)).getPageCount();
    expect(pdfCount(bytes, "EXTRACT - not a complete logbook. Filter: aircraft G-ABCD (5 selected entries)")).toBe(n);
    expect(pdfHas(bytes, "EXTRACT TOTAL (SELECTED ENTRIES ONLY)")).toBe(true);
    expect(pdfHas(bytes, "TOTAL TIME")).toBe(false);
    // A complete export carries no EXTRACT stamp.
    const full = await generateLogbookPdf(rows, { pilotName: "A", rowsPerPage: 2 });
    expect(pdfHas(full, "EXTRACT")).toBe(false);
  });

  it("D11: the opening balance and earlier entries are brought forward into the totals", async () => {
    const rows = [toPdfRow(sampleInput(0))]; // 90 min SE PIC
    const bytes = await generateLogbookPdf(rows, {
      pilotName: "A",
      rowsPerPage: 5,
      scope: { kind: "RANGE", description: "Period 01/05/2026 to 31/05/2026" },
      openingBalances: [{ category: "AEROPLANE", totals: { total: 6000, singleEngine: 6000, pic: 6000, dayLandings: 300 }, source: "Paper logbook No. 2, last page 46", version: 1, recordedAt: "2026-01-02T10:00:00Z" }],
      priorTotals: { AEROPLANE: { ...emptyTotals(), total: 120, singleEngine: 120, pic: 120, dayLandings: 2 } },
      priorCounts: { AEROPLANE: 1 },
    });
    // Brought forward 100:00 + 2:00 = 102:00; total after the page = 103:30.
    expect(pdfHas(bytes, "102:00")).toBe(true);
    expect(pdfHas(bytes, "103:30")).toBe(true);
    expect(pdfHas(bytes, "Paper logbook No. 2, last page 46")).toBe(true);
    expect(pdfHas(bytes, "SUMMARY OF TOTALS")).toBe(true);
    expect(pdfHas(bytes, "All categories")).toBe(true);
  });

  it("D13: FSTD pages carry totals with carry-forward, the instruction field and full remarks", async () => {
    const mk = (i: number, remarks: string) => {
      const d = validateFstdSession({
        pilotId: "p1", deviceType: "A320", qualificationNumber: "CH-FFS-1", instruction: `INSTR${i}`,
        date: new Date(Date.UTC(2026, 4, 1 + i, 9)), totalMinutes: 60, remarks,
      }).derived!;
      return { ...d, aircraftType: "", aircraftReg: "", picName: "", remarks } as LogbookEntryForPdf;
    };
    const long = "LONGREMARK " + "word ".repeat(60) + "ENDOFREMARK";
    const sessions = Array.from({ length: 60 }, (_, i) => mk(i, i === 0 ? long : "ok"));
    const bytes = await generateLogbookPdf(sessions, {
      pilotName: "A",
      openingBalances: [{ category: "FSTD", totals: { fstdTotal: 600 }, source: "Paper logbook", version: 1, recordedAt: "2026-01-01T00:00:00Z" }],
    });
    expect(pdfHas(bytes, "INSTR0")).toBe(true);
    expect(pdfHas(bytes, "ENDOFREMARK")).toBe(true);
    expect(pdfHas(bytes, "TOTAL FROM PREVIOUS PAGES")).toBe(true);
    expect(pdfHas(bytes, "70:00")).toBe(true); // 10:00 opening + 60 x 1:00
    expect(pdfHas(bytes, "All times UTC")).toBe(false);
  });
});

function emptyTotals() {
  return {
    singleEngine: 0, multiEngine: 0, multiPilot: 0, total: 0, dayLandings: 0, nightLandings: 0, night: 0, ifr: 0,
    pic: 0, coPilot: 0, dual: 0, instructor: 0, fstdTotal: 0, balloonGroupA: 0, balloonGroupB: 0, balloonGroupC: 0,
    balloonGroupD: 0, balloonGas: 0,
  };
}
