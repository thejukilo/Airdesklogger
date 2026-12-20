/**
 * Persistence for logbook entries with full audit semantics.
 *
 * Invariants enforced here (in addition to the DB triggers, see schema.sql
 * block fix/sign):
 *   - creating or amending an entry appends an immutable version snapshot AND a
 *     chained ledger record in the same transaction;
 *   - amending a signed (locked) entry is permitted but always logged; the old
 *     signature stays attached to the superseded version;
 *   - after the 48-hour window an amendment may not increase the flight time;
 *   - a signed entry cannot be voided;
 *   - signing attests the CURRENT version's content hash (which the signer must
 *     echo back), only under an open sign-off request addressed to the signer,
 *     records a SIGN ledger event attributed to the signer, and locks the entry.
 *
 * Ledger appends take a transaction-scoped advisory lock so concurrent writers
 * cannot produce a forked/duplicated sequence.
 */

import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import type { PoolClient } from "pg";
import { getPool, withTransaction } from "./pool.js";
import type { DerivedColumns, FlightEntryInput, FstdSessionInput } from "../domain/types.js";
import { toUtcIso } from "../domain/time.js";
import {
  appendRecord,
  hashContent,
  type LedgerEventType,
  type LedgerRecord,
} from "../domain/hashChain.js";
import {
  CURRENT_PAYLOAD_VERSION,
  hashEvidence,
  hashSignatureImage,
  signatureLedgerObject,
  signEntry as edSignEntry,
  verifyStoredSignature,
  verifySignature,
  type Signature,
  type SignerRole,
  type SigningPayload,
  type SigningEvidence,
  type VerificationMethod,
} from "../domain/signature.js";
import { getPlatformSigningKey, type PlatformKey } from "../domain/platformKeys.js";
import { canSignAs, type Role, type SignerCapacity } from "../auth/roles.js";

/** A business-rule violation the API maps to an HTTP status. */
export class EntryRuleError extends Error {
  status: number;
  constructor(message: string, status = 409) {
    super(message);
    this.name = "EntryRuleError";
    this.status = status;
  }
}

/** 48 hours from the initial entry (FOCA 2.3.5 / 2.3.7). */
export const GRACE_MS = 48 * 60 * 60 * 1000;

