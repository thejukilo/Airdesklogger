import { useEffect, useState } from "react";
import { repo, subscribeChange } from "../lib/offline";
import type { LocalEntry } from "../lib/offline";

/**
 * Surfaces entries the server refused to accept when they tried to sync, and lets
 * the holder resolve each one. The common case is a flight that overlaps one
 * already in the logbook (the server will not let a pilot be on two flights at
 * once): retrying will not help until the clash is gone, so Discard removes the
 * local copy. Retry stays available for rejections that a later fix clears
 * (for example a lapsed subscription). Renders nothing when there is nothing to
 * resolve.
 */
function entryLabel(e: LocalEntry): string {
  const c = e.content.columns;
  if (!c) return e.id;
  const route = [c.departurePlace, c.arrivalPlace].filter(Boolean).join(" to ");
  return [c.date, route].filter(Boolean).join(" · ") || e.id;
}

export function SyncErrorsBanner() {
  const [errors, setErrors] = useState<LocalEntry[]>([]);

  useEffect(() => {
    let alive = true;
    const load = () => {
      void repo.listErrors().then((rows) => {
        if (alive) setErrors(rows);
      });
    };
    load();
    const unsub = subscribeChange(load);
    return () => {
      alive = false;
      unsub();
    };
  }, []);

  if (errors.length === 0) return null;

  return (
    <div className="mb-4 rounded-[4px] border border-red-200 bg-red-50 p-3">
      <p className="font-dmsans text-sm font-semibold text-red-800">
        {errors.length} {errors.length === 1 ? "entry could" : "entries could"} not be saved
      </p>
      <p className="mt-0.5 font-dmsans text-[13px] text-red-700">
        The server rejected {errors.length === 1 ? "it" : "them"}. Review the reason, then retry or discard the
        copy held on this device.
      </p>
      <ul className="mt-3 space-y-3">
        {errors.map((e) => (
          <li
            key={e.id}
            className="flex flex-col gap-1 border-t border-red-100 pt-3 first:border-0 first:pt-0"
          >
            <span className="font-mono text-[13px] text-red-900">{entryLabel(e)}</span>
            {e.syncError && <span className="font-dmsans text-[13px] text-red-700">{e.syncError}</span>}
            <span className="mt-0.5 flex gap-4">
              <button
                type="button"
                onClick={() => void repo.retryOne(e.id)}
                className="font-dmsans text-[13px] font-medium text-red-700 underline underline-offset-2 hover:text-red-900"
              >
                Retry
              </button>
              <button
                type="button"
                onClick={() => void repo.discardLocal(e.id)}
                className="font-dmsans text-[13px] font-medium text-red-700 underline underline-offset-2 hover:text-red-900"
              >
                Discard
              </button>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
