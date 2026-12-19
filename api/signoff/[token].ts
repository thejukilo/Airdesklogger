import type { VercelRequest, VercelResponse } from "@vercel/node";
import { z } from "zod";
import {
  getSignoffRequestByToken,
  getEntryMeta,
  signRequestedEntries,
  issueSignoffOtp,
  checkSignoffOtp,
  inPersonOtpRequired,
  EntryRuleError,
  type SignoffRequest,
} from "../../src/db/repository.js";
import { getPool } from "../../src/db/pool.js";
import { getUserById } from "../../src/db/authRepository.js";
import { requireWriteCapability, clientIp, sendAuthFailure, type IncomingLike } from "../../src/http/auth.js";
import { assertNotRateLimited, recordFailure, consumeRateLimit, rlKey } from "../../src/auth/rateLimit.js";
import { sendSignoffCodeEmail, emailConfigured } from "../../src/http/email.js";
import { signingContext } from "../../src/http/signerAuth.js";

/**
 * The signing page's API for signers without an account. The path parameter is
 * the emailed link token, or the short-lived single-use in-person handle.
 *
 *   GET   the request (capacity, requested signer, expiry, way of signing) and
 *         the FULL current content of every entry with its content hash, so the
 *         signer reviews exactly what they sign.
 *   POST  { action: "sendCode", email }   (only with SIGNOFF_INPERSON_OTP=true)
 *         emails a 6-digit code to the address stored on the in-person request.
 *   POST  { signerName, signerLicense, signedPlace, signatureImage, entries:
 *           [{ entryId, contentHash }], code? }
 *         signs and locks the entries. The signature is platform-attested and
 *         binds the typed name, licence, place, drawn image and the captured
 *         evidence (IP, user agent, geo, method, verified-signer and same-party
 *         flags). The token/handle is single-use.
 */