function tokenHash(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

const LEDGER_LOCK_KEY = 947_213_001; // arbitrary, stable advisory-lock id

/** Canonical, hashable content for a version (UTC ISO strings, no Date objects). */
export function buildVersionContent(input: FlightEntryInput, derived: DerivedColumns) {
  return {
    pilotId: input.pilotId,
    aircraft: input.aircraft,
    legs: input.legs.map((l) => ({
      departurePlace: l.departurePlace,
      departureTime: toUtcIso(l.departureTime),
      arrivalPlace: l.arrivalPlace,
      arrivalTime: toUtcIso(l.arrivalTime),
      ...(l.departurePlaceName !== undefined ? { departurePlaceName: l.departurePlaceName } : {}),
      ...(l.arrivalPlaceName !== undefined ? { arrivalPlaceName: l.arrivalPlaceName } : {}),
    })),
    picName: input.picName,
    landings: input.landings,
    conditions: input.conditions,
    function: input.function,
    remarks: input.remarks,
    columns: {
      ...derived,
      departureTime: toUtcIso(derived.departureTime),
      arrivalTime: toUtcIso(derived.arrivalTime),
    },
  };
}

async function appendLedger(
  client: PoolClient,
  event: { eventType: LedgerEventType; entryId: string; payloadHash: string; actorId: string },
): Promise<LedgerRecord> {
  await client.query("SELECT pg_advisory_xact_lock($1)", [LEDGER_LOCK_KEY]);
  const { rows } = await client.query(
    "SELECT seq, prev_hash, event_type, entry_id, payload_hash, actor_id, recorded_at, record_hash FROM audit_ledger ORDER BY seq DESC LIMIT 1",
  );
  const prev: LedgerRecord | null = rows[0]
    ? {
        seq: Number(rows[0].seq),
        prevHash: rows[0].prev_hash,
        eventType: rows[0].event_type,
        entryId: rows[0].entry_id,
        payloadHash: rows[0].payload_hash,
        actorId: rows[0].actor_id,
        recordedAt: toUtcIso(rows[0].recorded_at),
        recordHash: rows[0].record_hash,
      }
    : null;

  const record = appendRecord(prev, { ...event, recordedAt: toUtcIso(new Date()) });
  await client.query(
    `INSERT INTO audit_ledger (seq, prev_hash, event_type, entry_id, payload_hash, actor_id, recorded_at, record_hash)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      record.seq,
      record.prevHash,
      record.eventType,
      record.entryId,
      record.payloadHash,
      record.actorId,
      record.recordedAt,
      record.recordHash,
    ],
  );
  return record;
}

export async function createPilot(name: string, licenseNumber?: string, publicKey?: string): Promise<string> {
  const { rows } = await getPool().query(
    "INSERT INTO pilots (name, license_number, public_key) VALUES ($1,$2,$3) RETURNING id",
    [name, licenseNumber ?? null, publicKey ?? null],
  );
  return rows[0].id as string;
}

export interface CreatedEntry {
  entryId: string;
  versionNo: number;
  contentHash: string;
  /** True when a client-supplied id already existed, so this create was a no-op replay. */
  idempotent?: boolean;
}

/**
 * Thrown when a create supplies a client id that already belongs to a different
 * holder. Random v4 UUIDs make this effectively impossible in normal use; it is
 * a guard against a client replaying someone else's id. The handler maps it to a
 * 409 so no other holder's entry is touched or revealed.
 */
export class EntryConflictError extends Error {
  constructor(message = "Entry id already in use.") {
    super(message);
    this.name = "EntryConflictError";
  }
}

export async function createEntry(
  input: FlightEntryInput,
  derived: DerivedColumns,
  actorId: string,
  reason = "initial entry",
  opts: {
    /** Runs inside the creating transaction after the entry is inserted; a
     * throw rolls the whole entry back (used for atomic import idempotency). */
    afterInsert?: (client: PoolClient, entryId: string) => Promise<void>;
    /**
     * A client-generated UUID for offline logging. When present the create is
     * idempotent on that id: replaying it (flaky network, resumed sync outbox,
     * double submit) never produces a duplicate entry. The id is identity only;
     * it is never part of the hashed content or the ledger payload.
     */
    clientId?: string;
  } = {},
): Promise<CreatedEntry> {
  return withTransaction(async (client) => {
    const content = buildVersionContent(input, derived);
    const contentHash = hashContent(content);

    if (opts.clientId) {
      const inserted = await client.query(
        `INSERT INTO flight_entries (id, pilot_id, current_version) VALUES ($1, $2, 0)
         ON CONFLICT (id) DO NOTHING
         RETURNING id`,
        [opts.clientId, input.pilotId],
      );
      if (inserted.rows.length === 0) {
        // The id already exists: this is a replayed create. Confirm it belongs to
        // this holder, then return the existing entry untouched (no second
        // version row, no second ledger record).
        const { rows: existing } = await client.query(
          "SELECT pilot_id, current_version FROM flight_entries WHERE id = $1",
          [opts.clientId],
        );
        if (existing.length === 0 || existing[0].pilot_id !== input.pilotId) {
          throw new EntryConflictError();
        }
        const versionNo = Number(existing[0].current_version);
        const { rows: ver } = await client.query(
          "SELECT content_hash FROM flight_entry_versions WHERE entry_id = $1 AND version_no = $2",
          [opts.clientId, versionNo],
        );
        return {
          entryId: opts.clientId,
          versionNo,
          contentHash: (ver[0]?.content_hash as string | undefined) ?? contentHash,
          idempotent: true,
        };
      }

      await client.query(
        `INSERT INTO flight_entry_versions (entry_id, version_no, content, content_hash, change_reason, created_by)
         VALUES ($1, 0, $2, $3, $4, $5)`,
        [opts.clientId, content, contentHash, reason, actorId],
      );
      await appendLedger(client, { eventType: "CREATE", entryId: opts.clientId, payloadHash: contentHash, actorId });
      if (opts.afterInsert) await opts.afterInsert(client, opts.clientId);
      return { entryId: opts.clientId, versionNo: 0, contentHash };
    }

    const { rows } = await client.query(
      "INSERT INTO flight_entries (pilot_id, current_version) VALUES ($1, 0) RETURNING id",
      [input.pilotId],
    );
    const entryId = rows[0].id as string;

    await client.query(
      `INSERT INTO flight_entry_versions (entry_id, version_no, content, content_hash, change_reason, created_by)
       VALUES ($1, 0, $2, $3, $4, $5)`,
      [entryId, content, contentHash, reason, actorId],
    );

    await appendLedger(client, { eventType: "CREATE", entryId, payloadHash: contentHash, actorId });
    if (opts.afterInsert) await opts.afterInsert(client, entryId);
    return { entryId, versionNo: 0, contentHash };
  });
}

/** Canonical, hashable content for an FSTD session row. */
export function buildFstdContent(input: FstdSessionInput, derived: DerivedColumns) {
  return {
    kind: "FSTD" as const,
    pilotId: input.pilotId,
    deviceType: input.deviceType,
    qualificationNumber: input.qualificationNumber,
    instruction: input.instruction,
    date: toUtcIso(input.date),
    totalMinutes: input.totalMinutes,
    remarks: input.remarks,
    columns: { ...derived, departureTime: toUtcIso(derived.departureTime), arrivalTime: toUtcIso(derived.arrivalTime) },
  };
}

/** Record a synthetic training session. Shares the audit trail with flights. */
export async function createFstdEntry(
  input: FstdSessionInput,
  derived: DerivedColumns,
  actorId: string,
  reason = "fstd session",
): Promise<CreatedEntry> {
  return withTransaction(async (client) => {
    const content = buildFstdContent(input, derived);
    const contentHash = hashContent(content);

    const { rows } = await client.query(
      "INSERT INTO flight_entries (pilot_id, current_version) VALUES ($1, 0) RETURNING id",
      [input.pilotId],
    );
    const entryId = rows[0].id as string;

    await client.query(
      `INSERT INTO flight_entry_versions (entry_id, version_no, content, content_hash, change_reason, created_by)
       VALUES ($1, 0, $2, $3, $4, $5)`,
      [entryId, content, contentHash, reason, actorId],
    );

    await appendLedger(client, { eventType: "CREATE", entryId, payloadHash: contentHash, actorId });
    return { entryId, versionNo: 0, contentHash };
  });
}

export interface AmendedEntry extends CreatedEntry {
  /** Whether the amendment is part of the exported change log. */
  logged: boolean;
  /** Whether the amendment superseded a signature (the entry was locked). */
  supersededSignature: boolean;
}

/**
 * Append a new version of an entry.
 *
 *   - Within 48 hours of the initial entry an unsigned entry may be corrected
 *     without appearing in the change log (`logged` = false, FOCA 2.3.7).
 *   - After 48 hours the change is always logged and may not increase the total
 *     flight time (FOCA 2.3.5).
 *   - Amending a signed entry is always logged regardless of the window; the
 *     entry is reopened and the old signature remains on the superseded version
 *     (FOCA 2.4.5).
 *   - Open sign-off requests covering the entry are invalidated.
 */
export async function amendEntry(
  entryId: string,
  input: FlightEntryInput,
  derived: DerivedColumns,
  actorId: string,
  reason: string,
  logged = true,
): Promise<AmendedEntry> {
  return withTransaction(async (client) => {
    const { rows: head } = await client.query(
      `SELECT e.current_version, e.locked, e.voided,
              (SELECT created_at FROM flight_entry_versions WHERE entry_id = e.id AND version_no = 0) AS created_at,
              (cv.content->'columns'->>'total')::int AS total
         FROM flight_entries e
         JOIN flight_entry_versions cv ON cv.entry_id = e.id AND cv.version_no = e.current_version
        WHERE e.id = $1
        FOR UPDATE OF e`,
      [entryId],
    );
    const h = head[0];
    if (!h) throw new Error(`Entry ${entryId} not found`);
    if (h.voided) throw new EntryRuleError("This entry has been deleted and cannot be amended.");

    const within48h = Date.now() < new Date(h.created_at).getTime() + GRACE_MS;
    if (!within48h && Number(derived.total) > Number(h.total ?? 0)) {
      throw new EntryRuleError(
        "More than 48 hours after the initial entry the flight time may only be reduced, not increased (FOCA 2.3.5).",
        422,
      );
    }
    const wasLocked = Boolean(h.locked);
    const isLogged = logged || !within48h || wasLocked;

    const versionNo = Number(h.current_version) + 1;
    const content = buildVersionContent(input, derived);
    const contentHash = hashContent(content);

    await client.query(
      `INSERT INTO flight_entry_versions (entry_id, version_no, content, content_hash, change_reason, logged, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [entryId, versionNo, content, contentHash, isLogged ? reason : null, isLogged, actorId],
    );
    // Advancing the version reopens a signed entry in the same statement (the
    // head trigger only allows unlocking together with a version increment).
    await client.query(
      "UPDATE flight_entries SET current_version = $2, locked = false, locked_at = NULL WHERE id = $1",
      [entryId, versionNo],
    );
    await invalidateOpenRequests(client, entryId);

    await appendLedger(client, { eventType: "MODIFY", entryId, payloadHash: contentHash, actorId });
    return { entryId, versionNo, contentHash, logged: isLogged, supersededSignature: wasLocked };
  });
}

/** Close every open sign-off request that covers the entry (after an amend or void). */
async function invalidateOpenRequests(client: PoolClient, entryId: string): Promise<void> {
  await client.query(
    `UPDATE signoff_requests r SET invalidated_at = now()
      WHERE r.used_at IS NULL AND r.invalidated_at IS NULL
        AND (r.entry_id = $1 OR EXISTS (SELECT 1 FROM signoff_request_entries sre
                                         WHERE sre.request_id = r.id AND sre.entry_id = $1))`,
    [entryId],
  );
}

