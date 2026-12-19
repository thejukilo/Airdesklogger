/**
 * Signed audit checkpoints.
 *
 * The hash chain proves that no record in the middle of the ledger was altered,
 * but on its own it cannot tell a complete ledger from one whose newest records
 * were cut off: a truncated chain is still a valid chain. A checkpoint is a
 * signed statement "the ledger head was (seq, recordHash) at signedAt". The
 * verifier requires the ledger to still contain every checkpointed record, so
 * dropping the tail (or rewriting history and re-chaining it) is detected unless
 * the attacker also holds the checkpoint key.
 *
 * Key: AUDIT_CHECKPOINT_KEY (64-hex Ed25519 seed or PKCS#8 PEM) when set;
 * otherwise a key derived with HKDF from AUTH_SIGNING_MASTER_KEY (see
 * platformKeys.ts), so the feature works without new configuration. A separate key, held outside the
 * database host, is recommended. The latest head (seq + hash) should also be
 * published outside the database (printed on exports, kept by the operator) as
 * an external anchor.
 */

import { createPublicKey, sign as edSign, verify as edVerify } from "node:crypto";
import { getPlatformSigningKey, getTrustedPlatformKeys, type PlatformKey } from "./platformKeys.js";

export type CheckpointKey = PlatformKey;

export interface CheckpointPayload {
  seq: number;
  recordHash: string;
  signedAt: string; // UTC ISO, no milliseconds
}

/** The key new checkpoints are signed with. Throws when no key can be obtained. */
export function getCheckpointSigningKey(): CheckpointKey {
  return getPlatformSigningKey("audit-checkpoint");
}

/** Keys whose checkpoints are trusted: the configured key and the master-derived key. */
export function getTrustedCheckpointKeys(): CheckpointKey[] {
  return getTrustedPlatformKeys("audit-checkpoint");
}

function canonical(p: CheckpointPayload): Buffer {
  return Buffer.from(JSON.stringify(["airdesk-audit-checkpoint/v1", p.seq, p.recordHash, p.signedAt]), "utf8");
}

export function signCheckpoint(key: CheckpointKey, p: CheckpointPayload): string {
  return edSign(null, canonical(p), key.privateKey).toString("base64");
}

/** Verify against a TRUSTED key (never the key stored next to the checkpoint). */
export function verifyCheckpoint(trustedPublicKeyPem: string, p: CheckpointPayload, signature: string): boolean {
  try {
    return edVerify(null, canonical(p), createPublicKey(trustedPublicKeyPem), Buffer.from(signature, "base64"));
  } catch {
    return false;
  }
}
