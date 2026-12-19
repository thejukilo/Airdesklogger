/**
 * Admin-granted signer roles (product decision 1).
 *
 * INSTRUCTOR, EXAMINER, ATO, DTO, HOT and AIRPORT are granted only by an
 * administrator after checking the person's certificate or approval, and every
 * grant and revocation is written to the append-only role_changes table with
 * who made it and the certificate reference that was checked.
 */

import type { PoolClient } from "pg";
import { getPool, withTransaction } from "./pool.js";
import { isSignerRole, type Role } from "../auth/roles.js";

export class RoleChangeError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "RoleChangeError";
    this.status = status;
  }
}

export interface RoleChange {
  userId: string;
  role: string;
  action: "GRANT" | "REVOKE";
  changedBy: string | null;
  certificate: string | null;
  reason: string | null;
  createdAt: string;
}

type Queryable = Pick<PoolClient, "query">;

export async function recordRoleChange(
  db: Queryable,
  c: { userId: string; role: Role; action: "GRANT" | "REVOKE"; changedBy: string | null; certificate?: string | null; reason?: string | null },
): Promise<void> {
  await db.query(
    "INSERT INTO role_changes (user_id, role, action, changed_by, certificate, reason) VALUES ($1,$2,$3,$4,$5,$6)",
    [c.userId, c.role, c.action, c.changedBy, c.certificate ?? null, c.reason ?? null],
  );
}

/**
 * Grant a signer role. For INSTRUCTOR / EXAMINER the certificate number on the
 * user's profile is the one the admin checked (it must be present); for the
 * organisational roles the admin supplies the approval reference.
 */
export async function grantSignerRole(input: {
  userId: string;
  role: string;
  adminId: string;
  certificate?: string | undefined;
  reason?: string | undefined;
}): Promise<Role[]> {
  if (!isSignerRole(input.role)) throw new RoleChangeError("Only signer roles can be granted here.");
  const role = input.role;
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      "SELECT roles, instructor_certificate, examiner_certificate, deleted_at FROM pilots WHERE id = $1 FOR UPDATE",
      [input.userId],
    );
    const u = rows[0];
    if (!u || u.deleted_at) throw new RoleChangeError("User not found.", 404);
    const profileCert =
      role === "INSTRUCTOR" ? (u.instructor_certificate as string | null) : role === "EXAMINER" ? (u.examiner_certificate as string | null) : null;
    const certificate = (input.certificate?.trim() || profileCert || "").trim();
    if (!certificate) {
      throw new RoleChangeError(
        role === "INSTRUCTOR" || role === "EXAMINER"
          ? `The user has no ${role.toLowerCase()} certificate number on their profile.`
          : "Enter the approval / certificate reference you checked.",
      );
    }
    if ((role === "INSTRUCTOR" || role === "EXAMINER") && input.certificate && profileCert && input.certificate.trim() !== profileCert) {
      throw new RoleChangeError("The certificate number does not match the one on the user's profile.");
    }
    const current = (u.roles as Role[]) ?? [];
    const roles = Array.from(new Set<Role>([...current, role]));
    await client.query("UPDATE pilots SET roles = $2, updated_at = now() WHERE id = $1", [input.userId, roles]);
    await recordRoleChange(client, {
      userId: input.userId,
      role,
      action: "GRANT",
      changedBy: input.adminId,
      certificate,
      reason: input.reason ?? null,
    });
    return roles;
  });
}

export async function revokeSignerRole(input: {
  userId: string;
  role: string;
  adminId: string | null;
  reason?: string | undefined;
}): Promise<Role[]> {
  if (!isSignerRole(input.role)) throw new RoleChangeError("Only signer roles can be revoked here.");
  const role = input.role;
  return withTransaction(async (client) => {
    const { rows } = await client.query("SELECT roles FROM pilots WHERE id = $1 FOR UPDATE", [input.userId]);
    if (!rows[0]) throw new RoleChangeError("User not found.", 404);
    const current = (rows[0].roles as Role[]) ?? [];
    if (!current.includes(role)) return current;
    const roles = current.filter((r) => r !== role);
    await client.query("UPDATE pilots SET roles = $2, updated_at = now() WHERE id = $1", [input.userId, roles]);
    await recordRoleChange(client, { userId: input.userId, role, action: "REVOKE", changedBy: input.adminId, reason: input.reason ?? null });
    return roles;
  });
}

/** Certificates on file per user, so the admin can check them before granting. */
export async function listSignerCredentials(): Promise<
  Map<string, { licenseNumber: string | null; instructorCertificate: string | null; examinerCertificate: string | null }>
> {
  const { rows } = await getPool().query(
    "SELECT id, license_number, instructor_certificate, examiner_certificate FROM pilots WHERE deleted_at IS NULL",
  );
  return new Map(
    rows.map((r) => [
      r.id as string,
      {
        licenseNumber: (r.license_number as string) ?? null,
        instructorCertificate: (r.instructor_certificate as string) ?? null,
        examinerCertificate: (r.examiner_certificate as string) ?? null,
      },
    ]),
  );
}

export async function listRoleChanges(userId: string): Promise<RoleChange[]> {
  const { rows } = await getPool().query(
    "SELECT user_id, role, action, changed_by, certificate, reason, created_at FROM role_changes WHERE user_id = $1 ORDER BY created_at",
    [userId],
  );
  return rows.map((r) => ({
    userId: r.user_id,
    role: r.role,
    action: r.action,
    changedBy: r.changed_by ?? null,
    certificate: r.certificate ?? null,
    reason: r.reason ?? null,
    createdAt: new Date(r.created_at).toISOString(),
  }));
}
