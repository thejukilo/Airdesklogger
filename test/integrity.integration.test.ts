/**
 * Integrity rules and their database-level enforcement (fix/sign): locked
 * entries cannot be voided, amendments of signed entries are always logged and
 * supersede the signature, late amendments cannot add flight time, the
 * flight_entries head state is guarded by a trigger, TRUNCATE is refused, RLS is
 * enabled, and the full audit verification detects tampered content, a flipped
 * locked flag, a swapped signer name and a truncated ledger tail.
 *
 * Tamper tests temporarily disable triggers (the test role owns the tables) and
 * always restore the original data, so the shared test database stays valid.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { migrate } from "../src/db/migrate.js";
import { closePool, getPool, withTransaction } from "../src/db/pool.js";
import {
  amendEntry,
  createEntry,
  createPilot,
  EntryRuleError,
  getEntryMeta,
  getEntrySignatures,
  getHistory,
  signCurrentVersion,
  voidEntry,
} from "../src/db/repository.js";
import { recordAuditCheckpoint, verifyAndCheckpoint, verifyAuditTrail, getLatestChainHead } from "../src/db/audit.js";
import { validateEntry } from "../src/domain/validation.js";
import { generateSigningKeyPair, signEntry } from "../src/domain/signature.js";
import type { FlightEntryInput } from "../src/domain/types.js";

const hasDb = Boolean(process.env.DATABASE_URL || process.env.PGHOST);

let slot = 0;
function flight(pilotId: string, minutes = 90): FlightEntryInput {
  const start = new Date(Date.UTC(2025, 0, 1, 6, 0) + slot++ * 4 * 3_600_000);
  return {
    pilotId,
    aircraft: { makeModelVariant: "Cessna 172S", registration: "G-ABCD", engineClass: "SE", multiPilot: false },
    legs: [{ departurePlace: "EGKB", departureTime: start, arrivalPlace: "LFAT", arrivalTime: new Date(start.getTime() + minutes * 60_000) }],
    picName: "SELF",
    landings: { day: 1, night: 0 },
    conditions: { night: 0, ifr: 0 },
    function: { primary: "SPIC", instructor: 0 },
    remarks: "check",
  };
}

async function signedEntry() {
  const pilot = await createPilot("Integrity Pilot");
  const keys = generateSigningKeyPair();
  const instructor = await createPilot("Integrity FI", "FI-1", keys.publicKey);
  const input = flight(pilot);
  const created = await createEntry(input, validateEntry(input).derived!, pilot);
  await signCurrentVersion(created.entryId, keys, { signerId: instructor, signerRole: "INSTRUCTOR", signerName: "FI One" }, signEntry);
  return { pilot, instructor, keys, input, entryId: created.entryId };
}

/** Run SQL with some triggers disabled, in one transaction. */
async function withoutTriggers(table: string, triggers: string[], sql: string, params: unknown[]): Promise<void> {
  await withTransaction(async (client) => {
    for (const t of triggers) await client.query(`ALTER TABLE ${table} DISABLE TRIGGER ${t}`);
    await client.query(sql, params);
    for (const t of triggers) await client.query(`ALTER TABLE ${table} ENABLE TRIGGER ${t}`);
  });
}

