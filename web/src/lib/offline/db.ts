/**
 * On-device store for offline logging, built on Dexie (IndexedDB). IndexedDB is
 * a standard web API available in the browser and in the iOS/Android webviews
 * Capacitor runs, so one implementation covers all three and most of it can be
 * tested in a desktop browser. localStorage is deliberately not used here: it is
 * tiny, synchronous, and can be evicted; the logbook and the write outbox need a
 * real database.
 *
 * Three tables:
 *   - entries: the read model. A cache of the holder's entries (pulled from the
 *     server) plus entries created on this device, each tagged with a sync state.
 *   - outbox:  the write log. One record per mutation made offline, replayed in
 *     order when connectivity returns. Each op is keyed so replay is idempotent.
 *   - meta:    small key/value state (which user the cache belongs to, the last
 *     successful pull time).
 *
 * The store is scoped to one holder: on login we wipe it if the signed-in user
 * differs from the one the cache was built for, so a shared device never mixes
 * two pilots' logbooks (see ensureUserScope).
 */

import Dexie, { type Table } from "dexie";
import type { EntryDetail, EntryRow, NewEntryRequest } from "../../api";

export type SyncStatus = "synced" | "pending" | "error";

/** A logbook entry on the device: the server-shaped EntryRow plus sync metadata. */
export interface LocalEntry extends EntryRow {
  /** 'pending' = created on this device, not yet confirmed by the server. */
  syncStatus: SyncStatus;
  /** When this device captured the entry (ISO), for ordering and display. */
  deviceCreatedAt: string;
  /** Last error from a failed sync attempt, surfaced to the holder. */
  syncError?: string;
  /** Set when the server rejected this entry as overlapping one already in the
   * logbook, so the UI can offer a keep-existing / replace resolution. */
  conflict?: { kind: "overlap"; entryId: string; date: string; locked: boolean };
}

/** Only creates are queued in this first slice; amend/delete stay online-only. */
export type OutboxOpType = "create";

export interface OutboxOp {
  /** Idempotency key for this operation. */
  opId: string;
  type: OutboxOpType;
  /** The client-generated UUID of the entry this op creates. */
  entryId: string;
  payload: NewEntryRequest;
  createdAt: string;
  attempts: number;
  lastError?: string;
  status: "pending" | "done" | "failed";
}

export interface MetaRow {
  key: string;
  value: unknown;
}

/**
 * The full server detail of an entry (current version + change history +
 * signatures), cached so the entry page can be viewed offline. Written when the
 * page is opened online; the list cache (entries) is enough to synthesize a
 * read-only view for entries never opened online.
 */
export interface DetailRow {
  id: string;
  detail: EntryDetail;
  cachedAt: string;
}

class OfflineDb extends Dexie {
  entries!: Table<LocalEntry, string>;
  outbox!: Table<OutboxOp, string>;
  meta!: Table<MetaRow, string>;
  details!: Table<DetailRow, string>;

  constructor() {
    super("airdeck-offline");
    // Indexed fields only; the full row is stored regardless. We index syncStatus
    // so "which entries are still pending" is a cheap query.
    this.version(1).stores({
      entries: "id, syncStatus, deviceCreatedAt",
      outbox: "opId, status, createdAt",
      meta: "key",
    });
    // v2 adds the per-entry detail cache for offline viewing of the entry page.
    this.version(2).stores({
      entries: "id, syncStatus, deviceCreatedAt",
      outbox: "opId, status, createdAt",
      meta: "key",
      details: "id",
    });
  }
}

export const db = new OfflineDb();

const USER_KEY = "userId";

export async function getMeta<T>(key: string): Promise<T | undefined> {
  const row = await db.meta.get(key);
  return row?.value as T | undefined;
}

export async function setMeta(key: string, value: unknown): Promise<void> {
  await db.meta.put({ key, value });
}

/**
 * Make sure the local cache belongs to the signed-in holder. If a different user
 * is now signed in on this device, wipe the cache and outbox so one pilot's
 * logbook is never shown to, or merged with, another's. Returns true when a wipe
 * happened (the caller should trigger a fresh pull).
 */
export async function ensureUserScope(userId: string): Promise<boolean> {
  const stored = await getMeta<string>(USER_KEY);
  if (stored === userId) return false;
  await db.transaction("rw", db.entries, db.outbox, db.meta, db.details, async () => {
    await db.entries.clear();
    await db.outbox.clear();
    await db.details.clear();
    await db.meta.clear();
    await db.meta.put({ key: USER_KEY, value: userId });
  });
  return true;
}

/** Remove all local data (used on sign-out). */
export async function clearAll(): Promise<void> {
  await db.transaction("rw", db.entries, db.outbox, db.meta, db.details, async () => {
    await db.entries.clear();
    await db.outbox.clear();
    await db.details.clear();
    await db.meta.clear();
  });
}

// A minimal change bus so the UI can refresh when the local store or sync state
// changes (a create, a successful flush, a pull). Kept here, in the shared base
// module, so repo.ts and sync.ts can both emit without importing each other.
type ChangeListener = () => void;
const listeners = new Set<ChangeListener>();

export function subscribeChange(fn: ChangeListener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function notifyChange(): void {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // A listener throwing must not break the others or the caller.
    }
  }
}