/** The signer's persistent registered public key (account key, or legacy pilots.public_key). */
async function registeredKey(client: PoolClient | ReturnType<typeof getPool>, signerId: string): Promise<string | null> {
  const { rows } = await client.query(
    "SELECT COALESCE(signing_public_key, public_key) AS key FROM pilots WHERE id = $1",
    [signerId],
  );
  return (rows[0]?.key as string | undefined) ?? null;
}

function samePem(a: string, b: string): boolean {
  return a.replace(/\s+/g, "") === b.replace(/\s+/g, "");
}

/** Ledger actor for account-less sign-offs (system row created by the migration). */
export const EXTERNAL_SIGNER_ACTOR_ID = "00000000-0000-4000-8000-00000000e51c";

const NO_EVIDENCE: SigningEvidence = {
  ip: null,
  userAgent: null,
  geoCountry: null,
  geoRegion: null,
  geoCity: null,
  samePartySuspected: false,
};

interface SignerSnapshot {
  /** The signerId bound into the payload (account UUID, or "link:<requestId>"). */
  signerId: string;
  /** signatures.signer_id: the account whose registered key signs, else null. */
  accountId: string | null;
  /** Ledger actor of the SIGN event. */
  actorId: string;
  signerRole: SignerRole;
  signerName?: string | null | undefined;
  signerEmail?: string | null | undefined;
  signerLicense?: string | null | undefined;
  signedPlace?: string | null | undefined;
  signatureImage?: string | null | undefined;
  verificationMethod?: VerificationMethod | null | undefined;
  signerVerified?: boolean | null | undefined;
  evidence?: SigningEvidence | null | undefined;
}

type SigningKey =
  | { kind: "account"; keys: { privateKey: string; publicKey: string } }
  | { kind: "platform"; key: PlatformKey };

/**
 * Sign the current version of a locked-for-update entry inside the caller's
 * transaction: build the v2 payload, sign with the signer's REGISTERED key (or,
 * for an account-less signer, the platform attestation key), store the row with
 * its evidence, lock the entry and append a SIGN ledger record attributed to
 * the signer (or the external-signer system actor). Callers have already
 * checked authorisation.
 */
async function signLockedEntry(
  client: PoolClient,
  entryId: string,
  versionNo: number,
  contentHash: string,
  signingKey: SigningKey,
  signer: SignerSnapshot,
  signedAt: string,
  signFn: (privateKeyPem: string, payload: SigningPayload) => string,
): Promise<Signature> {
  let publicKey: string;
  let privateKeyPem: string;
  let attestationKeyId: string | null = null;
  if (signingKey.kind === "account") {
    if (!signer.accountId) throw new Error("Account signature without an account.");
    const registered = await registeredKey(client, signer.accountId);
    if (!registered) throw new EntryRuleError("The signer has no registered signing key.", 409);
    if (!samePem(registered, signingKey.keys.publicKey)) {
      throw new EntryRuleError("Signatures must be made with the signer's registered key.", 409);
    }
    publicKey = registered;
    privateKeyPem = signingKey.keys.privateKey;
  } else {
    publicKey = signingKey.key.publicKey;
    privateKeyPem = signingKey.key.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    attestationKeyId = signingKey.key.keyId;
  }
  const evidence = signer.evidence ?? NO_EVIDENCE;
  const payload: SigningPayload = {
    payloadVersion: CURRENT_PAYLOAD_VERSION,
    entryId,
    contentHash,
    signerId: signer.signerId,
    signerRole: signer.signerRole,
    signedAt,
    signerName: signer.signerName ?? null,
    signerEmail: signer.signerEmail ?? null,
    signerLicense: signer.signerLicense ?? null,
    signedPlace: signer.signedPlace ?? null,
    signatureImageHash: hashSignatureImage(signer.signatureImage),
    verificationMethod: signer.verificationMethod ?? null,
    signerVerified: signer.signerVerified ?? null,
    evidenceHash: hashEvidence(evidence),
  };
  const signature: Signature = { ...payload, signature: signFn(privateKeyPem, payload), publicKey };
  if (!verifySignature(signature, { trustedPublicKey: publicKey })) {
    throw new Error("Refusing to store an invalid signature");
  }

  await client.query(
    `INSERT INTO signatures (entry_id, version_no, signer_id, signer_role, content_hash, signature, public_key, signed_at,
                             signature_image, signer_name, signer_email, signer_license, signed_place, payload_signer_id,
                             payload_version, verification_method, signer_verified, same_party_suspected, signer_ip,
                             signer_user_agent, signer_geo_country, signer_geo_region, signer_geo_city, attestation_key_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)`,
    [
      entryId,
      versionNo,
      signer.accountId,
      signer.signerRole,
      contentHash,
      signature.signature,
      publicKey,
      signedAt,
      signer.signatureImage ?? null,
      payload.signerName,
      payload.signerEmail,
      payload.signerLicense,
      payload.signedPlace,
      signer.signerId,
      CURRENT_PAYLOAD_VERSION,
      payload.verificationMethod,
      payload.signerVerified,
      evidence.samePartySuspected,
      evidence.ip,
      evidence.userAgent,
      evidence.geoCountry,
      evidence.geoRegion,
      evidence.geoCity,
      attestationKeyId,
    ],
  );
  await client.query("UPDATE flight_entries SET locked = true, locked_at = $2 WHERE id = $1", [entryId, signedAt]);
  await appendLedger(client, {
    eventType: "SIGN",
    entryId,
    payloadHash: hashContent(signatureLedgerObject(signature)),
    actorId: signer.actorId,
  });
  return signature;
}

/**
 * LOW-LEVEL primitive: sign an entry's current version and lock it, without
 * any sign-off request. Only for tests, scripts and server-internal use; every
 * API path must go through signRequestedEntries, which enforces decision 2
 * (an open request addressed to the signer, and the version they reviewed).
 * Still enforced here: the entry is neither voided nor locked, the signer is
 * not the holder, `expectedContentHash` (when given) matches, and the keys are
 * the signer's registered key.
 */
export async function signCurrentVersion(
  entryId: string,
  keys: { privateKey: string; publicKey: string },
  signer: {
    signerId: string;
    signerRole: Signature["signerRole"];
    signedAt?: string;
    signatureImage?: string;
    signerName?: string;
    signerEmail?: string;
    signerLicense?: string;
    signedPlace?: string;
  },
  signFn: (privateKeyPem: string, payload: SigningPayload) => string,
  opts: { expectedContentHash?: string } = {},
): Promise<Signature> {
  return withTransaction(async (client) => {
    const { rows: head } = await client.query(
      `SELECT e.pilot_id, e.current_version, e.locked, e.voided, v.content_hash
         FROM flight_entries e
         JOIN flight_entry_versions v ON v.entry_id = e.id AND v.version_no = e.current_version
        WHERE e.id = $1 FOR UPDATE OF e`,
      [entryId],
    );
    const h = head[0];
    if (!h) throw new Error(`Entry ${entryId} not found`);
    if (h.voided) throw new EntryRuleError(`Entry ${entryId} is deleted and cannot be signed`);
    if (h.locked) throw new EntryRuleError(`Entry ${entryId} is already locked`);
    if (h.pilot_id === signer.signerId) throw new EntryRuleError("A holder cannot countersign their own entry.", 403);
    if (opts.expectedContentHash !== undefined && opts.expectedContentHash !== h.content_hash) {
      throw new EntryRuleError("The entry changed since it was reviewed; reload it and sign again.");
    }
    return signLockedEntry(
      client,
      entryId,
      Number(h.current_version),
      h.content_hash as string,
      { kind: "account", keys },
      { ...signer, accountId: signer.signerId, actorId: signer.signerId },
      signer.signedAt ?? toUtcIso(new Date()),
      signFn,
    );
  });
}

