/**
 * Persistence for accounts, multi-factor secrets and the security log.
 *
 * The flight repository (repository.ts) deals with logbook entries; this module
 * deals with who is allowed to write them. The two share the pilots table: an
 * account and a logbook holder are the same row.
 */

import { createHash, randomBytes } from "node:crypto";
import { getPool, withTransaction } from "./pool.js";
import type { Role } from "../auth/roles.js";
import { recordRoleChange } from "./roleRepository.js";

export interface UserRow {
  id: string;
  email: string | null;
  name: string;
  firstName: string | null;
  lastName: string | null;
  dateOfBirth: string | null;
  licenseNumber: string | null;
  address: string | null;
  addressStreet: string | null;
  addressZip: string | null;
  addressCountry: string | null;
  instructorCertificate: string | null;
  examinerCertificate: string | null;
  exportPaperSize: "A4" | "LETTER";
  emailVerified: boolean;
  roles: Role[];
  passwordHash: string | null;
  mfaSecretWrapped: string | null;
  /** A new TOTP secret awaiting confirmation (re-enrolment); the active one stays valid meanwhile. */
  mfaPendingSecretWrapped: string | null;
  mfaEnabled: boolean;
  mfaRequiredForLogin: boolean;
  signingPublicKey: string | null;
  signingKeyWrapped: string | null;
  /** Stripe linkage; null until the first checkout opens. */
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  stripePriceId: string | null;
  /** Set once the account has been closed and anonymised; sign-in is refused. */
  deletedAt: string | null;
  /** Embedded in every session/device token; bumping it revokes them all. */
  tokenVersion: number;
}

/** A date column may arrive as a JS Date (node-postgres) or a string; either way return yyyy-mm-dd. */
function dateOnly(v: unknown): string | null {
  if (!v) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
}

function mapUser(r: Record<string, unknown>): UserRow {
  return {
    id: r.id as string,
    email: (r.email as string) ?? null,
    name: r.name as string,
    firstName: (r.first_name as string) ?? null,
    lastName: (r.last_name as string) ?? null,
    dateOfBirth: dateOnly(r.date_of_birth),
    licenseNumber: (r.license_number as string) ?? null,
    address: (r.address as string) ?? null,
    addressStreet: (r.address_street as string) ?? null,
    addressZip: (r.address_zip as string) ?? null,
    addressCountry: (r.address_country as string) ?? null,
    instructorCertificate: (r.instructor_certificate as string) ?? null,
    examinerCertificate: (r.examiner_certificate as string) ?? null,
    exportPaperSize: r.export_paper_size === "LETTER" ? "LETTER" : "A4",
    emailVerified: Boolean(r.email_verified),
    roles: (r.roles as Role[]) ?? [],
    passwordHash: (r.password_hash as string) ?? null,
    mfaSecretWrapped: (r.mfa_secret_wrapped as string) ?? null,
    mfaPendingSecretWrapped: (r.mfa_pending_secret_wrapped as string) ?? null,
    mfaEnabled: Boolean(r.mfa_enabled),
    mfaRequiredForLogin: Boolean(r.mfa_required_for_login),
    signingPublicKey: (r.signing_public_key as string) ?? null,
    signingKeyWrapped: (r.signing_key_wrapped as string) ?? null,
    stripeCustomerId: (r.stripe_customer_id as string) ?? null,
    stripeSubscriptionId: (r.stripe_subscription_id as string) ?? null,
    stripePriceId: (r.stripe_price_id as string) ?? null,
    deletedAt: r.deleted_at
      ? r.deleted_at instanceof Date
        ? r.deleted_at.toISOString()
        : String(r.deleted_at)
      : null,
    tokenVersion: Number(r.token_version ?? 0),
  };
}

