/**
 * Full audit-trail verification (S7) and signed checkpoints.
 *
 * verifyChain() alone only proves the ledger is self-consistent. This module
 * cross-checks everything the logbook's integrity rests on:
 *
 *   1. the ledger hash chain (sequence, prev-hash links, record hashes);
 *   2. every stored version: its content hash is recomputed from the stored
 *      content, and the k-th CREATE/MODIFY ledger record of the entry attests
 *      exactly version k's hash;
 *   3. every signature: re-verified against the signer's REGISTERED key from
 *      pilots, or for account-less signers the trusted platform attestation
 *      key (never the key stored on the row); its content hash must match the
 *      version it is attached to, and it must correspond one-to-one to a SIGN
 *      ledger record (v2 records must also be attributed to the signer);
 *   4. the mutable head state in flight_entries (current_version, locked,
 *      voided, void_logged) is re-derived from the ledger and compared;
 *   5. signed checkpoints: each must verify against a trusted checkpoint key and
 *      the ledger must still contain the checkpointed record, which detects tail
 *      truncation.
 *
 * The whole data set is read into memory, which is fine at the current scale;
 * it should move to a streaming, per-entry pass as the ledger grows.
 */

import { getPool } from "./pool.js";
import { EXTERNAL_SIGNER_ACTOR_ID, getLedger } from "./repository.js";
import { hashContent, verifyChain, type LedgerRecord } from "../domain/hashChain.js";
import {
  signatureFromRow,
  signatureLedgerObject,
  verificationKeyForRow,
  verifyStoredSignature,
  type StoredSignatureRow,
} from "../domain/signature.js";
import {
  getCheckpointSigningKey,
  getTrustedCheckpointKeys,
  signCheckpoint,
  verifyCheckpoint,
} from "../domain/auditCheckpoint.js";
import { toUtcIso } from "../domain/time.js";

const GRACE_MS = 48 * 60 * 60 * 1000;

export interface AuditIssue {
  kind: string;
  detail: string;
  entryId?: string;
  seq?: number;
}

export interface ChainHead {
  seq: number;
  recordHash: string;
  recordedAt: string;
}

export interface AuditCheckpoint {
  seq: number;
  recordHash: string;
  signedAt: string;
  keyId: string;
  source: string;
}

export interface AuditVerification {
  valid: boolean;
  records: number;
  head: ChainHead | null;
  /** Kept for older clients: the first broken ledger seq, if the chain is broken. */
  brokenAtSeq?: number;
  reason?: string;
  errors: AuditIssue[];
  warnings: AuditIssue[];
  checked: { entries: number; versions: number; signatures: number; checkpoints: number };
  latestCheckpoint: AuditCheckpoint | null;
}

const MAX_ISSUES = 500;