// Letters, digits and the separators real licence/certificate numbers use,
// e.g. "CH.FCL.12345", "FI(A) 1234", "CRI(SPA)/TRI(H) CH-567", "DE.FCL.0815,A".
const LICENCE = /^[A-Za-z0-9\-./()',:+ ]{1,40}$/;

const SignBody = z.object({
  signerName: z.string().trim().min(1, "Your full name is required.").max(200),
  signerLicense: z
    .string()
    .trim()
    .min(1, "Your licence / certificate number is required.")
    .max(40, "The licence number is too long.")
    .regex(LICENCE, "Use letters, digits, spaces and - . / ( ) , : + in the licence number."),
  signedPlace: z.string().trim().min(1, "Place of signing is required.").max(200),
  signatureImage: z.string().startsWith("data:image/", "A drawn signature is required.").max(300_000),
  entries: z
    .array(z.object({ entryId: z.string().uuid(), contentHash: z.string().regex(/^[0-9a-f]{64}$/) }))
    .min(1)
    .max(200),
  code: z.string().trim().optional(),
});

const SendCodeBody = z.object({ action: z.literal("sendCode"), email: z.string().trim().email() });

const GONE = "This signing link is invalid, already used, withdrawn or expired.";

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  const token = String(req.query.token);
  const ipKey = rlKey.ip(clientIp(req as IncomingLike));
  try {
    // The page is public: throttle token guessing and code guessing per IP.
    await assertNotRateLimited("signoff", [ipKey]);
    const request = await getSignoffRequestByToken(token);
    if (!request) {
      await recordFailure("signoff", [ipKey]);
      res.status(404).json({ error: GONE });
      return;
    }

    if (req.method === "GET") {
      res.status(200).json(await describeRequest(request));
      return;
    }

    if (req.method !== "POST") {
      res.status(405).json({ error: "Use GET or POST." });
      return;
    }

    let body: unknown;
    try {
      body = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
    } catch {
      body = {};
    }

    if ((body as { action?: unknown })?.action === "sendCode") {
      const parsed = SendCodeBody.safeParse(body);
      if (!parsed.success || !request.inPerson || !inPersonOtpRequired()) {
        res.status(400).json({ error: "A code is not needed for this request." });
        return;
      }
      if (!emailConfigured()) {
        res.status(503).json({ error: "Email is not configured on the server." });
        return;
      }
      // At most a few codes per request (and per IP) per hour: no mail-bombing the signer.
      await consumeRateLimit("signoff_code", [`signoff:${request.id}`, ipKey]);
      const { code, email, signerName } = await issueSignoffOtp(request.id, parsed.data.email);
      const sent = await sendSignoffCodeEmail({ to: email, signerName, code });
      res.status(sent ? 200 : 502).json(sent ? { sent: true } : { error: "Could not send the code. Try again." });
      return;
    }

    const parsed = SignBody.safeParse(body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Name, licence, place and a drawn signature are all required." });
      return;
    }
    const wanted = new Set(request.entries.filter((e) => !e.signedAt).map((e) => e.entryId));
    if (parsed.data.entries.some((e) => !wanted.has(e.entryId))) {
      res.status(400).json({ error: "An entry is not part of this request." });
      return;
    }
    // Signing writes into the holder's logbook; a read-only holder cannot be signed.
    for (const e of parsed.data.entries) {
      const meta = await getEntryMeta(e.entryId);
      if (meta) {
        await requireWriteCapability(meta.pilotId).catch(() => {
          throw new EntryRuleError("The holder's subscription does not allow new writes.", 402);
        });
      }
    }

    let method: "in_person" | "email_link" | "email_otp" = request.inPerson ? "in_person" : "email_link";
    let otpHash: string | undefined;
    if (request.inPerson && inPersonOtpRequired()) {
      method = "email_otp";
      const matched = await checkSignoffOtp(request.id, parsed.data.code ?? "");
      if (!matched) {
        await recordFailure("signoff", [ipKey]);
        res.status(403).json({ error: "The code is wrong or has expired. Request a new code if needed." });
        return;
      }
      otpHash = matched;
    }

    const signatures = await signRequestedEntries({
      party: {
        kind: "external",
        requestId: request.id,
        method,
        ...(otpHash ? { otpHash } : {}),
        signerName: parsed.data.signerName,
        signerLicense: parsed.data.signerLicense,
      },
      items: parsed.data.entries,
      signatureImage: parsed.data.signatureImage,
      signedPlace: parsed.data.signedPlace,
      context: signingContext(req as IncomingLike),
    });
    res.status(200).json({ locked: true, entryIds: signatures.map((s) => s.entryId) });
  } catch (err) {
    if (sendAuthFailure(res, err)) return; // RateLimitError -> 429 with Retry-After
    if (err instanceof EntryRuleError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    console.error("signoff handler error:", err);
    res.status(500).json({ error: "Could not process the sign-off." });
  }
}

/** What the signing page shows: the full current content of every entry. */
async function describeRequest(request: SignoffRequest) {
  const holder = await getUserById(request.createdBy);
  const { rows } = await getPool().query(
    `SELECT e.id, e.locked, e.voided, e.current_version, v.content, v.content_hash
       FROM flight_entries e
       JOIN flight_entry_versions v ON v.entry_id = e.id AND v.version_no = e.current_version
      WHERE e.id = ANY($1::uuid[])`,
    [request.entryIds],
  );
  const byId = new Map(rows.map((r) => [r.id as string, r]));
  const entries = [];
  for (const e of request.entries) {
    const r = byId.get(e.entryId);
    if (!r || r.voided) continue;
    entries.push({
      id: e.entryId,
      versionNo: Number(r.current_version),
      contentHash: r.content_hash as string,
      content: r.content,
      locked: Boolean(r.locked),
      signed: e.signedAt !== null,
      // The entry changed after the request was made: it can no longer be signed.
      stale: e.versionNo !== null && e.versionNo !== Number(r.current_version),
    });
  }
  return {
    capacity: request.capacity,
    signerName: request.signerName,
    holderName: holder?.name ?? "",
    inPerson: request.inPerson,
    otpRequired: request.inPerson && inPersonOtpRequired(),
    expiresAt: request.expiresAt,
    entries,
  };
}