const USER_COLUMNS =
  "id, email, name, first_name, last_name, date_of_birth, license_number, address, address_street, address_zip, address_country, instructor_certificate, examiner_certificate, export_paper_size, email_verified, roles, password_hash, mfa_secret_wrapped, mfa_enabled, mfa_required_for_login, signing_public_key, signing_key_wrapped, stripe_customer_id, stripe_subscription_id, stripe_price_id, deleted_at, token_version, mfa_pending_secret_wrapped";

/** One-line address composed from its parts, for the export and display. */
function composeAddress(street?: string | null, zip?: string | null, country?: string | null): string | null {
  const parts = [street, zip, country].map((s) => (s ?? "").trim()).filter(Boolean);
  return parts.length ? parts.join(", ") : null;
}

export interface NewUser {
  /** Optional pre-generated id, so secrets can be wrapped with the id as associated data. */
  id?: string;
  email: string;
  passwordHash: string;
  name: string;
  firstName?: string;
  lastName?: string;
  dateOfBirth?: string;
  roles: Role[];
  licenseNumber?: string;
  addressStreet?: string;
  addressZip?: string;
  addressCountry?: string;
  /** Raw verification token; only its hash is stored. Generated when omitted. */
  emailVerificationToken?: string;
  signingPublicKey: string;
  signingKeyWrapped: string;
}

/** How long an email verification link stays valid. */
export const EMAIL_VERIFICATION_TTL_MS = 48 * 60 * 60 * 1000;

/** SHA-256 hex of a one-time token, as stored at rest. */
export function hashOneTimeToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export async function createUser(u: NewUser): Promise<UserRow> {
  const verificationToken = u.emailVerificationToken ?? randomBytes(24).toString("base64url");
  const verificationExpires = new Date(Date.now() + EMAIL_VERIFICATION_TTL_MS).toISOString();
  const address = composeAddress(u.addressStreet, u.addressZip, u.addressCountry);
  // 14-day trial starts now. State is 'trialing' until the cron expires it.
  const TRIAL_DAYS = 14;
  const trialStart = new Date();
  const trialEnd = new Date(trialStart.getTime() + TRIAL_DAYS * 24 * 60 * 60 * 1000);
  const { rows } = await getPool().query(
    `INSERT INTO pilots
       (id, email, password_hash, name, first_name, last_name, date_of_birth, roles,
        license_number, address, address_street, address_zip, address_country,
        email_verification_token_hash, email_verification_expires_at,
        signing_public_key, signing_key_wrapped,
        subscription_state, trial_started_at, trial_ends_at)
     VALUES (COALESCE($18::uuid, gen_random_uuid()),$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$19,$14,$15,'trialing',$16,$17)
     RETURNING ${USER_COLUMNS}`,
    [
      u.email.toLowerCase(),
      u.passwordHash,
      u.name,
      u.firstName ?? null,
      u.lastName ?? null,
      u.dateOfBirth ?? null,
      u.roles,
      u.licenseNumber ?? null,
      address,
      u.addressStreet ?? null,
      u.addressZip ?? null,
      u.addressCountry ?? null,
      hashOneTimeToken(verificationToken),
      u.signingPublicKey,
      u.signingKeyWrapped,
      trialStart.toISOString(),
      trialEnd.toISOString(),
      u.id ?? null,
      verificationExpires,
    ],
  );
  return mapUser(rows[0]);
}

export interface ProfileUpdate {
  firstName?: string | undefined;
  lastName?: string | undefined;
  dateOfBirth?: string | undefined; // yyyy-mm-dd or empty
  addressStreet?: string | undefined;
  addressZip?: string | undefined;
  addressCountry?: string | undefined;
  licenseNumber?: string | undefined;
  instructorCertificate?: string | undefined;
  examinerCertificate?: string | undefined;
  paperSize?: "A4" | "LETTER" | undefined;
  mfaRequiredForLogin?: boolean | undefined;
}

/**
 * Update a user's profile. This is a partial update: only the fields present in
 * the input are written, so saving one setting never clears another. An empty
 * string in a provided field clears that field.
 *
 * Declaring a certificate number never grants a role: INSTRUCTOR and EXAMINER
 * are granted by an administrator after checking the certificate (decision 1).
 * Changing or clearing the certificate number of a role the account holds
 * revokes that role pending re-verification, recorded in role_changes.
 */
