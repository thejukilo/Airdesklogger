/**
 * Cryptographic sign-off (Ed25519).
 *
 * When an instructor or examiner certifies a training flight or skill test, they
 * sign over a canonical payload that binds: the entry id, the exact content hash
 * being attested, the signer and their role, the UTC time of signing and (v2)
 * the signer's name, email, licence, place and signature image hash. A valid
 * signature locks the entry. A later amendment creates a new version, is always
 * logged, and leaves the signature attached to the superseded version.
 *
 * Keys are never generated or held here implicitly: callers pass keys in, so the
 * deployment can source the private key from a KMS / env and store only public
 * keys in the database for later verification.
 */

import {
  createHash,
  generateKeyPairSync,
  sign as edSign,
  verify as edVerify,
  createPublicKey,
  createPrivateKey,
  type KeyObject,
} from "node:crypto";
import { trustedPlatformPublicKey } from "./platformKeys.js";

export type SignerRole =
  | "INSTRUCTOR"
  | "EXAMINER"
  | "SUPERVISING_PIC"
  | "ATO"
  | "DTO"
  | "HOT"
  | "AIRPORT"
  | "OTHER";

/**
 * Payload format version.
 *   1 (legacy): [entryId, contentHash, signerId, signerRole, signedAt]
 *   2: additionally binds the signer's name, email, licence/certificate number,
 *      the place of signing and the SHA-256 of the drawn signature image, so none
 *      of the human-facing sign-off details can be altered after the fact (S8).
 * Old v1 signatures still verify; every new signature is v2.
 */
export type SignaturePayloadVersion = 1 | 2;
export const CURRENT_PAYLOAD_VERSION: SignaturePayloadVersion = 2;

export interface SigningPayload {
  entryId: string;
  /** The content hash (from hashChain.hashContent) being attested. */
  contentHash: string;
  signerId: string;
  signerRole: SignerRole;
  signedAt: string; // UTC ISO
  /** Absent means the legacy v1 payload. */
  payloadVersion?: SignaturePayloadVersion;
  signerName?: string | null;
  signerEmail?: string | null;
  signerLicense?: string | null;
  signedPlace?: string | null;
  /** hex SHA-256 of the signature image data URL, or null when there is none. */
  signatureImageHash?: string | null;
  /** How the signer was verified: 'account_mfa' | 'email_link' | 'in_person' | 'email_otp'. */
  verificationMethod?: VerificationMethod | null;
  /** True when the signer is an admin-verified signer for the capacity. */
  signerVerified?: boolean | null;
  /** hashContent of the captured evidence (IP, user agent, geo, same-party flag). */
  evidenceHash?: string | null;
}

export type VerificationMethod = "account_mfa" | "email_link" | "in_person" | "email_otp";

/** Context captured at signing time and stored on the signature row. */
export interface SigningEvidence {
  ip: string | null;
  userAgent: string | null;
  geoCountry: string | null;
  geoRegion: string | null;
  geoCity: string | null;
  samePartySuspected: boolean;
}

export function hashEvidence(e: SigningEvidence): string {
  return createHash("sha256")
    .update(
      JSON.stringify([e.ip, e.userAgent, e.geoCountry, e.geoRegion, e.geoCity, e.samePartySuspected]),
      "utf8",
    )
    .digest("hex");
}

export interface Signature extends SigningPayload {
  /** base64 Ed25519 signature over the canonical payload. */
  signature: string;
  /** PEM SPKI public key, stored for verification. */
  publicKey: string;
}

/** hex SHA-256 of a signature image (data URL string), or null. */
export function hashSignatureImage(image: string | null | undefined): string | null {
  return image ? createHash("sha256").update(image, "utf8").digest("hex") : null;
}

/** Generate an Ed25519 keypair as PEM strings. */
export function generateSigningKeyPair(): { publicKey: string; privateKey: string } {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    publicKey: publicKey.export({ type: "spki", format: "pem" }).toString(),
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}

function canonicalPayload(p: SigningPayload): Buffer {
  // Fixed field order, because both signer and verifier must serialize identically.
  if ((p.payloadVersion ?? 1) === 1) {
    return Buffer.from(
      JSON.stringify([p.entryId, p.contentHash, p.signerId, p.signerRole, p.signedAt]),
      "utf8",
    );
  }
  if (p.payloadVersion !== 2) throw new Error(`Unknown signature payload version ${String(p.payloadVersion)}`);
  return Buffer.from(
    JSON.stringify([
      "airdesk-signoff/v2",
      p.entryId,
      p.contentHash,
      p.signerId,
      p.signerRole,
      p.signedAt,
      p.signerName ?? null,
      p.signerEmail ?? null,
      p.signerLicense ?? null,
      p.signedPlace ?? null,
      p.signatureImageHash ?? null,
      p.verificationMethod ?? null,
      p.signerVerified ?? null,
      p.evidenceHash ?? null,
    ]),
    "utf8",
  );
}

export function signEntry(privateKeyPem: string, payload: SigningPayload): string {
  const key: KeyObject = createPrivateKey(privateKeyPem);
  return edSign(null, canonicalPayload(payload), key).toString("base64");
}

/**
 * Verify a signature. By default the public key carried on the signature is
 * used, which only proves internal consistency. Pass `trustedPublicKey` (the
 * signer's registered key from the pilots table) to prove WHO signed: a row
 * whose stored key was swapped for an attacker's key then fails (S9).
 */
export function verifySignature(sig: Signature, opts: { trustedPublicKey?: string | null } = {}): boolean {
  try {
    if (opts.trustedPublicKey && normalisePem(opts.trustedPublicKey) !== normalisePem(sig.publicKey)) return false;
    const key = createPublicKey(opts.trustedPublicKey ?? sig.publicKey);
    const { signature, publicKey: _pk, ...payload } = sig;
    return edVerify(null, canonicalPayload(payload), key, Buffer.from(signature, "base64"));
  } catch {
    return false;
  }
}

