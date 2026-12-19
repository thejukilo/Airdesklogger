/**
 * Integration test for profile updates and the admin-granted signer roles.
 * Skipped unless a database connection is configured.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { migrate } from "../src/db/migrate.js";
import { closePool } from "../src/db/pool.js";
import { createUser, updateProfile } from "../src/db/authRepository.js";
import { grantSignerRole, listRoleChanges, revokeSignerRole } from "../src/db/roleRepository.js";
import { provisionSigningKeypair } from "../src/auth/signingKeys.js";
import { hashPassword } from "../src/auth/passwords.js";

const hasDb = Boolean(process.env.DATABASE_URL || process.env.PGHOST);
const MASTER = "0".repeat(64);
const uniq = () => Math.random().toString(36).slice(2, 10);

describe.skipIf(!hasDb)("profile and admin-granted signer roles (integration)", () => {
  beforeAll(async () => {
    await migrate();
  });
  afterAll(async () => {
    await closePool();
  });

  it("declaring certificates never grants signer roles; an admin grants them; a changed certificate revokes", async () => {
    const keys = provisionSigningKeypair(MASTER);
    const user = await createUser({
      email: `prof-${uniq()}@example.com`,
      passwordHash: await hashPassword("a-strong-password-1"),
      name: "Profile User",
      roles: ["PILOT"],
      signingPublicKey: keys.publicKey,
      signingKeyWrapped: keys.wrappedPrivateKey,
    });
    const admin = await createUser({
      email: `prof-admin-${uniq()}@example.com`,
      passwordHash: await hashPassword("a-strong-password-1"),
      name: "Admin",
      roles: ["PILOT", "ADMIN"],
      signingPublicKey: keys.publicKey,
      signingKeyWrapped: keys.wrappedPrivateKey,
    });

    const declared = await updateProfile(user.id, {
      firstName: "Ada",
      licenseNumber: "HB.FCL.123",
      instructorCertificate: "FI-4567",
      examinerCertificate: "FE-99",
    });
    expect(declared.instructorCertificate).toBe("FI-4567");
    expect(declared.roles).toEqual(["PILOT"]);

    // An admin grants after checking; a mismatching certificate is refused.
    await expect(
      grantSignerRole({ userId: user.id, role: "INSTRUCTOR", adminId: admin.id, certificate: "FI-0000" }),
    ).rejects.toThrow(/does not match/);
    await grantSignerRole({ userId: user.id, role: "INSTRUCTOR", adminId: admin.id });
    await grantSignerRole({ userId: user.id, role: "EXAMINER", adminId: admin.id });
    // Organisational roles need an approval reference.
    await expect(grantSignerRole({ userId: user.id, role: "ATO", adminId: admin.id })).rejects.toThrow(/reference/);
    // Only signer roles can be granted this way.
    await expect(grantSignerRole({ userId: user.id, role: "ADMIN", adminId: admin.id })).rejects.toThrow(/signer roles/);

    // Saving the same certificate keeps the role; changing one revokes only that role.
    const same = await updateProfile(user.id, { instructorCertificate: "FI-4567" });
    expect(same.roles).toEqual(expect.arrayContaining(["INSTRUCTOR", "EXAMINER"]));
    const changed = await updateProfile(user.id, { instructorCertificate: "FI-9999" });
    expect(changed.roles).not.toContain("INSTRUCTOR");
    expect(changed.roles).toContain("EXAMINER");
    const cleared = await updateProfile(user.id, { examinerCertificate: "" });
    expect(cleared.roles).toEqual(["PILOT"]);

    const history = await listRoleChanges(user.id);
    expect(history.map((h) => `${h.action}:${h.role}`)).toEqual([
      "GRANT:INSTRUCTOR",
      "GRANT:EXAMINER",
      "REVOKE:INSTRUCTOR",
      "REVOKE:EXAMINER",
    ]);
    expect(history[0]!.changedBy).toBe(admin.id);
    expect(history[0]!.certificate).toBe("FI-4567");
    expect(history[2]!.changedBy).toBeNull();

    await revokeSignerRole({ userId: user.id, role: "EXAMINER", adminId: admin.id });
    expect((await listRoleChanges(user.id)).length).toBe(4); // not held: no-op
  });
});