export async function getCurrentVersion(entryId: string) {
  const { rows } = await getPool().query(
    `SELECT v.version_no, v.content, v.content_hash, e.locked
       FROM flight_entries e
       JOIN flight_entry_versions v ON v.entry_id = e.id AND v.version_no = e.current_version
      WHERE e.id = $1`,
    [entryId],
  );
  return rows[0] ?? null;
}

/** Ownership and lock state, without loading the full content. */
export async function getEntryMeta(
  entryId: string,
): Promise<{ pilotId: string; locked: boolean; voided: boolean; currentVersion: number } | null> {
  const { rows } = await getPool().query(
    "SELECT pilot_id, locked, voided, current_version FROM flight_entries WHERE id = $1",
    [entryId],
  );
  if (!rows[0]) return null;
  return {
    pilotId: rows[0].pilot_id as string,
    locked: Boolean(rows[0].locked),
    voided: Boolean(rows[0].voided),
    currentVersion: Number(rows[0].current_version),
  };
}

/**
 * Void (remove from the logbook) an unsigned entry. The row, its versions and the
 * ledger are kept for the audit trail, but the entry no longer appears in the
 * logbook, exports or overlap checks. A signed (locked) entry cannot be voided
 * (decision 3); the database trigger enforces the same. A void more than 48
 * hours after the initial entry is always logged.
 */
export async function voidEntry(entryId: string, actorId: string, logged = true): Promise<{ logged: boolean }> {
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `SELECT e.current_version, e.voided, e.locked, e.void_logged,
              (SELECT created_at FROM flight_entry_versions WHERE entry_id = e.id AND version_no = 0) AS created_at
         FROM flight_entries e WHERE e.id = $1 FOR UPDATE`,
      [entryId],
    );
    const row = rows[0];
    if (!row) throw new Error("Entry not found.");
    if (row.voided) return { logged: Boolean(row.void_logged) };
    if (row.locked) throw new EntryRuleError("A signed entry cannot be deleted. Amend it instead; the change is logged.");
    const within48h = Date.now() < new Date(row.created_at).getTime() + GRACE_MS;
    const isLogged = logged || !within48h;
    const { rows: vrows } = await client.query(
      "SELECT content_hash FROM flight_entry_versions WHERE entry_id = $1 AND version_no = $2",
      [entryId, row.current_version],
    );
    const payloadHash = (vrows[0]?.content_hash as string) ?? "void";
    await client.query(
      "UPDATE flight_entries SET voided = true, voided_at = now(), void_logged = $2 WHERE id = $1",
      [entryId, isLogged],
    );
    await invalidateOpenRequests(client, entryId);
    await appendLedger(client, { eventType: "VOID", entryId, payloadHash, actorId });
    return { logged: isLogged };
  });
}

/** Entries belonging to one holder, newest first, with the full content for display. */
export async function listEntriesForPilot(
  pilotId: string,
  opts: { includeVoided?: boolean } = {},
) {
  const { rows } = await getPool().query(
    `SELECT e.id, e.locked, e.voided, e.voided_at, v.content,
            ei.token_id   AS import_token_id,
            ei.imported_at AS import_at,
            it.name        AS import_source
       FROM flight_entries e
       JOIN flight_entry_versions v ON v.entry_id = e.id AND v.version_no = e.current_version
       LEFT JOIN entry_imports ei ON ei.entry_id = e.id
       LEFT JOIN import_tokens it ON it.id = ei.token_id
      WHERE e.pilot_id = $1
        AND ($2::boolean OR e.voided = false)
      ORDER BY v.content->'columns'->>'date' DESC, e.created_at DESC`,
    [pilotId, opts.includeVoided ?? false],
  );
  return rows;
}

/**
 * The date of an existing flight whose time window overlaps [startIso, endIso)
 * for this holder, or null when there is none. A pilot cannot be on two flights
 * at once. FSTD sessions carry no flight time and are excluded, as is an entry
 * being amended (excludeEntryId). Endpoints touch: a flight landing exactly when
 * another departs does not overlap.
 */
export interface OverlappingFlight {
  entryId: string;
  date: string;
  /** A signed (locked) clashing entry cannot be voided, so it cannot be replaced. */
  locked: boolean;
}

export async function findOverlappingFlight(
  pilotId: string,
  startIso: string,
  endIso: string,
  excludeEntryId?: string,
): Promise<OverlappingFlight | null> {
  const { rows } = await getPool().query(
    `SELECT e.id, e.locked, v.content->'columns'->>'date' AS date
       FROM flight_entries e
       JOIN flight_entry_versions v ON v.entry_id = e.id AND v.version_no = e.current_version
      WHERE e.pilot_id = $1 AND e.voided = false
        AND ($4::uuid IS NULL OR e.id <> $4::uuid)
        AND COALESCE(v.content->'columns'->>'kind', 'FLIGHT') = 'FLIGHT'
        AND (v.content->'columns'->>'departureTime')::timestamptz < $3::timestamptz
        AND (v.content->'columns'->>'arrivalTime')::timestamptz   > $2::timestamptz
      LIMIT 1`,
    [pilotId, startIso, endIso, excludeEntryId ?? null],
  );
  return rows[0]
    ? { entryId: rows[0].id as string, date: rows[0].date as string, locked: Boolean(rows[0].locked) }
    : null;
}

/**
 * Every sign-off on an entry, for the entry view. A signature on an earlier
 * version was superseded by a later amendment and is shown as such (S4). Each
 * signature is re-verified against the trusted key (signer's registered key or
 * the platform attestation key, S9), with its evidence and anomaly flags.
 */
export async function getEntrySignatures(entryId: string) {
  const { rows } = await getPool().query(
    `SELECT s.*, e.current_version, p.name AS account_name,
            COALESCE(p.signing_public_key, p.public_key) AS registered_key
       FROM signatures s
       JOIN flight_entries e ON e.id = s.entry_id
       LEFT JOIN pilots p ON p.id = s.signer_id
      WHERE s.entry_id = $1
      ORDER BY s.signed_at ASC`,
    [entryId],
  );
  return rows.map((r) => {
    const superseded = Number(r.version_no) !== Number(r.current_version);
    const method = (r.verification_method as string | null) ?? null;
    return {
      signerName: ((r.signer_name ?? r.account_name) as string) ?? "",
      signerRole: r.signer_role as string,
      signedAt: new Date(r.signed_at).toISOString().replace(/\.\d{3}Z$/, "Z"),
      signatureImage: (r.signature_image as string) ?? null,
      signerLicense: (r.signer_license as string) ?? null,
      signedPlace: (r.signed_place as string) ?? null,
      signerEmail: (r.signer_email as string) ?? null,
      versionNo: Number(r.version_no),
      status: superseded ? ("SUPERSEDED" as const) : ("CURRENT" as const),
      verificationMethod: method,
      /** Account signatures use the signer's own key; others are platform-attested. */
      attestation: r.signer_id ? ("SIGNER_KEY" as const) : r.attestation_key_id ? ("PLATFORM" as const) : ("LEGACY" as const),
      signerVerified: r.signer_verified === null || r.signer_verified === undefined ? null : Boolean(r.signer_verified),
      samePartySuspected: Boolean(r.same_party_suspected),
      evidence: {
        ip: (r.signer_ip as string) ?? null,
        country: (r.signer_geo_country as string) ?? null,
        region: (r.signer_geo_region as string) ?? null,
        city: (r.signer_geo_city as string) ?? null,
      },
      valid: verifyStoredSignature(r),
    };
  });
}

