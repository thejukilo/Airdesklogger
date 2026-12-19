/**
 * Integration tests for the auth hardening (fix/auth) against a real
 * PostgreSQL: session revocation, rate limiting, TOTP replay protection, MFA
 * re-enrolment, bootstrap lockout, verification tokens and cron auth. The API
 * handlers are invoked directly with minimal request/response doubles.
 * Skipped unless a connection is configured (DATABASE_URL or PGHOST).
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { migrate } from "../src/db/migrate.js";
import { closePool, getPool } from "../src/db/pool.js";
import {
  activateMfa,
  createUser,
  getUserById,
  hashOneTimeToken,
  setMfaSecret,
  setPasswordResetToken,
  verifyEmailByToken,
} from "../src/db/authRepository.js";
import { hashPassword } from "../src/auth/passwords.js";
import { mfaAad, provisionSigningKeypair, wrapPrivateKey } from "../src/auth/signingKeys.js";
import { generateTotpSecret, hotp, totp } from "../src/auth/totp.js";
import { signRefresh, signSession } from "../src/auth/tokens.js";
import { requireUser, AuthError } from "../src/http/auth.js";
import { verifyTotpOnce } from "../src/auth/stepUp.js";
import { assertNotRateLimited, consumeRateLimit, RateLimitError } from "../src/auth/rateLimit.js";
import authHandler from "../api/auth/[action].js";
import mfaHandler from "../api/auth/mfa/[action].js";
import accountHandler from "../api/account/index.js";
import adminHandler from "../api/admin/[action].js";
import seedIcaoHandler from "../api/admin/seed-icao-types.js";
import expireTrialsHandler from "../api/cron/expire-trials.js";
import reconcileHandler from "../api/cron/reconcile-subscriptions.js";

const hasDb = Boolean(process.env.DATABASE_URL || process.env.PGHOST);
const uniq = () => Math.random().toString(36).slice(2, 10);
const PASSWORD = "a-strong-password-123";
const savedEnv = { ...process.env };

// ---- request / response doubles ----------------------------------------------

interface FakeRes {
  statusCode: number;
  body: any;
  headers: Record<string, string>;
  headersSent: boolean;
  status(code: number): FakeRes;
  json(b: unknown): FakeRes;
  setHeader(k: string, v: string): FakeRes;
}

function fakeRes(): FakeRes {
  const r: FakeRes = {
    statusCode: 200,
    body: undefined,
    headers: {},
    headersSent: false,
    status(code) {
      r.statusCode = code;
      return r;
    },
    json(b) {
      r.body = b;
      r.headersSent = true;
      return r;
    },
    setHeader(k, v) {
      r.headers[k.toLowerCase()] = v;
      return r;
    },
  };
  return r;
}

async function call(
  handler: (req: any, res: any) => Promise<void>,
  opts: { method?: string; query?: Record<string, string>; headers?: Record<string, string>; body?: unknown },
): Promise<FakeRes> {
  const res = fakeRes();
  await handler(
    { method: opts.method ?? "POST", query: opts.query ?? {}, headers: opts.headers ?? {}, body: opts.body ?? {} },
    res,
  );
  return res;
}

const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

async function makeUser(opts: { verified?: boolean; roles?: string[] } = {}) {
  const keys = provisionSigningKeypair(process.env.AUTH_SIGNING_MASTER_KEY!);
  const email = `sec-${uniq()}@example.com`;
  const user = await createUser({
    email,
    passwordHash: await hashPassword(PASSWORD),
    name: "Sec Test",
    roles: (opts.roles ?? ["PILOT"]) as any,
    signingPublicKey: keys.publicKey,
    signingKeyWrapped: keys.wrappedPrivateKey,
  });
  if (opts.verified !== false) {
    await getPool().query("UPDATE pilots SET email_verified = true WHERE id = $1", [user.id]);
  }
  return (await getUserById(user.id))!;
}

async function sessionFor(userId: string): Promise<string> {
  const u = (await getUserById(userId))!;
  return signSession({ sub: u.id, roles: u.roles, email: u.email ?? "", tokenVersion: u.tokenVersion }, process.env.AUTH_JWT_SECRET!);
}

async function enableMfa(userId: string): Promise<string> {
  const secret = generateTotpSecret();
  await setMfaSecret(userId, wrapPrivateKey(secret, process.env.AUTH_SIGNING_MASTER_KEY!, mfaAad(userId)));
  await activateMfa(userId);
  return secret;
}

/** A code for a step newer than any used so far (the replay guard needs a fresh step). */
function codeAt(secret: string, offsetSteps: number): string {
  return hotp(secret, Math.floor(Date.now() / 30_000) + offsetSteps);
}

