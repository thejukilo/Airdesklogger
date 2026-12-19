import type { VercelRequest, VercelResponse } from "@vercel/node";
import { z } from "zod";
import { getOpenRequestOwner, rotateSignoffToken, getSignoffRequestByToken, getCurrentVersion } from "../src/db/repository.js";
import { getUserById } from "../src/db/authRepository.js";
import { sendSignoffEmail, emailConfigured } from "../src/http/email.js";
import { requireUser, AuthError } from "../src/http/auth.js";

import { appBaseUrl } from "../src/config.js";
function hhmm(v: unknown): string {
  const m = Number(v ?? 0);
  if (!Number.isFinite(m) || m <= 0) return "00:00";
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/**
 * (Re-)send the sign-off email for an open request the holder made, e.g. an
 * in-person request the instructor prefers to sign later. The email always
 * goes to the address stored on the request; a fresh single-use token is
 * issued for it (the previous link or in-person handle stops working) and is
 * never returned to the holder.
 *
 * POST /api/signoff-email   body: { requestId }
 */
const Body = z.object({ requestId: z.string().uuid() });

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Use POST." });
    return;
  }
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
      res.status(400).json({ error: "Specify the sign-off request." });
      return;
    }
    const owner = await getOpenRequestOwner(parsed.data.requestId);
    if (!owner || owner.createdBy !== claims.sub) {
      res.status(404).json({ error: "This sign-off request has expired, been used or withdrawn." });
      return;
    }
    if (!emailConfigured()) {
      res.status(200).json({ emailed: false, emailConfigured: false });
      return;
    }
    const token = await rotateSignoffToken(parsed.data.requestId, claims.sub);
    const request = token ? await getSignoffRequestByToken(token) : null;
    if (!token || !request) {
      res.status(404).json({ error: "This sign-off request has expired, been used or withdrawn." });
      return;
    }

    const origin = appBaseUrl(req);
    const holder = await getUserById(claims.sub);
    const version = await getCurrentVersion(request.entryIds[0]!);
    const cols = (version?.content?.columns ?? {}) as Record<string, unknown>;
    const ac = (version?.content?.aircraft ?? {}) as { makeModelVariant?: string; registration?: string };
    const more = request.entryIds.length > 1 ? ` (+${request.entryIds.length - 1} more)` : "";

    const emailed = await sendSignoffEmail({
      to: request.signerEmail,
      link: `${origin}/sign/${token}`,
      holderName: holder?.name || "A pilot",
      signerName: request.signerName,
      capacity: request.capacity,
      flight: {
        date: String(cols.date ?? ""),
        route: `${cols.departurePlace ?? ""} to ${cols.arrivalPlace ?? ""}${more}`,
        aircraft: `${ac.makeModelVariant ?? ""} (${ac.registration ?? ""})`,
        total: hhmm(cols.total),
      },
      ...(claims.email ? { replyTo: claims.email } : {}),
    });

    res.status(200).json({ emailed, emailConfigured: true });
  } catch (err) {
    if (err instanceof AuthError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    console.error("signoff-email error:", err);
    res.status(500).json({ error: "Could not send the email." });
  }
}
