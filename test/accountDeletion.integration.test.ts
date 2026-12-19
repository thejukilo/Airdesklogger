/**
 * Integration test for account deletion (App Store 5.1.1(v) / GDPR-FADP).
 * The account is anonymised in place, never row-deleted, because the logbook
 * is an append-only, globally hash-chained audit ledger. Skipped unless a
 * database connection is configured.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { migrate } from "../src/db/migrate.js";
import { closePool, getPool } from "../src/db/pool.js";
import {
  createUser,
  deleteAccount,
  getUserById,
  getUserByEmail,
  verifyEmailByToken,
  setEmailVerificationToken,
} from "../src/db/authRepository.js";
import { getSubscription } from "../src/db/subscriptionRepository.js";
import { provisionSigningKeypair } from "../src/auth/signingKeys.js";
import { hashPassword } from "../src/auth/passwords.js";

const hasDb = Boolean(process.env.DATABASE_URL || process.env.PGHOST);
const MASTER = "0".repeat(64);
const uniq = () => Math.random().toString(36).slice(2, 10);

describe.skipIf(!hasDb)("account deletion (integration)", () => {
  beforeAll(async () => {
    await migrate();
  });
  afterAll(async () => {
    await closePool();
  });

  it("anonymises the account, keeps the signing key, and frees the email", async () => {
    const keys = provisionSigningKeypair(MASTER);
    const email = `del-${uniq()}@example.com`;
    const user = await createUser({
      email,
      passwordHash: await hashPassword("a-strong-password-1"),
      name: "Delete Me",
      firstName: "Delete",
      lastName: "Me",
      dateOfBirth: "1990-01-01",
      licenseNumber: "HB.FCL.999",
      addressStreet: "1 Runway Rd",
      addressZip: "8000",
      addressCountry: "CH",
      roles: ["PILOT"],
      signingPublicKey: keys.publicKey,
      signingKeyWrapped: keys.wrappedPrivateKey,
    });

    await deleteAccount(user.id, { ip: "203.0.113.7" });

    const after = await getUserById(user.id);
    // The row survives, anonymised.
    expect(after).not.toBeNull();
    expect(after!.deletedAt).not.toBeNull();
    expect(after!.name).toBe("Deleted pilot");
    expect(after!.email).toBeNull();
    expect(after!.firstName).toBeNull();
    expect(after!.lastName).toBeNull();
    expect(after!.dateOfBirth).toBeNull();
    expect(after!.licenseNumber).toBeNull();
    expect(after!.address).toBeNull();
    expect(after!.passwordHash).toBeNull();
    expect(after!.mfaSecretWrapped).toBeNull();
    expect(after!.mfaEnabled).toBe(false);
    expect(after!.signingKeyWrapped).toBeNull();
    expect(after!.emailVerified).toBe(false);
    // The public signing key is verification material and must be retained so
    // signatures this person made on other pilots' logbooks still verify.
    expect(after!.signingPublicKey).toBe(keys.publicKey);

    // Write access is revoked (read-only) and the account is unrecoverable.
    const sub = await getSubscription(user.id);
    expect(sub!.state).toBe("read_only");

    // Sign-in is blocked: email no longer resolves to the account.
    expect(await getUserByEmail(email)).toBeNull();

    // A deletion event is recorded for the security log.
    const { rows } = await getPool().query(
      "SELECT 1 FROM account_events WHERE user_id = $1 AND event_type = 'ACCOUNT_DELETED'",
      [user.id],
    );
    expect(rows.length).toBe(1);
  });

  it("frees the email for a fresh registration after deletion", async () => {
    const keys = provisionSigningKeypair(MASTER);
    const email = `reuse-${uniq()}@example.com`;
    const first = await createUser({
      email,
      passwordHash: await hashPassword("a-strong-password-1"),
      name: "First Owner",
      roles: ["PILOT"],
      signingPublicKey: keys.publicKey,
      signingKeyWrapped: keys.wrappedPrivateKey,
    });
    await deleteAccount(first.id);

    // The partial unique index on lower(email) only covers non-null emails, so
    // clearing the email on deletion lets the same address register again.
    const second = await createUser({
      email,
      passwordHash: await hashPassword("another-strong-password-2"),
      name: "Second Owner",
      roles: ["PILOT"],
      signingPublicKey: keys.publicKey,
      signingKeyWrapped: keys.wrappedPrivateKey,
    });
    expect(second.id).not.toBe(first.id);

    const token = `verify-${uniq()}`;
    // Verification tokens are stored hashed with an expiry (fix/auth A5).
    await setEmailVerificationToken(second.id, token);
    expect(await verifyEmailByToken(token)).toBe(second.id);
  });
});
