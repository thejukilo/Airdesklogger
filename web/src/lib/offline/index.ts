/**
 * Offline logging: a local-first cache + outbox so flights can be logged without a
 * connection and sync cleanly (and without duplicates) when one returns.
 *
 * Public surface:
 *   - initOffline(userId) / shutdownOffline(): lifecycle, called on login/logout.
 *   - repo.*: the local-first data access the UI uses (list, create, counts).
 *   - subscribeChange: notifies the UI when the cache or sync state changes.
 */

import { ensureUserScope } from "./db";
import { startSync, stopSync, syncNow } from "./sync";

export * as repo from "./repo";
export { subscribeChange } from "./db";
export { syncNow } from "./sync";
export type { SyncStatus, LocalEntry } from "./db";

/**
 * Prepare the offline store for the signed-in holder and start syncing. Wipes the
 * cache first if a different user is now signed in on this device. Safe to call on
 * every mount; startSync guards against double-wiring.
 */
export async function initOffline(userId: string): Promise<void> {
  await ensureUserScope(userId);
  startSync();
  void syncNow();
}

/**
 * Stop syncing on sign-out. Deliberately does NOT wipe the cache or outbox, so
 * unsynced entries survive a sign-out and upload when the same holder returns. A
 * different holder signing in triggers the wipe in ensureUserScope instead.
 */
export function shutdownOffline(): void {
  stopSync();
}
