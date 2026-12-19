import type { ReactNode } from "react";
import type { EntryContent } from "../api";
import { attributeChipSuffix } from "../lib/attributeDisplay";
import {
  ATTRIBUTE_LABELS,
  CATEGORY_LABELS,
  FUNCTION_LABELS,
  INSTRUCTOR_POSITION_LABELS,
  LAUNCH_METHOD_LABELS,
  OPERATING_ROLE_LABELS,
} from "../labels";

function hhmm(v: unknown): string {
  const m = Number(v ?? 0);
  if (!Number.isFinite(m) || m <= 0) return "00:00";
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

function timeOf(iso: unknown, local = false): string {
  const s = typeof iso === "string" ? iso : "";
  return s.length >= 16 ? `${s.slice(11, 16)}${local ? "L" : "Z"}` : "";
}

/**
 * The complete content of one logbook entry, as a signer must see it before
 * countersigning: aircraft, route and times, every time column (function
 * times, night, IFR), landings, function, attributes and remarks.
 */
export function EntryContentSummary({ content }: { content: EntryContent }) {
  const c = content;
  const cols = c.columns;
  const local = Boolean(cols?.timesLocal);
  return (
    <div className="space-y-3 text-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-semibold tabular-nums">{cols?.date ?? ""}</span>
        <span className="text-ink-2">
          {cols?.fstd
            ? `FSTD ${cols.fstd.deviceType} (${cols.fstd.qualificationNumber})`
            : `${c.aircraft?.makeModelVariant ?? ""}${c.aircraft?.registration ? ` (${c.aircraft.registration})` : ""}`}
        </span>
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
        <Item label="Category" value={CATEGORY_LABELS[cols?.category ?? ""] ?? cols?.category} />
        <Item label="Name PIC" value={c.picName} />
        <Item mono label="From" value={cols?.departurePlaceName ? `${cols.departurePlace} (${cols.departurePlaceName})` : cols?.departurePlace} />
        <Item mono label="To" value={cols?.arrivalPlaceName ? `${cols.arrivalPlace} (${cols.arrivalPlaceName})` : cols?.arrivalPlace} />
        <Item label="Departure" value={timeOf(cols?.departureTime, local)} />
        <Item label="Arrival" value={timeOf(cols?.arrivalTime, local)} />
        <Item label="Total time" value={hhmm(cols?.total)} />
        <Item label="Single-engine" value={hhmm(cols?.singleEngine)} />
        <Item label="Multi-engine" value={hhmm(cols?.multiEngine)} />
        <Item label="Multi-pilot" value={hhmm(cols?.multiPilot)} />
        <Item label="PIC" value={hhmm(cols?.pic)} />
        <Item label="Co-pilot" value={hhmm(cols?.coPilot)} />
        <Item label="Dual" value={hhmm(cols?.dual)} />
        <Item label="Instructor" value={hhmm(cols?.instructor)} />
        <Item label="Night" value={hhmm(cols?.night)} />
        <Item label="IFR" value={hhmm(cols?.ifr)} />
        <Item label="Landings day / night" value={`${cols?.dayLandings ?? 0} / ${cols?.nightLandings ?? 0}`} />
        <Item label="Pilot function" value={FUNCTION_LABELS[c.function?.primary ?? ""] ?? c.function?.primary} />
        <Item label="Operating role" value={OPERATING_ROLE_LABELS[cols?.operatingRole ?? ""]} />
        <Item label="Instructor seat" value={INSTRUCTOR_POSITION_LABELS[cols?.instructorPosition ?? ""]} />
        <Item label="Launch method" value={LAUNCH_METHOD_LABELS[cols?.launchMethod ?? ""]} />
        {c.function?.primary === "SAFETY_PILOT" ? <Item label="Took control" value={c.function?.tookControl ? "Yes" : "No"} /> : null}
        {cols?.isMultiFlight ? <Item label="Flight type" value="Series of flights" /> : null}
        {cols?.fstd ? <Item label="FSTD session" value={hhmm(cols.fstd.totalMinutes)} /> : null}
      </dl>
      {cols?.attributes && cols.attributes.length > 0 && (
        <div>
          <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-ink-3">Attributes</div>
          <div className="flex flex-wrap gap-1.5">
            {cols.attributes.map((a) => (
              <span key={a} className="rounded-[3px] border border-rule bg-paper-2 px-1.5 py-px text-xs text-ink-2">
                {ATTRIBUTE_LABELS[a] ?? a}
                {attributeChipSuffix(a, cols)}
              </span>
            ))}
          </div>
        </div>
      )}
      <p className="break-words border-t border-rule pt-2 text-ink">
        <span className="font-medium">Remarks:</span> {c.remarks?.trim() ? c.remarks : "—"}
      </p>
    </div>
  );
}

function Item({ label, value, mono }: { label: string; value: ReactNode; mono?: boolean }) {
  if (value === null || value === undefined || value === "") return null;
  return (
    <div className="min-w-0">
      <dt className="text-[11px] font-semibold uppercase tracking-wider text-ink-3">{label}</dt>
      <dd className={`break-words text-ink ${mono ? "font-mono text-[13px]" : "tabular-nums"}`}>{value}</dd>
    </div>
  );
}
