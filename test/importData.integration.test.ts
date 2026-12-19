/**
 * Integration tests for the import / billing data-path fixes (fix/data):
 *  - B1 capzlog import never writes the shared aircraft registry on a dry run,
 *       only adds MISSING registrations on commit, never overwrites a row.
 *  - B2 concurrent Import-API retries with the same externalId create exactly
 *       one entry (entry + entry_imports row written atomically).
 *  - B3 re-importing FSTD sessions is detected as duplicate.
 *  - B13 import tokens expire.
 *  - B6/B8 stripe event claim and conditional customer-id storage.
 * Skipped unless a database is configured.
 */

// Real concurrency for the B2 race test (the default pool size is 1).
process.env.PGPOOL_MAX = "6";

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

// Decouple from the session implementation (owned elsewhere): the handlers
// only need requireUser to yield the caller's id; everything else is real,
// including requireWriteCapability.
vi.mock("../src/http/auth.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/http/auth.js")>();
  return {
    ...actual,
    requireUser: async (req: { headers: Record<string, unknown> }) => {
      const sub = req.headers["x-test-user"];
      if (typeof sub !== "string") throw new actual.AuthError("Missing bearer token.");
      return { sub, roles: ["PILOT"], email: "test@example.com" };
    },
  };
});

const hasDb = Boolean(process.env.DATABASE_URL || process.env.PGHOST);
const uniq = () => Math.random().toString(36).slice(2, 8).toUpperCase();

const AIRPLANE_HEADER =
  "Departure,Arrival,Off Block,On Block,Block,Takeoff,Landing,Airborne,Aircraft,Model,Single Engine,Multi Engine,Multi Pilot,PIC Name,Type of Flight,VFR,IFR,Day,Night,Pilot Function,PIC,Copi,Dual,Instructor,Landings,Day Landings,Night Landings,Remark,Mountain Landings,Mountain Takeoffs,Mountain Landings > 2000m,Mountain Landings > 2700m,Glacier Landings,Holding Patterns,Go Arounds,Touch and Goes,Number of PAX,Sea Takeoffs,Sea Landings,InstructionTime,HESLO1 Cycles,HESLO2 Cycles,HESLO3 Cycles,HESLO4 Cycles,HEC1 Cycles,HEC2 Cycles,HHO Cycles,HESLO1 Time,HESLO2 Time,HESLO3 Time,HESLO4 Time,HEC1 Time,HEC2 Time,HHO Time";
const SIM_HEADER =
  "Date,Session Time,Aircraft,Model,Single Engine,Multi Engine,Pilot Function,Trainee,SFI/SFE,Remark,InstructionTime,Holding Patterns,Go Arounds,Touch and Goes";

function airplaneCsv(reg: string, day = "9/29/2026", model = "A210"): string {
  return (
    AIRPLANE_HEADER +
    `\nLSZN,LSZF,${day} 10:10,${day} 12:15,2:05,,,0:00,${reg},${model},2:05,0:00,0:00,Self,VFR,2:05,0:00,2:05,0:00,PIC,2:05,0:00,0:00,0:00,1,1,0,,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0:00,0:00,0:00,0:00,0:00,0:00,0:00`
  );
}

interface FakeRes {
  statusCode: number;
  body: any;
  headers: Record<string, string>;
  status(c: number): FakeRes;
  json(b: unknown): FakeRes;
  setHeader(k: string, v: string): void;
}
function fakeRes(): FakeRes {
  return {
    statusCode: 0,
    body: undefined,
    headers: {},
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    setHeader(k, v) { this.headers[k] = v; },
  };
}