export async function getHistory(entryId: string) {
  // Only logged versions are part of the change history; an edit made inside the
  // 48-hour window (logged=false) is not shown (FOCA 2.3.7).
  const { rows } = await getPool().query(
    `SELECT version_no, content_hash, change_reason, created_by, created_at
       FROM flight_entry_versions WHERE entry_id = $1 AND logged = true ORDER BY version_no`,
    [entryId],
  );
  return rows;
}

/** Context the edit/delete rules need: when it was first logged, current total, status. */
export async function getEntryEditContext(
  entryId: string,
): Promise<{ pilotId: string; locked: boolean; voided: boolean; createdAt: string; total: number; kind: string } | null> {
  const { rows } = await getPool().query(
    `SELECT e.pilot_id, e.locked, e.voided,
            (SELECT created_at FROM flight_entry_versions WHERE entry_id = e.id AND version_no = 0) AS created_at,
            (cv.content->'columns'->>'total')::int AS total,
            COALESCE(cv.content->'columns'->>'kind', 'FLIGHT') AS kind
       FROM flight_entries e
       JOIN flight_entry_versions cv ON cv.entry_id = e.id AND cv.version_no = e.current_version
      WHERE e.id = $1`,
    [entryId],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    pilotId: r.pilot_id as string,
    locked: Boolean(r.locked),
    voided: Boolean(r.voided),
    createdAt: new Date(r.created_at).toISOString(),
    total: Number(r.total ?? 0),
    kind: String(r.kind),
  };
}

/** Signers of the current version with an email, to ask them to re-sign after an edit reopened it. */
export async function getEntrySignerContacts(
  entryId: string,
): Promise<Array<{ name: string; email: string; role: string }>> {
  const { rows } = await getPool().query(
    `SELECT COALESCE(s.signer_email, p.email) AS email, COALESCE(s.signer_name, p.name) AS name, s.signer_role AS role
       FROM signatures s
       JOIN flight_entries e ON e.id = s.entry_id
       LEFT JOIN pilots p ON p.id = s.signer_id AND p.deleted_at IS NULL
      WHERE s.entry_id = $1 AND s.version_no = e.current_version`,
    [entryId],
  );
  return rows
    .filter((r) => r.email)
    .map((r) => ({ name: (r.name as string) ?? "", email: r.email as string, role: r.role as string }));
}

export async function getLedger(): Promise<LedgerRecord[]> {
  const { rows } = await getPool().query(
    "SELECT seq, prev_hash, event_type, entry_id, payload_hash, actor_id, recorded_at, record_hash FROM audit_ledger ORDER BY seq",
  );
  return rows.map((r) => ({
    seq: Number(r.seq),
    prevHash: r.prev_hash,
    eventType: r.event_type,
    entryId: r.entry_id,
    payloadHash: r.payload_hash,
    actorId: r.actor_id,
    recordedAt: toUtcIso(r.recorded_at),
    recordHash: r.record_hash,
  }));
}


// ---- Sign-off requests ----------------------------------------------------------
//
// The holder asks a named signer (name + email + capacity) to countersign one
// or more entries. FOCA GM/INFO 2.4.3 accepts a signature drawn on a device
// screen and needs no signer identification; 2.4.4 requires that the USER
// cannot tamper with the signature; 2.4.5 that a change invalidates it. Ways to
// sign:
//   - email_link:  a single-use link emailed to the signer's address. The raw
//                  token is only ever emailed; the holder never sees it.
//   - in_person:   on the holder's device via a short-lived (15 min), single-use
//                  handle bound to the request and the pinned entry versions.
//                  With SIGNOFF_INPERSON_OTP=true the signer must also enter a
//                  6-digit code emailed to the address stored on the request
//                  (method email_otp).
//   - account_mfa: a registered signer with an admin-verified role signs in the
//                  app with their own key and MFA (api/entries/[id]/sign.ts).
// Account-less signatures are made with the platform attestation key over a v2
// payload binding name, licence, place, image hash and the captured evidence,
// so neither the holder nor anyone with database access can swap them
// undetected. Every request pins the version of each entry; amending or voiding
// an entry invalidates open requests covering it; the client must echo the
// content hash of what the signer reviewed.

export interface SignoffRequestEntry {
  entryId: string;
  /** Version the request was made for; null on legacy rows. */
  versionNo: number | null;
  signedAt: string | null;
}

export interface SignoffRequest {
  id: string;
  entryIds: string[];
  entries: SignoffRequestEntry[];
  /** The account registered with the signer email at request time, if any. */
  signerId: string | null;
  signerName: string;
  signerEmail: string;
  capacity: SignerRole;
  createdBy: string;
  inPerson: boolean;
  expiresAt: string;
}

const MAX_ENTRIES_PER_REQUEST = 200;
const IN_PERSON_TTL_MS = 15 * 60 * 1000;
const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const OTP_MAX_SENDS = 5;

/** Whether in-person signing additionally requires an emailed one-time code. */
export function inPersonOtpRequired(): boolean {
  return process.env.SIGNOFF_INPERSON_OTP === "true";
}

/** Common public mail domains: a shared domain there says nothing about the parties. */
const PUBLIC_MAIL_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "yahoo.com", "icloud.com",
  "me.com", "mac.com", "aol.com", "gmx.ch", "gmx.net", "gmx.de", "gmx.com", "bluewin.ch", "sunrise.ch", "hispeed.ch",
  "web.de", "proton.me", "protonmail.com", "pm.me", "yahoo.fr", "orange.fr", "free.fr", "t-online.de",
]);

function emailDomain(email: string): string {
  return email.trim().toLowerCase().split("@").pop() ?? "";
}

/**
 * Whether this email belongs to a live, email-verified account whose
 * admin-verified roles permit the capacity (the verified-signer directory).
 * Informational for account-less signatures (shown on the entry and export).
 */
export async function isVerifiedSigner(
  db: Pick<PoolClient, "query">,
  email: string,
  capacity: SignerRole,
): Promise<boolean> {
  const { rows } = await db.query(
    "SELECT roles, email_verified FROM pilots WHERE lower(email) = lower($1) AND deleted_at IS NULL",
    [email.trim()],
  );
  const r = rows[0];
  return Boolean(r && r.email_verified && canSignAs((r.roles as Role[]) ?? [], capacity as SignerCapacity));
}

