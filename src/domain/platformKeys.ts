/**
 * Server-held Ed25519 keys for platform signatures.
 *
 * Two keys exist, each configurable on its own and otherwise derived
 * deterministically from AUTH_SIGNING_MASTER_KEY with HKDF under a distinct
 * label (so the same master never yields the same key for two purposes):
 *
 *   PLATFORM_ATTESTATION_KEY  signs sign-offs by signers WITHOUT an account
 *                             ("platform-attested, email-confirmed").
 *   AUDIT_CHECKPOINT_KEY      signs audit-ledger checkpoints.
 *
 * Each variable accepts a 32-byte Ed25519 seed as 64 hex characters, or a PKCS#8
 * PEM private key. Setting a dedicated key, held outside the database host, is
 * recommended; when one is set later, signatures/checkpoints made with the
 * derived key keep verifying because both keys stay trusted.
 */

import { createHash, createPrivateKey, createPublicKey, hkdfSync, type KeyObject } from "node:crypto";

const PKCS8_ED25519_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

export interface PlatformKey {
  keyId: string;
  publicKey: string;
  privateKey: KeyObject;
  origin: "env" | "derived-from-master";
}

export type PlatformKeyPurpose = "attestation" | "audit-checkpoint";

const ENV_NAME: Record<PlatformKeyPurpose, string> = {
  attestation: "PLATFORM_ATTESTATION_KEY",
  "audit-checkpoint": "AUDIT_CHECKPOINT_KEY",
};
const HKDF_LABEL: Record<PlatformKeyPurpose, string> = {
  attestation: "airdesk-platform-attestation/ed25519-seed-v1",
  "audit-checkpoint": "airdesk-audit-checkpoint/ed25519-seed-v1",
};

export function keyIdFor(publicKeyPem: string): string {
  return createHash("sha256").update(publicKeyPem.replace(/\s+/g, ""), "utf8").digest("hex").slice(0, 16);
}

function fromPrivateKey(privateKey: KeyObject, origin: PlatformKey["origin"]): PlatformKey {
  if (privateKey.asymmetricKeyType !== "ed25519") throw new Error("Platform keys must be Ed25519.");
  const publicKey = createPublicKey(privateKey).export({ type: "spki", format: "pem" }).toString();
  return { keyId: keyIdFor(publicKey), publicKey, privateKey, origin };
}

function fromSeed(seed: Buffer, origin: PlatformKey["origin"]): PlatformKey {
  return fromPrivateKey(
    createPrivateKey({ key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]), format: "der", type: "pkcs8" }),
    origin,
  );
}

function envKey(purpose: PlatformKeyPurpose): PlatformKey | null {
  const raw = process.env[ENV_NAME[purpose]]?.trim();
  if (!raw) return null;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) return fromSeed(Buffer.from(raw, "hex"), "env");
  if (raw.includes("BEGIN")) return fromPrivateKey(createPrivateKey(raw.replace(/\\n/g, "\n")), "env");
  throw new Error(`${ENV_NAME[purpose]} must be a 64-hex Ed25519 seed or a PKCS#8 PEM private key.`);
}

function derivedKey(purpose: PlatformKeyPurpose): PlatformKey | null {
  const master = process.env.AUTH_SIGNING_MASTER_KEY;
  if (!master || !/^[0-9a-fA-F]{64}$/.test(master)) return null;
  const seed = Buffer.from(hkdfSync("sha256", Buffer.from(master, "hex"), Buffer.from("airdesk"), Buffer.from(HKDF_LABEL[purpose]), 32));
  return fromSeed(seed, "derived-from-master");
}

/** The key new signatures for the purpose are made with. */
export function getPlatformSigningKey(purpose: PlatformKeyPurpose): PlatformKey {
  const key = envKey(purpose) ?? derivedKey(purpose);
  if (!key) throw new Error(`No ${purpose} key: set ${ENV_NAME[purpose]} or AUTH_SIGNING_MASTER_KEY.`);
  return key;
}

/** All keys trusted for verifying the purpose (configured and master-derived). */
export function getTrustedPlatformKeys(purpose: PlatformKeyPurpose): PlatformKey[] {
  const keys = [envKey(purpose), derivedKey(purpose)].filter((k): k is PlatformKey => k !== null);
  return keys.filter((k, i) => keys.findIndex((o) => o.keyId === k.keyId) === i);
}

/** The trusted public key with this id, or null. Never trust a key stored next to the data. */
export function trustedPlatformPublicKey(purpose: PlatformKeyPurpose, keyId: string | null | undefined): string | null {
  if (!keyId) return null;
  return getTrustedPlatformKeys(purpose).find((k) => k.keyId === keyId)?.publicKey ?? null;
}