export async function verifyAuditTrail(): Promise<AuditVerification> {
  const pool = getPool();
  const errors: AuditIssue[] = [];
  const warnings: AuditIssue[] = [];
  const err = (i: AuditIssue) => {
    if (errors.length < MAX_ISSUES) errors.push(i);
  };
  const warn = (i: AuditIssue) => {
    if (warnings.length < MAX_ISSUES) warnings.push(i);
  };

  const ledger = await getLedger();
  const chain = verifyChain(ledger);
  if (!chain.valid) {
    err({ kind: "CHAIN_BROKEN", detail: chain.reason ?? "Hash chain broken.", ...(chain.brokenAtSeq !== undefined ? { seq: chain.brokenAtSeq } : {}) });
  }

  const { rows: entries } = await pool.query(
    "SELECT id, current_version, locked, voided, void_logged FROM flight_entries",
  );
  const { rows: versions } = await pool.query(
    "SELECT entry_id, version_no, content, content_hash, logged, created_at FROM flight_entry_versions ORDER BY entry_id, version_no",
  );
  const { rows: sigs } = await pool.query(
    `SELECT s.*, COALESCE(p.signing_public_key, p.public_key) AS registered_key
       FROM signatures s LEFT JOIN pilots p ON p.id = s.signer_id
      ORDER BY s.signed_at, s.id`,
  );
  const { rows: checkpoints } = await pool.query(
    "SELECT seq, record_hash, signed_at, key_id, signature, source FROM audit_checkpoints ORDER BY seq, signed_at",
  );

  // ---- 2. versions: recomputed content hashes --------------------------------
  const versionsByEntry = new Map<string, Array<{ versionNo: number; contentHash: string; logged: boolean; createdAt: number }>>();
  for (const v of versions) {
    const entryId = v.entry_id as string;
    let recomputed: string | null = null;
    try {
      recomputed = hashContent(v.content);
    } catch (e) {
      err({ kind: "CONTENT_UNHASHABLE", entryId, detail: `Version ${v.version_no}: ${(e as Error).message}` });
    }
    if (recomputed !== null && recomputed !== v.content_hash) {
      err({ kind: "CONTENT_HASH_MISMATCH", entryId, detail: `Version ${v.version_no}: stored content does not match its content hash.` });
    }
    const list = versionsByEntry.get(entryId) ?? [];
    list.push({
      versionNo: Number(v.version_no),
      contentHash: v.content_hash as string,
      logged: Boolean(v.logged),
      createdAt: new Date(v.created_at).getTime(),
    });
    versionsByEntry.set(entryId, list);
  }

  const ledgerByEntry = new Map<string, LedgerRecord[]>();
  for (const r of ledger) {
    const list = ledgerByEntry.get(r.entryId) ?? [];
    list.push(r);
    ledgerByEntry.set(r.entryId, list);
  }

  // ---- 3. signatures ----------------------------------------------------------
  const sigsByEntry = new Map<string, Array<{ hash: string; signerId: string | null; v2: boolean; versionNo: number }>>();
  for (const s of sigs as Array<StoredSignatureRow & { version_no: number; registered_key: string | null }>) {
    const entryId = s.entry_id;
    const vlist = versionsByEntry.get(entryId) ?? [];
    const version = vlist.find((v) => v.versionNo === Number(s.version_no));
    if (!version || version.contentHash !== s.content_hash) {
      err({ kind: "SIGNATURE_VERSION_MISMATCH", entryId, detail: `A signature on version ${s.version_no} does not attest that version's content hash.` });
    }
    if (!s.payload_signer_id && !s.signer_id) {
      warn({ kind: "UNVERIFIABLE_LEGACY_SIGNATURE", entryId, detail: "Legacy external signature without its payload signer id; cannot be re-verified." });
      continue;
    }
    const sig = signatureFromRow(s);
    const { kind } = verificationKeyForRow(s);
    if (kind === "row-legacy") {
      warn({ kind: "LEGACY_EXTERNAL_SIGNATURE", entryId, detail: "Pre-fix external signature made with a one-off key; verified only against the key stored with it." });
    }
    if (kind === "missing") {
      err({ kind: "SIGNATURE_KEY_UNKNOWN", entryId, detail: `No trusted key for the signature on version ${s.version_no} (signer key not registered or attestation key not trusted).` });
    } else if (!verifyStoredSignature(s)) {
      err({ kind: "SIGNATURE_INVALID", entryId, detail: `Signature on version ${s.version_no} does not verify against the trusted key.` });
    }
    const list = sigsByEntry.get(entryId) ?? [];
    list.push({
      hash: hashContent(signatureLedgerObject(sig)),
      signerId: s.signer_id,
      v2: sig.payloadVersion === 2,
      versionNo: Number(s.version_no),
    });
    sigsByEntry.set(entryId, list);
  }

  // ---- 2/3/4. per entry: ledger <-> versions <-> signatures <-> head state -----
  const entryIds = new Set<string>(entries.map((e) => e.id as string));
  for (const e of entries) {
    const entryId = e.id as string;
    const events = ledgerByEntry.get(entryId) ?? [];
    const vlist = versionsByEntry.get(entryId) ?? [];
    if (events.length === 0) {
      err({ kind: "ENTRY_WITHOUT_LEDGER", entryId, detail: "Entry has no ledger records." });
      continue;
    }
    const contentEvents = events.filter((r) => r.eventType === "CREATE" || r.eventType === "MODIFY");
    if (contentEvents[0]?.eventType !== "CREATE" || events[0]?.eventType !== "CREATE") {
      err({ kind: "LEDGER_ORDER", entryId, detail: "The first ledger record of the entry is not CREATE." });
    }
    if (contentEvents.length !== vlist.length) {
      err({ kind: "VERSION_LEDGER_MISMATCH", entryId, detail: `${vlist.length} stored versions but ${contentEvents.length} CREATE/MODIFY ledger records.` });
    }
    for (let i = 0; i < Math.min(contentEvents.length, vlist.length); i++) {
      if (vlist[i]!.versionNo !== i) {
        err({ kind: "VERSION_GAP", entryId, detail: `Expected version ${i}, found ${vlist[i]!.versionNo}.` });
        break;
      }
      if (contentEvents[i]!.payloadHash !== vlist[i]!.contentHash) {
        err({ kind: "VERSION_LEDGER_MISMATCH", entryId, seq: contentEvents[i]!.seq, detail: `Ledger record does not attest version ${i}'s content hash.` });
      }
    }

    // Replay the ledger to derive the head state.
    let derivedLocked = false;
    let derivedVoided = false;
    let version = -1;
    let voidAt: number | null = null;
    const signEvents: LedgerRecord[] = [];
    for (const r of events) {
      if (r.eventType === "CREATE" || r.eventType === "MODIFY") {
        version += 1;
        const v = vlist[version];
        if (v && version > 0) {
          if (!v.logged && derivedLocked) {
            warn({ kind: "UNLOGGED_SIGNED_AMENDMENT", entryId, detail: `Version ${version} amended a signed entry without a change-log record (pre-fix data).` });
          }
          if (!v.logged && v.createdAt - (vlist[0]?.createdAt ?? v.createdAt) > GRACE_MS) {
            err({ kind: "UNLOGGED_LATE_AMENDMENT", entryId, detail: `Version ${version} was made after 48 hours but is not logged.` });
          }
        }
        derivedLocked = false;
      } else if (r.eventType === "SIGN") {
        derivedLocked = true;
        signEvents.push(r);
      } else if (r.eventType === "VOID") {
        if (derivedLocked) err({ kind: "VOID_OF_SIGNED_ENTRY", entryId, seq: r.seq, detail: "A signed entry was voided." });
        derivedVoided = true;
        voidAt = new Date(r.recordedAt).getTime();
      }
    }
    if (version !== Number(e.current_version)) {
      err({ kind: "HEAD_STATE_MISMATCH", entryId, detail: `current_version is ${e.current_version}, the ledger says ${version}.` });
    }
    if (derivedLocked !== Boolean(e.locked)) {
      err({ kind: "HEAD_STATE_MISMATCH", entryId, detail: `locked is ${e.locked}, the ledger says ${derivedLocked}.` });
    }
    if (derivedVoided !== Boolean(e.voided)) {
      err({ kind: "HEAD_STATE_MISMATCH", entryId, detail: `voided is ${e.voided}, the ledger says ${derivedVoided}.` });
    }
    if (Boolean(e.void_logged) && !derivedVoided) {
      err({ kind: "HEAD_STATE_MISMATCH", entryId, detail: "void_logged is set on an entry that is not voided." });
    }
    const createdAt = new Date(events[0]!.recordedAt).getTime();
    if (voidAt !== null && voidAt - createdAt > GRACE_MS && !e.void_logged) {
      err({ kind: "HEAD_STATE_MISMATCH", entryId, detail: "The entry was deleted after 48 hours but the deletion is not marked as logged." });
    }

    // Signatures <-> SIGN records, one to one by payload hash.
    const rows = [...(sigsByEntry.get(entryId) ?? [])];
    for (const ev of signEvents) {
      const idx = rows.findIndex((r) => r.hash === ev.payloadHash);
      if (idx === -1) {
        err({ kind: "SIGNATURE_LEDGER_MISMATCH", entryId, seq: ev.seq, detail: "A SIGN ledger record has no matching stored signature." });
        continue;
      }
      const [row] = rows.splice(idx, 1);
      // v2 sign-offs are attributed to the signer account, or to the external
      // signer system actor for account-less signers (never the holder, S11).
      const expectedActor = row!.signerId ?? EXTERNAL_SIGNER_ACTOR_ID;
      if (row!.v2 && ev.actorId !== expectedActor) {
        err({ kind: "SIGN_ATTRIBUTION", entryId, seq: ev.seq, detail: "The SIGN ledger record is not attributed to the signer." });
      }
    }
    for (const _ of rows) {
      err({ kind: "SIGNATURE_LEDGER_MISMATCH", entryId, detail: "A stored signature has no matching SIGN ledger record." });
    }
  }
  for (const id of versionsByEntry.keys()) {
    if (!entryIds.has(id)) err({ kind: "ORPHAN_VERSION", entryId: id, detail: "Versions exist for an unknown entry." });
  }

  // ---- 5. checkpoints ---------------------------------------------------------
  const trusted = getTrustedCheckpointKeys();
  const bySeq = new Map<number, LedgerRecord>(ledger.map((r) => [r.seq, r]));
  let latestCheckpoint: AuditCheckpoint | null = null;
  for (const c of checkpoints) {
    const payload = { seq: Number(c.seq), recordHash: c.record_hash as string, signedAt: toUtcIso(new Date(c.signed_at)) };
    const key = trusted.find((k) => k.keyId === c.key_id);
    if (!key) {
      warn({ kind: "CHECKPOINT_UNKNOWN_KEY", seq: payload.seq, detail: `Checkpoint signed with key ${c.key_id}, which is not a trusted checkpoint key.` });
      continue;
    }
    if (!verifyCheckpoint(key.publicKey, payload, c.signature as string)) {
      err({ kind: "CHECKPOINT_SIGNATURE_INVALID", seq: payload.seq, detail: "Checkpoint signature does not verify." });
      continue;
    }
    const rec = bySeq.get(payload.seq);
    if (!rec) {
      err({ kind: "LEDGER_TRUNCATED", seq: payload.seq, detail: `A signed checkpoint attests ledger record #${payload.seq}, which no longer exists.` });
    } else if (rec.recordHash !== payload.recordHash) {
      err({ kind: "CHECKPOINT_MISMATCH", seq: payload.seq, detail: `Ledger record #${payload.seq} differs from the signed checkpoint.` });
    }
    if (!latestCheckpoint || payload.seq >= latestCheckpoint.seq) {
      latestCheckpoint = { ...payload, keyId: c.key_id as string, source: c.source as string };
    }
  }

  const last = ledger[ledger.length - 1];
  return {
    valid: errors.length === 0,
    records: ledger.length,
    head: last ? { seq: last.seq, recordHash: last.recordHash, recordedAt: last.recordedAt } : null,
    ...(errors[0] ? { reason: `${errors[0].kind}: ${errors[0].detail}` } : {}),
    ...(chain.brokenAtSeq !== undefined
      ? { brokenAtSeq: chain.brokenAtSeq }
      : errors[0]?.seq !== undefined
        ? { brokenAtSeq: errors[0].seq }
        : {}),
    errors,
    warnings,
    checked: { entries: entries.length, versions: versions.length, signatures: sigs.length, checkpoints: checkpoints.length },
    latestCheckpoint,
  };
}

