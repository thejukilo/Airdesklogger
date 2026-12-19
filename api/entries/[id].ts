import type { VercelRequest, VercelResponse } from "@vercel/node";
import { RequestError } from "../../src/http/parseEntry.js";
import { prepareFlightEntry, summarizeChanges } from "../../src/http/buildEntry.js";
import {
  amendEntry,
  voidEntry,
  getCurrentVersion,
  getEntryEditContext,
  getEntrySignerContacts,
  getHistory,
  getEntrySignatures,
  createSignoffRequest,
  findOpenRequestFor,
  EntryRuleError,
} from "../../src/db/repository.js";
import type { SignerRole } from "../../src/domain/signature.js";
import { canEditOwnLogbook } from "../../src/auth/roles.js";
import { getUserById } from "../../src/db/authRepository.js";
import { requireUser, requireWriteCapability, AuthError } from "../../src/http/auth.js";
import { sendEntryReopenedEmail } from "../../src/http/email.js";

import { appBaseUrl } from "../../src/config.js";
/**
 * A single entry.
 *   GET    returns the current version, change history and sign-offs (current
 *          and superseded). Visible to the holder, an administrator, or a signer
 *          with an open sign-off request for this entry addressed to them.
 *   PATCH  amends the entry. Within 48 hours of the initial entry an unsigned
 *          entry may be corrected silently; after that the change is logged and
 *          the flight time may not be increased (FOCA 2.3.5). Amending a signed
 *          entry is always logged, supersedes the signature and reopens it; the
 *          former signer is emailed a new sign-off request.
 *   DELETE voids an UNSIGNED entry. After 48 hours the deletion is logged and
 *          shown on the FOCA export. A signed entry cannot be deleted.
 */
export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  const entryId = String(req.query.id);
  try {
    const claims = await requireUser(req);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(entryId)) {
      res.status(404).json({ error: "Entry not found." });
      return;
    }
    const ctx = await getEntryEditContext(entryId);
    if (!ctx || ctx.voided) {
      res.status(404).json({ error: "Entry not found." });
      return;
    }
    const isOwner = canEditOwnLogbook(claims.sub, ctx.pilotId);
    const isAdmin = claims.roles.includes("ADMIN");

    if (req.method === "GET") {
      // A signer may only see an entry they have been asked to sign (S10).
      const me = isOwner ? null : await getUserById(claims.sub);
      const pending = me ? await findOpenRequestFor(entryId, { id: me.id, email: me.emailVerified ? me.email : null }) : null;
      if (!isOwner && !isAdmin && !pending) {
        res.status(404).json({ error: "Entry not found." });
        return;
      }
      res.status(200).json({
        current: await getCurrentVersion(entryId),
        history: await getHistory(entryId),
        signatures: await getEntrySignatures(entryId),
        pendingRequest: pending,
      });
      return;
    }

    if (req.method === "PATCH") {
      if (!isOwner) {
        res.status(403).json({ error: "Only the holder may amend their logbook." });
        return;
      }
      await requireWriteCapability(claims.sub);
      const raw = typeof req.body === "string" ? safeJson(req.body) : req.body;
      const prepared = await prepareFlightEntry(raw, claims.sub, { excludeEntryId: entryId });
      if (!prepared.ok) {
        res.status(prepared.status).json(prepared.body);
        return;
      }
      const reasonRaw = (raw as { reason?: unknown })?.reason;
      const reason = typeof reasonRaw === "string" && reasonRaw.trim() ? reasonRaw.trim().slice(0, 500) : "correction";

      // Capture the previous content (for the change summary) and the signers
      // before the amendment reopens the entry.
      const before = ctx.locked ? await getCurrentVersion(entryId) : null;
      const contacts = ctx.locked ? await getEntrySignerContacts(entryId) : [];

      // The repository decides whether the change is logged (always after 48 h
      // or when the entry was signed) and refuses a late increase in time.
      const amended = await amendEntry(entryId, prepared.input, prepared.derived, claims.sub, reason, false);

      if (amended.supersededSignature && contacts.length > 0) {
        const holder = await getUserById(claims.sub);
        const holderName = holder?.name || claims.email || "the pilot";
        const origin = appBaseUrl(req);
        const first = prepared.input.legs[0]!;
        const last = prepared.input.legs[prepared.input.legs.length - 1]!;
        const flight = {
          date: prepared.derived.date,
          route: `${first.departurePlace} to ${last.arrivalPlace}`,
          aircraft: `${prepared.input.aircraft.makeModelVariant} (${prepared.input.aircraft.registration})`,
        };
        const oldContent = (before?.content ?? null) as { columns?: Record<string, unknown>; picName?: string } | null;
        const changes = summarizeChanges(oldContent, oldContent?.picName ?? "", prepared.derived, prepared.input.picName);
        // Each former signer gets a fresh request for the new version, emailed
        // only to them (never shown to the holder), plus the diff.
        await Promise.all(
          contacts.map(async (c) => {
            try {
              const { token } = await createSignoffRequest({
                entryIds: [entryId],
                signerName: c.name,
                signerEmail: c.email,
                capacity: c.role as SignerRole,
                createdBy: claims.sub,
              });
              await sendEntryReopenedEmail({
                to: c.email,
                signerName: c.name,
                holderName,
                flight,
                link: `${origin}/sign/${token}`,
                changes,
              });
            } catch {
              // Notifying the signer is best-effort; the edit itself succeeded.
            }
          }),
        );
      }

      res.status(200).json({
        entryId: amended.entryId,
        versionNo: amended.versionNo,
        contentHash: amended.contentHash,
        logged: amended.logged,
        reopened: amended.supersededSignature,
      });
      return;
    }

    if (req.method === "DELETE") {
      if (!isOwner) {
        res.status(403).json({ error: "Only the holder may delete their entries." });
        return;
      }
      const { logged } = await voidEntry(entryId, claims.sub, false);
      res.status(200).json({ deleted: true, logged });
      return;
    }

    res.status(405).json({ error: "Use GET, PATCH or DELETE." });
  } catch (err) {
    if (err instanceof AuthError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    if (err instanceof EntryRuleError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    if (err instanceof RequestError) {
      res.status(400).json({ error: err.message });
      return;
    }
    console.error("entry handler error:", err);
    res.status(500).json({ error: "Server error handling the entry." });
  }
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return {};
  }
}
