/**
 * Roles and the authorisation rules that depend on them.
 *
 * A person can hold more than one role: an instructor is usually also a pilot,
 * and an examiner is usually also an instructor. The rules here answer two
 * questions the API asks repeatedly: may this user edit this logbook, and may
 * this user sign off an entry in the given capacity.
 */

export type Role =
  | "PILOT"
  | "INSTRUCTOR"
  | "EXAMINER"
  | "ADMIN"
  | "ATO"
  | "DTO"
  | "HOT"
  | "AIRPORT";

export const ALL_ROLES: readonly Role[] = [
  "PILOT",
  "INSTRUCTOR",
  "EXAMINER",
  "ADMIN",
  "ATO",
  "DTO",
  "HOT",
  "AIRPORT",
];

export function isRole(value: string): value is Role {
  return (ALL_ROLES as readonly string[]).includes(value);
}

/** A pilot owns their own logbook. Nobody edits someone else's entries. */
export function canEditOwnLogbook(userId: string, logbookHolderId: string): boolean {
  return userId === logbookHolderId;
}

/**
 * The signer capacities, and the role each one requires. FOCA 2.4.1 allows
 * instructors, examiners, training organisations, heads of training, airports
 * and other parties to sign.
 */
export type SignerCapacity =
  | "INSTRUCTOR"
  | "EXAMINER"
  | "SUPERVISING_PIC"
  | "ATO"
  | "DTO"
  | "HOT"
  | "AIRPORT"
  | "OTHER";

export function canSignAs(roles: readonly Role[], capacity: SignerCapacity): boolean {
  switch (capacity) {
    case "EXAMINER":
      return roles.includes("EXAMINER");
    case "INSTRUCTOR":
      // An examiner may also act as an instructor for countersigning purposes.
      return roles.includes("INSTRUCTOR") || roles.includes("EXAMINER");
    case "SUPERVISING_PIC":
      // Supervising-PIC countersignature (for PICUS) only needs a qualified pilot.
      return roles.includes("PILOT") || roles.includes("INSTRUCTOR") || roles.includes("EXAMINER");
    case "ATO":
      return roles.includes("ATO");
    case "DTO":
      return roles.includes("DTO");
    case "HOT":
      return roles.includes("HOT");
    case "AIRPORT":
      return roles.includes("AIRPORT");
    case "OTHER":
      // A catch-all party; only an administrator may attest as "other".
      return roles.includes("ADMIN");
  }
}

/**
 * Signer roles. These are never self-assigned: an administrator grants one after
 * checking the person's certificate or approval, and every grant/revoke is
 * recorded in the append-only role_changes table (product decision 1).
 */
export const SIGNER_ROLES: readonly Role[] = ["INSTRUCTOR", "EXAMINER", "ATO", "DTO", "HOT", "AIRPORT"];

export function isSignerRole(value: string): value is Role {
  return (SIGNER_ROLES as readonly string[]).includes(value);
}

/**
 * Capacities a holder may address a sign-off request to. "OTHER" is not
 * requestable: every countersignature must come from a verified signer role
 * (or, for SUPERVISING_PIC, a verified pilot account).
 */
export const REQUESTABLE_CAPACITIES = [
  "INSTRUCTOR",
  "EXAMINER",
  "SUPERVISING_PIC",
  "ATO",
  "DTO",
  "HOT",
  "AIRPORT",
] as const satisfies readonly SignerCapacity[];

/** The account facts that decide whether someone may sign at all. */
export interface SignerAccountFacts {
  roles: readonly Role[];
  emailVerified: boolean;
  mfaEnabled: boolean;
  mfaSecretWrapped: string | null;
  signingPublicKey: string | null;
  signingKeyWrapped: string | null;
  deletedAt: string | null;
}

/**
 * Why this account cannot sign in the capacity, or null when it can. A signer
 * needs a live, email-verified account with MFA, a provisioned persistent
 * signing key, and the role the capacity requires.
 */
export function signerIneligibility(user: SignerAccountFacts, capacity: SignerCapacity): string | null {
  if (user.deletedAt) return "This account has been closed.";
  if (!user.emailVerified) return "The signer must verify their email address first.";
  if (!canSignAs(user.roles, capacity)) return `The signer's account is not verified for signing as ${capacity}.`;
  if (!user.mfaEnabled || !user.mfaSecretWrapped) return "The signer must enable two-factor authentication before signing.";
  if (!user.signingPublicKey || !user.signingKeyWrapped) return "No signing key is provisioned for the signer's account.";
  return null;
}