export async function updateProfile(userId: string, p: ProfileUpdate): Promise<UserRow> {
  const blank = (s: string | undefined) => (s && s.trim() !== "" ? s.trim() : null);

  // Regulatory: once any flight is logged against the pilot, the identity used
  // to sign that record (forename, surname, date of birth) is frozen so the
  // logbook cannot be re-attributed to a different person. A no-op submission
  // (same value) is allowed; an attempt to change to a new value is rejected.
  const changesIdentity =
    p.firstName !== undefined || p.lastName !== undefined || p.dateOfBirth !== undefined;
  if (changesIdentity) {
    const current = await getUserById(userId);
    const same = (a: string | null | undefined, b: string | undefined) =>
      b === undefined || (blank(b) ?? "") === (a ?? "");
    const identityChanges =
      !same(current?.firstName, p.firstName) ||
      !same(current?.lastName, p.lastName) ||
      !same(current?.dateOfBirth, p.dateOfBirth);
    if (identityChanges && (await pilotHasEntries(userId))) {
      throw new IdentityLockedError();
    }
  }

  // Certificates before the update, to detect a change to a verified one.
  const certsBefore = await getUserById(userId);

  const sets: string[] = [];
  const params: unknown[] = [userId];
  const add = (column: string, value: unknown, cast = "") => {
    params.push(value);
    sets.push(`${column} = $${params.length}${cast}`);
  };

  if (p.firstName !== undefined) add("first_name", blank(p.firstName));
  if (p.lastName !== undefined) add("last_name", blank(p.lastName));
  // Keep the single display name (used on the export and header) in step with the
  // forename and surname when both are given.
  const fullName = [blank(p.firstName), blank(p.lastName)].filter(Boolean).join(" ");
  if (p.firstName !== undefined && p.lastName !== undefined && fullName) add("name", fullName);
  if (p.dateOfBirth !== undefined) add("date_of_birth", blank(p.dateOfBirth), "::date");
  // Address parts are edited together; keep the composed one-line address in step.
  if (p.addressStreet !== undefined || p.addressZip !== undefined || p.addressCountry !== undefined) {
    const street = blank(p.addressStreet);
    const zip = blank(p.addressZip);
    const country = blank(p.addressCountry);
    // Guard against wiping a stored address when the form submits all three
    // parts empty. Accounts created before the structured address columns were
    // added only have the composed `address` string (their address_street/zip/
    // country are null), so the Account form loads blank address fields and a
    // plain "Save profile" would otherwise clear the address entirely. Only
    // write when at least one part is present; clearing a single part while the
    // others are set still works as before.
    if (street || zip || country) {
      add("address_street", street);
      add("address_zip", zip);
      add("address_country", country);
      add("address", composeAddress(street, zip, country));
    }
  }
  if (p.licenseNumber !== undefined) add("license_number", blank(p.licenseNumber));
  if (p.instructorCertificate !== undefined) add("instructor_certificate", blank(p.instructorCertificate));
  if (p.examinerCertificate !== undefined) add("examiner_certificate", blank(p.examinerCertificate));
  if (p.paperSize === "A4" || p.paperSize === "LETTER") add("export_paper_size", p.paperSize);
  if (p.mfaRequiredForLogin !== undefined) add("mfa_required_for_login", p.mfaRequiredForLogin);

  if (sets.length > 0) {
    sets.push("updated_at = now()");
    await getPool().query(`UPDATE pilots SET ${sets.join(", ")} WHERE id = $1`, params);
  }

  // A changed certificate number on a held signer role revokes the role until
  // an administrator re-verifies it.
  const revoke: Array<{ role: Role; certificate: string | null }> = [];
  if (p.instructorCertificate !== undefined && certsBefore?.roles.includes("INSTRUCTOR")
      && blank(p.instructorCertificate) !== (certsBefore.instructorCertificate ?? null)) {
    revoke.push({ role: "INSTRUCTOR", certificate: certsBefore.instructorCertificate });
  }
  if (p.examinerCertificate !== undefined && certsBefore?.roles.includes("EXAMINER")
      && blank(p.examinerCertificate) !== (certsBefore.examinerCertificate ?? null)) {
    revoke.push({ role: "EXAMINER", certificate: certsBefore.examinerCertificate });
  }
  if (revoke.length > 0) {
    await withTransaction(async (client) => {
      const { rows } = await client.query("SELECT roles FROM pilots WHERE id = $1 FOR UPDATE", [userId]);
      const current = ((rows[0]?.roles as Role[]) ?? []);
      const drop = new Set(revoke.map((r) => r.role));
      await client.query("UPDATE pilots SET roles = $2, updated_at = now() WHERE id = $1", [
        userId,
        current.filter((r) => !drop.has(r)),
      ]);
      for (const r of revoke) {
        await recordRoleChange(client, {
          userId,
          role: r.role,
          action: "REVOKE",
          changedBy: null,
          certificate: r.certificate,
          reason: "Certificate number changed on the profile; pending re-verification by an administrator.",
        });
      }
    });
  }
  return (await getUserById(userId))!;
}

