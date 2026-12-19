/**
 * Per-signer signing keys, bound to the signer's identity.
 *
 * Each instructor or examiner has their own Ed25519 key pair. The public key is
 * stored in the clear so signatures stay verifiable for the life of the record.
 * The private key is never stored in the clear: it is wrapped with AES-256-GCM
 * under a server master key before it touches the database, and it is only
 * unwrapped at the moment of signing, after the signer has passed the
 * second-factor step-up. The master key comes from the environment, not the
 * database, so a database leak alone does not expose any private key.
 */

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { generateSigningKeyPair } from "../domain/signature.js";

/** v1: AES-256-GCM without associated data (legacy). v2: with AAD. */
const VERSION_LEGACY = "v1";
const VERSION_AAD = "v2";

function masterKey(masterKeyHex: string): Buffer {
  const key = Buffer.from(masterKeyHex, "hex");
  if (key.length !== 32) {
    throw new Error("AUTH_SIGNING_MASTER_KEY must be 32 bytes (64 hex characters).");
  }
  return key;
}

/** Associated data binding a wrapped MFA secret to its account. */
export function mfaAad(userId: string): string {
  return `mfa:${userId}`;
}

/** Associated data binding a wrapped signing key to its account. */
export function signingAad(userId: string): string {
  return `signing:${userId}`;
}

/**
 * Encrypt a secret (PEM private key or TOTP secret) for storage. Returns a
 * single self-describing string.
 *
 * When `aad` is given (use mfaAad / signingAad), the ciphertext is bound to it
 * with GCM associated data, so a wrapped value copied into another account's
 * row, or from the MFA column into the signing-key column, no longer decrypts.
 * Without `aad` the legacy v1 format is produced (kept for callers not yet
 * migrated).
 */
export function wrapPrivateKey(privateKeyPem: string, masterKeyHex: string, aad?: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", masterKey(masterKeyHex), iv);
  if (aad !== undefined) cipher.setAAD(Buffer.from(aad, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(privateKeyPem, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    aad !== undefined ? VERSION_AAD : VERSION_LEGACY,
    iv.toString("base64"),
    tag.toString("base64"),
    ciphertext.toString("base64"),
  ].join(":");
}

/**
 * Decrypt a wrapped secret. A v2 value requires the same `aad` it was wrapped
 * with (and fails without it). A legacy v1 value carries no associated data and
 * decrypts whether or not `aad` is passed; callers should then rewrap it with
 * AAD (see isLegacyWrap).
 */
export function unwrapPrivateKey(wrapped: string, masterKeyHex: string, aad?: string): string {
  const [version, ivB64, tagB64, dataB64] = wrapped.split(":");
  if ((version !== VERSION_LEGACY && version !== VERSION_AAD) || !ivB64 || !tagB64 || !dataB64) {
    throw new Error("Wrapped private key is malformed.");
  }
  if (version === VERSION_AAD && aad === undefined) {
    throw new Error("This wrapped secret is bound to an account; associated data is required.");
  }
  const decipher = createDecipheriv("aes-256-gcm", masterKey(masterKeyHex), Buffer.from(ivB64, "base64"));
  if (version === VERSION_AAD) decipher.setAAD(Buffer.from(aad!, "utf8"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(dataB64, "base64")), decipher.final()]).toString("utf8");
}

/** True for a value in the legacy (no associated data) format that should be rewrapped. */
export function isLegacyWrap(wrapped: string): boolean {
  return wrapped.startsWith(`${VERSION_LEGACY}:`);
}

/** Generate a new signing key pair, returning the public key and the wrapped private key. */
export function provisionSigningKeypair(masterKeyHex: string, aad?: string): {
  publicKey: string;
  wrappedPrivateKey: string;
} {
  const { publicKey, privateKey } = generateSigningKeyPair();
  return { publicKey, wrappedPrivateKey: wrapPrivateKey(privateKey, masterKeyHex, aad) };
}
