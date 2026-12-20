/**
 * Local-first repository: the seam the UI talks to instead of calling the API
 * directly for the logbook. Reads come from the on-device cache so the logbook is
 * available offline; a create is written optimistically and queued, returning at
 * once. The sync engine (sync.ts) later reconciles with the server.
 *
 * Scope for this first slice: list and create go through here. Amend, delete and
 * sign stay on the online API; a background sync on list refresh folds their
 * results back into the cache.
 */

import * as api from "../../api";
import type { EntryDetail, EntryRow, NewEntryRequest } from "../../api";
import { db, getMeta, notifyChange, type LocalEntry, type OutboxOp } from "./db";
import { estimateEntryRow } from "./estimate";
import { syncNow } from "./sync";

/** RFC-4122 v4, using crypto.randomUUID when present and a getRandomValues fallback. */
function uuidv4(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0"));
  return `${h[0]}${h[1]}${h[2]}${h[3]}-${h[4]}${h[5]}-${h[6]}${h[7]}-${h[8]}${h[9]}-${h[10]}${h[11]}${h[12]}${h[13]}${h[14]}${h[15]}`;
}

function compareEntries(a: LocalEntry, b: LocalEntry): number {
  // Match the server order: flight date desc, then most recently captured first.
  const da = a.content.columns?.date ?? "";
  const dbb = b.content.columns?.date ?? "";
  if (da !== dbb) return da < dbb ? 1 : -1;
  return a.deviceCreatedAt < b.deviceCreatedAt ? 1 : -1;
}

/** The logbook from the on-device cache, ordered like the server returns it. */
export async function listEntries(opts: { includeVoided?: boolean } = {}): Promise<{ entries: EntryRow[] }> {
  const all = await db.entries.toArray();
  const filtered = opts.includeVoided ? all : all.filter((e) => !e.voided);
  filtered.sort(compareEntries);
  return { entries: filtered };
}

/**
 * Record a flight. Mints the entry's id on the device so its create is idempotent
 * on the server, writes it to the cache as pending, queues it, and triggers a sync
 * (a no-op when offline). Returns immediately with the id, online or not.
 */
export async function createEntry(
  input: NewEntryRequest,
  opts: { pilotId: string },
): Promise<{ entryId: string }> {
  const entryId = uuidv4();
  const now = new Date().toISOString();
  const estimate = estimateEntryRow(entryId, input, { pilotId: opts.pilotId, deviceCreatedAt: now });
  const local: LocalEntry = { ...estimate, syncStatus: "pending", deviceCreatedAt: now };
  const op: OutboxOp = {
    opId: uuidv4(),
    type: "create",
    entryId,
    payload: input,
    createdAt: now,
    attempts: 0,
    status: "pending",
  };

  await db.transaction("rw", db.entries, db.outbox, async () => {
    await db.entries.put(local);
    await db.outbox.put(op);
  });
  notifyChange();
  void syncNow();
  return { entryId };
}

/** Counts for the sync indicator: entries awaiting upload and entries the server rejected. */
export async function syncCounts(): Promise<{ pending: number; error: number }> {
  const [pending, error] = await Promise.all([
    db.entries.where("syncStatus").equals("pending").count(),
    db.entries.where("syncStatus").equals("error").count(),
  ]);
  return { pending, error };
}

/**
 * When the on-device cache was last reconciled with the server (ISO), or null if
 * it never has on this device. The sync engine records this at the end of every
 * successful pull, which is the tail of every successful sync.
 */
export async function lastSyncedAt(): Promise<string | null> {
  return (await getMeta<string>("lastPullAt")) ?? null;
}

/**
 * Resolve a "same flight logged twice" overlap by keeping this device's version:
 * void the clashing entry already in the logbook (an audited action the server
 * refuses for a signed entry), then re-queue this one so it syncs into its place.
 * The two can never both be kept, because a pilot cannot be on two flights at once.
 * Shared by the logbook banner and the account sync panel so the action stays in
 * one place. A no-op unless the entry carries an unlocked overlap conflict.
 */
export async function replaceConflicting(entryId: string): Promise<void> {
  const e = await db.entries.get(entryId);
  const c = e?.conflict;
  if (!c || c.kind !== "overlap" || c.locked) return;
  await api.deleteEntry(c.entryId);
  await retryOne(entryId);
}

/** Retry entries the server rejected (e.g. after fixing a subscription lapse). */
export async function retryFailed(): Promise<void> {
  const failed = await db.outbox.where("status").equals("failed").toArray();
  if (failed.length === 0) return;
  await db.transaction("rw", db.outbox, db.entries, async () => {
    for (const op of failed) {
      await db.outbox.update(op.opId, { status: "pending", lastError: undefined });
      const e = await db.entries.get(op.entryId);
      if (e) await db.entries.update(op.entryId, { syncStatus: "pending", syncError: undefined, conflict: undefined });
    }
  });
  notifyChange();
  void syncNow();
}

/** Entries the server rejected, with their reason, so the holder can resolve them. */
export async function listErrors(): Promise<LocalEntry[]> {
  return db.entries.where("syncStatus").equals("error").toArray();
}

/** Re-queue one rejected entry and try again (useful once the cause is fixed). */
export async function retryOne(entryId: string): Promise<void> {
  await db.transaction("rw", db.outbox, db.entries, async () => {
    const ops = (await db.outbox.toArray()).filter((o) => o.entryId === entryId);
    for (const op of ops) await db.outbox.update(op.opId, { status: "pending", lastError: undefined });
    const e = await db.entries.get(entryId);
    if (e) await db.entries.update(entryId, { syncStatus: "pending", syncError: undefined, conflict: undefined });
  });
  notifyChange();
  void syncNow();
}

/**
 * Discard a local entry that never reached the server (a rejected or still-pending
 * one), removing it and its queued op. Refuses to touch a synced, server-backed
 * entry; those are deleted through the normal online delete path.
 */
export async function discardLocal(entryId: string): Promise<void> {
  const e = await db.entries.get(entryId);
  if (e && e.syncStatus === "synced") return;
  await db.transaction("rw", db.entries, db.outbox, db.details, async () => {
    await db.entries.delete(entryId);
    await db.details.delete(entryId);
    const ops = (await db.outbox.toArray()).filter((o) => o.entryId === entryId);
    for (const op of ops) await db.outbox.delete(op.opId);
  });
  notifyChange();
}

/** The cached list row for one entry (used to synthesize an offline detail view). */
export async function getLocal(entryId: string): Promise<LocalEntry | undefined> {
  return db.entries.get(entryId);
}

/** The cached full detail of an entry, if it was fetched while online before. */
export async function getLocalDetail(entryId: string): Promise<EntryDetail | undefined> {
  return (await db.details.get(entryId))?.detail;
}

/** Cache an entry's full detail after a successful online fetch, for offline viewing. */
export async function putLocalDetail(entryId: string, detail: EntryDetail): Promise<void> {
  await db.details.put({ id: entryId, detail, cachedAt: new Date().toISOString() });
}
