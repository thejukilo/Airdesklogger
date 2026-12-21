/**
 * The sync engine: reconciles the on-device store with the server.
 *
 *   pull()  - fetch the holder's entries and refresh the local cache, without
 *             clobbering entries whose create is still queued.
 *   flush() - replay queued creates in order. Each POST carries the entry's
 *             client UUID, so the server upserts idempotently and a replay (lost
 *             response, resumed outbox) never duplicates an entry.
 *   syncNow() - flush then pull, guarded so only one runs at a time.
 *
 * Connectivity is best-effort: navigator.onLine and the online/visibility events
 * trigger a sync promptly, but the flush itself is the source of truth. A network
 * failure mid-flush simply stops and leaves the queue for the next attempt; a
 * real server rejection (validation, subscription) marks the entry so the holder
 * can see and fix it.
 */

import * as api from "../../api";
import { ApiError } from "../../api";
import { db, notifyChange, setMeta, type LocalEntry, type OutboxOp } from "./db";

export function isOnline(): boolean {
  // In a webview navigator.onLine can be optimistic; treat it only as a hint.
  // The real signal is whether a request succeeds.
  return typeof navigator === "undefined" ? true : navigator.onLine !== false;
}

/**
 * Real connectivity, judged by whether the app's requests actually reach the
 * server, not just navigator.onLine. navigator.onLine is optimistic (it reports
 * online when you are on a router with no internet, and is unreliable in
 * webviews), so the UI must not trust it alone or it shows "online" while
 * offline. The sync engine updates this from the outcome of its own requests;
 * the indicator and sync panel read it so "Offline" reflects reality.
 */
let connected: boolean = typeof navigator === "undefined" ? true : navigator.onLine !== false;

export function isConnected(): boolean {
  return connected;
}

function setConnected(next: boolean): void {
  if (connected === next) return;
  connected = next;
  notifyChange();
}

/**
 * True when a thrown error means the request never reached the server (fetch
 * itself failed: offline, DNS, TLS). An ApiError means the server responded, so
 * we are online even if it rejected the request.
 */
function isNetworkError(err: unknown): boolean {
  return !(err instanceof ApiError);
}

/**
 * An error that should stop the flush and be retried later rather than marking the
 * entry permanently failed: a dropped connection, an expired session, rate
 * limiting, or a server error. Everything else from the server (400/402/403/409/
 * 422) is a decision about this entry and is surfaced to the holder.
 */
function isTransient(err: unknown): boolean {
  if (err instanceof ApiError) {
    return err.status === 401 || err.status === 408 || err.status === 429 || err.status >= 500;
  }
  // Not an ApiError means fetch itself failed (offline, DNS, TLS): transient.
  return true;
}

let syncing = false;
let rerun = false;

/** Pull the server's entries into the local cache. */
export async function pull(): Promise<void> {
  // Include voided so the cache can serve both the normal and "show deleted"
  // views from a single fetch.
  const { entries } = await api.listEntries({ includeVoided: true });
  const serverIds = new Set(entries.map((e) => e.id));

  await db.transaction("rw", db.entries, db.outbox, async () => {
    const pending = await db.outbox.where("status").equals("pending").toArray();
    const pendingEntryIds = new Set(pending.map((o) => o.entryId));

    for (const e of entries) {
      // An entry whose create has not been confirmed keeps its local estimate.
      if (pendingEntryIds.has(e.id)) continue;
      const existing = await db.entries.get(e.id);
      const local: LocalEntry = {
        ...e,
        syncStatus: "synced",
        deviceCreatedAt: existing?.deviceCreatedAt ?? new Date().toISOString(),
      };
      await db.entries.put(local);
    }

    // Drop locally-cached synced entries the server no longer has (deleted on
    // another device). Never touch pending/error entries awaiting their turn.
    const stale = await db.entries.where("syncStatus").equals("synced").toArray();
    for (const e of stale) {
      if (!serverIds.has(e.id)) await db.entries.delete(e.id);
    }
  });

  await setMeta("lastPullAt", new Date().toISOString());
  notifyChange();
}