/** Add a role to a user (idempotent), returning the new role set. */
export async function addRole(userId: string, role: Role): Promise<Role[]> {
  const user = await getUserById(userId);
  if (!user) return [];
  const roles = Array.from(new Set<Role>([...user.roles, role]));
  await getPool().query("UPDATE pilots SET roles = $2, updated_at = now() WHERE id = $1", [userId, roles]);
  return roles;
}

/**
 * Grant ADMIN through the bootstrap token: succeeds only while no (non-deleted)
 * account holds ADMIN. Serialised with an advisory lock so two concurrent
 * bootstrap requests cannot both win. The roles change bumps token_version.
 */
export async function grantBootstrapAdmin(userId: string): Promise<boolean> {
  return withTransaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(947213778)");
    const { rows } = await client.query(
      `UPDATE pilots SET roles = array_append(roles, 'ADMIN'), updated_at = now()
        WHERE id = $1 AND deleted_at IS NULL AND NOT ('ADMIN' = ANY(roles))
          AND NOT EXISTS (SELECT 1 FROM pilots p WHERE 'ADMIN' = ANY(p.roles) AND p.deleted_at IS NULL)
        RETURNING id`,
      [userId],
    );
    return rows.length > 0;
  });
}

/**
 * True once the pilot has any (non-voided) flight entry. Identity fields - first
 * name, last name, date of birth - become read-only at that point so the
 * countersigned record can never be re-attributed to someone else.
 */
export async function pilotHasEntries(userId: string): Promise<boolean> {
  const { rows } = await getPool().query(
    "SELECT 1 FROM flight_entries WHERE pilot_id = $1 AND voided = false LIMIT 1",
    [userId],
  );
  return rows.length > 0;
}

/** Thrown by updateProfile when a caller tries to edit a locked identity field. */
export class IdentityLockedError extends Error {
  constructor() {
    super("Your name and date of birth cannot be changed once flights have been logged.");
    this.name = "IdentityLockedError";
  }
}

/** Counts and on-disk size for the admin dashboard. */
export async function databaseStats(): Promise<{
  databaseSize: string;
  databaseSizeBytes: number;
  entries: number;
  users: number;
  aircraft: number;
  airports: number;
}> {
  const pool = getPool();
  const size = await pool.query(
    "SELECT pg_size_pretty(pg_database_size(current_database())) AS pretty, pg_database_size(current_database())::bigint AS bytes",
  );
  const counts = await pool.query(
    `SELECT
       (SELECT count(*) FROM flight_entries)::int AS entries,
       (SELECT count(*) FROM pilots)::int        AS users,
       (SELECT count(*) FROM aircraft)::int       AS aircraft,
       (SELECT count(*) FROM airports)::int       AS airports`,
  );
  return {
    databaseSize: String(size.rows[0].pretty),
    databaseSizeBytes: Number(size.rows[0].bytes),
    entries: Number(counts.rows[0].entries),
    users: Number(counts.rows[0].users),
    aircraft: Number(counts.rows[0].aircraft),
    airports: Number(counts.rows[0].airports),
  };
}