/**
 * Create a sign-off request covering one or more of the holder's entries.
 *
 * Returns the raw token. EMAIL mode: the caller must email it to the signer and
 * never return it to the holder (valid 72 h by default). IN-PERSON mode: the
 * token is a short-lived (15 min) single-use handle the holder's device uses to
 * open the signing page. Every entry must belong to the holder and be open;
 * each entry's current version is pinned. The signer email may not be the
 * holder's own.
 */
export async function createSignoffRequest(input: {
  entryIds: string[];
  signerName: string;
  signerEmail: string;
  capacity: SignerRole;
  createdBy: string;
  inPerson?: boolean;
  ttlHours?: number;
}): Promise<{ requestId: string; token: string; expiresAt: string; signerVerified: boolean }> {
  const entryIds = [...new Set(input.entryIds)].sort();
  if (entryIds.length === 0) throw new EntryRuleError("At least one entry is required.", 400);
  if (entryIds.length > MAX_ENTRIES_PER_REQUEST) {
    throw new EntryRuleError(`A request can cover at most ${MAX_ENTRIES_PER_REQUEST} entries.`, 400);
  }
  const signerEmail = input.signerEmail.trim().toLowerCase();
  const token = randomBytes(32).toString("base64url");
  const ttlMs = input.inPerson ? IN_PERSON_TTL_MS : (input.ttlHours ?? 72) * 3_600_000;
  const expiresAt = new Date(Date.now() + ttlMs).toISOString();
  return withTransaction(async (client) => {
    const { rows: holderRows } = await client.query("SELECT email FROM pilots WHERE id = $1", [input.createdBy]);
    const holderEmail = ((holderRows[0]?.email as string | null) ?? "").toLowerCase();
    const { rows: acct } = await client.query(
      "SELECT id FROM pilots WHERE lower(email) = $1 AND deleted_at IS NULL",
      [signerEmail],
    );
    const signerId = (acct[0]?.id as string | undefined) ?? null;
    if ((holderEmail && signerEmail === holderEmail) || signerId === input.createdBy) {
      throw new EntryRuleError("You cannot ask yourself to countersign. Enter the signer's own email address.", 403);
    }
    const signerVerified = await isVerifiedSigner(client, signerEmail, input.capacity);

    const versions = new Map<string, number>();
    for (const entryId of entryIds) {
      const { rows } = await client.query(
        "SELECT pilot_id, current_version, locked, voided FROM flight_entries WHERE id = $1 FOR UPDATE",
        [entryId],
      );
      const e = rows[0];
      if (!e || e.voided) throw new EntryRuleError("Entry not found.", 404);
      if (e.pilot_id !== input.createdBy) throw new EntryRuleError("Only the holder may request a sign-off.", 403);
      if (e.locked) throw new EntryRuleError("One of the selected entries is already signed.");
      versions.set(entryId, Number(e.current_version));
    }
    const { rows } = await client.query(
      `INSERT INTO signoff_requests (entry_id, token_hash, signer_name, signer_email, capacity, created_by, expires_at,
                                     signer_id, in_person, request_version)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,2) RETURNING id`,
      [
        entryIds[0],
        tokenHash(token),
        input.signerName.trim(),
        signerEmail,
        input.capacity,
        input.createdBy,
        expiresAt,
        signerId,
        input.inPerson === true,
      ],
    );
    const requestId = rows[0].id as string;
    for (const entryId of entryIds) {
      await client.query(
        "INSERT INTO signoff_request_entries (request_id, entry_id, version_no) VALUES ($1,$2,$3)",
        [requestId, entryId, versions.get(entryId)],
      );
    }
    return { requestId, token, expiresAt, signerVerified };
  });
}

/** Resolve a still-open request from its token (emailed link or in-person handle). */
export async function getSignoffRequestByToken(token: string): Promise<SignoffRequest | null> {
  const { rows } = await getPool().query(
    `SELECT r.id, r.entry_id, r.signer_id, r.signer_name, r.signer_email, r.capacity, r.created_by, r.in_person, r.expires_at
       FROM signoff_requests r
      WHERE r.token_hash = $1 AND r.request_version = 2
        AND r.used_at IS NULL AND r.invalidated_at IS NULL AND r.expires_at > now()`,
    [tokenHash(token)],
  );
  const r = rows[0];
  if (!r) return null;
  const { rows: linked } = await getPool().query(
    "SELECT entry_id, version_no, signed_at FROM signoff_request_entries WHERE request_id = $1 ORDER BY entry_id",
    [r.id],
  );
  const entries: SignoffRequestEntry[] = linked.map((l) => ({
    entryId: l.entry_id as string,
    versionNo: l.version_no === null ? null : Number(l.version_no),
    signedAt: l.signed_at ? new Date(l.signed_at).toISOString() : null,
  }));
  return {
    id: r.id,
    entryIds: entries.map((e) => e.entryId),
    entries,
    signerId: (r.signer_id as string) ?? null,
    signerName: r.signer_name,
    signerEmail: r.signer_email,
    capacity: r.capacity,
    createdBy: r.created_by,
    inPerson: Boolean(r.in_person),
    expiresAt: new Date(r.expires_at).toISOString(),
  };
}

/**
 * Issue a fresh EMAIL token for an open request so it can be (re-)emailed to
 * the stored signer address (also turns an in-person request into an emailed
 * one, valid 72 h). The previous token/handle stops working. Only the holder who
 * made the request may do this; the token goes to the caller for emailing only.
 */
export async function rotateSignoffToken(requestId: string, holderId: string): Promise<string | null> {
  const token = randomBytes(32).toString("base64url");
  const { rows } = await getPool().query(
    `UPDATE signoff_requests
        SET token_hash = $3, in_person = false, otp_hash = NULL, otp_expires_at = NULL,
            expires_at = GREATEST(expires_at, now() + interval '72 hours')
      WHERE id = $1 AND created_by = $2 AND request_version = 2
        AND used_at IS NULL AND invalidated_at IS NULL AND expires_at > now()
      RETURNING id`,
    [requestId, holderId, tokenHash(token)],
  );
  return rows[0] ? token : null;
}

/** Open requests the holder made (for re-sending by email from the UI). */
export async function getOpenRequestOwner(requestId: string): Promise<{ createdBy: string } | null> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId)) return null;
  const { rows } = await getPool().query(
    `SELECT created_by FROM signoff_requests
      WHERE id = $1 AND request_version = 2 AND used_at IS NULL AND invalidated_at IS NULL AND expires_at > now()`,
    [requestId],
  );
  return rows[0] ? { createdBy: rows[0].created_by as string } : null;
}

function otpHash(requestId: string, code: string): string {
  // Keyed so a database leak alone does not let the 6-digit space be searched offline.
  const key = process.env.AUTH_SIGNING_MASTER_KEY ?? "";
  return createHmac("sha256", key).update(`signoff-otp:${requestId}:${code}`, "utf8").digest("hex");
}

