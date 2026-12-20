import type { EntryRow } from "../api";

/**
 * Signature state of a logbook entry, the same tag everywhere (overview,
 * logbook, entry detail): Signed / Sign-off required / Open / Deleted.
 * Manager's status rule: square 3px chip, colour always paired with a word.
 */
export function EntryStatus({
  entry,
}: {
  entry: Pick<EntryRow, "voided" | "voided_at" | "locked" | "content" | "syncStatus">;
}) {
  // Offline-sync state takes precedence for an entry logged on this device: its
  // primary status is whether it has reached the server yet.
  if (entry.syncStatus === "error") return <Chip tone="danger">Not synced</Chip>;
  if (entry.syncStatus === "pending") return <Chip tone="warning">Pending sync</Chip>;
  if (entry.voided) {
    return <Chip tone="neutral">Deleted{entry.voided_at ? ` ${entry.voided_at.slice(0, 10)}` : ""}</Chip>;
  }
  if (entry.locked) return <Chip tone="success">Signed</Chip>;
  if (entry.content.columns?.signatureRequired) return <Chip tone="warning">Sign-off required</Chip>;
  return <Chip tone="neutral">Open</Chip>;
}

function Chip({ tone, children }: { tone: "success" | "warning" | "neutral" | "danger"; children: React.ReactNode }) {
  const cls =
    tone === "success"
      ? "border-green-200 bg-green-100 text-green-700"
      : tone === "warning"
        ? "border-amber-200 bg-amber-100 text-amber-700"
        : tone === "danger"
          ? "border-red-200 bg-red-50 text-red-700"
          : "border-rule bg-paper-2 text-ink-2";
  return (
    <span className={`inline-flex items-center whitespace-nowrap rounded-[3px] border px-1.5 py-px text-[11px] font-medium ${cls}`}>
      {children}
    </span>
  );
}
