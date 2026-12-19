import type { VercelRequest, VercelResponse } from "@vercel/node";
import { z } from "zod";
import { getUserById } from "../../../src/db/authRepository.js";
import { EntryRuleError, getEntryMeta, signRequestedEntries } from "../../../src/db/repository.js";
import { requireUser, requireWriteCapability, AuthError, clientIp, type IncomingLike, sendAuthFailure } from "../../../src/http/auth.js";
import { SignerAuthError, signingContext, stepUpSigner } from "../../../src/http/signerAuth.js";

/**
 * Countersign, as a signed-in signer, entries the holder asked you to sign.
 *
 * The signer must have an open sign-off request addressed to their account for
 * every entry; the capacity comes from that request (the signer's verified role
 * must permit it). The client echoes the content hash of the version the signer
 * reviewed, and signing is refused if the entry changed since. One second-factor
 * step-up authorises the whole request. Signatures use the signer's persistent
 * registered key and lock the entries.
 *
 * Routes: POST /api/entries/{id}/sign { code, contentHash, ... } signs one entry;
 * POST /api/entries/batch/sign { code, entries: [{ entryId, contentHash }], ... }
 * signs several at once (FOCA 2.4.2), all or nothing.
 */
const Body = z.object({
  code: z.string().min(6).max(8),
  contentHash: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  entries: z
    .array(z.object({ entryId: z.string().uuid(), contentHash: z.string().regex(/^[0-9a-f]{64}$/) }))
    .max(200)
    .optional(),
  requestId: z.string().uuid().optional(),
  // A drawn signature is part of the regulatory record. Capped so a request stays small.
  signatureImage: z.string().startsWith("data:image/", "A drawn signature is required.").max(300_000),
  // The place the signer is signing at (an aerodrome name or freeform location).
  signedPlace: z.string().trim().min(1, "Place of signing is required.").max(200),
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Use POST." });
    return;
  }
  const routeId = String(req.query.id);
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
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Provide a code, place, signature and the reviewed content hash." });
      return;
    }
    const items =
      routeId === "batch"
        ? parsed.data.entries ?? []
        : UUID.test(routeId) && parsed.data.contentHash
          ? [{ entryId: routeId, contentHash: parsed.data.contentHash }]
          : [];
    if (items.length === 0) {
      res.status(400).json({ error: "Specify the entries to sign together with the content hash you reviewed." });
      return;
    }

    const user = await getUserById(claims.sub);
    if (!user) {
      res.status(404).json({ error: "Account not found." });
      return;
    }

    // Signing writes into the holder's logbook; a read-only holder cannot be signed.
    for (const item of items) {
      const meta = await getEntryMeta(item.entryId);
      if (!meta) {
        res.status(404).json({ error: "Entry not found." });
        return;
      }
      await requireWriteCapability(meta.pilotId).catch(() => {
        throw new EntryRuleError("The holder's subscription does not allow new writes.", 402);
      });
    }

    const ip = clientIp(req as IncomingLike);
    const { signer, keys } = await stepUpSigner(
      user,
      parsed.data.code,
      { targets: items.map((i) => i.entryId), via: "app" },
      ip,
    );
    const signatures = await signRequestedEntries({
      party: { kind: "account", signer, keys },
      context: signingContext(req as IncomingLike),
      items,
      ...(parsed.data.requestId ? { requestId: parsed.data.requestId } : {}),
      signatureImage: parsed.data.signatureImage,
      signedPlace: parsed.data.signedPlace,
    });

    const summary = signatures.map((s) => ({
      entryId: s.entryId,
      contentHash: s.contentHash,
      signerId: s.signerId,
      signerRole: s.signerRole,
      signedAt: s.signedAt,
      payloadVersion: s.payloadVersion,
      signature: s.signature,
      publicKey: s.publicKey,
    }));
    if (routeId !== "batch") {
      res.status(200).json({ locked: true, signature: summary[0] });
      return;
    }
    res.status(200).json({ locked: true, results: summary.map((s) => ({ entryId: s.entryId, ok: true, signature: s })) });
  } catch (err) {
    if (sendAuthFailure(res, err)) return; // AuthError and RateLimitError (429 on repeated bad codes)
    if (err instanceof EntryRuleError || err instanceof SignerAuthError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    console.error("sign handler error:", err);
    res.status(500).json({ error: "Could not sign." });
  }
}
