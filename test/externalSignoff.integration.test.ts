/**
 * Integration tests for sign-off requests and signing (fix/sign), driven
 * through the real API handlers against a real database. Skipped unless a
 * database connection is configured.
 *
 * Covers: the holder never obtains the emailed token; self-addressed requests
 * are refused; full content + content hash on the signing page; stale content
 * hashes are rejected; amendments invalidate requests; in-person signing via a
 * short-lived handle, with the optional emailed one-time code (attempt limits);
 * evidence (IP, user agent, geo, method) and the same-party flag are stored and
 * covered by the platform attestation signature; account signing needs an
 * addressed request, an admin-verified role and MFA.
 */

import { describe, it, expect, beforeAll, afterAll, vi, beforeEach } from "vitest";

const mail = vi.hoisted(() => ({
  signoff: [] as Array<{ to: string; link: string }>,
  codes: [] as Array<{ to: string; code: string }>,
  reopened: [] as Array<{ to: string; link: string }>,
}));
vi.mock("../src/http/email.js", () => ({
  emailConfigured: () => true,
  sendSignoffEmail: async (m: { to: string; link: string }) => {
    mail.signoff.push({ to: m.to, link: m.link });
    return true;
  },
  sendSignoffCodeEmail: async (m: { to: string; code: string }) => {
    mail.codes.push({ to: m.to, code: m.code });
    return true;
  },
  sendEntryReopenedEmail: async (m: { to: string; link: string }) => {
    mail.reopened.push({ to: m.to, link: m.link });
    return true;
  },
}));

import { migrate } from "../src/db/migrate.js";
import { closePool, getPool } from "../src/db/pool.js";
import { activateMfa, createUser, logAccountEvent, setMfaSecret, updateProfile, type UserRow } from "../src/db/authRepository.js";
import { grantSignerRole } from "../src/db/roleRepository.js";
import {
  amendEntry,
  createEntry,
  EXTERNAL_SIGNER_ACTOR_ID,
  getCurrentVersion,
  getEntryMeta,
  getEntrySignatures,
  getLedger,
} from "../src/db/repository.js";
import { provisionSigningKeypair, wrapPrivateKey } from "../src/auth/signingKeys.js";
import { hashPassword } from "../src/auth/passwords.js";
import { generateTotpSecret, totp } from "../src/auth/totp.js";
import { signSession } from "../src/auth/tokens.js";
import { validateEntry } from "../src/domain/validation.js";
import { verifyChain } from "../src/domain/hashChain.js";
import { verifyStoredSignature } from "../src/domain/signature.js";
import type { FlightEntryInput } from "../src/domain/types.js";
import requestSignoff from "../api/entries/[id]/request-signoff.js";
import signoff from "../api/signoff/[token].js";
import signInApp from "../api/entries/[id]/sign.js";
import entryHandler from "../api/entries/[id].js";

const hasDb = Boolean(process.env.DATABASE_URL || process.env.PGHOST);
const uniq = () => Math.random().toString(36).slice(2, 10);
const IMAGE = "data:image/png;base64,iVBORw0KGgo=";

interface Res {
  statusCode: number;
  body: any;
}
async function call(
  handler: (req: any, res: any) => Promise<void>,
  opts: { method: string; query: Record<string, string>; body?: unknown; headers?: Record<string, string> },
): Promise<Res> {
  const res = {
    statusCode: 0,
    body: undefined as unknown,
    status(c: number) {
      this.statusCode = c;
      return this;
    },
    json(b: unknown) {
      this.body = b;
      return this;
    },
  };
  await handler({ method: opts.method, query: opts.query, body: opts.body ?? {}, headers: opts.headers ?? {} }, res);
  return res as Res;
}

