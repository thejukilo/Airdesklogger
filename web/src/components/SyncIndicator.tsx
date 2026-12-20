import { useEffect, useState } from "react";
import { repo, ref, subscribeChange, syncNow } from "../lib/offline";

/**
 * Compact status pill for offline logging. Reads from the local cache and
 * refreshes on every sync change. States, in priority order:
 *   - rejected entries that need attention (with a Retry);
 *   - offline (and how many entries are waiting to upload);
 *   - syncing entries up;
 *   - online and all synced: "Offline ready" once the on-device reference data is
 *     loaded, or "Preparing offline" while it is still importing (first run or
 *     after an app update). The ready state reassures the pilot they can carry on
 *     logging with no connection.
 */
export function SyncIndicator() {
  const [counts, setCounts] = useState<{ pending: number; error: number }>({ pending: 0, error: 0 });
  const [ready, setReady] = useState(true);
  const [online, setOnline] = useState<boolean>(typeof navigator === "undefined" ? true : navigator.onLine !== false);

  useEffect(() => {
    let alive = true;
    const refresh = () => {
      void repo.syncCounts().then((c) => {
        if (alive) setCounts(c);
      });
      void ref.isReferenceReady().then((r) => {
        if (alive) setReady(r);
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

  // Online and all synced. Show readiness for offline logging.
  if (!ready) {
    return (
      <span className="inline-flex items-center gap-2 rounded-[4px] bg-slate-50 px-2.5 py-1 font-mono text-[11px] font-medium text-slate-600 ring-1 ring-slate-200">
        <span className="h-1.5 w-1.5 rounded-full bg-slate-400" aria-hidden />
        Preparing offline...
      </span>
    );
  }

  return (
    <span
      title="Your logbook and reference data are on this device. You can keep logging with no connection."
      className="inline-flex items-center gap-2 rounded-[4px] bg-green-50 px-2.5 py-1 font-mono text-[11px] font-medium text-green-700 ring-1 ring-green-200"
    >
      <span className="h-1.5 w-1.5 rounded-full bg-green-500" aria-hidden />
      Offline ready
    </span>
  );
}
