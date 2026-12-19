/**
 * Integration test for the FOCA-style export (data loading plus PDF appendix).
 * Skipped unless a database connection is configured.
 *   PGHOST=/tmp PGUSER=postgres PGDATABASE=airdesklogger npm test
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PDFDocument } from "pdf-lib";
import { migrate } from "../src/db/migrate.js";
import { closePool } from "../src/db/pool.js";
import { createUser, setMfaSecret, activateMfa, getUserById } from "../src/db/authRepository.js";
import { createEntry, amendEntry, signCurrentVersion } from "../src/db/repository.js";
import { loadLogbookForExport } from "../src/db/exportRepository.js";
import { provisionSigningKeypair, unwrapPrivateKey, wrapPrivateKey } from "../src/auth/signingKeys.js";
import { generateTotpSecret } from "../src/auth/totp.js";
import { validateEntry } from "../src/domain/validation.js";
import { signEntry } from "../src/domain/signature.js";
import { generateLogbookPdf } from "../src/pdf/logbook.js";
import { assembleExport, buildLogbookExport, exportScope } from "../src/pdf/exportBuilder.js";
import { loadCategoryTotals } from "../src/db/exportRepository.js";
import { addOpeningTotals, currentOpeningTotals, listOpeningTotals } from "../src/db/openingTotalsRepository.js";
import { validateOpeningTotals } from "../src/domain/openingTotals.js";
import { getPool } from "../src/db/pool.js";
import { signSession } from "../src/auth/tokens.js";
import exportHandler from "../api/export/logbook.js";
import type { FlightEntryInput } from "../src/domain/types.js";

const hasDb = Boolean(process.env.DATABASE_URL || process.env.PGHOST);
const MASTER = "0".repeat(64);
const uniq = () => Math.random().toString(36).slice(2, 10);

function flight(pilotId: string, attributes: string[]): FlightEntryInput {
  return {
    pilotId,
    aircraft: { makeModelVariant: "PA-28", registration: "G-WXYZ", engineClass: "SE", multiPilot: false },
    legs: [
      {
        departurePlace: "EGKB",
        departureTime: new Date("2026-05-25T13:00:00Z"),
        arrivalPlace: "EGKB",
        arrivalTime: new Date("2026-05-25T14:10:00Z"),
      },
    ],
    picName: "SELF (SPIC)",
    landings: { day: 1, night: 0 },
    conditions: { night: 0, ifr: 0 },
    function: { primary: "SPIC", instructor: 0 },
    remarks: "skill test",
    attributes: attributes as never,
  };
}

describe.skipIf(!hasDb)("FOCA export (integration)", () => {
  beforeAll(async () => {
    await migrate();
  });
  afterAll(async () => {
    await closePool();
  });

  it("loads sign-offs and change log, and renders a PDF with the appendix", async () => {
    const studentKeys = provisionSigningKeypair(MASTER);
    const student = await createUser({
      email: `exp-stu-${uniq()}@x.com`,
      passwordHash: "x",
      name: "Export Student",
      roles: ["PILOT"],
      signingPublicKey: studentKeys.publicKey,
      signingKeyWrapped: studentKeys.wrappedPrivateKey,
    });
    const instrKeys = provisionSigningKeypair(MASTER);
    const instructor = await createUser({
      email: `exp-fi-${uniq()}@x.com`,
      passwordHash: "x",
      name: "Export Instructor",
      roles: ["EXAMINER"],
      signingPublicKey: instrKeys.publicKey,
      signingKeyWrapped: instrKeys.wrappedPrivateKey,
    });
    await setMfaSecret(instructor.id, wrapPrivateKey(generateTotpSecret(), MASTER));
    await activateMfa(instructor.id);

    // A signed skill-test entry.
    const signedInput = flight(student.id, ["skill_test"]);
    const signed = await createEntry(signedInput, validateEntry(signedInput).derived!, student.id);
    const fresh = await getUserById(instructor.id);
    await signCurrentVersion(
      signed.entryId,
      { privateKey: unwrapPrivateKey(fresh!.signingKeyWrapped!, MASTER), publicKey: fresh!.signingPublicKey! },
      { signerId: instructor.id, signerRole: "EXAMINER" },
      signEntry,
    );

    // An amended (two-version) entry with no signature.
    const plain = flight(student.id, ["cross_country"]);
    const created = await createEntry(plain, validateEntry(plain).derived!, student.id);
    const fixed = { ...plain, remarks: "corrected" };
    await amendEntry(created.entryId, fixed, validateEntry(fixed).derived!, student.id, "fix remarks");

    const entries = await loadLogbookForExport(student.id);
    expect(entries.length).toBeGreaterThanOrEqual(2);

    const signedExport = entries.find((e) => e.entryId === signed.entryId)!;
    expect(signedExport.signatures.length).toBe(1);
    expect(signedExport.signatures[0]!.valid).toBe(true);
    expect(signedExport.row.signed).toBe(true);

    const amendedExport = entries.find((e) => e.entryId === created.entryId)!;
    expect(amendedExport.history.map((h) => h.versionNo)).toEqual([0, 1]);

    // D18: the test used to hand-build an appendix in an outdated shape
    // ({ entry, text }) that the renderer no longer accepts, and so crashed in
    // drawSignoffsAppendix; meanwhile the handler's real appendix assembly was
    // untested. Both now use the same assembleExport().
    const { rows, audit } = assembleExport(entries, []);
    expect(audit.signoffs.find((so) => so.entryId === signed.entryId)?.signatures[0]?.signerRole).toBe("EXAMINER");
    const amendRow = audit.changeLog.find((c) => c.version === "v1" && c.edited);
    expect(amendRow?.before?.remarks).toBe("skill test");
    expect(amendRow?.after?.remarks).toBe("corrected");

    const withAudit = await generateLogbookPdf(rows, { pilotName: "Export Student" }, audit);
    const withoutAudit = await generateLogbookPdf(rows, { pilotName: "Export Student" });
    const a = await PDFDocument.load(withAudit);
    const b = await PDFDocument.load(withoutAudit);
    expect(a.getPageCount()).toBeGreaterThan(b.getPageCount()); // appendix pages added
  });

  it("filters an export to a date range (FOCA 2.5.1)", async () => {
    const studentKeys = provisionSigningKeypair(MASTER);
    const student = await createUser({
      email: `range-${uniq()}@x.com`,
      passwordHash: "x",
      name: "Range Student",
      roles: ["PILOT"],
      signingPublicKey: studentKeys.publicKey,
      signingKeyWrapped: studentKeys.wrappedPrivateKey,
    });
    const may = flight(student.id, []);
    const june: FlightEntryInput = {
      ...may,
      legs: [
        {
          departurePlace: "EGKB",
          departureTime: new Date("2026-06-10T13:00:00Z"),
          arrivalPlace: "EGKB",
          arrivalTime: new Date("2026-06-10T14:00:00Z"),
        },
      ],
    };
    await createEntry(may, validateEntry(may).derived!, student.id);
    await createEntry(june, validateEntry(june).derived!, student.id);

    const all = await loadLogbookForExport(student.id);
    expect(all.length).toBe(2);
    const juneOnly = await loadLogbookForExport(student.id, { from: "2026-06-01", to: "2026-06-30" });
    expect(juneOnly.length).toBe(1);
    expect(juneOnly[0]!.row.date).toBe("2026-06-10");
  });

  it("brings forward the totals of entries before a period extract (D11)", async () => {
    const studentKeys = provisionSigningKeypair(MASTER);
    const student = await createUser({
      email: `bf-${uniq()}@x.com`,
      passwordHash: "x",
      name: "BF Student",
      roles: ["PILOT"],
      signingPublicKey: studentKeys.publicKey,
      signingKeyWrapped: studentKeys.wrappedPrivateKey,
    });
    const may = flight(student.id, []); // 70 min on 25 May
    const june: FlightEntryInput = {
      ...may,
      legs: [{ departurePlace: "EGKB", departureTime: new Date("2026-06-10T13:00:00Z"), arrivalPlace: "EGKB", arrivalTime: new Date("2026-06-10T14:00:00Z") }],
    };
    await createEntry(may, validateEntry(may).derived!, student.id);
    await createEntry(june, validateEntry(june).derived!, student.id);

    const before = await loadCategoryTotals(student.id, { before: "2026-06-01" });
    expect(before.totals.AEROPLANE?.total).toBe(70);
    expect(before.counts.AEROPLANE).toBe(1);
    const all = await loadCategoryTotals(student.id);
    expect(all.totals.AEROPLANE?.total).toBe(130);

    expect(exportScope({ from: "2026-06-01", to: "2026-06-30" }, 1)).toEqual({ kind: "RANGE", description: "Period 01/06/2026 to 30/06/2026" });
    expect(exportScope({ ids: ["x"], description: "aircraft G-WXYZ" }, 1).kind).toBe("SELECTION");
    expect(exportScope({}, 2)).toEqual({ kind: "COMPLETE" });

    const pdf = await buildLogbookExport(student.id, { name: "BF Student" }, { from: "2026-06-01", to: "2026-06-30" });
    expect((await PDFDocument.load(pdf)).getPageCount()).toBeGreaterThanOrEqual(3); // grid, summary, change log
  });

  it("keeps opening balances append-only and versioned (D11)", async () => {
    const pilot = await createUser({ email: `ob-${uniq()}@x.com`, passwordHash: "x", name: "OB Pilot", roles: ["PILOT"] });
    const bad = validateOpeningTotals({ category: "AEROPLANE", source: "x", totals: { total: 60, pic: 120 } });
    expect(bad.ok).toBe(false);
    const v1 = validateOpeningTotals({ category: "AEROPLANE", source: "Paper logbook No. 2, last page 46", totals: { total: 6000, singleEngine: 6000, pic: 6000, dayLandings: 300 } });
    expect(v1.ok).toBe(true);
    if (!v1.ok) return;
    const r1 = await addOpeningTotals(pilot.id, v1.value);
    const r2 = await addOpeningTotals(pilot.id, { ...v1.value, totals: { ...v1.value.totals, total: 6060, singleEngine: 6060 } });
    expect([r1.version, r2.version]).toEqual([1, 2]);
    const current = await currentOpeningTotals(pilot.id);
    expect(current).toHaveLength(1);
    expect(current[0]!.totals.total).toBe(6060);
    expect((await listOpeningTotals(pilot.id)).map((r) => r.version)).toEqual([1, 2]);
    // The database itself refuses to rewrite or delete a recorded balance.
    await expect(getPool().query("UPDATE opening_totals SET source = 'x' WHERE id = $1", [r1.id])).rejects.toThrow(/append-only/);
    await expect(getPool().query("DELETE FROM opening_totals WHERE id = $1", [r1.id])).rejects.toThrow(/append-only/);
    // The balance is part of the complete-logbook totals on an export.
    const pdf = await buildLogbookExport(pilot.id, { name: "OB Pilot" }, {});
    expect((await PDFDocument.load(pdf)).getPageCount()).toBeGreaterThanOrEqual(2);
  });

  it("lets a read-only (lapsed) account export its logbook (D12)", async () => {
    const pilot = await createUser({ email: `ro-${uniq()}@x.com`, passwordHash: "x", name: "RO Pilot", roles: ["PILOT"] });
    await getPool().query("UPDATE pilots SET subscription_state = 'read_only' WHERE id = $1", [pilot.id]);
    const token = await signSession({ sub: pilot.id, roles: ["PILOT"], email: pilot.email ?? "" }, process.env.AUTH_JWT_SECRET!);
    let status = 0;
    let body: unknown = null;
    const res = {
      setHeader: () => res,
      status(code: number) { status = code; return res; },
      send(b: unknown) { body = b; return res; },
      json(b: unknown) { body = b; return res; },
    };
    await exportHandler({ method: "GET", headers: { authorization: `Bearer ${token}` }, query: {} } as never, res as never);
    expect(status).toBe(200);
    expect(Buffer.isBuffer(body)).toBe(true);
  });
});