async function bearer(u: UserRow): Promise<Record<string, string>> {
  // Sessions carry the account's current token_version (A1); read it fresh so a
  // token issued after an MFA or role change is not treated as revoked.
  const { rows } = await getPool().query("SELECT token_version, roles FROM pilots WHERE id = $1", [u.id]);
  const t = await signSession(
    { sub: u.id, roles: rows[0].roles, email: u.email ?? "", tokenVersion: Number(rows[0].token_version) },
    process.env.AUTH_JWT_SECRET!,
  );
  return { authorization: `Bearer ${t}` };
}

async function makeUser(name: string): Promise<UserRow> {
  const keys = provisionSigningKeypair(process.env.AUTH_SIGNING_MASTER_KEY!);
  return createUser({
    email: `${name.toLowerCase().replace(/\s+/g, "-")}-${uniq()}@example.com`,
    passwordHash: await hashPassword("a-strong-password-1"),
    name,
    roles: ["PILOT"],
    signingPublicKey: keys.publicKey,
    signingKeyWrapped: keys.wrappedPrivateKey,
  });
}

let slot = 0;
function flight(holder: UserRow, remarks = "skill test"): FlightEntryInput {
  // Distinct times so entries never overlap.
  const start = new Date(Date.UTC(2026, 4, 1, 6, 0) + slot++ * 3 * 3_600_000);
  return {
    pilotId: holder.id,
    aircraft: { makeModelVariant: "PA-28", registration: "G-EXT", engineClass: "SE", multiPilot: false },
    legs: [{ departurePlace: "EGKB", departureTime: start, arrivalPlace: "EGKB", arrivalTime: new Date(start.getTime() + 3_600_000) }],
    picName: "SELF (SPIC)",
    landings: { day: 1, night: 0 },
    conditions: { night: 0, ifr: 0 },
    function: { primary: "SPIC", instructor: 0 },
    remarks,
  };
}
async function makeEntry(holder: UserRow): Promise<string> {
  const input = flight(holder);
  return (await createEntry(input, validateEntry(input).derived!, holder.id)).entryId;
}

const tokenFrom = (link: string) => link.split("/sign/")[1]!;