describe.skipIf(!hasDb)("integrity rules and audit verification (integration)", () => {
  beforeAll(async () => {
    await migrate();
    // Migration must stay re-runnable on an existing database.
    await migrate();
  });
  afterAll(async () => {
    await closePool();
  });

  it("a signed entry cannot be voided, not even directly in the database", async () => {
    const { pilot, entryId } = await signedEntry();
    await expect(voidEntry(entryId, pilot)).rejects.toBeInstanceOf(EntryRuleError);
    await expect(getPool().query("UPDATE flight_entries SET voided = true WHERE id = $1", [entryId])).rejects.toThrow(/cannot be voided/);
    expect((await getEntryMeta(entryId))?.voided).toBe(false);
  });

  it("amending a signed entry inside 48 h is logged and the signature is shown as superseded", async () => {
    const { pilot, input, entryId } = await signedEntry();
    const fixed = { ...input, remarks: "corrected after signing" };
    // Caller asks for an unlogged edit; a signed entry forces logging (S4).
    const r = await amendEntry(entryId, fixed, validateEntry(fixed).derived!, pilot, "typo", false);
    expect(r.logged).toBe(true);
    expect(r.supersededSignature).toBe(true);
    expect((await getHistory(entryId)).map((h) => h.version_no)).toContain(1);
    const sigs = await getEntrySignatures(entryId);
    expect(sigs).toHaveLength(1);
    expect(sigs[0]!.status).toBe("SUPERSEDED");
    expect(sigs[0]!.valid).toBe(true);
    expect((await getEntryMeta(entryId))?.locked).toBe(false);
  });

  it("after 48 h an amendment may reduce but not increase the flight time, and is logged", async () => {
    const pilot = await createPilot("Late Pilot");
    const input = flight(pilot, 90);
    const { entryId } = await createEntry(input, validateEntry(input).derived!, pilot);
    await withoutTriggers(
      "flight_entry_versions",
      ["trg_versions_immutable"],
      "UPDATE flight_entry_versions SET created_at = now() - interval '3 days' WHERE entry_id = $1",
      [entryId],
    );
    const longer = { ...input, legs: [{ ...input.legs[0]!, arrivalTime: new Date(input.legs[0]!.arrivalTime.getTime() + 30 * 60_000) }] };
    await expect(amendEntry(entryId, longer, validateEntry(longer).derived!, pilot, "more", false)).rejects.toThrow(/increased/);
    const shorter = { ...input, legs: [{ ...input.legs[0]!, arrivalTime: new Date(input.legs[0]!.arrivalTime.getTime() - 30 * 60_000) }] };
    const r = await amendEntry(entryId, shorter, validateEntry(shorter).derived!, pilot, "less", false);
    expect(r.logged).toBe(true);
    // A late void is always logged too.
    expect((await voidEntry(entryId, pilot, false)).logged).toBe(true);
  });

  it("the head-state trigger refuses illegal transitions", async () => {
    const pilot = await createPilot("Trigger Pilot");
    const other = await createPilot("Other Pilot");
    const input = flight(pilot);
    const { entryId } = await createEntry(input, validateEntry(input).derived!, pilot);
    const q = (sql: string) => getPool().query(sql, [entryId]);
    await expect(q("UPDATE flight_entries SET current_version = 5 WHERE id = $1")).rejects.toThrow(/advance by one/);
    await expect(q("UPDATE flight_entries SET current_version = 1 WHERE id = $1")).rejects.toThrow(/does not exist/);
    await expect(q("UPDATE flight_entries SET locked = true WHERE id = $1")).rejects.toThrow(/without a signature/);
    await expect(getPool().query("UPDATE flight_entries SET pilot_id = $2 WHERE id = $1", [entryId, other])).rejects.toThrow(/immutable/);
    await expect(q("UPDATE flight_entries SET void_logged = true WHERE id = $1")).rejects.toThrow(/only be set when voiding/);
    await expect(q("DELETE FROM flight_entries WHERE id = $1")).rejects.toThrow(/cannot be deleted/);
    await voidEntry(entryId, pilot, false);
    await expect(q("UPDATE flight_entries SET voided = false WHERE id = $1")).rejects.toThrow(/final/);
    await expect(q("UPDATE flight_entries SET void_logged = NOT void_logged WHERE id = $1")).rejects.toThrow(/final/);
    // Versions: none on a voided entry, and only in sequence.
    await expect(
      getPool().query(
        "INSERT INTO flight_entry_versions (entry_id, version_no, content, content_hash, created_by) VALUES ($1, 1, '{}', 'x', $2)",
        [entryId, pilot],
      ),
    ).rejects.toThrow(/voided/);

    const s = await signedEntry();
    await expect(getPool().query("UPDATE flight_entries SET locked = false WHERE id = $1", [s.entryId])).rejects.toThrow(/new version/);
    await expect(
      getPool().query(
        "INSERT INTO flight_entry_versions (entry_id, version_no, content, content_hash, logged, created_by) VALUES ($1, 1, '{}', 'x', false, $2)",
        [s.entryId, s.pilot],
      ),
    ).rejects.toThrow(/change log/);
  });

  it("TRUNCATE is refused on append-only tables, and RLS is enabled everywhere", async () => {
    for (const t of ["audit_ledger", "signatures", "flight_entry_versions", "flight_entries", "account_events", "audit_checkpoints"]) {
      await expect(getPool().query(`TRUNCATE ${t} CASCADE`)).rejects.toThrow(/TRUNCATE is not permitted/);
    }
    const { rows } = await getPool().query(
      `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relrowsecurity`,
    );
    expect(rows.map((r) => r.relname)).toEqual([]);
  });

  it("verifies the whole trail, records a signed checkpoint and exposes the chain head", async () => {
    const result = await verifyAndCheckpoint("test");
    expect(result.errors).toEqual([]);
    expect(result.valid).toBe(true);
    expect(result.checkpoint).not.toBeNull();
    const head = await getLatestChainHead();
    expect(head?.seq).toBe(result.head?.seq);
    expect(result.checkpoint?.recordHash).toBe(head?.recordHash);
  });

  it("detects tampered version content", async () => {
    const { entryId } = await signedEntry();
    const { rows } = await getPool().query("SELECT content FROM flight_entry_versions WHERE entry_id = $1 AND version_no = 0", [entryId]);
    const original = rows[0].content;
    await withoutTriggers(
      "flight_entry_versions",
      ["trg_versions_immutable"],
      "UPDATE flight_entry_versions SET content = jsonb_set(content, '{remarks}', '\"tampered\"') WHERE entry_id = $1",
      [entryId],
    );
    try {
      const r = await verifyAuditTrail();
      expect(r.valid).toBe(false);
      expect(r.errors.some((e) => e.kind === "CONTENT_HASH_MISMATCH" && e.entryId === entryId)).toBe(true);
    } finally {
      await withoutTriggers(
        "flight_entry_versions",
        ["trg_versions_immutable"],
        "UPDATE flight_entry_versions SET content = $2 WHERE entry_id = $1 AND version_no = 0",
        [entryId, original],
      );
    }
    expect((await verifyAuditTrail()).valid).toBe(true);
  });

  it("detects a flipped locked flag", async () => {
    const { entryId } = await signedEntry();
    await withoutTriggers("flight_entries", ["trg_flight_entries_guard"], "UPDATE flight_entries SET locked = false WHERE id = $1", [entryId]);
    try {
      const r = await verifyAuditTrail();
      expect(r.errors.some((e) => e.kind === "HEAD_STATE_MISMATCH" && e.entryId === entryId)).toBe(true);
    } finally {
      await withoutTriggers("flight_entries", ["trg_flight_entries_guard"], "UPDATE flight_entries SET locked = true WHERE id = $1", [entryId]);
    }
    expect((await verifyAuditTrail()).valid).toBe(true);
  });

  it("detects a swapped signer name on a stored signature", async () => {
    const { entryId } = await signedEntry();
    await withoutTriggers("signatures", ["trg_signatures_immutable"], "UPDATE signatures SET signer_name = 'Forged' WHERE entry_id = $1", [entryId]);
    try {
      const r = await verifyAuditTrail();
      expect(r.errors.some((e) => e.kind === "SIGNATURE_INVALID" && e.entryId === entryId)).toBe(true);
    } finally {
      await withoutTriggers("signatures", ["trg_signatures_immutable"], "UPDATE signatures SET signer_name = 'FI One' WHERE entry_id = $1", [entryId]);
    }
    expect((await verifyAuditTrail()).valid).toBe(true);
  });

  it("detects a truncated ledger tail through the signed checkpoint", async () => {
    await signedEntry();
    const cp = await recordAuditCheckpoint("test");
    expect(cp).not.toBeNull();
    const { rows } = await getPool().query("SELECT * FROM audit_ledger ORDER BY seq DESC LIMIT 1");
    const last = rows[0];
    await withoutTriggers("audit_ledger", ["trg_ledger_immutable"], "DELETE FROM audit_ledger WHERE seq = $1", [last.seq]);
    try {
      const r = await verifyAuditTrail();
      expect(r.valid).toBe(false);
      expect(r.errors.some((e) => e.kind === "LEDGER_TRUNCATED" && e.seq === Number(last.seq))).toBe(true);
    } finally {
      await getPool().query(
        `INSERT INTO audit_ledger (seq, prev_hash, event_type, entry_id, payload_hash, actor_id, recorded_at, record_hash)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [last.seq, last.prev_hash, last.event_type, last.entry_id, last.payload_hash, last.actor_id, last.recorded_at, last.record_hash],
      );
    }
    expect((await verifyAuditTrail()).valid).toBe(true);
  });

  it("refuses an out-of-sequence ledger append", async () => {
    const { rows } = await getPool().query("SELECT * FROM audit_ledger ORDER BY seq DESC LIMIT 1");
    const last = rows[0];
    await expect(
      getPool().query(
        `INSERT INTO audit_ledger (seq, prev_hash, event_type, entry_id, payload_hash, actor_id, recorded_at, record_hash)
         VALUES ($1,$2,$3,$4,$5,$6,now(),$7)`,
        [Number(last.seq) + 1, "f".repeat(64), "VOID", last.entry_id, "x", last.actor_id, "y"],
      ),
    ).rejects.toThrow(/out of sequence/);
  });
});