describe.skipIf(!hasDb)("import / billing data path (integration)", () => {
  let getPool: typeof import("../src/db/pool.js").getPool;
  let closePool: typeof import("../src/db/pool.js").closePool;
  let csvHandler: typeof import("../api/import/csv.js").default;
  let v1Handler: typeof import("../api/import/v1/entries.js").default;
  let tokens: typeof import("../src/db/importTokensRepository.js");
  let subs: typeof import("../src/db/subscriptionRepository.js");
  let ref: typeof import("../src/db/referenceRepository.js");
  let parseCapzlogCsv: typeof import("../src/http/capzlog.js").parseCapzlogCsv;

  async function newUser(): Promise<string> {
    const { createUser } = await import("../src/db/authRepository.js");
    const u = await createUser({
      email: `data-${uniq().toLowerCase()}-${randomUUID().slice(0, 6)}@example.com`,
      passwordHash: "x",
      name: "Data Tester",
      roles: ["PILOT"],
      signingPublicKey: "pk",
      signingKeyWrapped: "wrapped",
    } as Parameters<typeof createUser>[0]);
    return u.id;
  }

  async function postCsv(userId: string, body: Record<string, unknown>): Promise<FakeRes> {
    const res = fakeRes();
    await csvHandler({ method: "POST", headers: { "x-test-user": userId }, body } as any, res as any);
    return res;
  }

  beforeAll(async () => {
    const { migrate } = await import("../src/db/migrate.js");
    ({ getPool, closePool } = await import("../src/db/pool.js"));
    await migrate();
    csvHandler = (await import("../api/import/csv.js")).default;
    v1Handler = (await import("../api/import/v1/entries.js")).default;
    tokens = await import("../src/db/importTokensRepository.js");
    subs = await import("../src/db/subscriptionRepository.js");
    ref = await import("../src/db/referenceRepository.js");
    ({ parseCapzlogCsv } = await import("../src/http/capzlog.js"));
    await ref.upsertAirport({ icao: "LSZN", name: "Hausen am Albis", latitude: 47.238, longitude: 8.515 });
    await ref.upsertAirport({ icao: "LSZF", name: "Birrfeld", latitude: 47.443, longitude: 8.233 });
  });
  afterAll(async () => {
    await closePool();
  });

  // ---- B1 -------------------------------------------------------------------

  it("B1: a dry run never writes the aircraft registry", async () => {
    const user = await newUser();
    const reg = `HB-T${uniq().slice(0, 3)}`;
    const res = await postCsv(user, { csv: airplaneCsv(reg), source: "capzlog", reportType: "airplane", commit: false });
    expect(res.statusCode).toBe(200);
    expect(res.body.rows[0].status).toBe("ready");
    expect(res.body.rows[0].notes?.[0]).toMatch(/will be added/);
    expect(await ref.getAircraftByRegistration(reg)).toBeNull();
  });

  it("B1: commit adds a missing registration flagged as import, but never overwrites an existing row", async () => {
    const user = await newUser();
    const reg = `HB-U${uniq().slice(0, 3)}`;
    const res = await postCsv(user, { csv: airplaneCsv(reg), source: "capzlog", reportType: "airplane", commit: true });
    expect(res.statusCode).toBe(200);
    expect(res.body.rows[0].status).toBe("created");
    const { rows } = await getPool().query("SELECT source, created_by FROM aircraft WHERE registration = $1", [reg]);
    expect(rows).toHaveLength(1);
    expect(rows[0].source).toBe("import");
    expect(rows[0].created_by).toBe(user);

    // An existing provider row: the import must not change it.
    const reg2 = `HB-V${uniq().slice(0, 3)}`;
    await ref.upsertAircraft({ registration: reg2, model: "Provider Model", icaoType: "A210", category: "AEROPLANE", engineCount: 1, multiPilot: false });
    const before = await ref.getAircraftByRegistration(reg2);
    const user2 = await newUser();
    await postCsv(user2, { csv: airplaneCsv(reg2, "9/28/2026", "C172"), source: "capzlog", reportType: "airplane", commit: true });
    const after = await ref.getAircraftByRegistration(reg2);
    expect(after).toEqual(before);
    const { rows: r2 } = await getPool().query("SELECT source FROM aircraft WHERE registration = $1", [reg2]);
    expect(r2[0].source).toBeNull();
  });

  it("B1: insertAircraftIfMissing matches registrations normalized and never updates", async () => {
    const user = await newUser();
    const tail = uniq().slice(0, 3);
    await ref.upsertAircraft({ registration: `HB-W${tail}`, model: "Original", category: "AEROPLANE" });
    const inserted = await ref.insertAircraftIfMissing(
      { registration: `HBW${tail}`, model: "Hijack", category: "HELICOPTER", engineCount: 2, multiPilot: true },
      { source: "import", createdBy: user },
    );
    expect(inserted).toBe(false);
    const rec = await ref.getAircraftByRegistration(`HB-W${tail}`);
    expect(rec?.model).toBe("Original");
    expect(rec?.category).toBe("AEROPLANE");
  });

  it("B1: a read-only account cannot commit (and so cannot add aircraft)", async () => {
    const user = await newUser();
    await getPool().query("UPDATE pilots SET subscription_state = 'read_only' WHERE id = $1", [user]);
    const reg = `HB-X${uniq().slice(0, 3)}`;
    const res = await postCsv(user, { csv: airplaneCsv(reg), source: "capzlog", reportType: "airplane", commit: true });
    expect(res.statusCode).toBe(402);
    expect(await ref.getAircraftByRegistration(reg)).toBeNull();
  });

  // ---- B3 -------------------------------------------------------------------

  it("B3: re-importing the same FSTD session is reported as duplicate, not logged twice", async () => {
    const user = await newUser();
    const dev = `Q${uniq()}`;
    const csv = SIM_HEADER + `\n9/20/2026,2:30,${dev},B738,0:00,2:30,Trainee,2:30,0:00,,0,0,0,0`;
    const first = await postCsv(user, { csv, source: "capzlog", reportType: "simulator", commit: true });
    expect(first.body.rows[0].status).toBe("created");

    const dry = await postCsv(user, { csv, source: "capzlog", reportType: "simulator", commit: false });
    expect(dry.body.rows[0].status).toBe("duplicate");

    const second = await postCsv(user, { csv, source: "capzlog", reportType: "simulator", commit: true });
    expect(second.body.rows[0].status).toBe("duplicate");
    expect(second.body.summary.duplicates).toBe(1);

    // Same file listing the session twice: only one is created.
    const dev2 = `Q${uniq()}`;
    const twice = SIM_HEADER +
      `\n9/21/2026,1:00,${dev2},B738,0:00,1:00,Trainee,1:00,0:00,,0,0,0,0` +
      `\n9/21/2026,1:00,${dev2},B738,0:00,1:00,Trainee,1:00,0:00,,0,0,0,0`;
    const r = await postCsv(user, { csv: twice, source: "capzlog", reportType: "simulator", commit: true });
    expect(r.body.rows.map((x: any) => x.status)).toEqual(["created", "duplicate"]);

    const { rows } = await getPool().query(
      `SELECT count(*)::int AS n FROM flight_entries fe
         JOIN flight_entry_versions v ON v.entry_id = fe.id AND v.version_no = fe.current_version
        WHERE fe.pilot_id = $1 AND v.content->>'kind' = 'FSTD'`,
      [user],
    );
    expect(rows[0].n).toBe(2);
  });

  // ---- B4 -------------------------------------------------------------------

  it("B4: capzlog PDF items and rows are shape-checked and capped", async () => {
    const user = await newUser();
    const tooMany = Array.from({ length: 50_001 }, () => ({ str: "x", x: 1, y: 1 }));
    expect((await postCsv(user, { source: "capzlog-pdf", extractOnly: true, items: tooMany })).statusCode).toBe(413);
    expect((await postCsv(user, { source: "capzlog-pdf", extractOnly: true, items: [{ str: 5, x: "a" }] })).statusCode).toBe(400);
    expect((await postCsv(user, { source: "capzlog-pdf", extractOnly: true, items: [{ str: "x".repeat(10_000), x: 1, y: 1 }] })).statusCode).toBe(400);
    expect((await postCsv(user, { source: "capzlog-pdf", rows: [{ category: "rocket", cells: {} }] })).statusCode).toBe(400);
    const manyRows = Array.from({ length: 201 }, () => ({ category: "airplane", cells: {} }));
    expect((await postCsv(user, { source: "capzlog-pdf", rows: manyRows })).statusCode).toBe(400);
  });

  // ---- B2 -------------------------------------------------------------------

  it("B2: concurrent retries with the same externalId create exactly one entry", async () => {
    const user = await newUser();
    const reg = `HB-Y${uniq().slice(0, 3)}`;
    await ref.upsertAircraft({ registration: reg, model: "Cessna 210", icaoType: "A210", category: "AEROPLANE", engineCount: 1 });
    const entry = parseCapzlogCsv(airplaneCsv(reg), { reportType: "airplane" }).rows[0]!.entry;
    const { token } = await tokens.createImportToken(user, "race", {
      sourceTimeZone: "UTC", storeTimeZone: "UTC", tmgCategory: "AEROPLANE",
    });
    const call = async () => {
      const res = fakeRes();
      await v1Handler(
        { method: "POST", headers: { authorization: `Bearer ${token}` }, query: {}, body: { externalId: "ext-1", entry } } as any,
        res as any,
      );
      return res;
    };
    const results = await Promise.all([call(), call(), call(), call(), call()]);
    const statuses = results.map((r) => r.body.status ?? r.body.error);
    expect(statuses.filter((s) => s === "created")).toHaveLength(1);
    expect(statuses.filter((s) => s === "duplicate")).toHaveLength(4);
    const ids = new Set(results.map((r) => r.body.entryId));
    expect(ids.size).toBe(1);
    const { rows } = await getPool().query("SELECT count(*)::int AS n FROM flight_entries WHERE pilot_id = $1", [user]);
    expect(rows[0].n).toBe(1);
  });

  // ---- B13 ------------------------------------------------------------------

  it("B13: import tokens carry an expiry, default one year, and expired tokens are rejected", async () => {
    const user = await newUser();
    const prefs = { sourceTimeZone: "UTC", storeTimeZone: "UTC", tmgCategory: "AEROPLANE" } as const;
    const def = await tokens.createImportToken(user, "default", prefs);
    const days = (new Date(def.row.expiresAt).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(364);
    expect(days).toBeLessThan(366);
    expect(def.row.expired).toBe(false);

    const short = await tokens.createImportToken(user, "short", prefs, { expiresInDays: 30 });
    expect((new Date(short.row.expiresAt).getTime() - Date.now()) / 86_400_000).toBeLessThan(31);
    await expect(tokens.createImportToken(user, "bad", prefs, { expiresInDays: 5000 })).rejects.toThrow(RangeError);

    expect(await tokens.findActiveTokenByRaw(short.token)).not.toBeNull();
    await getPool().query("UPDATE import_tokens SET expires_at = now() - interval '1 minute' WHERE id = $1", [short.row.id]);
    expect(await tokens.findActiveTokenByRaw(short.token)).toBeNull();
    const listed = (await tokens.listImportTokens(user)).find((t) => t.id === short.row.id);
    expect(listed?.expired).toBe(true);

    const res = fakeRes();
    await v1Handler(
      { method: "POST", headers: { authorization: `Bearer ${short.token}` }, query: {}, body: { externalId: "e", entry: {} } } as any,
      res as any,
    );
    expect(res.statusCode).toBe(401);
  });

  // ---- B6 / B8 ---------------------------------------------------------------

  it("B8: the Stripe customer id is stored only once; a racing loser gets the winner's id", async () => {
    const user = await newUser();
    const [a, b] = await Promise.all([
      subs.claimStripeCustomerId(user, "cus_first"),
      subs.claimStripeCustomerId(user, "cus_second"),
    ]);
    expect(a).toBe(b);
    expect(["cus_first", "cus_second"]).toContain(a);
    expect(await subs.claimStripeCustomerId(user, "cus_third")).toBe(a);
  });

  it("B6: an event that ended unresolved or error is reprocessed on redelivery; applied is not", async () => {
    const id = `evt_${randomUUID()}`;
    expect(await subs.claimStripeEvent(id, "customer.subscription.updated", null, { id })).toBe("new");
    await subs.markStripeEventProcessed(id, "unresolved");
    expect(await subs.claimStripeEvent(id, "customer.subscription.updated", null, { id })).toBe("retry");
    await subs.markStripeEventProcessed(id, "applied");
    expect(await subs.claimStripeEvent(id, "customer.subscription.updated", null, { id })).toBe("duplicate");
  });

  it("B7: past_due write access ends 14 days after the period end", async () => {
    const user = await newUser();
    await getPool().query(
      "UPDATE pilots SET subscription_state = 'past_due', subscription_period_end = now() - interval '13 days' WHERE id = $1",
      [user],
    );
    expect(await subs.userCanWrite(user)).toBe(true);
    await getPool().query(
      "UPDATE pilots SET subscription_period_end = now() - interval '15 days' WHERE id = $1",
      [user],
    );
    expect(await subs.userCanWrite(user)).toBe(false);
  });
});