describe.skipIf(!hasDb)("auth hardening (integration)", () => {
  beforeAll(async () => {
    process.env.AUTH_JWT_SECRET ??= "test-secret-0123456789abcdefghijklmnopqrstuvwxyz";
    process.env.AUTH_SIGNING_MASTER_KEY ??= "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
    savedEnv.AUTH_JWT_SECRET = process.env.AUTH_JWT_SECRET;
    savedEnv.AUTH_SIGNING_MASTER_KEY = process.env.AUTH_SIGNING_MASTER_KEY;
    process.env.APP_BASE_URL = "https://app.example.test";
    savedEnv.APP_BASE_URL = process.env.APP_BASE_URL;
    delete process.env.SMTP_HOST;
    await migrate();
  });
  afterEach(() => {
    for (const k of Object.keys(process.env)) if (!(k in savedEnv)) delete process.env[k];
    Object.assign(process.env, savedEnv);
  });
  afterAll(async () => {
    await closePool();
  });

  // ---- A1 -------------------------------------------------------------------

  it("A1: a session is rejected after a password reset", async () => {
    const u = await makeUser();
    const token = await sessionFor(u.id);
    expect((await requireUser({ headers: bearer(token) })).sub).toBe(u.id);

    const raw = `reset-${uniq()}`;
    await setPasswordResetToken(u.id, hashOneTimeToken(raw), new Date(Date.now() + 60_000).toISOString());
    const res = await call(authHandler, { query: { action: "reset-password" }, body: { token: raw, password: "another-strong-pass-1" } });
    expect(res.statusCode).toBe(200);

    await expect(requireUser({ headers: bearer(token) })).rejects.toBeInstanceOf(AuthError);
  });

  it("A1: logout-all revokes sessions and biometric device tokens", async () => {
    const u = await makeUser();
    const token = await sessionFor(u.id);
    const device = await signRefresh(u.id, process.env.AUTH_JWT_SECRET!, "90d", u.tokenVersion);

    const before = await call(authHandler, { query: { action: "biometric-refresh" }, body: { refreshToken: device } });
    expect(before.statusCode).toBe(200);

    const out = await call(authHandler, { query: { action: "logout-all" }, headers: bearer(token) });
    expect(out.statusCode).toBe(200);

    await expect(requireUser({ headers: bearer(token) })).rejects.toBeInstanceOf(AuthError);
    const after = await call(authHandler, { query: { action: "biometric-refresh" }, body: { refreshToken: device } });
    expect(after.statusCode).toBe(401);
  });

  it("A1: roles come from the database, and a role change revokes sessions", async () => {
    const u = await makeUser();
    // A token claiming ADMIN does not make the holder an admin.
    const forged = await signSession(
      { sub: u.id, roles: ["PILOT", "ADMIN"], email: u.email ?? "", tokenVersion: u.tokenVersion },
      process.env.AUTH_JWT_SECRET!,
    );
    expect((await requireUser({ headers: bearer(forged) })).roles).toEqual(["PILOT"]);

    await getPool().query("UPDATE pilots SET roles = '{PILOT,INSTRUCTOR}' WHERE id = $1", [u.id]);
    await expect(requireUser({ headers: bearer(forged) })).rejects.toBeInstanceOf(AuthError);
  });

  it("A1: a deleted account's session is rejected", async () => {
    const u = await makeUser();
    const token = await sessionFor(u.id);
    const { deleteAccount } = await import("../src/db/authRepository.js");
    await deleteAccount(u.id);
    await expect(requireUser({ headers: bearer(token) })).rejects.toBeInstanceOf(AuthError);
  });

  // ---- A2 -------------------------------------------------------------------

  it("A2: login is locked after repeated failures, even with the right password", async () => {
    const u = await makeUser();
    for (let i = 0; i < 5; i++) {
      const r = await call(authHandler, { query: { action: "login" }, body: { email: u.email, password: "wrong-password-xyz" } });
      expect(r.statusCode).toBe(401);
    }
    const locked = await call(authHandler, { query: { action: "login" }, body: { email: u.email, password: PASSWORD } });
    expect(locked.statusCode).toBe(429);
    expect(Number(locked.headers["retry-after"])).toBeGreaterThan(0);
  });

  it("A2: unknown emails are rate limited the same way", async () => {
    const email = `nobody-${uniq()}@example.com`;
    for (let i = 0; i < 5; i++) {
      const r = await call(authHandler, { query: { action: "login" }, body: { email, password: "whatever-1234" } });
      expect(r.statusCode).toBe(401);
    }
    const r = await call(authHandler, { query: { action: "login" }, body: { email, password: "whatever-1234" } });
    expect(r.statusCode).toBe(429);
  });

  it("A2: request-type limits block after the limit (password reset)", async () => {
    const key = `email:limit-${uniq()}@example.com`;
    for (let i = 0; i < 3; i++) await consumeRateLimit("password_reset", [key]);
    await expect(consumeRateLimit("password_reset", [key])).rejects.toBeInstanceOf(RateLimitError);
    await expect(assertNotRateLimited("password_reset", [`email:other-${uniq()}`])).resolves.toBeUndefined();
  });

  it("A2: a TOTP code cannot be replayed", async () => {
    const u = await makeUser();
    const secret = generateTotpSecret();
    const code = totp(secret);
    expect(await verifyTotpOnce(u.id, secret, code)).toBe(true);
    expect(await verifyTotpOnce(u.id, secret, code)).toBe(false);
    // An older step (previous window) is rejected too once a newer one was used.
    expect(await verifyTotpOnce(u.id, secret, codeAt(secret, -1))).toBe(false);
    // The next step is accepted.
    expect(await verifyTotpOnce(u.id, secret, codeAt(secret, 1))).toBe(true);
  });

  it("A2: a TOTP code cannot be replayed at login", async () => {
    const u = await makeUser();
    const secret = await enableMfa(u.id);
    await getPool().query("UPDATE pilots SET mfa_required_for_login = true WHERE id = $1", [u.id]);
    const code = totp(secret);
    const ok = await call(authHandler, { query: { action: "login" }, body: { email: u.email, password: PASSWORD, code } });
    expect(ok.statusCode).toBe(200);
    expect(ok.body.token).toBeTruthy();
    const replay = await call(authHandler, { query: { action: "login" }, body: { email: u.email, password: PASSWORD, code } });
    expect(replay.statusCode).toBe(401);
  });

  // ---- A3 -------------------------------------------------------------------

  it("A3: MFA re-enrolment needs the password and a current code; the old secret stays active until confirmed", async () => {
    const u = await makeUser();
    const oldSecret = await enableMfa(u.id);
    let token = await sessionFor(u.id);

    const noPw = await call(mfaHandler, { query: { action: "setup" }, headers: bearer(token), body: {} });
    expect(noPw.statusCode).toBe(400);
    const badPw = await call(mfaHandler, { query: { action: "setup" }, headers: bearer(token), body: { password: "not-the-password" } });
    expect(badPw.statusCode).toBe(403);
    const noCode = await call(mfaHandler, { query: { action: "setup" }, headers: bearer(token), body: { password: PASSWORD } });
    expect(noCode.statusCode).toBe(403);
    expect(noCode.body.mfaCodeRequired).toBe(true);

    const ok = await call(mfaHandler, {
      query: { action: "setup" },
      headers: bearer(token),
      body: { password: PASSWORD, code: totp(oldSecret) },
    });
    expect(ok.statusCode).toBe(200);
    const newSecret = ok.body.secret as string;

    // Still enabled with the old secret while the new one is pending.
    const mid = (await getUserById(u.id))!;
    expect(mid.mfaEnabled).toBe(true);
    expect(mid.mfaPendingSecretWrapped).toBeTruthy();

    const act = await call(mfaHandler, { query: { action: "activate" }, headers: bearer(token), body: { code: codeAt(newSecret, 1) } });
    expect(act.statusCode).toBe(200);
    expect(act.body.sessionToken).toBeTruthy();

    // The old session is revoked; the reissued one works.
    await expect(requireUser({ headers: bearer(token) })).rejects.toBeInstanceOf(AuthError);
    token = act.body.sessionToken;
    expect((await requireUser({ headers: bearer(token) })).sub).toBe(u.id);
    const after = (await getUserById(u.id))!;
    expect(after.mfaPendingSecretWrapped).toBeNull();
    expect(after.mfaSecretWrapped).not.toBe(mid.mfaSecretWrapped);
  });

  it("A3: turning off the sign-in code requires a current code", async () => {
    const u = await makeUser();
    const secret = await enableMfa(u.id);
    await getPool().query("UPDATE pilots SET mfa_required_for_login = true WHERE id = $1", [u.id]);
    const token = await sessionFor(u.id);

    const refused = await call(accountHandler, { method: "PATCH", headers: bearer(token), body: { mfaRequiredForLogin: false } });
    expect(refused.statusCode).toBe(403);
    expect((await getUserById(u.id))!.mfaRequiredForLogin).toBe(true);

    const ok = await call(accountHandler, {
      method: "PATCH",
      headers: bearer(token),
      body: { mfaRequiredForLogin: false, mfaCode: totp(secret) },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.body.mfaRequiredForLogin).toBe(false);
    expect(ok.body.sessionToken).toBeTruthy();
  });

  // ---- A4 -------------------------------------------------------------------

  it("A4: the bootstrap token is dead once an admin exists, and grants nothing but ADMIN", async () => {
    process.env.ADMIN_BOOTSTRAP_TOKEN = "bootstrap-token-0123456789";
    await makeUser({ roles: ["PILOT", "ADMIN"] }); // an admin now exists

    const reg = await call(authHandler, {
      query: { action: "register" },
      headers: { "x-admin-bootstrap": "bootstrap-token-0123456789" },
      body: registerBody({ roles: ["ADMIN"] }),
    });
    expect(reg.statusCode).toBe(403);

    const instructor = await call(authHandler, {
      query: { action: "register" },
      headers: { "x-admin-bootstrap": "bootstrap-token-0123456789" },
      body: registerBody({ roles: ["INSTRUCTOR"] }),
    });
    expect(instructor.statusCode).toBe(403);

    const u = await makeUser();
    const boot = await call(adminHandler, {
      query: { action: "bootstrap" },
      headers: { ...bearer(await sessionFor(u.id)), "x-admin-bootstrap": "bootstrap-token-0123456789" },
    });
    expect(boot.statusCode).toBe(403);
    expect((await getUserById(u.id))!.roles).not.toContain("ADMIN");

    // Seed endpoints no longer accept the bootstrap token (header or query).
    const seed = await call(seedIcaoHandler, {
      query: { token: "bootstrap-token-0123456789" },
      headers: { "x-admin-token": "bootstrap-token-0123456789" },
    });
    expect(seed.statusCode).toBe(401);
  });

  it("A4: admin endpoints require a TOTP step-up, single use", async () => {
    const admin = await makeUser({ roles: ["PILOT", "ADMIN"] });
    const token = await sessionFor(admin.id);
    const noMfa = await call(adminHandler, { method: "GET", query: { action: "stats" }, headers: bearer(token) });
    expect(noMfa.statusCode).toBe(428);

    const secret = await enableMfa(admin.id);
    const t2 = await sessionFor(admin.id);
    const noCode = await call(adminHandler, { method: "GET", query: { action: "stats" }, headers: bearer(t2) });
    expect(noCode.statusCode).toBe(403);
    expect(noCode.body.stepUpRequired).toBe(true);

    const code = totp(secret);
    const ok = await call(adminHandler, { method: "GET", query: { action: "stats" }, headers: { ...bearer(t2), "x-mfa-code": code } });
    expect(ok.statusCode).toBe(200);
    const stepUp = ok.headers["x-admin-step-up"];
    expect(stepUp).toBeTruthy();

    const replay = await call(adminHandler, { method: "GET", query: { action: "stats" }, headers: { ...bearer(t2), "x-mfa-code": code } });
    expect(replay.statusCode).toBe(403);

    const viaStepUp = await call(adminHandler, { method: "GET", query: { action: "stats" }, headers: { ...bearer(t2), "x-admin-step-up": stepUp! } });
    expect(viaStepUp.statusCode).toBe(200);

    // A non-admin with a valid code is refused.
    const pilot = await makeUser();
    const r = await call(adminHandler, { method: "GET", query: { action: "stats" }, headers: bearer(await sessionFor(pilot.id)) });
    expect(r.statusCode).toBe(403);
  });

  // ---- A5 / A6 --------------------------------------------------------------

  it("A5/A6: registration never returns the verification token and answers the same for an existing email", async () => {
    const body = registerBody();
    const first = await call(authHandler, { query: { action: "register" }, body });
    expect(first.statusCode).toBe(202);
    expect(JSON.stringify(first.body)).not.toMatch(/token/i);

    const { rows } = await getPool().query(
      "SELECT email_verification_token, email_verification_token_hash, email_verification_expires_at FROM pilots WHERE lower(email) = lower($1)",
      [body.email],
    );
    expect(rows[0].email_verification_token).toBeNull();
    expect(rows[0].email_verification_token_hash).toMatch(/^[0-9a-f]{64}$/);
    const hours = (new Date(rows[0].email_verification_expires_at).getTime() - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(47);
    expect(hours).toBeLessThanOrEqual(48);
    // The stored hash is not itself a usable token.
    expect(await verifyEmailByToken(rows[0].email_verification_token_hash)).toBeNull();

    const dup = await call(authHandler, { query: { action: "register" }, body: { ...body, firstName: "Other" } });
    expect(dup.statusCode).toBe(first.statusCode);
    expect(dup.body).toEqual(first.body);
  });

  it("A5: an expired verification token is refused; resend issues a new one", async () => {
    const u = await makeUser({ verified: false });
    const { setEmailVerificationToken } = await import("../src/db/authRepository.js");
    await setEmailVerificationToken(u.id, "tok-expired-1");
    await getPool().query("UPDATE pilots SET email_verification_expires_at = now() - interval '1 minute' WHERE id = $1", [u.id]);
    expect(await verifyEmailByToken("tok-expired-1")).toBeNull();

    const before = (await getPool().query("SELECT email_verification_token_hash h FROM pilots WHERE id = $1", [u.id])).rows[0].h;
    const r = await call(authHandler, { query: { action: "resend-verification" }, body: { email: u.email } });
    expect(r.statusCode).toBe(200);
    expect(r.body).toEqual({ ok: true });
    const after = (await getPool().query("SELECT email_verification_token_hash h FROM pilots WHERE id = $1", [u.id])).rows[0].h;
    expect(after).not.toBe(before);
  });

  // ---- A8 -------------------------------------------------------------------

  it("A8: cron endpoints fail closed without CRON_SECRET and never return emails", async () => {
    delete process.env.CRON_SECRET;
    process.env.NODE_ENV = "production";
    const r1 = await call(expireTrialsHandler, { method: "GET" });
    expect(r1.statusCode).toBe(401);
    const r2 = await call(reconcileHandler, { method: "GET", query: { dryRun: "1" } });
    expect(r2.statusCode).toBe(401);

    process.env.NODE_ENV = "test";
    process.env.CRON_SECRET = "cron-secret-abc";
    const wrong = await call(expireTrialsHandler, { method: "GET", headers: { authorization: "Bearer nope" } });
    expect(wrong.statusCode).toBe(401);
    delete process.env.STRIPE_SECRET_KEY;
    const ok = await call(reconcileHandler, { method: "GET", query: { dryRun: "1" }, headers: { authorization: "Bearer cron-secret-abc" } });
    expect(ok.statusCode).toBe(200);
    expect(JSON.stringify(ok.body)).not.toMatch(/@/);
  });
});

function registerBody(extra: Record<string, unknown> = {}) {
  return {
    email: `reg-${uniq()}@example.com`,
    password: "a-strong-password-456",
    firstName: "Reg",
    lastName: "Tester",
    dateOfBirth: "1990-01-01",
    addressStreet: "1 Runway Rd",
    addressZip: "8000 Zurich",
    addressCountry: "CH",
    ...extra,
  };
}