/**
 * Generate a one-time code for in-person signing (SIGNOFF_INPERSON_OTP). The
 * caller emails it to the returned (stored) address and must never return it to
 * the client. The typed email must match the address stored on the request. At
 * most OTP_MAX_SENDS codes per request; each new code replaces the previous.
 */
export async function issueSignoffOtp(
  requestId: string,
  typedEmail: string,
): Promise<{ code: string; email: string; signerName: string }> {
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `SELECT signer_email, signer_name, otp_sends, in_person FROM signoff_requests
        WHERE id = $1 AND request_version = 2 AND used_at IS NULL AND invalidated_at IS NULL AND expires_at > now()
        FOR UPDATE`,
      [requestId],
    );
    const r = rows[0];
    if (!r || !r.in_person) {
      throw new EntryRuleError("This sign-off request is invalid, already used, withdrawn or expired.", 404);
    }
    if (String(r.signer_email).toLowerCase() !== typedEmail.trim().toLowerCase()) {
      throw new EntryRuleError("That email does not match the address the sign-off was requested from.", 400);
    }
    if (Number(r.otp_sends) >= OTP_MAX_SENDS) {
      throw new EntryRuleError("Too many codes were requested. Ask the pilot to create a new sign-off request.", 429);
    }
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    await client.query(
      `UPDATE signoff_requests SET otp_hash = $2, otp_expires_at = $3, otp_attempts = 0, otp_sends = otp_sends + 1
        WHERE id = $1`,
      [requestId, otpHash(requestId, code), new Date(Date.now() + OTP_TTL_MS).toISOString()],
    );
    return { code, email: r.signer_email as string, signerName: r.signer_name as string };
  });
}

/**
 * Check a one-time code. Every check counts as an attempt (committed even when
 * it fails); after OTP_MAX_ATTEMPTS the code is dead. Returns the matching
 * hash, which signing consumes (single use), or null.
 */
export async function checkSignoffOtp(requestId: string, code: string): Promise<string | null> {
  if (!/^\d{6}$/.test(code)) return null;
  const { rows } = await getPool().query(
    `UPDATE signoff_requests SET otp_attempts = otp_attempts + 1
      WHERE id = $1 AND otp_hash IS NOT NULL AND otp_expires_at > now() AND otp_attempts < $2
        AND used_at IS NULL AND invalidated_at IS NULL
      RETURNING otp_hash`,
    [requestId, OTP_MAX_ATTEMPTS],
  );
  const stored = rows[0]?.otp_hash as string | undefined;
  if (!stored) return null;
  const a = Buffer.from(stored, "hex");
  const b = Buffer.from(otpHash(requestId, code), "hex");
  return a.length === b.length && timingSafeEqual(a, b) ? stored : null;
}

/** The open request addressed to this account (by id or email) covering the unsigned entry, if any. */
export async function findOpenRequestFor(
  entryId: string,
  account: { id: string; email: string | null },
): Promise<{ requestId: string; capacity: SignerRole } | null> {
  const { rows } = await getPool().query(
    `SELECT r.id, r.capacity
       FROM signoff_requests r
       JOIN signoff_request_entries sre ON sre.request_id = r.id
      WHERE sre.entry_id = $1 AND (r.signer_id = $2 OR ($3::text IS NOT NULL AND lower(r.signer_email) = lower($3::text)))
        AND sre.signed_at IS NULL AND r.request_version = 2
        AND r.used_at IS NULL AND r.invalidated_at IS NULL AND r.expires_at > now()
      ORDER BY r.created_at DESC LIMIT 1`,
    [entryId, account.id, account.email],
  );
  return rows[0] ? { requestId: rows[0].id as string, capacity: rows[0].capacity as SignerRole } : null;
}

/** A registered signer, authenticated with MFA, as the in-app path passes it in. */
export interface RequestSigner {
  id: string;
  name: string;
  email: string | null;
  /** The licence / certificate number to record for the capacity. */
  licenseFor: (capacity: SignerRole) => string | null;
  /** Whether the signer's admin-verified roles permit the capacity. */
  canSignAs: (capacity: SignerRole) => boolean;
}

export type SigningParty =
  | { kind: "account"; signer: RequestSigner; keys: { privateKey: string; publicKey: string } }
  | {
      kind: "external";
      requestId: string;
      method: "in_person" | "email_link" | "email_otp";
      /** For email_otp: the hash returned by checkSignoffOtp, consumed here. */
      otpHash?: string;
      signerName: string;
      signerLicense: string;
    };

/** Request context captured as evidence. */
export interface SigningContext {
  ip?: string | null | undefined;
  userAgent?: string | null | undefined;
  geoCountry?: string | null | undefined;
  geoRegion?: string | null | undefined;
  geoCity?: string | null | undefined;
}

/**
 * Countersign entries under an open sign-off request.
 *
 * For each item there must be an open, unexpired request covering the entry:
 * addressed to the account (account signer) or the given request (account-less
 * signer). The entry must not be the signer's own, deleted or already signed,
 * must still be at the version the request pinned, and `contentHash` (echoed by
 * the client from what the signer reviewed) must equal the current version's
 * hash (S6). An account signer needs an admin-verified role for the capacity.
 * All or nothing. Account signatures use the signer's registered key,
 * account-less ones the platform attestation key. The evidence (IP, user agent,
 * geo, method, verified-signer, same-party flag) is stored and bound into the
 * v2 payload. A request is consumed once all its entries are signed.
 */
