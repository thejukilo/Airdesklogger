import { useEffect, useState } from "react";
import { repo, subscribeChange, syncNow, isConnected } from "../lib/offline";

/**
 * Compact sync-status pill. Reads from the local cache and refreshes on every
 * sync change. States, in priority order:
 *   - rejected entries that need attention (with a Retry);
 *   - offline (and how many entries are waiting to upload);
 *   - syncing entries up;
 *   - online and all synced: "Synced".
 *
 * This chip shows plain connection/sync status only. The "you can keep logging
 * offline" reassurance (whether the on-device reference data is loaded) lives in
 * the Account sync panel, where it has room to be explained without confusing a
 * pilot who is currently online.
 */
export function SyncIndicator() {
  const [counts, setCounts] = useState<{ pending: number; error: number }>({ pending: 0, error: 0 });
  const [online, setOnline] = useState<boolean>(isConnected());

  useEffect(() => {
    let alive = true;
    const refresh = () => {
      setOnline(isConnected());
      void repo.syncCounts().then((c) => {
        if (alive) setCounts(c);
      });
    };
    refresh();
    const unsub = subscribeChange(refresh);
    // navigator events give an instant nudge; isConnected() is the source of truth.
    window.addEventListener("online", refresh);
    window.addEventListener("offline", refresh);
    return () => {
      alive = false;
      unsub();
      window.removeEventListener("online", refresh);
      window.removeEventListener("offline", refresh);
    };
  }, []);

  const { pending, error } = counts;

  if (error > 0) {
    return (
      <span className="inline-flex items-center gap-2 rounded-[4px] bg-red-50 px-2.5 py-1 font-mono text-[11px] font-medium text-red-700 ring-1 ring-red-200">
        <span className="h-1.5 w-1.5 rounded-full bg-red-500" aria-hidden />
        {error} {error === 1 ? "entry" : "entries"} not synced
        <button
          type="button"
          onClick={() => void repo.retryFailed()}
          className="underline underline-offset-2 hover:text-red-800"
        >
          Retry
        </button>
      </span>
    );
  }

  if (!online) {
    return (
      <span className="inline-flex items-center gap-2 rounded-[4px] bg-amber-50 px-2.5 py-1 font-mono text-[11px] font-medium text-amber-700 ring-1 ring-amber-200">
        <span className="h-1.5 w-1.5 rounded-full bg-slate-400" aria-hidden />
        {pending > 0 ? `Offline · ${pending} to sync` : "Offline"}
      </span>
    );
  }

  if (pending > 0) {
    return (
      <button
        type="button"
        onClick={() => void syncNow()}
        title="Sync now"
        className="inline-flex items-center gap-2 rounded-[4px] bg-amber-50 px-2.5 py-1 font-mono text-[11px] font-medium text-amber-700 ring-1 ring-amber-200"
      >
        <span className="h-1.5 w-1.5 rounded-full bg-amber-500" aria-hidden />
        {`Syncing ${pending}...`}
      </button>
    );
  }

  return (
    <span
      title="Your logbook is up to date on this device."
      className="inline-flex items-center gap-2 rounded-[4px] bg-green-50 px-2.5 py-1 font-mono text-[11px] font-medium text-green-700 ring-1 ring-green-200"
    >
      <span className="h-1.5 w-1.5 rounded-full bg-green-500" aria-hidden />
      Synced
    </span>
  );
}
