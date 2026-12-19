import type { VercelRequest, VercelResponse } from "@vercel/node";
import { z } from "zod";
import { createSignoffRequest, getCurrentVersion, EntryRuleError, inPersonOtpRequired } from "../../../src/db/repository.js";
import { getUserById } from "../../../src/db/authRepository.js";
import { sendSignoffEmail, emailConfigured } from "../../../src/http/email.js";
import { requireUser, AuthError } from "../../../src/http/auth.js";

import { appBaseUrl } from "../../../src/config.js";
function hhmm(v: unknown): string {
  const m = Number(v ?? 0);
  if (!Number.isFinite(m) || m <= 0) return "00:00";
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/**
 * The holder asks an instructor/examiner (name + email + capacity) to
 * countersign one or more entries. The request pins the current version of
 * every entry; amending or deleting an entry invalidates it.
 *
 *   - Emailed (default): a single-use link is emailed to the signer. The token
 *     is NEVER returned to the holder.
 *   - In person (inPerson: true): no email. The response carries a short-lived
 *     (15 min), single-use handle so this device can open the signing page for
 *     the instructor, who types their name and licence and draws the signature
 *     (FOCA GM/INFO 2.4.3). With SIGNOFF_INPERSON_OTP=true the page also asks
 *     for a code emailed to the signer.
 *
 * A registered signer addressed by their account email can also sign in the
 * app with their own key and MFA.
 *
 * POST /api/entries/{id}/request-signoff      one entry (the path id)
 * POST /api/entries/batch/request-signoff     bulk (entryIds in the body)
 */
const Body = z.object({
  signerName: z.string().trim().min(1, "Enter the signer's name.").max(200),
  signerEmail: z.string().trim().email("Enter the signer's email address.").max(320),
  capacity: z.enum(["INSTRUCTOR", "EXAMINER", "SUPERVISING_PIC", "ATO", "DTO", "HOT", "AIRPORT", "OTHER"]),
  entryIds: z.array(z.string().uuid()).max(200).optional(),
  inPerson: z.boolean().optional(),
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Use POST." });
    return;
  }
  const idParam = String(req.query.id);
  const batch = idParam === "batch";
  try {
    const claims = await requireUser(req);

    let body: unknown;
    try {
      body = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
    } catch {
      body = {};
    }
    const parsed = Body.safeParse(body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request." });
      return;
    }
    const entryIds = batch ? parsed.data.entryIds ?? [] : UUID.test(idParam) ? [idParam] : [];
    if (entryIds.length === 0) {
      res.status(400).json({ error: "At least one entry is required." });
      return;
    }
    const { signerName, signerEmail, capacity } = parsed.data;
    const inPerson = parsed.data.inPerson === true;
    if (inPerson && inPersonOtpRequired() && !emailConfigured()) {
      res.status(503).json({ error: "In-person signing needs email to send the signer a code, and email is not configured." });
      return;
    }

    const { requestId, token, expiresAt, signerVerified } = await createSignoffRequest({
      entryIds,
      signerName,
      signerEmail,
      capacity,
      createdBy: claims.sub,
      inPerson,
    });

    if (inPerson) {
      // A short-lived, single-use handle for opening the signing page on this
      // device. It is bound to this request and the pinned entry versions.
      res.status(201).json({
        requestId,
        handle: token,
        expiresAt,
        inPerson: true,
        otpRequired: inPersonOtpRequired(),
        signerVerified,
        entryCount: entryIds.length,
      });
      return;
    }

    const origin = appBaseUrl(req);
    const holder = await getUserById(claims.sub);
    const version = await getCurrentVersion(entryIds[0]!);
    const cols = (version?.content?.columns ?? {}) as Record<string, unknown>;
    const ac = (version?.content?.aircraft ?? {}) as { makeModelVariant?: string; registration?: string };
    const more = entryIds.length > 1 ? ` (+${entryIds.length - 1} more)` : "";

    const emailed = await sendSignoffEmail({
      to: signerEmail,
      link: `${origin}/sign/${token}`,
      holderName: holder?.name || "A pilot",
      signerName,
      capacity,
      flight: {
        date: String(cols.date ?? ""),
        route: `${cols.departurePlace ?? ""} to ${cols.arrivalPlace ?? ""}${more}`,
        aircraft: `${ac.makeModelVariant ?? ""} (${ac.registration ?? ""})`,
        total: hhmm(cols.total),
      },
      ...(claims.email ? { replyTo: claims.email } : {}),
    });

    // Deliberately no token or link in the response (the holder must not be
    // able to sign on the instructor's behalf through the emailed link).
    res.status(201).json({
      requestId,
      expiresAt,
      inPerson: false,
      emailed,
      emailConfigured: emailConfigured(),
      signerVerified,
      entryCount: entryIds.length,
    });
  } catch (err) {
    if (err instanceof AuthError || err instanceof EntryRuleError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    console.error("request-signoff error:", err);
    res.status(500).json({ error: "Could not create the sign-off request." });
  }
}
