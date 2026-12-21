import type { VercelRequest, VercelResponse } from "@vercel/node";
import { z } from "zod";
import { RequestError } from "../../src/http/parseEntry.js";
import { prepareFlightEntry } from "../../src/http/buildEntry.js";
import { createEntry, listEntriesForPilot, EntryConflictError } from "../../src/db/repository.js";
import { requireUser, requireWriteCapability, AuthError } from "../../src/http/auth.js";

/**
 * The logbook collection for the signed-in holder.
 *   GET  lists the holder's own entries.
 *   POST records a new entry. The holder id always comes from the session, never
 *        the request body, so a pilot can only write to their own logbook.
 */
export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  try {
    const claims = await requireUser(req);

    if (req.method === "GET") {
      const includeVoided = String(req.query.includeVoided ?? "") === "1";
      res.status(200).json({ entries: await listEntriesForPilot(claims.sub, { includeVoided }) });
      return;
    }

    if (req.method === "POST") {
      await requireWriteCapability(claims.sub);
      const raw = typeof req.body === "string" ? safeJson(req.body) : req.body;
      const clientId = extractClientId(raw);
      const prepared = await prepareFlightEntry(raw, claims.sub);
      if (!prepared.ok) {
        res.status(prepared.status).json(prepared.body);
        return;
      }
      try {
        const created = await createEntry(prepared.input, prepared.derived, claims.sub, "initial entry", clientId ? { clientId } : {});
        // A replayed create (client id already present) returns 200; a fresh one 201.
        res.status(created.idempotent ? 200 : 201).json(created);
      } catch (err) {
        if (err instanceof EntryConflictError) {
          res.status(409).json({ error: err.message });
          return;
        }
        throw err;
      }
      return;
    }

    res.status(405).json({ error: "Use GET or POST." });
  } catch (err) {
    if (err instanceof AuthError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    if (err instanceof RequestError) {
      res.status(400).json({ error: err.message });
      return;
    }
    throw err;
  }
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return {};
  }
}

/**
 * An offline-logged entry carries a client-generated UUID so its create is
 * idempotent on replay. The id is optional: the online web app omits it and lets
 * the server mint one. When present it must be a UUID, because otherwise the
 * client and server would disagree on the entry's identity and it could never
 * reconcile; a malformed id is a 400 rather than silently ignored.
 */
function extractClientId(raw: unknown): string | undefined {
  if (!raw || typeof raw !== "object" || !("id" in raw)) return undefined;
  const id = (raw as { id?: unknown }).id;
  if (id === undefined || id === null) return undefined;
  const parsed = z.string().uuid().safeParse(id);
  if (!parsed.success) throw new RequestError("Entry id must be a UUID.");
  return parsed.data;
}
