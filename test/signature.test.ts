import { describe, it, expect } from "vitest";
import {
  generateSigningKeyPair,
  createSignature,
  verifySignature,
  hashEvidence,
  hashSignatureImage,
  type SigningPayload,
} from "../src/domain/signature.js";
import { hashContent } from "../src/domain/hashChain.js";

const payload = (over: Partial<SigningPayload> = {}): SigningPayload => ({
  entryId: "e1",
  contentHash: hashContent({ total: 90, picName: "Student A" }),
  signerId: "instr1",
  signerRole: "INSTRUCTOR",
  signedAt: "2026-05-25T16:00:00Z",
  ...over,
});

describe("Ed25519 sign-off", () => {
  it("verifies a genuine signature", () => {
    const keys = generateSigningKeyPair();
    const sig = createSignature(keys, payload());
    expect(verifySignature(sig)).toBe(true);
  });

  it("rejects a signature whose attested content hash was altered", () => {
    const keys = generateSigningKeyPair();
    const sig = createSignature(keys, payload());
    const tampered = { ...sig, contentHash: hashContent({ total: 999 }) };
    expect(verifySignature(tampered)).toBe(false);
  });

  it("rejects a signature whose signer/role was altered", () => {
    const keys = generateSigningKeyPair();
    const sig = createSignature(keys, payload());
    expect(verifySignature({ ...sig, signerRole: "EXAMINER" })).toBe(false);
    expect(verifySignature({ ...sig, signerId: "someone-else" })).toBe(false);
  });

  it("rejects a signature checked against a different public key", () => {
    const keys = generateSigningKeyPair();
    const other = generateSigningKeyPair();
    const sig = createSignature(keys, payload());
    expect(verifySignature({ ...sig, publicKey: other.publicKey })).toBe(false);
  });
});

describe("signature payload v2 (fix/sign S8)", () => {
  const v2 = (over: Partial<SigningPayload> = {}): SigningPayload =>
    payload({
      payloadVersion: 2,
      signerName: "Sam Examiner",
      signerEmail: "sam@example.com",
      signerLicense: "FE-1",
      signedPlace: "LSGG",
      signatureImageHash: hashSignatureImage("data:image/png;base64,AAAA"),
      verificationMethod: "email_link",
      signerVerified: false,
      evidenceHash: hashEvidence({ ip: "1.2.3.4", userAgent: "UA", geoCountry: "CH", geoRegion: null, geoCity: null, samePartySuspected: false }),
      ...over,
    });

  it("binds the signer identity, place, image, method and evidence", () => {
    const keys = generateSigningKeyPair();
    const sig = createSignature(keys, v2());
    expect(verifySignature(sig)).toBe(true);
    for (const tampered of [
      { signerName: "Someone Else" },
      { signerEmail: "x@example.com" },
      { signerLicense: "FE-2" },
      { signedPlace: "LSZH" },
      { signatureImageHash: hashSignatureImage("data:image/png;base64,BBBB") },
      { verificationMethod: "in_person" as const },
      { signerVerified: true },
      { evidenceHash: "0".repeat(64) },
    ]) {
      expect(verifySignature({ ...sig, ...tampered })).toBe(false);
    }
    // A downgrade to the v1 layout does not verify either.
    expect(verifySignature({ ...sig, payloadVersion: 1 })).toBe(false);
  });

  it("still verifies legacy v1 signatures", () => {
    const keys = generateSigningKeyPair();
    const sig = createSignature(keys, payload());
    expect(sig.payloadVersion).toBeUndefined();
    expect(verifySignature(sig)).toBe(true);
  });

  it("verifies against a trusted key, not the key carried on the signature (S9)", () => {
    const keys = generateSigningKeyPair();
    const attacker = generateSigningKeyPair();
    const forged = createSignature(attacker, v2());
    expect(verifySignature(forged)).toBe(true);
    expect(verifySignature(forged, { trustedPublicKey: keys.publicKey })).toBe(false);
    expect(verifySignature(createSignature(keys, v2()), { trustedPublicKey: keys.publicKey })).toBe(true);
  });
});