export async function signRequestedEntries(input: {
  party: SigningParty;
  items: Array<{ entryId: string; contentHash: string }>;
  requestId?: string;
  signatureImage: string;
  signedPlace: string;
  context?: SigningContext;
  signFn?: (privateKeyPem: string, payload: SigningPayload) => string;
}): Promise<Signature[]> {
  const items = [...new Map(input.items.map((i) => [i.entryId, i])).values()].sort((a, b) =>
    a.entryId.localeCompare(b.entryId),
  );
  if (items.length === 0) throw new EntryRuleError("No entries to sign.", 400);
  const signFn = input.signFn ?? edSignEntry;
  const party = input.party;
  const restrictTo = party.kind === "external" ? party.requestId : (input.requestId ?? null);
  const ctx = input.context ?? {};
  const platformKey = party.kind === "external" ? getPlatformSigningKey("attestation") : null;

  return withTransaction(async (client) => {
    if (party.kind === "external") {
      // The way of signing follows from the request, never from the client.
      const { rows } = await client.query("SELECT in_person FROM signoff_requests WHERE id = $1 FOR UPDATE", [party.requestId]);
      const inPerson = Boolean(rows[0]?.in_person);
      const expected = inPerson ? (inPersonOtpRequired() ? "email_otp" : "in_person") : "email_link";
      if (party.method !== expected) throw new EntryRuleError("This request must be signed differently.", 403);
      if (party.method === "email_otp") {
        const { rowCount } = await client.query(
          `UPDATE signoff_requests SET otp_hash = NULL, otp_expires_at = NULL
            WHERE id = $1 AND otp_hash IS NOT NULL AND otp_hash = $2`,
          [party.requestId, party.otpHash ?? ""],
        );
        if (rowCount !== 1) throw new EntryRuleError("The one-time code is invalid or was already used.", 403);
      }
    }

    const signedAt = toUtcIso(new Date());
    const out: Signature[] = [];
    const touched = new Set<string>();
    const samePartyCache = new Map<string, boolean>();
    for (const item of items) {
      const { rows: reqRows } =
        party.kind === "account"
          ? await client.query(
              `SELECT r.id, r.capacity, r.signer_email, sre.version_no
                 FROM signoff_requests r
                 JOIN signoff_request_entries sre ON sre.request_id = r.id
                WHERE sre.entry_id = $1 AND (r.signer_id = $2 OR ($3::text IS NOT NULL AND lower(r.signer_email) = lower($3::text)))
                  AND sre.signed_at IS NULL AND r.request_version = 2
                  AND r.used_at IS NULL AND r.invalidated_at IS NULL AND r.expires_at > now()
                  AND ($4::uuid IS NULL OR r.id = $4::uuid)
                ORDER BY r.created_at DESC LIMIT 1
                FOR UPDATE OF r, sre`,
              [item.entryId, party.signer.id, party.signer.email, restrictTo],
            )
          : await client.query(
              `SELECT r.id, r.capacity, r.signer_email, sre.version_no
                 FROM signoff_requests r
                 JOIN signoff_request_entries sre ON sre.request_id = r.id
                WHERE sre.entry_id = $1 AND r.id = $2 AND sre.signed_at IS NULL AND r.request_version = 2
                  AND r.used_at IS NULL AND r.invalidated_at IS NULL AND r.expires_at > now()
                FOR UPDATE OF r, sre`,
              [item.entryId, restrictTo],
            );
      const req = reqRows[0];
      if (!req) throw new EntryRuleError("There is no open sign-off request for this entry.", 403);
      const capacity = req.capacity as SignerRole;
      const signerEmail = party.kind === "account" ? party.signer.email : (req.signer_email as string);

      let signerVerified: boolean;
      if (party.kind === "account") {
        if (!party.signer.canSignAs(capacity)) {
          throw new EntryRuleError(`Your account is not verified for signing as ${capacity}.`, 403);
        }
        signerVerified = true;
      } else {
        signerVerified = await isVerifiedSigner(client, signerEmail ?? "", capacity);
      }

      const { rows: head } = await client.query(
        `SELECT e.pilot_id, e.current_version, e.locked, e.voided, v.content_hash
           FROM flight_entries e
           JOIN flight_entry_versions v ON v.entry_id = e.id AND v.version_no = e.current_version
          WHERE e.id = $1 FOR UPDATE OF e`,
        [item.entryId],
      );
      const h = head[0];
      if (!h || h.voided) throw new EntryRuleError("Entry not found.", 404);
      if (party.kind === "account" && h.pilot_id === party.signer.id) {
        throw new EntryRuleError("You cannot countersign your own logbook entry.", 403);
      }
      if (h.locked) throw new EntryRuleError("One of the entries is already signed.");
      if (req.version_no !== null && Number(req.version_no) !== Number(h.current_version)) {
        throw new EntryRuleError("The entry was changed after the sign-off was requested.");
      }
      if (item.contentHash !== h.content_hash) {
        throw new EntryRuleError("The entry changed since you reviewed it. Reload the page and review it again.");
      }

      const holderId = h.pilot_id as string;
      const cacheKey = `${holderId}|${signerEmail ?? ""}`;
      let samePartySuspected = samePartyCache.get(cacheKey);
      if (samePartySuspected === undefined) {
        // In person, the signer uses the holder's own device and network, so an IP
        // match is expected and says nothing; only the email checks apply there.
        const inPerson = party.kind === "external" && (party.method === "in_person" || party.method === "email_otp");
        samePartySuspected = await suspectSameParty(client, holderId, signerEmail, inPerson ? null : ctx.ip ?? null);
        samePartyCache.set(cacheKey, samePartySuspected);
      }
      const evidence: SigningEvidence = {
        ip: ctx.ip ?? null,
        userAgent: ctx.userAgent ? ctx.userAgent.slice(0, 500) : null,
        geoCountry: ctx.geoCountry ?? null,
        geoRegion: ctx.geoRegion ?? null,
        geoCity: ctx.geoCity ?? null,
        samePartySuspected,
      };

      const snapshot: SignerSnapshot =
        party.kind === "account"
          ? {
              signerId: party.signer.id,
              accountId: party.signer.id,
              actorId: party.signer.id,
              signerRole: capacity,
              signerName: party.signer.name,
              signerEmail,
              signerLicense: party.signer.licenseFor(capacity),
              signedPlace: input.signedPlace,
              signatureImage: input.signatureImage,
              verificationMethod: "account_mfa",
              signerVerified,
              evidence,
            }
          : {
              signerId: `link:${req.id as string}`,
              accountId: null,
              actorId: EXTERNAL_SIGNER_ACTOR_ID,
              signerRole: capacity,
              signerName: party.signerName,
              signerEmail,
              signerLicense: party.signerLicense,
              signedPlace: input.signedPlace,
              signatureImage: input.signatureImage,
              verificationMethod: party.method,
              signerVerified,
              evidence,
            };
      out.push(
        await signLockedEntry(
          client,
          item.entryId,
          Number(h.current_version),
          h.content_hash as string,
          party.kind === "account" ? { kind: "account", keys: party.keys } : { kind: "platform", key: platformKey! },
          snapshot,
          signedAt,
          signFn,
        ),
      );
      await client.query(
        "UPDATE signoff_request_entries SET signed_at = now() WHERE request_id = $1 AND entry_id = $2",
        [req.id, item.entryId],
      );
      touched.add(req.id as string);
    }
    for (const requestId of touched) {
      await client.query(
        `UPDATE signoff_requests r SET used_at = now()
          WHERE r.id = $1 AND NOT EXISTS (SELECT 1 FROM signoff_request_entries sre
                                           WHERE sre.request_id = r.id AND sre.signed_at IS NULL)`,
        [requestId],
      );
    }
    return out;
  });
}

/**
 * Anomaly flag: the signing IP was used by the holder to sign in within the
 * last 30 days, or the signer email (or its non-public domain) is the holder's.
 */
async function suspectSameParty(
  client: PoolClient,
  holderId: string,
  signerEmail: string | null,
  ip: string | null,
): Promise<boolean> {
  const { rows } = await client.query(
    `SELECT p.email,
            ($2::text IS NOT NULL AND EXISTS (
               SELECT 1 FROM account_events ae
                WHERE ae.user_id = p.id AND ae.event_type = 'LOGIN_SUCCESS'
                  AND ae.created_at > now() - interval '30 days' AND ae.ip = $2::text)) AS ip_match
       FROM pilots p WHERE p.id = $1`,
    [holderId, ip],
  );
  const r = rows[0];
  if (!r) return false;
  if (r.ip_match) return true;
  const holderEmail = ((r.email as string | null) ?? "").toLowerCase();
  const signer = (signerEmail ?? "").toLowerCase();
  if (!holderEmail || !signer) return false;
  if (holderEmail === signer) return true;
  const domain = emailDomain(signer);
  return domain !== "" && domain === emailDomain(holderEmail) && !PUBLIC_MAIL_DOMAINS.has(domain);
}
