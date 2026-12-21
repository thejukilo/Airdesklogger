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
import { ensureReferenceData } from "./reference";

export * as repo from "./repo";
export * as ref from "./reference";
export { subscribeChange } from "./db";
export { syncNow, isConnected } from "./sync";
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
  // Load the bundled airport/aircraft reference data for offline lookups. Runs
  // in the background (first run only, or after an app update changes the data);
  // the form falls back to the server until it is ready.
  void ensureReferenceData();
}

/**
 * Stop syncing on sign-out. Deliberately does NOT wipe the cache or outbox, so
 * unsynced entries survive a sign-out and upload when the same holder returns. A
 * different holder signing in triggers the wipe in ensureUserScope instead.
 */
export function shutdownOffline(): void {
  stopSync();
}
