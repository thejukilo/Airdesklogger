/**
 * Local development setup: migrate the database, load the bundled reference
 * data and create three ready-to-use test accounts.
 *
 *   npm run dev:setup
 *
 * Accounts (password for all: see DEV_PASSWORD below):
 *   pilot@dev.local       logbook holder, no MFA
 *   instructor@dev.local  admin-verified INSTRUCTOR, MFA enabled (signs entries in-app)
 *   admin@dev.local       ADMIN, MFA enabled (admin area, signer-role grants, audit verify)
 *
 * TOTP secrets are written to .dev/totp.json; `npm run dev:totp` prints the
 * current codes, or add the printed otpauth URIs to an authenticator app.
 *
 * DEVELOPMENT ONLY: refuses to run against a production environment or a
 * non-local database.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "../../src/db/migrate.js";
import { getPool, closePool } from "../../src/db/pool.js";
import { seedAirports } from "../../src/db/seedAirports.js";
import { seedIcaoTypes } from "../../src/db/seedIcaoTypes.js";
import { seedAircraft } from "../../src/db/seedAircraft.js";
import { seedSimulators } from "../../src/db/seedSimulators.js";
import { createUser, getUserByEmail, activateMfa, setMfaSecret } from "../../src/db/authRepository.js";
import { grantSignerRole } from "../../src/db/roleRepository.js";
import { hashPassword } from "../../src/auth/passwords.js";
import { generateTotpSecret, otpauthUri } from "../../src/auth/totp.js";
import { provisionSigningKeypair, signingAad, wrapPrivateKey, mfaAad } from "../../src/auth/signingKeys.js";
import { getSigningMasterKey } from "../../src/config.js";
import type { Role } from "../../src/auth/roles.js";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SECRETS_FILE = join(ROOT, ".dev", "totp.json");
export const DEV_PASSWORD = "Airdeck-dev-2026!";

const dbUrl = process.env.DATABASE_URL ?? "";
if (process.env.VERCEL_ENV === "production" || process.env.NODE_ENV === "production" || !/@(localhost|127\.0\.0\.1)[:/]/.test(dbUrl)) {
  console.error("dev:setup only runs against a local database (DATABASE_URL on localhost) outside production.");
  process.exit(1);
}

interface DevAccount {
  email: string;
  name: string;
  firstName: string;
  lastName: string;
  roles: Role[];
  mfa: boolean;
  licenseNumber?: string;
  instructorCertificate?: string;
}

const ACCOUNTS: DevAccount[] = [
  { email: "pilot@dev.local", name: "Paula Pilot", firstName: "Paula", lastName: "Pilot", roles: ["PILOT"], mfa: false, licenseNumber: "CH.FCL.PPL.10001" },
  {
    email: "instructor@dev.local",
    name: "Ivan Instructor",
    firstName: "Ivan",
    lastName: "Instructor",
    roles: ["PILOT"],
    mfa: true,
    licenseNumber: "CH.FCL.CPL.20002",
    instructorCertificate: "CH.FI(A).20002",
  },
  { email: "admin@dev.local", name: "Ada Admin", firstName: "Ada", lastName: "Admin", roles: ["PILOT", "ADMIN"], mfa: true },
];

async function ensureAccount(a: DevAccount, secrets: Record<string, string>): Promise<string> {
  const existing = await getUserByEmail(a.email);
  if (existing) return existing.id;
  const id = randomUUID();
  const master = getSigningMasterKey();
  const { publicKey, wrappedPrivateKey } = provisionSigningKeypair(master, signingAad(id));
  await createUser({
    id,
    email: a.email,
    passwordHash: await hashPassword(DEV_PASSWORD),
    name: a.name,
    firstName: a.firstName,
    lastName: a.lastName,
    dateOfBirth: "1990-01-01",
    roles: a.roles,
    ...(a.licenseNumber ? { licenseNumber: a.licenseNumber } : {}),
    addressStreet: "Flughafenstrasse 1",
    addressZip: "8058 Zürich",
    addressCountry: "CH",
    signingPublicKey: publicKey,
    signingKeyWrapped: wrappedPrivateKey,
  });
  await getPool().query(
    "UPDATE pilots SET email_verified = true, email_verification_token_hash = NULL, instructor_certificate = $2 WHERE id = $1",
    [id, a.instructorCertificate ?? null],
  );
  if (a.mfa) {
    const secret = generateTotpSecret();
    await setMfaSecret(id, wrapPrivateKey(secret, master, mfaAad(id)));
    await activateMfa(id);
    secrets[a.email] = secret;
  }
  return id;
}

async function main(): Promise<void> {
  console.log("Migrating…");
  await migrate();

  console.log("Loading reference data (bundled CSVs)…");
  const n = {
    icaoTypes: await seedIcaoTypes(),
    aircraftCH: await seedAircraft(),
    aircraftEU: await seedAircraft(join(ROOT, "src/data/aircraftEurope.csv"), "skip").catch(() => 0),
    simulators: await seedSimulators(),
    airports: 0,
  };
  // Airports: the full OurAirports list if a copy was downloaded to .dev/airports.csv
  // (see docs/local-development.md), otherwise the built-in starter set.
  const airportsCsv = join(ROOT, ".dev", "airports.csv");
  n.airports = await seedAirports(existsSync(airportsCsv) ? airportsCsv : undefined);
  console.log(`  ${n.icaoTypes} ICAO types, ${n.aircraftCH + n.aircraftEU} aircraft, ${n.simulators} simulators, ${n.airports} airports`);

  mkdirSync(join(ROOT, ".dev"), { recursive: true });
  const secrets: Record<string, string> = existsSync(SECRETS_FILE) ? JSON.parse(readFileSync(SECRETS_FILE, "utf8")) : {};
  const ids: Record<string, string> = {};
  for (const a of ACCOUNTS) ids[a.email] = await ensureAccount(a, secrets);
  writeFileSync(SECRETS_FILE, JSON.stringify(secrets, null, 2), { mode: 0o600 });

  // The instructor role is granted the regulated way: by an admin, audit-logged.
  const { rows } = await getPool().query("SELECT roles FROM pilots WHERE id = $1", [ids["instructor@dev.local"]]);
  if (!(rows[0].roles as string[]).includes("INSTRUCTOR")) {
    await grantSignerRole({
      userId: ids["instructor@dev.local"]!,
      role: "INSTRUCTOR",
      adminId: ids["admin@dev.local"]!,
      certificate: "CH.FI(A).20002",
      reason: "Local development account",
    });
  }

  console.log("\nTest accounts (password for all: " + DEV_PASSWORD + ")");
  for (const a of ACCOUNTS) {
    const s = secrets[a.email];
    console.log(`  ${a.email.padEnd(22)} ${a.mfa ? "MFA on" : "no MFA"}`);
    if (s) console.log(`    authenticator: ${otpauthUri(s, a.email, "Airdeck Log (dev)")}`);
  }
  console.log("\nCurrent MFA codes:  npm run dev:totp");
}

main()
  .catch((err) => {
    console.error("dev:setup failed:", err);
    process.exitCode = 1;
  })
  .finally(() => closePool());
