import type { VercelRequest, VercelResponse } from "@vercel/node";
import { z } from "zod";
import {
  getSignoffRequestByToken,
  updateSignoffRequestSigner,
  getCurrentVersion,
} from "../src/db/repository.js";
import { getUserById } from "../src/db/authRepository.js";
import { sendSignoffEmail, emailConfigured } from "../src/http/email.js";
import { requireUser, AuthError } from "../src/http/auth.js";

function hhmm(v: unknown): string {
  const m = Number(v ?? 0);
  if (!Number.isFinite(m) || m <= 0) return "00:00";
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/**
 * Send the branded sign-off email for a link that was already generated.
 *
 * The holder first mints a single-use link (request-signoff with inPerson), then
 * may share it by email. This emails that same link — no new token — so copying,
 * emailing and in-person signing all use one request. The caller must be the
 * holder who created it; the signer's email is recorded on the request so the
 * stored signature carries it.
 *
 * POST /api/signoff-email   body: { token, signerEmail, signerName? }
 */
const Body = z.object({
  token: z.string().min(1),
  signerEmail: z.string().email(),
  signerName: z.string().trim().min(1).optional(),
});

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Use POST." });
    return;
  }
  try {
    const claims = await requireUser(req);

    const parsed = Body.safeParse(typeof req.body === "string" ? JSON.parse(req.body) : req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request." });
      return;
    }

    const request = await getSignoffRequestByToken(parsed.data.token);
    if (!request) {
      res.status(404).json({ error: "This signing link has expired or already been used." });
      return;
    }
    if (request.createdBy !== claims.sub && !claims.roles.includes("ADMIN")) {
      res.status(403).json({ error: "Only the pilot who created the link may email it." });
      return;
    }

    const signerName = parsed.data.signerName ?? (request.signerName && request.signerName !== "Instructor" ? request.signerName : "");
    // Record who the link was sent to so the eventual signature carries the email.
    await updateSignoffRequestSigner(parsed.data.token, {
      signerName: signerName || "Instructor",
      signerEmail: parsed.data.signerEmail,
    });

    const origin = process.env.APP_BASE_URL ?? `https://${req.headers.host}`;
    const link = `${origin}/sign/${parsed.data.token}`;

    const holder = await getUserById(claims.sub);
    const firstId = request.entryIds[0]!;
    const version = await getCurrentVersion(firstId);
    const cols = (version?.content?.columns ?? {}) as Record<string, unknown>;
    const ac = (version?.content?.aircraft ?? {}) as { makeModelVariant?: string; registration?: string };
    const more = request.entryIds.length > 1 ? ` (+${request.entryIds.length - 1} more)` : "";

    const emailed = await sendSignoffEmail({
      to: parsed.data.signerEmail,
      link,
      holderName: holder?.name || "A pilot",
      signerName: signerName || "there",
      capacity: request.capacity,
      flight: {
        date: String(cols.date ?? ""),
        route: `${cols.departurePlace ?? ""} to ${cols.arrivalPlace ?? ""}${more}`,
        aircraft: `${ac.makeModelVariant ?? ""} (${ac.registration ?? ""})`,
        total: hhmm(cols.total),
      },
      ...(claims.email ? { replyTo: claims.email } : {}),
    });

    res.status(200).json({ emailed, emailConfigured: emailConfigured() });
  } catch (err) {
    if (err instanceof AuthError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    throw err;
  }
}