/**
 * Store a fresh verification token for a user (used when resending the email).
 * Only the hash is stored; the previous token stops working; expiry 48 h.
 */
export async function setEmailVerificationToken(userId: string, token: string): Promise<void> {
  await getPool().query(
    `UPDATE pilots SET email_verification_token_hash = $2, email_verification_expires_at = $3,
       email_verification_token = NULL, updated_at = now() WHERE id = $1`,
    [userId, hashOneTimeToken(token), new Date(Date.now() + EMAIL_VERIFICATION_TTL_MS).toISOString()],
  );
}

/** Store a hashed, time-limited password reset token for a user. */
export async function setPasswordResetToken(
  userId: string,
  tokenHash: string,
  expiresAt: string,
): Promise<void> {
  await getPool().query(
    `UPDATE pilots SET password_reset_token_hash = $2, password_reset_expires_at = $3, updated_at = now()
      WHERE id = $1`,
    [userId, tokenHash, expiresAt],
  );
}

/**
 * Set a new password from a valid (unexpired) reset token, clear the token, and
 * confirm the email address (the link was delivered to and opened from it).
 * Every existing session and device token is revoked (token_version is bumped,
 * explicitly here and by the trigger on password_hash). Returns the user id
 * when a matching, unexpired token was consumed, otherwise null.
 */
export async function consumePasswordReset(tokenHash: string, newPasswordHash: string): Promise<string | null> {
  const { rows } = await getPool().query(
    `UPDATE pilots SET password_hash = $2, email_verified = true,
       password_reset_token_hash = null, password_reset_expires_at = null,
       token_version = token_version + 1, updated_at = now()
      WHERE password_reset_token_hash = $1 AND password_reset_expires_at > now()
        AND deleted_at IS NULL
      RETURNING id`,
    [tokenHash, newPasswordHash],
  );
  return rows[0] ? (rows[0].id as string) : null;
}

/**
 * Confirm an email address from its verification token (raw token from the
 * link; compared by hash, must be unexpired). Returns the user id.
 */
export async function verifyEmailByToken(token: string): Promise<string | null> {
  const { rows } = await getPool().query(
    `UPDATE pilots SET email_verified = true, email_verification_token = null,
       email_verification_token_hash = null, email_verification_expires_at = null, updated_at = now()
      WHERE email_verification_token_hash = $1 AND email_verification_expires_at > now()
        AND deleted_at IS NULL
      RETURNING id`,
    [hashOneTimeToken(token)],
  );
  return rows[0] ? (rows[0].id as string) : null;
}

/** The minimum requireUser needs, in one query. */
export interface AuthState {
  id: string;
  email: string | null;
  roles: Role[];
  tokenVersion: number;
  deletedAt: string | null;
}

export async function getAuthState(userId: string): Promise<AuthState | null> {
  const { rows } = await getPool().query(
    "SELECT id, email, roles, token_version, deleted_at FROM pilots WHERE id = $1",
    [userId],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    id: r.id as string,
    email: (r.email as string) ?? null,
    roles: (r.roles as Role[]) ?? [],
    tokenVersion: Number(r.token_version ?? 0),
    deletedAt: r.deleted_at ? String(r.deleted_at) : null,
  };
}

/** Revoke every session and device token of the account. Returns the new version. */
export async function bumpTokenVersion(userId: string): Promise<number> {
  const { rows } = await getPool().query(
    "UPDATE pilots SET token_version = token_version + 1, updated_at = now() WHERE id = $1 RETURNING token_version",
    [userId],
  );
  return rows[0] ? Number(rows[0].token_version) : 0;
}