/** The current head of the ledger (for printing as an external anchor, e.g. on the PDF). */
export async function getLatestChainHead(): Promise<ChainHead | null> {
  const { rows } = await getPool().query(
    "SELECT seq, record_hash, recorded_at FROM audit_ledger ORDER BY seq DESC LIMIT 1",
  );
  const r = rows[0];
  return r ? { seq: Number(r.seq), recordHash: r.record_hash as string, recordedAt: toUtcIso(new Date(r.recorded_at)) } : null;
}

/**
 * Record a signed checkpoint of the current ledger head. Call it after a
 * successful verification (admin verify, daily cron). No-op when the ledger is
 * empty or the head is already checkpointed. Never checkpoint a ledger that
 * failed verification: that would bless a truncated or rewritten tail.
 */
export async function recordAuditCheckpoint(source: string): Promise<AuditCheckpoint | null> {
  const head = await getLatestChainHead();
  if (!head) return null;
  const key = getCheckpointSigningKey();
  const { rows: existing } = await getPool().query(
    "SELECT seq, record_hash, signed_at, key_id, source FROM audit_checkpoints WHERE seq = $1 AND record_hash = $2 AND key_id = $3 LIMIT 1",
    [head.seq, head.recordHash, key.keyId],
  );
  if (existing[0]) {
    const c = existing[0];
    return { seq: Number(c.seq), recordHash: c.record_hash, signedAt: toUtcIso(new Date(c.signed_at)), keyId: c.key_id, source: c.source };
  }
  const signedAt = toUtcIso(new Date());
  const payload = { seq: head.seq, recordHash: head.recordHash, signedAt };
  const signature = signCheckpoint(key, payload);
  await getPool().query(
    `INSERT INTO audit_checkpoints (seq, record_hash, signed_at, key_id, public_key, signature, source)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [head.seq, head.recordHash, signedAt, key.keyId, key.publicKey, signature, source],
  );
  return { ...payload, keyId: key.keyId, source };
}

/**
 * Verify the full trail and, only if it is intact, record a signed checkpoint
 * of the head. Used by the admin endpoint and suitable for the daily cron.
 */
export async function verifyAndCheckpoint(source: string): Promise<AuditVerification & { checkpoint: AuditCheckpoint | null }> {
  const result = await verifyAuditTrail();
  const checkpoint = result.valid ? await recordAuditCheckpoint(source) : null;
  return { ...result, checkpoint, latestCheckpoint: checkpoint ?? result.latestCheckpoint };
}