function normalisePem(pem: string): string {
  return pem.replace(/\s+/g, "");
}

/**
 * The object whose canonical hash is recorded as the SIGN ledger event's
 * payloadHash. v1 keeps exactly the legacy shape (so existing ledger records
 * still match); v2 adds the identity fields covered by the signature.
 */
export function signatureLedgerObject(sig: Signature): Record<string, unknown> {
  const base = {
    entryId: sig.entryId,
    contentHash: sig.contentHash,
    signerId: sig.signerId,
    signerRole: sig.signerRole,
    signedAt: sig.signedAt,
    signature: sig.signature,
    publicKey: sig.publicKey,
  };
  if ((sig.payloadVersion ?? 1) === 1) return base;
  return {
    ...base,
    payloadVersion: sig.payloadVersion,
    signerName: sig.signerName ?? null,
    signerEmail: sig.signerEmail ?? null,
    signerLicense: sig.signerLicense ?? null,
    signedPlace: sig.signedPlace ?? null,
    signatureImageHash: sig.signatureImageHash ?? null,
    verificationMethod: sig.verificationMethod ?? null,
    signerVerified: sig.signerVerified ?? null,
    evidenceHash: sig.evidenceHash ?? null,
  };
}

/** A row of the signatures table, as read with `SELECT s.*`. */
export interface StoredSignatureRow {
  entry_id: string;
  content_hash: string;
  signer_id: string | null;
  payload_signer_id: string | null;
  signer_role: string;
  signed_at: Date | string;
  signature: string;
  public_key: string;
  payload_version?: number | null;
  signer_name?: string | null;
  signer_email?: string | null;
  signer_license?: string | null;
  signed_place?: string | null;
  signature_image?: string | null;
  verification_method?: string | null;
  signer_verified?: boolean | null;
  same_party_suspected?: boolean | null;
  signer_ip?: string | null;
  signer_user_agent?: string | null;
  signer_geo_country?: string | null;
  signer_geo_region?: string | null;
  signer_geo_city?: string | null;
  attestation_key_id?: string | null;
}

/** Rebuild the exact Signature that was signed from its stored row. */
export function signatureFromRow(r: StoredSignatureRow): Signature {
  const signedAt = new Date(r.signed_at).toISOString().replace(/\.\d{3}Z$/, "Z");
  const base: Signature = {
    entryId: r.entry_id,
    contentHash: r.content_hash,
    // payload_signer_id is the exact string hashed at signing time (a UUID for
    // an account signer, "link:<reqId>" for a legacy external one).
    signerId: r.payload_signer_id ?? r.signer_id ?? "",
    signerRole: r.signer_role as SignerRole,
    signedAt,
    signature: r.signature,
    publicKey: r.public_key,
  };
  if (Number(r.payload_version ?? 1) !== 2) return base;
  return {
    ...base,
    payloadVersion: 2,
    signerName: r.signer_name ?? null,
    signerEmail: r.signer_email ?? null,
    signerLicense: r.signer_license ?? null,
    signedPlace: r.signed_place ?? null,
    signatureImageHash: hashSignatureImage(r.signature_image),
    verificationMethod: (r.verification_method as VerificationMethod | null | undefined) ?? null,
    signerVerified: r.signer_verified ?? null,
    evidenceHash: hashEvidence(evidenceFromRow(r)),
  };
}

export function evidenceFromRow(r: StoredSignatureRow): SigningEvidence {
  return {
    ip: r.signer_ip ?? null,
    userAgent: r.signer_user_agent ?? null,
    geoCountry: r.signer_geo_country ?? null,
    geoRegion: r.signer_geo_region ?? null,
    geoCity: r.signer_geo_city ?? null,
    samePartySuspected: Boolean(r.same_party_suspected),
  };
}

/**
 * The public key a stored signature must verify against, never the key on the
 * row itself (S9):
 *   - an account signer: their registered key from pilots;
 *   - an account-less signer: the trusted platform attestation key by key id;
 *   - legacy external rows (throwaway keys, pre-fix): only the row key exists,
 *     reported as such ("row-legacy").
 */
export function verificationKeyForRow(
  r: StoredSignatureRow & { registered_key?: string | null },
): { key: string | null; kind: "registered" | "platform" | "row-legacy" | "missing" } {
  if (r.signer_id) return r.registered_key ? { key: r.registered_key, kind: "registered" } : { key: null, kind: "missing" };
  if (r.attestation_key_id) {
    const key = trustedPlatformPublicKey("attestation", r.attestation_key_id);
    return key ? { key, kind: "platform" } : { key: null, kind: "missing" };
  }
  return { key: r.public_key, kind: "row-legacy" };
}

/** Verify a stored signature row against the right trusted key. */
export function verifyStoredSignature(r: StoredSignatureRow & { registered_key?: string | null }): boolean {
  const { key, kind } = verificationKeyForRow(r);
  if (!key) return false;
  const sig = signatureFromRow(r);
  if (kind === "row-legacy") {
    // Only pre-fix (v1) external signatures may lack a trusted key.
    return sig.payloadVersion !== 2 && verifySignature(sig);
  }
  return verifySignature(sig, { trustedPublicKey: key });
}

/** Convenience: produce a complete, verifiable Signature in one call. */
export function createSignature(
  keys: { privateKey: string; publicKey: string },
  payload: SigningPayload,
): Signature {
  return {
    ...payload,
    signature: signEntry(keys.privateKey, payload),
    publicKey: keys.publicKey,
  };
}