/** True once any (non-deleted) account holds ADMIN; the bootstrap token is dead from then on. */
export async function adminExists(): Promise<boolean> {
  const { rows } = await getPool().query(
    "SELECT 1 FROM pilots WHERE 'ADMIN' = ANY(roles) AND deleted_at IS NULL LIMIT 1",
  );
  return rows.length > 0;
}

/**
 * Atomically record `step` as the last accepted TOTP time-step for the user,
 * succeeding only when it is newer than the stored one. This is what makes a
 * TOTP code single-use: a replay of the same (or an older) code fails.
 */
export async function consumeTotpStep(userId: string, step: number): Promise<boolean> {
  const { rows } = await getPool().query(
    `UPDATE pilots SET mfa_last_step = $2
      WHERE id = $1 AND (mfa_last_step IS NULL OR mfa_last_step < $2) RETURNING id`,
    [userId, step],
  );
  return rows.length > 0;
}

/** Replace a legacy-wrapped MFA secret with its AAD-bound form, if unchanged meanwhile. */
export async function rewrapMfaSecret(userId: string, oldWrapped: string, newWrapped: string): Promise<void> {
  await getPool().query(
    "UPDATE pilots SET mfa_secret_wrapped = $3 WHERE id = $1 AND mfa_secret_wrapped = $2",
    [userId, oldWrapped, newWrapped],
  );
}

/** Replace a legacy-wrapped signing key with its AAD-bound form, if unchanged meanwhile. */
export async function rewrapSigningKey(userId: string, oldWrapped: string, newWrapped: string): Promise<void> {
  await getPool().query(
    "UPDATE pilots SET signing_key_wrapped = $3 WHERE id = $1 AND signing_key_wrapped = $2",
    [userId, oldWrapped, newWrapped],
  );
}

export async function getUserByEmail(email: string): Promise<UserRow | null> {
  const { rows } = await getPool().query(
    `SELECT ${USER_COLUMNS} FROM pilots WHERE lower(email) = lower($1)`,
    [email],
  );
  return rows[0] ? mapUser(rows[0]) : null;
}

export async function getUserById(id: string): Promise<UserRow | null> {
  const { rows } = await getPool().query(`SELECT ${USER_COLUMNS} FROM pilots WHERE id = $1`, [id]);
  return rows[0] ? mapUser(rows[0]) : null;
}

export async function setMfaSecret(userId: string, wrappedSecret: string): Promise<void> {
  await getPool().query(
    "UPDATE pilots SET mfa_secret_wrapped = $2, mfa_enabled = false, updated_at = now() WHERE id = $1",
    [userId, wrappedSecret],
  );
}

/** Store a new TOTP secret awaiting confirmation; the active secret (if any) is untouched. */
export async function setPendingMfaSecret(userId: string, wrappedSecret: string): Promise<void> {
  await getPool().query(
    "UPDATE pilots SET mfa_pending_secret_wrapped = $2, updated_at = now() WHERE id = $1",
    [userId, wrappedSecret],
  );
}

/**
 * Promote the confirmed pending secret to the active one and enable MFA. The
 * pending value is matched so a concurrent re-setup cannot be promoted by a
 * code for an older secret. Returns the new token_version, or null if nothing
 * was promoted.
 */
export async function promotePendingMfa(userId: string, expectedPending: string): Promise<number | null> {
  const { rows } = await getPool().query(
    `UPDATE pilots SET mfa_secret_wrapped = mfa_pending_secret_wrapped, mfa_pending_secret_wrapped = NULL,
       mfa_enabled = true, mfa_activated_at = now(), token_version = token_version + 1, updated_at = now()
      WHERE id = $1 AND mfa_pending_secret_wrapped = $2 RETURNING token_version`,
    [userId, expectedPending],
  );
  return rows[0] ? Number(rows[0].token_version) : null;
}

