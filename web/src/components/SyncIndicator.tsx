import { useEffect, useState } from "react";
import { repo, subscribeChange, syncNow } from "../lib/offline";

/**
 * Compact status pill for offline logging. Stays hidden when everything is online
 * and synced, and otherwise shows what is happening: offline, entries waiting to
 * upload, or entries the server rejected (with a retry). Reads from the local
 * cache and refreshes on every sync change.
 */
export function SyncIndicator() {
  const [counts, setCounts] = useState<{ pending: number; error: number }>({ pending: 0, error: 0 });
  const [online, setOnline] = useState<boolean>(typeof navigator === "undefined" ? true : navigator.onLine !== false);

  useEffect(() => {
    let alive = true;
    const refresh = () => {
      void repo.syncCounts().then((c) => {
        if (alive) setCounts(c);
      });
    };
    refresh();
    const unsub = subscribeChange(refresh);
    const goOnline = () => setOnline(true);
    const goOffline = () => setOnline(false);
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    return () => {
      alive = false;
      unsub();
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
    };
  }, []);

  const { pending, error } = counts;
  if (online && pending === 0 && error === 0) return null;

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

  const label = !online
    ? pending > 0
      ? `Offline · ${pending} to sync`
      : "Offline"
    : `Syncing ${pending}…`;

  return (
    <button
      type="button"
      onClick={() => void syncNow()}
      title={online ? "Sync now" : "Will sync when you are back online"}
      className="inline-flex items-center gap-2 rounded-[4px] bg-amber-50 px-2.5 py-1 font-mono text-[11px] font-medium text-amber-700 ring-1 ring-amber-200"
    >
      <span className={`h-1.5 w-1.5 rounded-full ${online ? "bg-amber-500" : "bg-slate-400"}`} aria-hidden />
      {label}
    </button>
  );
}