/** Replay queued creates. Returns the number of entries confirmed this run. */
export async function flush(): Promise<number> {
  const ops = (await db.outbox.where("status").equals("pending").toArray()).sort((a, b) =>
    a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0,
  );
  let confirmed = 0;

  for (const op of ops) {
    try {
      await sendOp(op);
      // A successful upload proves we are online; flip now (not after the pull at
      // the end) so the "Syncing N" state is visible while the queue drains.
      setConnected(true);
      await db.transaction("rw", db.outbox, db.entries, async () => {
        await db.outbox.update(op.opId, { status: "done", lastError: undefined });
        const e = await db.entries.get(op.entryId);
        if (e) await db.entries.update(op.entryId, { syncStatus: "synced", syncError: undefined, conflict: undefined });
      });
      confirmed += 1;
      notifyChange();
    } catch (err) {
      const message = err instanceof Error ? err.message : "Sync failed.";
      if (isTransient(err)) {
        // Still offline or a temporary server problem: leave the queue intact and
        // try again on the next trigger. Stop here to preserve order.
        await db.outbox.update(op.opId, { attempts: op.attempts + 1, lastError: message });
        break;
      }
      // The server rejected this entry on its merits. Flag it and move on so one
      // bad entry does not block the rest of the queue. An overlap rejection
      // carries the clashing entry, so the UI can offer a keep-existing /
      // replace resolution instead of a bare error.
      const overlap =
        err instanceof ApiError && err.code === "OVERLAP" && err.body && typeof err.body === "object"
          ? (err.body as { overlap?: { entryId: string; date: string; locked: boolean } }).overlap
          : undefined;
      await db.transaction("rw", db.outbox, db.entries, async () => {
        await db.outbox.update(op.opId, { status: "failed", attempts: op.attempts + 1, lastError: message });
        const e = await db.entries.get(op.entryId);
        if (e)
          await db.entries.update(op.entryId, {
            syncStatus: "error",
            syncError: message,
            conflict: overlap ? { kind: "overlap", ...overlap } : undefined,
          });
      });
      notifyChange();
    }
  }
  return confirmed;
}

async function sendOp(op: OutboxOp): Promise<void> {
  if (op.type === "create") {
    await api.createEntry(op.payload, op.entryId);
    return;
  }
  throw new Error(`Unsupported outbox op: ${op.type as string}`);
}

/**
 * Flush then pull, so a confirmed create picks up the server's authoritative
 * columns. Guarded so overlapping triggers coalesce into a single run, with one
 * immediate rerun if a trigger arrived while a sync was in flight.
 */
export async function syncNow(): Promise<void> {
  if (!isOnline()) {
    // navigator is reliable in the negative: if it says offline, we are.
    setConnected(false);
    return;
  }
  if (syncing) {
    rerun = true;
    return;
  }
  syncing = true;
  try {
    const confirmed = await flush();
    // Pull refreshes the cache and doubles as the connectivity probe: reaching
    // the server (even a rejection) means online; a network failure means not.
    try {
      await pull();
      setConnected(true);
    } catch (err) {
      setConnected(!isNetworkError(err));
    }
    void confirmed;
  } finally {
    syncing = false;
    if (rerun) {
      rerun = false;
      void syncNow();
    }
  }
}

let started = false;
let intervalId: ReturnType<typeof setInterval> | undefined;

/** Wire up connectivity and lifecycle triggers. Safe to call once after login. */
export function startSync(): void {
  if (started || typeof window === "undefined") return;
  started = true;

  window.addEventListener("online", () => void syncNow());
  // Reflect a dropped connection immediately; syncNow re-probes on "online"
  // because that event can fire before the internet is actually reachable.
  window.addEventListener("offline", () => setConnected(false));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void syncNow();
  });
  // Safety net for environments where navigator.onLine is unreliable: a periodic
  // attempt that no-ops quickly when there is nothing queued and nothing changed.
  intervalId = setInterval(() => void syncNow(), 45_000);

  void syncNow();
}

export function stopSync(): void {
  if (!started || typeof window === "undefined") return;
  started = false;
  if (intervalId) clearInterval(intervalId);
  intervalId = undefined;
  // The named listeners use fresh closures; a full teardown is unnecessary for the
  // app's lifetime, but clearing the interval stops the periodic work.
}