export async function activateMfa(userId: string): Promise<void> {
  await getPool().query(
    "UPDATE pilots SET mfa_enabled = true, mfa_activated_at = now(), updated_at = now() WHERE id = $1",
    [userId],
  );
}

export type AccountEventType =
  | "REGISTER"
  | "LOGIN_SUCCESS"
  | "LOGIN_FAILED"
  | "MFA_SETUP"
  | "MFA_ACTIVATED"
  | "SIGN_STEP_UP"
  | "SIGN_STEP_UP_FAILED"
  | "PASSWORD_RESET_REQUEST"
  | "ACCOUNT_DELETED"
  | "PASSWORD_RESET"
  | "LOGOUT_ALL"
  | "MFA_LOGIN_REQUIRED_ON"
  | "MFA_LOGIN_REQUIRED_OFF"
  | "MFA_STEP_UP_FAILED"
  | "ADMIN_BOOTSTRAP"
  | "ADMIN_STEP_UP"
  | "ADMIN_STEP_UP_FAILED"
  | "RATE_LIMITED"
  | "REGISTER_DUPLICATE"
  | "EMAIL_VERIFIED";

export async function logAccountEvent(e: {
  userId?: string;
  email?: string;
  eventType: AccountEventType;
  detail?: unknown;
  ip?: string;
}): Promise<void> {
  await getPool().query(
    "INSERT INTO account_events (user_id, email, event_type, detail, ip) VALUES ($1,$2,$3,$4,$5)",
    [e.userId ?? null, e.email ?? null, e.eventType, e.detail ?? null, e.ip ?? null],
  );
}

/**
 * Permanently close an account (App Store Guideline 5.1.1(v); GDPR/Swiss-FADP
 * erasure). The account row is NOT deleted - the logbook is an append-only,
 * globally hash-chained audit ledger and the person may have countersigned
 * other pilots' entries, so the row and the ledger must survive. Instead we
 * anonymise in place: every personal column is cleared, the account is marked
 * deleted_at and dropped to read_only, and sign-in is refused afterwards
 * (email and password_hash are null, so password login finds nothing and
 * biometric refresh fails its email_verified check).
 *
 * The public signing key is deliberately retained - it is verification
 * material, not personal data, needed to re-check this person's signatures.
 * Import tokens are revoked (not deleted: entry_imports references them and is
 * append-only). All of this runs in one transaction with the closure event, so
 * the account is never left half-scrubbed.
 */
export async function deleteAccount(userId: string, opts: { ip?: string } = {}): Promise<void> {
  await withTransaction(async (client) => {
    await client.query(
      `UPDATE pilots SET
         name = 'Deleted pilot',
         email = NULL,
         first_name = NULL,
         last_name = NULL,
         date_of_birth = NULL,
         license_number = NULL,
         address = NULL,
         address_street = NULL,
         address_zip = NULL,
         address_country = NULL,
         instructor_certificate = NULL,
         examiner_certificate = NULL,
         password_hash = NULL,
         mfa_secret_wrapped = NULL,
         mfa_pending_secret_wrapped = NULL,
         mfa_enabled = false,
         mfa_required_for_login = false,
         signing_key_wrapped = NULL,
         email_verified = false,
         email_verification_token = NULL,
         email_verification_token_hash = NULL,
         email_verification_expires_at = NULL,
         password_reset_token_hash = NULL,
         password_reset_expires_at = NULL,
         stripe_customer_id = NULL,
         stripe_subscription_id = NULL,
         stripe_price_id = NULL,
         subscription_state = 'read_only',
         deleted_at = now(),
         token_version = token_version + 1,
         updated_at = now()
       WHERE id = $1`,
      [userId],
    );
    await client.query(
      `UPDATE import_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`,
      [userId],
    );
    await client.query(
      `INSERT INTO account_events (user_id, event_type, ip) VALUES ($1, 'ACCOUNT_DELETED', $2)`,
      [userId, opts.ip ?? null],
    );
  });
}