describe.skipIf(!hasDb)("sign-off requests and signing (integration)", () => {
  beforeAll(async () => {
    // Email links are built from APP_BASE_URL (never the Host header, A10).
    process.env.APP_BASE_URL ??= "https://app.example.test";
    await migrate();
  });
  afterAll(async () => {
    await closePool();
  });
  beforeEach(() => {
    mail.signoff.length = 0;
    mail.codes.length = 0;
    delete process.env.SIGNOFF_INPERSON_OTP;
  });

  it("emails the link to the signer only, shows full content, refuses stale hashes, and stores evidence", async () => {
    const holder = await makeUser("Holder");
    const entryId = await makeEntry(holder);
    const signerEmail = `fi-${uniq()}@school.example`;

    const created = await call(requestSignoff, {
      method: "POST",
      query: { id: entryId },
      headers: await bearer(holder),
      body: { signerName: "Sam Instructor", signerEmail, capacity: "INSTRUCTOR" },
    });
    expect(created.statusCode).toBe(201);
    expect(mail.signoff).toHaveLength(1);
    expect(mail.signoff[0]!.to).toBe(signerEmail);
    const token = tokenFrom(mail.signoff[0]!.link);
    // The holder never receives the token or the link.
    expect(created.body.token).toBeUndefined();
    expect(created.body.link).toBeUndefined();
    expect(created.body.handle).toBeUndefined();
    expect(JSON.stringify(created.body)).not.toContain(token);

    // The signing page gets the full content and the content hash.
    const view = await call(signoff, { method: "GET", query: { token } });
    expect(view.statusCode).toBe(200);
    expect(view.body.entries).toHaveLength(1);
    const current = await getCurrentVersion(entryId);
    expect(view.body.entries[0].contentHash).toBe(current.content_hash);
    expect(view.body.entries[0].content.remarks).toBe("skill test");
    expect(view.body.entries[0].content.function.primary).toBe("SPIC");

    const signBody = (contentHash: string) => ({
      signerName: "Sam Instructor",
      signerLicense: "CH.FI(A) 1234",  // real certificate formats use parentheses
      signedPlace: "LSGG",
      signatureImage: IMAGE,
      entries: [{ entryId, contentHash }],
    });
    const headers = {
      "x-forwarded-for": "198.51.100.7",
      "user-agent": "TestBrowser/1.0",
      "x-vercel-ip-country": "CH",
      "x-vercel-ip-country-region": "GE",
      "x-vercel-ip-city": "Gen%C3%A8ve",
    };

    // A stale/foreign content hash is rejected (TOCTOU, S6).
    const stale = await call(signoff, { method: "POST", query: { token }, headers, body: await signBody("0".repeat(64)) });
    expect(stale.statusCode).toBe(409);
    // Licence format is validated loosely.
    const badLicence = await call(signoff, {
      method: "POST",
      query: { token },
      headers,
      body: { ...signBody(current.content_hash), signerLicense: "<script>" },
    });
    expect(badLicence.statusCode).toBe(400);

    const ok = await call(signoff, { method: "POST", query: { token }, headers, body: await signBody(current.content_hash) });
    expect(ok.statusCode).toBe(200);
    expect((await getEntryMeta(entryId))?.locked).toBe(true);

    const { rows } = await getPool().query("SELECT * FROM signatures WHERE entry_id = $1", [entryId]);
    const row = rows[0];
    expect(row.signer_id).toBeNull();
    expect(row.verification_method).toBe("email_link");
    expect(row.signer_ip).toBe("198.51.100.7");
    expect(row.signer_user_agent).toBe("TestBrowser/1.0");
    expect(row.signer_geo_country).toBe("CH");
    expect(row.signer_geo_region).toBe("GE");
    expect(row.signer_geo_city).toBe("Genève");
    expect(row.signer_email).toBe(signerEmail);
    expect(row.signer_verified).toBe(false);
    expect(row.same_party_suspected).toBe(false);
    expect(row.attestation_key_id).toBeTruthy();
    expect(Number(row.payload_version)).toBe(2);
    expect(verifyStoredSignature(row)).toBe(true);
    // Platform-attested: swapping the name, image, licence or evidence breaks it (FOCA 2.4.4).
    expect(verifyStoredSignature({ ...row, signer_name: "Someone Else" })).toBe(false);
    expect(verifyStoredSignature({ ...row, signature_image: "data:image/png;base64,AAAA" })).toBe(false);
    expect(verifyStoredSignature({ ...row, signer_ip: "203.0.113.1" })).toBe(false);
    expect(verifyStoredSignature({ ...row, signer_license: "X" })).toBe(false);
    expect(verifyStoredSignature({ ...row, same_party_suspected: true })).toBe(false);

    // The SIGN ledger event is not attributed to the holder (S11).
    const ledger = await getLedger();
    const sign = ledger.filter((r) => r.entryId === entryId && r.eventType === "SIGN");
    expect(sign).toHaveLength(1);
    expect(sign[0]!.actorId).toBe(EXTERNAL_SIGNER_ACTOR_ID);
    expect(verifyChain(ledger).valid).toBe(true);

    // Single use.
    const again = await call(signoff, { method: "POST", query: { token }, headers, body: await signBody(current.content_hash) });
    expect(again.statusCode).toBe(404);

    const sigs = await getEntrySignatures(entryId);
    expect(sigs[0]!.attestation).toBe("PLATFORM");
    expect(sigs[0]!.valid).toBe(true);
  });

  it("refuses a request addressed to the holder's own email (self-sign via link)", async () => {
    const holder = await makeUser("Self Signer");
    const entryId = await makeEntry(holder);
    const r = await call(requestSignoff, {
      method: "POST",
      query: { id: entryId },
      headers: await bearer(holder),
      body: { signerName: "Me", signerEmail: holder.email!.toUpperCase(), capacity: "INSTRUCTOR" },
    });
    expect(r.statusCode).toBe(403);
    expect(mail.signoff).toHaveLength(0);
  });

  it("invalidates an open request when the entry is amended", async () => {
    const holder = await makeUser("Amender");
    const input = flight(holder);
    const { entryId } = await createEntry(input, validateEntry(input).derived!, holder.id);
    await call(requestSignoff, {
      method: "POST",
      query: { id: entryId },
      headers: await bearer(holder),
      body: { signerName: "FI", signerEmail: `fi-${uniq()}@example.com`, capacity: "INSTRUCTOR" },
    });
    const token = tokenFrom(mail.signoff[0]!.link);
    const fixed = { ...input, remarks: "corrected" };
    await amendEntry(entryId, fixed, validateEntry(fixed).derived!, holder.id, "fix remarks");
    expect((await call(signoff, { method: "GET", query: { token } })).statusCode).toBe(404);
  });

  it("in person: a short-lived handle lets the instructor sign on the holder's device; same-party is flagged", async () => {
    const holder = await makeUser("In Person Holder");
    const entryId = await makeEntry(holder);
    // The holder recently signed in from this IP.
    await logAccountEvent({ userId: holder.id, eventType: "LOGIN_SUCCESS", ip: "192.0.2.44" });

    const created = await call(requestSignoff, {
      method: "POST",
      query: { id: entryId },
      headers: await bearer(holder),
      body: { signerName: "FE Smith", signerEmail: `fe-${uniq()}@example.com`, capacity: "EXAMINER", inPerson: true },
    });
    expect(created.statusCode).toBe(201);
    expect(mail.signoff).toHaveLength(0);
    const handle = created.body.handle as string;
    expect(handle).toBeTruthy();
    // Short-lived: at most 15 minutes.
    expect(new Date(created.body.expiresAt).getTime() - Date.now()).toBeLessThanOrEqual(15 * 60_000 + 1000);

    const view = await call(signoff, { method: "GET", query: { token: handle } });
    expect(view.body.inPerson).toBe(true);
    expect(view.body.otpRequired).toBe(false);
    const ok = await call(signoff, {
      method: "POST",
      query: { token: handle },
      headers: { "x-forwarded-for": "192.0.2.44", "user-agent": "HolderPhone" },
      body: {
        signerName: "FE Smith",
        signerLicense: "CH.FCL.FE.77",
        signedPlace: "LSZH",
        signatureImage: IMAGE,
        entries: [{ entryId, contentHash: view.body.entries[0].contentHash }],
      },
    });
    expect(ok.statusCode).toBe(200);
    const { rows } = await getPool().query("SELECT * FROM signatures WHERE entry_id = $1", [entryId]);
    expect(rows[0].verification_method).toBe("in_person");
    expect(rows[0].signer_role).toBe("EXAMINER");
    expect(rows[0].signer_verified).toBe(false);
    expect(rows[0].same_party_suspected).toBe(true);
    expect(verifyStoredSignature(rows[0])).toBe(true);
    // Single use.
    expect((await call(signoff, { method: "GET", query: { token: handle } })).statusCode).toBe(404);
    const sigs = await getEntrySignatures(entryId);
    expect(sigs[0]!.samePartySuspected).toBe(true);
  });

  it("in person with SIGNOFF_INPERSON_OTP: requires the code emailed to the stored address, with limited attempts", async () => {
    process.env.SIGNOFF_INPERSON_OTP = "true";
    const holder = await makeUser("Otp Holder");
    const entryId = await makeEntry(holder);
    const signerEmail = `otp-${uniq()}@example.com`;
    const created = await call(requestSignoff, {
      method: "POST",
      query: { id: entryId },
      headers: await bearer(holder),
      body: { signerName: "FI Otp", signerEmail, capacity: "INSTRUCTOR", inPerson: true },
    });
    const handle = created.body.handle as string;
    const view = await call(signoff, { method: "GET", query: { token: handle } });
    expect(view.body.otpRequired).toBe(true);
    const body = (code?: string) => ({
      signerName: "FI Otp",
      signerLicense: "FI-1",
      signedPlace: "LSGG",
      signatureImage: IMAGE,
      entries: [{ entryId, contentHash: view.body.entries[0].contentHash }],
      ...(code ? { code } : {}),
    });

    // No code: refused.
    expect((await call(signoff, { method: "POST", query: { token: handle }, body: body() })).statusCode).toBe(403);
    // The typed email must match the stored address; the code goes to the stored address.
    const wrongMail = await call(signoff, { method: "POST", query: { token: handle }, body: { action: "sendCode", email: "pilot@example.com" } });
    expect(wrongMail.statusCode).toBe(400);
    expect(mail.codes).toHaveLength(0);
    const sent = await call(signoff, { method: "POST", query: { token: handle }, body: { action: "sendCode", email: signerEmail.toUpperCase() } });
    expect(sent.statusCode).toBe(200);
    expect(sent.body.code).toBeUndefined();
    expect(mail.codes).toHaveLength(1);
    expect(mail.codes[0]!.to).toBe(signerEmail);
    const code = mail.codes[0]!.code;
    const wrong = code === "000000" ? "111111" : "000000";

    // Five wrong attempts burn the code; even the right one fails afterwards.
    for (let i = 0; i < 5; i++) {
      expect((await call(signoff, { method: "POST", query: { token: handle }, body: body(wrong) })).statusCode).toBe(403);
    }
    expect((await call(signoff, { method: "POST", query: { token: handle }, body: body(code) })).statusCode).toBe(403);

    // A fresh code works, once.
    await call(signoff, { method: "POST", query: { token: handle }, body: { action: "sendCode", email: signerEmail } });
    const code2 = mail.codes[1]!.code;
    const ok = await call(signoff, { method: "POST", query: { token: handle }, body: body(code2) });
    expect(ok.statusCode).toBe(200);
    const { rows } = await getPool().query("SELECT verification_method FROM signatures WHERE entry_id = $1", [entryId]);
    expect(rows[0].verification_method).toBe("email_otp");
  });

  it("account signing requires an addressed request, an admin-verified role, MFA and the reviewed content hash", async () => {
    const holder = await makeUser("Student");
    const instructor = await makeUser("Ivy Instructor");
    const admin = await makeUser("Admin");
    const entryId = await makeEntry(holder);
    await getPool().query("UPDATE pilots SET email_verified = true WHERE id = $1", [instructor.id]);
    const secret = generateTotpSecret();
    await setMfaSecret(instructor.id, wrapPrivateKey(secret, process.env.AUTH_SIGNING_MASTER_KEY!));
    await activateMfa(instructor.id);
    const hash = (await getCurrentVersion(entryId)).content_hash as string;
    // TOTP codes are single-use (A2 replay protection). Each attempt below stands
    // for a separate sign-in moment, so clear the last accepted step first.
    const signBody = async (contentHash: string) => {
      await getPool().query("UPDATE pilots SET mfa_last_step = NULL WHERE id = $1", [instructor.id]);
      return { code: totp(secret), contentHash, signatureImage: IMAGE, signedPlace: "LSGG" };
    };
    let iv = await bearer(instructor);

    // Declaring a certificate grants nothing.
    const declared = await updateProfile(instructor.id, { instructorCertificate: "CH.FI.42" });
    expect(declared.roles).not.toContain("INSTRUCTOR");

    // Addressed, but without the admin-verified role: refused.
    await call(requestSignoff, {
      method: "POST",
      query: { id: entryId },
      headers: await bearer(holder),
      body: { signerName: instructor.name, signerEmail: instructor.email, capacity: "INSTRUCTOR" },
    });
    expect((await call(signInApp, { method: "POST", query: { id: entryId }, headers: iv, body: await signBody(hash) })).statusCode).toBe(403);

    // With the role, but another entry without a request: refused, and not even visible (S10).
    await grantSignerRole({ userId: instructor.id, role: "INSTRUCTOR", adminId: admin.id });
    // A role change revokes existing sessions (A1); the instructor signs in again.
    iv = await bearer(instructor);
    const other = await makeEntry(holder);
    const otherHash = (await getCurrentVersion(other)).content_hash as string;
    expect((await call(signInApp, { method: "POST", query: { id: other }, headers: iv, body: await signBody(otherHash) })).statusCode).toBe(403);
    expect((await call(entryHandler, { method: "GET", query: { id: other }, headers: iv })).statusCode).toBe(404);

    const view = await call(entryHandler, { method: "GET", query: { id: entryId }, headers: iv });
    expect(view.statusCode).toBe(200);
    expect(view.body.pendingRequest.capacity).toBe("INSTRUCTOR");

    const stale = await call(signInApp, { method: "POST", query: { id: entryId }, headers: iv, body: await signBody("f".repeat(64)) });
    expect(stale.statusCode).toBe(409);
    const ok = await call(signInApp, { method: "POST", query: { id: entryId }, headers: iv, body: await signBody(hash) });
    expect(ok.statusCode).toBe(200);
    const { rows } = await getPool().query("SELECT * FROM signatures WHERE entry_id = $1", [entryId]);
    expect(rows[0].signer_id).toBe(instructor.id);
    expect(rows[0].verification_method).toBe("account_mfa");
    expect(rows[0].signer_verified).toBe(true);
    expect(rows[0].signer_license).toBe("CH.FI.42");
    expect(verifyStoredSignature({ ...rows[0], registered_key: instructor.signingPublicKey })).toBe(true);
    // Verified against the registered key, not the row's own key (S9).
    const intruder = provisionSigningKeypair(process.env.AUTH_SIGNING_MASTER_KEY!);
    expect(verifyStoredSignature({ ...rows[0], registered_key: intruder.publicKey })).toBe(false);
    const ledger = await getLedger();
    expect(ledger.find((r) => r.entryId === entryId && r.eventType === "SIGN")!.actorId).toBe(instructor.id);
  });

  it("a certificate change revokes the verified role (audit-logged), after which in-app signing is refused", async () => {
    const holder = await makeUser("Student Two");
    const examiner = await makeUser("Eve Examiner");
    const admin = await makeUser("Admin Two");
    const entryId = await makeEntry(holder);
    await getPool().query("UPDATE pilots SET email_verified = true WHERE id = $1", [examiner.id]);
    const secret = generateTotpSecret();
    await setMfaSecret(examiner.id, wrapPrivateKey(secret, process.env.AUTH_SIGNING_MASTER_KEY!));
    await activateMfa(examiner.id);
    await updateProfile(examiner.id, { examinerCertificate: "FE-1" });
    await grantSignerRole({ userId: examiner.id, role: "EXAMINER", adminId: admin.id });
    const changed = await updateProfile(examiner.id, { examinerCertificate: "FE-2" });
    expect(changed.roles).not.toContain("EXAMINER");
    const { rows: log } = await getPool().query(
      "SELECT action, changed_by, certificate FROM role_changes WHERE user_id = $1 ORDER BY created_at",
      [examiner.id],
    );
    expect(log.map((r) => r.action)).toEqual(["GRANT", "REVOKE"]);
    expect(log[0].changed_by).toBe(admin.id);
    expect(log[0].certificate).toBe("FE-1");
    expect(log[1].changed_by).toBeNull();

    await call(requestSignoff, {
      method: "POST",
      query: { id: entryId },
      headers: await bearer(holder),
      body: { signerName: examiner.name, signerEmail: examiner.email, capacity: "EXAMINER" },
    });
    const hash = (await getCurrentVersion(entryId)).content_hash as string;
    const r = await call(signInApp, {
      method: "POST",
      query: { id: entryId },
      headers: await bearer(examiner),
      body: { code: totp(secret), contentHash: hash, signatureImage: IMAGE, signedPlace: "LSGG" },
    });
    expect(r.statusCode).toBe(403);
  });
});
