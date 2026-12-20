import { useEffect, useState } from "react";
import { repo, subscribeChange } from "../lib/offline";
import type { LocalEntry } from "../lib/offline";

// The keep-saved (discardLocal) and replace (replaceConflicting) actions live in
// the offline repo so this banner and the account sync panel resolve a duplicate
// the same way. Swallow errors here so a transient failure leaves the item in the
// list, still actionable.
function replaceWith(e: LocalEntry): void {
  void repo.replaceConflicting(e.id).catch(() => {});
}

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
      <p className="text-sm font-semibold text-red-800">
        {errors.length} {errors.length === 1 ? "entry could" : "entries could"} not be saved
      </p>
      <p className="mt-0.5 text-[13px] text-red-700">
        The server rejected {errors.length === 1 ? "it" : "them"}. Review the reason, then retry or discard the
        copy held on this device.
      </p>
      <ul className="mt-3 space-y-3">
        {errors.map((e) => {
          const overlap = e.conflict?.kind === "overlap" ? e.conflict : null;
          return (
            <li
              key={e.id}
              className="flex flex-col gap-1 border-t border-red-100 pt-3 first:border-0 first:pt-0"
            >
              <span className="font-mono text-[13px] text-red-900">{entryLabel(e)}</span>
              {overlap ? (
                <>
                  <span className="text-[13px] text-red-700">
                    This looks like the same flight as one already in your logbook (
                    {overlap.date}). A pilot cannot be on two flights at once, so only one can be
                    kept.
                  </span>
                  <span className="mt-0.5 flex flex-wrap gap-4">
                    <button
                      type="button"
                      onClick={() => void repo.discardLocal(e.id)}
                      className="text-[13px] font-medium text-red-700 underline underline-offset-2 hover:text-red-900"
                    >
                      Keep the saved one
                    </button>
                    {overlap.locked ? (
                      <span className="text-[13px] text-red-700">
                        The saved entry is signed. Open it to amend instead.
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void replaceWith(e)}
                        className="text-[13px] font-medium text-red-700 underline underline-offset-2 hover:text-red-900"
                      >
                        Replace it with this one
                      </button>
                    )}
                  </span>
                </>
              ) : (
                <>
                  {e.syncError && <span className="text-[13px] text-red-700">{e.syncError}</span>}
                  <span className="mt-0.5 flex gap-4">
                    <button
                      type="button"
                      onClick={() => void repo.retryOne(e.id)}
                      className="text-[13px] font-medium text-red-700 underline underline-offset-2 hover:text-red-900"
                    >
                      Retry
                    </button>
                    <button
                      type="button"
                      onClick={() => void repo.discardLocal(e.id)}
                      className="text-[13px] font-medium text-red-700 underline underline-offset-2 hover:text-red-900"
                    >
                      Discard
                    </button>
                  </span>
                </>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
