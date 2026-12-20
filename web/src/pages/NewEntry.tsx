import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import * as api from "../api";
import { repo, ref } from "../lib/offline";
import { useAuth } from "../auth";
import { Button, Field, NumberStepperField, Pill, Select } from "../components/ui";
import { SEVERE_SKEW_MS, useClockSkew } from "../lib/clockSkew";
import { spansTwilight, zonedWallClockToUtc } from "../lib/twilight";
import { CATEGORY_LABELS } from "../labels";
import { ATTR_SPEC, type AttrCategory, type AttrGroup, type AttrItem } from "../lib/attributesSpec";
import { SimulatorSession } from "./SimulatorSession";

// The new-entry category chooser: the four flight categories plus the simulator
// session, which has its own form.
const ENTRY_CATEGORIES = ["AEROPLANE", "HELICOPTER", "SAILPLANE", "BALLOON"] as const;

// The flight form is presented as a step wizard (left rail + one section at a
// time). The same fields as before, just grouped into these ordered steps.
const WIZARD_STEPS = ["Aircraft", "Route & times", "Crew & rules", "Endorsements", "Remarks"] as const;

/** A clean, spaced card that groups related fields. The whole form is a short
 * stack of these, so it reads well on a phone: a title bar (with an optional
 * right-aligned badge) above a padded body. */
function FormCard({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-md border border-rule bg-surface p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-slate-800">{title}</h2>
        {right}
      </div>
      {children}
    </section>
  );
}

/** 24-hour HH:MM clock-time input (no native AM/PM picker). Four typed digits
 * get an automatic colon; the stored value stays the plain "HH:MM" string. */
function TimeField({ label, value, onChange, action, error, onBlur, suffix }: { label: string; value: string; onChange: (v: string) => void; action?: ReactNode; error?: string; onBlur?: () => void; suffix?: string }) {
  return (
    <div>
      <div className="mb-1 flex h-4 items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-ink-2">{label}</span>
        {action}
      </div>
      <div className="relative">
        <input
          aria-label={suffix ? `${label} (${suffix})` : label}
          aria-invalid={error ? true : undefined}
          inputMode="numeric"
          maxLength={5}
          placeholder="HH:MM"
          value={value}
          onBlur={onBlur}
          onChange={(e) => {
            let c = e.target.value.replace(/[^0-9:]/g, "");
            if (c.length === 4 && !c.includes(":")) c = `${c.slice(0, 2)}:${c.slice(2)}`;
            onChange(c);
          }}
          className={`block min-h-[2.25rem] w-full rounded-md border bg-surface px-2.5 text-left text-sm font-mono tabular-nums tracking-wider outline-none transition placeholder:text-slate-400 focus:ring-2 ${suffix ? "pr-14" : ""} ${
            error ? "border-rose-400 focus:border-rose-500 focus:ring-rose-500/30" : "border-slate-200 focus:border-brand-500 focus:ring-brand-500/20"
          }`}
        />
        {suffix && (
          <span className="pointer-events-none absolute inset-y-0 right-2.5 flex items-center font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            {suffix}
          </span>
        )}
      </div>
      {error && <p className="mt-1 text-xs text-rose-600">{error}</p>}
    </div>
  );
}

const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** ISO "YYYY-MM-DD" -> unambiguous "DD MMM YYYY" (e.g. "12 Nov 2026"). */
function formatDMY(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return "";
  const mon = MONTHS_SHORT[Number(m[2]) - 1] ?? m[2]!;
  return `${m[3]!} ${mon} ${m[1]!}`;
}

function CalendarIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0 text-slate-400" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="4" width="18" height="18" rx="2" />
      <path d="M16 2v4M8 2v4M3 10h18" />
    </svg>
  );
}

/**
 * Date-of-flight picker. A native <input type="date"> (so the OS date picker and
 * numeric entry work) lies transparently over a custom display showing the date
 * as "DD MMM YYYY" with a calendar glyph, and a muted placeholder when empty.
 * The stored value stays the plain ISO "YYYY-MM-DD" string.
 */
function DateField({ value, max, onChange, error, onBlur }: { value: string; max: string; onChange: (v: string) => void; error?: string; onBlur?: () => void }) {
  const isToday = value !== "" && value === max;
  const display = formatDMY(value);
  return (
    <div>
      <div className="mb-1 flex h-4 items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-ink-2">Date of flight</span>
        {value !== "" && !isToday && (
          <button
            type="button"
            onClick={() => onChange(max)}
            className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium leading-none text-slate-600 hover:bg-slate-200"
          >
            Today
          </button>
        )}
      </div>
      <div className="relative">
        <input
          type="date"
          aria-label="Date of flight"
          aria-invalid={error ? true : undefined}
          max={max}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onBlur={onBlur}
          required
          className="peer absolute inset-0 h-full w-full cursor-pointer opacity-0"
        />
        <div
          className={`pointer-events-none flex min-h-[2.25rem] items-center justify-between rounded-md border bg-surface px-2.5 text-sm transition peer-focus:ring-2 ${
            error ? "border-rose-400 peer-focus:border-rose-500 peer-focus:ring-rose-500/30" : "border-slate-200 peer-focus:border-brand-500 peer-focus:ring-brand-500/20"
          }`}
        >
          <span className={`font-mono tabular-nums ${value ? "text-slate-800" : "text-slate-400"}`}>{display || "DD MMM YYYY"}</span>
          <CalendarIcon />
        </div>
      </div>
      {error && <p className="mt-1 text-xs text-rose-600">{error}</p>}
    </div>
  );
}

/** "a"/"an" for a category label, so the prominent messages read correctly. */
const indefinite = (label: string) => (/^[aeiou]/i.test(label) ? "an" : "a");

/** One pill in the category chooser at the top of the page. */
function CategoryTab({
  active,
  disabled,
  label,
  onClick,
}: {
  active: boolean;
  disabled?: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={active}
      className={`rounded px-3.5 py-1.5 text-sm font-medium transition ${
        disabled
          ? "cursor-not-allowed text-slate-400"
          : active
            ? "bg-brand-600 text-white shadow-sm"
            : "text-slate-600 hover:bg-surface hover:text-slate-900"
      }`}
    >
      {label}
    </button>
  );
}

/** A small "i" badge that reveals a styled note on hover or focus. */
/* ────────────────────────── Attributes section ────────────────────────── */

function specGroupItems(g: AttrGroup): AttrItem[] {
  return [...(g.items ?? []), ...(g.subs ?? []).flatMap((s) => s.items)];
}

function specForCategory(category: string): AttrGroup[] {
  return ATTR_SPEC[(category as AttrCategory)]?.groups ?? [];
}

function visibleKeysForCategory(category: string): Set<string> {
  const out = new Set<string>();
  for (const g of specForCategory(category)) for (const it of specGroupItems(g)) out.add(it.key);
  return out;
}

function AttrSeg<T extends string>({ value, onChange, options }: { value: T | undefined; onChange: (v: T) => void; options: ReadonlyArray<{ value: string; label: string }> }) {
  return (
    <span className="inline-flex overflow-hidden rounded-md border border-slate-300 text-xs font-semibold">
      {options.map((opt, i) => {
        const active = value === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            onClick={() => onChange(opt.value as T)}
            aria-pressed={active}
            className={`px-3 py-1.5 transition ${i > 0 ? "border-l border-slate-300" : ""} ${active ? "bg-brand-600 text-white" : "bg-surface text-slate-700 hover:bg-slate-50"}`}
          >
            {opt.label}
          </button>
        );
      })}
    </span>
  );
}

function AttrTimeInput({ value, onChange, placeholder = "HH:MM" }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <input
      type="text"
      inputMode="numeric"
      value={value}
      onChange={(e) => onChange(autoFormatHHMM(e.target.value))}
      placeholder={placeholder}
      className="block min-h-[2.25rem] w-32 rounded-md border border-slate-200 bg-surface px-2.5 text-left text-sm font-mono tabular-nums tracking-wider outline-none transition placeholder:text-slate-400 focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20"
    />
  );
}

function AttrTextInput({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <input
      type="text"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      className="block min-h-[2.25rem] w-full rounded-md border border-slate-200 bg-surface px-2.5 text-sm outline-none transition placeholder:text-slate-400 focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20"
    />
  );
}

interface AttributesSectionProps {
  category: string;
  attributes: string[];
  details: api.AttributeDetails;
  launchMethod: string;
  balloonFlightType: string;
  seriesTimeHHMM: string;
  seriesExceeds: boolean;
  computedBlockMinutes: number;
  onToggleAttr: (key: string) => void;
  onSetDetail: <K extends keyof api.AttributeDetails>(field: K, value: api.AttributeDetails[K]) => void;
  onSetSeries: (v: string) => void;
  onSetLaunch: (v: string) => void;
  onSetBalloonType: (v: string) => void;
  /** Whether the tag-picker bottom sheet is open. */
  open: boolean;
  onOpenChange: (v: boolean) => void;
}

/**
 * Endorsements & tags. The card shows the flight's current tags: simple ones as
 * dismissible pills, and parameterised ones (a count, a segmented choice, a
 * comment, an HH:MM) each as a rounded inset row carrying its own control — never
 * duplicated as both a pill and a row. "Add endorsement / tag" opens a bottom
 * sheet with the full category picker; the sheet offers every tag the category
 * allows and closes with "Done". No tag or its data is lost.
 */
function AttributesSection(p: AttributesSectionProps) {
  const groups = specForCategory(p.category);
  if (groups.length === 0) return null;
  const ctx = { launchMethod: p.launchMethod, balloonFlightType: p.balloonFlightType, seriesTimeHHMM: p.seriesTimeHHMM };

  const isOn = (item: AttrItem) => {
    if (item.entryToggle) {
      const v = item.entryToggle.field === "balloonFlightType" ? p.balloonFlightType : "";
      return v === item.entryToggle.whenValue;
    }
    return p.attributes.includes(item.key);
  };
  const toggle = (item: AttrItem) => {
    if (item.entryToggle && item.entryToggle.field === "balloonFlightType") {
      p.onSetBalloonType(isOn(item) ? "FREE" : item.entryToggle.whenValue);
      return;
    }
    const turningOn = !isOn(item);
    p.onToggleAttr(item.key);
    // A counter tag starts at 1, never blank, when first switched on.
    if (turningOn && item.input?.kind === "count") {
      const field = item.input.field;
      const cur = (p.details as Record<string, unknown>)[field] as number | undefined;
      if (!cur) p.onSetDetail(field as keyof api.AttributeDetails, 1 as api.AttributeDetails[keyof api.AttributeDetails]);
    }
  };

  // Flatten the category spec into labelled rows: one per top-level group, or
  // one per sub-group when a group is subdivided.
  const rows = groups.flatMap((g) =>
    g.subs ? g.subs.map((s) => ({ label: s.title, items: s.items })) : [{ label: g.title, items: g.items ?? [] }],
  );
  const active = rows.flatMap((r) => r.items).filter(isOn);
  const simpleActive = active.filter((it) => !it.input); // dismissible pills
  const paramActive = active.filter((it) => it.input); // inset rows with a control

  return (
    <FormCard
      title="Endorsements & tags"
      right={active.length > 0 ? <Pill tone="blue">{active.length} active</Pill> : undefined}
    >
      <div className="space-y-3">
        {active.length === 0 && (
          <p className="text-sm text-slate-500">No endorsements or training tags on this flight.</p>
        )}

        {simpleActive.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            {simpleActive.map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => toggle(item)}
                title="Remove"
                className="inline-flex items-center gap-1.5 rounded-full border border-brand-200 bg-brand-50 py-1 pl-3 pr-2 text-xs font-medium text-brand-700 hover:bg-brand-100"
              >
                {item.label}
                <span aria-hidden="true" className="text-brand-400">×</span>
              </button>
            ))}
          </div>
        )}

        {paramActive.map((item) => (
          <div key={item.key} className="rounded-md border border-slate-200 bg-slate-50 p-3">
            <div className="mb-2 flex items-start justify-between gap-2">
              <span className="text-sm font-medium text-slate-700">{item.label}</span>
              <button
                type="button"
                onClick={() => toggle(item)}
                aria-label={`Remove ${item.label}`}
                title="Remove"
                className="-mr-1 -mt-0.5 shrink-0 rounded px-1.5 text-base leading-none text-slate-400 hover:bg-slate-200 hover:text-slate-600"
              >
                ×
              </button>
            </div>
            {renderInput(item, p.details, ctx, p.computedBlockMinutes, p.seriesExceeds, p.onSetDetail, p.onSetSeries, p.onSetLaunch)}
          </div>
        ))}

        <button
          type="button"
          onClick={() => p.onOpenChange(true)}
          className="inline-flex items-center gap-1.5 rounded-md border border-dashed border-brand-300 bg-surface px-3 py-2 text-sm font-medium text-brand-700 hover:bg-brand-50"
        >
          <span aria-hidden="true" className="text-base leading-none">+</span>
          Add endorsement / tag
        </button>
      </div>

      {p.open && createPortal(
        <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center" role="dialog" aria-modal="true" aria-label="Add endorsements & tags">
          <button type="button" aria-label="Close" onClick={() => p.onOpenChange(false)} className="absolute inset-0 bg-slate-900/40" />
          <div className="relative z-10 flex max-h-[85vh] w-full flex-col overflow-hidden rounded-t-2xl bg-surface shadow-xl sm:max-w-md sm:rounded-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
              <span className="text-sm font-semibold text-slate-800">Add endorsements &amp; tags</span>
              <button type="button" onClick={() => p.onOpenChange(false)} aria-label="Close" className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600">
                <svg viewBox="0 0 20 20" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M6 6l8 8M14 6l-8 8" strokeLinecap="round" /></svg>
              </button>
            </div>
            <div className="flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 py-4">
              {rows.map((row) => (
                <div key={row.label}>
                  <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">{row.label}</div>
                  <div className="flex flex-wrap gap-1.5">
                    {row.items.map((item) => {
                      const on = isOn(item);
                      return (
                        <button
                          key={item.key}
                          type="button"
                          onClick={() => toggle(item)}
                          aria-pressed={on}
                          title={item.note}
                          className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                            on
                              ? "border-brand-600 bg-brand-600 text-white"
                              : "border-slate-200 bg-surface text-slate-600 hover:border-brand-300 hover:bg-brand-50"
                          }`}
                        >
                          <span aria-hidden="true" className={on ? "text-white/80" : "text-slate-400"}>{on ? "✓" : "+"}</span>
                          {item.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
            <div className="border-t border-slate-200 px-4 py-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)]">
              <button
                type="button"
                onClick={() => p.onOpenChange(false)}
                className="w-full rounded-md bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-brand-700"
              >
                {active.length > 0 ? `Done (${active.length} selected)` : "Done"}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </FormCard>
  );
}

function renderInput(
  item: AttrItem,
  details: api.AttributeDetails,
  ctx: { launchMethod: string; balloonFlightType: string; seriesTimeHHMM: string },
  computedBlockMinutes: number,
  seriesExceeds: boolean,
  onSetDetail: <K extends keyof api.AttributeDetails>(field: K, value: api.AttributeDetails[K]) => void,
  onSetSeries: (v: string) => void,
  onSetLaunch: (v: string) => void,
): ReactNode {
  const input = item.input!;
  if (input.kind === "count") {
    const value = (details as Record<string, unknown>)[input.field] as number | undefined;
    return (
      <NumberStepperField
        label=""
        value={value ?? 0}
        onChange={(v) => onSetDetail(input.field as keyof api.AttributeDetails, v as api.AttributeDetails[keyof api.AttributeDetails])}
      />
    );
  }
  if (input.kind === "time") {
    if (input.entryField) {
      // series-of-flights reduced total time
      return (
        <>
          <AttrTimeInput value={ctx.seriesTimeHHMM} onChange={onSetSeries} />
          <span className={`text-xs ${seriesExceeds ? "text-rose-600" : "text-slate-500"}`}>
            {seriesExceeds
              ? `Cannot exceed calculated ${fmtHHMM(computedBlockMinutes)}.`
              : `reduced total time (calc. ${fmtHHMM(computedBlockMinutes) || "—"})`}
          </span>
        </>
      );
    }
    const minutes = (details as Record<string, unknown>)[input.field] as number | undefined;
    return (
      <>
        <AttrTimeInput
          value={minutes ? fmtHHMM(minutes) : ""}
          onChange={(v) => {
            const mins = parseHHMM(v);
            onSetDetail(input.field as keyof api.AttributeDetails, mins as api.AttributeDetails[keyof api.AttributeDetails]);
          }}
        />
        <span className="text-xs text-slate-500">{input.label}</span>
      </>
    );
  }
  if (input.kind === "segment") {
    if (input.entryField && input.field === "launchMethod") {
      return <AttrSeg value={ctx.launchMethod} onChange={onSetLaunch} options={input.options} />;
    }
    const v = (details as Record<string, unknown>)[input.field] as string | undefined;
    return (
      <AttrSeg
        value={v}
        onChange={(nv) => onSetDetail(input.field as keyof api.AttributeDetails, nv as api.AttributeDetails[keyof api.AttributeDetails])}
        options={input.options}
      />
    );
  }
  if (input.kind === "text") {
    const v = (details as Record<string, unknown>)[input.field] as string | undefined;
    return (
      <AttrTextInput
        value={v ?? ""}
        onChange={(nv) => onSetDetail(input.field as keyof api.AttributeDetails, nv as api.AttributeDetails[keyof api.AttributeDetails])}
        placeholder={input.placeholder ?? "Comment"}
      />
    );
  }
  return null;
}

/**
 * Times are entered as a date plus block-off and block-on times. The pilot
 * chooses UTC or local. UTC is sent with a Z; local is sent as a bare wall-clock
 * value and the server converts it using the aerodrome's timezone (FOCA 2.2.7),
 * always storing UTC. A block-on time at or before block-off rolls to the next
 * day.
 */
type TimeMode = "utc" | "local";

/**
 * UTC times are sent with a Z suffix. Local times are sent as a bare wall-clock
 * value with no zone: the server converts them using the aerodrome's own
 * timezone (from the ICAO code), not this device's timezone.
 */
function toSubmitTime(dateTime: string, mode: TimeMode): string {
  return mode === "utc" ? `${dateTime}:00Z` : `${dateTime}:00`;
}

function nextDay(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** "H:MM"/"HH:MM" to minutes, or 0 when not a valid duration. */
function parseHHMM(s: string): number {
  const m = /^(\d{1,2}):([0-5]?\d)$/.exec(s.trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : 0;
}
function fmtHHMM(min: number): string {
  const n = Math.max(0, Math.round(min));
  return `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;
}
/** Insert the colon as the user types: "0540" -> "05:40", "1240" -> "12:40". */
function autoFormatHHMM(raw: string): string {
  const d = raw.replace(/\D/g, "").slice(0, 4);
  return d.length <= 2 ? d : `${d.slice(0, d.length - 2)}:${d.slice(d.length - 2)}`;
}

function blockMinutes(date: string, start: string, end: string): number {
  const s = new Date(`${date}T${start}:00Z`).getTime();
  let e = new Date(`${date}T${end}:00Z`).getTime();
  if (e <= s) e += 86_400_000;
  return Math.round((e - s) / 60_000);
}

/** Zero-pad a "H:MM"/"HH:MM" time so it parses as a wall clock; passthrough otherwise. */
function padHHMM(t: string): string {
  const m = /^(\d{1,2}):(\d{1,2})$/.exec(t.trim());
  return m ? `${m[1]!.padStart(2, "0")}:${m[2]!.padStart(2, "0")}` : t.trim();
}

/**
 * Block time computed the way the server computes it. For a local-time entry
 * across timezones the naive wall-clock gap is wrong (e.g. Frankfurt 10:00 to
 * Sydney 05:23 next day looks like 19:23 but is really 09:23), so each end is
 * resolved to a true UTC instant through its own aerodrome's IANA timezone
 * before the difference is taken, using the same next-day heuristic for the
 * arrival date that the saved payload uses. UTC-mode entries are already
 * absolute instants, and when either timezone is unknown the server can only
 * treat the wall clock as UTC as well, so both fall back to the plain
 * wall-clock difference. Keeping this in step with the server is what stops a
 * spurious "IFR time must be 0..block time." rejection on the auto-filled IFR
 * time for a cross-timezone flight.
 */
function blockMinutesTz(
  date: string,
  start: string,
  end: string,
  mode: TimeMode,
  depTz: string | null,
  arrTz: string | null,
): number {
  if (mode === "local" && depTz && arrTz) {
    const s = padHHMM(start);
    const e = padHHMM(end);
    const arrDate = e > s ? date : nextDay(date);
    const dep = zonedWallClockToUtc(`${date}T${s}`, depTz);
    const arr = zonedWallClockToUtc(`${arrDate}T${e}`, arrTz);
    if (dep && arr) {
      const minutes = Math.round((arr.getTime() - dep.getTime()) / 60_000);
      if (minutes > 0) return minutes;
    }
  }
  return blockMinutes(date, start, end);
}

/** Debounced ICAO lookup that sets a friendly airport name. Returns a cleanup. */
function resolveAirport(code: string, setName: (n: string | null) => void): () => void {
  if (code.length !== 4) {
    setName(null);
    return () => {};
  }
  const t = setTimeout(async () => {
    try {
      const { airports } = await ref.searchAirports(code);
      const exact = airports.find((a) => a.icao === code);
      setName(exact ? exact.name : "Unknown ICAO code");
    } catch {
      setName(null);
    }
  }, 400);
  return () => clearTimeout(t);
}

type AirportGeo = { coords: { latitude: number; longitude: number }; timezone: string | null } | null;
/** Coordinates and IANA time zone of an aerodrome, fetched on each ICAO change. */
function useAirportGeo(place: string): AirportGeo {
  const [geo, setGeo] = useState<AirportGeo>(null);
  useEffect(() => {
    let cancelled = false;
    const icao = place.trim().toUpperCase();
    if (icao.length !== 4 || icao === "ZZZZ") { setGeo(null); return; }
    ref.findAirport(icao)
      .then((row) => {
        if (cancelled) return;
        setGeo(row && row.latitude != null && row.longitude != null
          ? { coords: { latitude: row.latitude, longitude: row.longitude }, timezone: row.timezone ?? null }
          : null);
      })
      .catch(() => { if (!cancelled) setGeo(null); });
    return () => { cancelled = true; };
  }, [place]);
  return geo;
}

/**
 * Pilot function as one choice. The five primary capacities map straight to the
 * domain `primary`; the instructor/examiner choices map to `primary` plus an
 * `instructorPosition` (Part-FCL: instructor on the pilot seat, jump seat,
 * supervising, or as examiner). Jump-seat time is not loggable as PIC, so it
 * maps to co-pilot. Safety pilot is kept only so an older entry still loads.
 */
type FnOption = {
  key: string;
  label: string;
  primary: "PIC" | "PICUS" | "SPIC" | "CO_PILOT" | "CRUISE_RELIEF" | "DUAL" | "SAFETY_PILOT";
  instructorPosition?: "PILOT_SEAT" | "JUMP_SEAT" | "SUPERVISING" | "EXAMINER";
};

const POWERED_FUNCTIONS: FnOption[] = [
  { key: "PIC", label: "PIC (pilot in command)", primary: "PIC" },
  { key: "PICUS", label: "PICUS (PIC under supervision)", primary: "PICUS" },
  { key: "SPIC", label: "SPIC (student PIC)", primary: "SPIC" },
  { key: "CO_PILOT", label: "Co-pilot (COPI)", primary: "CO_PILOT" },
  { key: "CRUISE_RELIEF", label: "Cruise-relief co-pilot", primary: "CRUISE_RELIEF" },
  { key: "DUAL", label: "Dual", primary: "DUAL" },
  { key: "FI_PILOT_SEAT", label: "Instructor (pilot seat)", primary: "PIC", instructorPosition: "PILOT_SEAT" },
  { key: "FI_JUMP_SEAT", label: "Instructor (jump seat)", primary: "CO_PILOT", instructorPosition: "JUMP_SEAT" },
  { key: "FI_SUPERVISING", label: "Supervising instructor (solo/SPIC - logs no time)", primary: "PIC", instructorPosition: "SUPERVISING" },
  { key: "FE_EXAMINER", label: "Examiner", primary: "PIC", instructorPosition: "EXAMINER" },
];
// Sailplanes use PIC, dual and the instructor/examiner functions (instructor
// time is logged via these, not a separate field). Balloons stay simple.
// (No jump seat: co-pilot time does not exist on a sailplane, AMC1 FCL.050 (b)(2).)
const SAILPLANE_FUNCTIONS: FnOption[] = [
  { key: "PIC", label: "PIC (pilot in command)", primary: "PIC" },
  { key: "DUAL", label: "Dual", primary: "DUAL" },
  { key: "FI_PILOT_SEAT", label: "Instructor (pilot seat)", primary: "PIC", instructorPosition: "PILOT_SEAT" },
  { key: "FI_SUPERVISING", label: "Supervising instructor (solo/SPIC - logs no time)", primary: "PIC", instructorPosition: "SUPERVISING" },
  { key: "FE_EXAMINER", label: "Examiner", primary: "PIC", instructorPosition: "EXAMINER" },
];
const BALLOON_FUNCTIONS: FnOption[] = [
  { key: "PIC", label: "PIC (pilot in command)", primary: "PIC" },
  { key: "DUAL", label: "Dual", primary: "DUAL" },
];
const LEGACY_FUNCTIONS: FnOption[] = [{ key: "SAFETY_PILOT", label: "Safety pilot", primary: "SAFETY_PILOT" }];
const ALL_FUNCTIONS: FnOption[] = [...POWERED_FUNCTIONS, ...LEGACY_FUNCTIONS];

function functionsForCategory(category: string): FnOption[] {
  if (category === "SAILPLANE") return SAILPLANE_FUNCTIONS;
  if (category === "BALLOON") return BALLOON_FUNCTIONS;
  return POWERED_FUNCTIONS;
}

function resolveFunction(key: string): FnOption {
  return ALL_FUNCTIONS.find((o) => o.key === key) ?? POWERED_FUNCTIONS[0]!;
}
/** Reverse-map a stored entry (primary + instructor position) to a single key. */
function functionKey(primary?: string, instructorPosition?: string): string {
  if (instructorPosition) {
    const m = ALL_FUNCTIONS.find((o) => o.instructorPosition === instructorPosition);
    if (m) return m.key;
  }
  return ALL_FUNCTIONS.find((o) => !o.instructorPosition && o.primary === primary)?.key ?? "PIC";
}

const empty = {
  date: "",
  blockStart: "",
  blockEnd: "",
  registration: "",
  makeModelVariant: "",
  engineClass: "SE",
  category: "AEROPLANE",
  multiPilot: false,
  crewSize: 2,
  departurePlace: "",
  arrivalPlace: "",
  departurePlaceName: "",
  arrivalPlaceName: "",
  pilotFunction: "PIC",
  tookControl: false,
  timeInControl: "",
  operatingRole: "",
  flightRules: "VFR",
  ifrTime: "",
  launchMethod: "",
  balloonFlightType: "",
  balloonGroup: "",
  inflations: 1,
  seriesTime: "",
  landings: 1,
  // Separate day/night counts, used when the flight crosses civil twilight at
  // the arrival aerodrome. When the form is in the single-input mode these
  // are not read; on submit `landings` is what the server sees.
  dayLandings: 1,
  nightLandings: 0,
  picName: "SELF",
  remarks: "",
  attributes: [] as string[],
  attrDetails: {} as api.AttributeDetails,
};

/** Reverse-map a stored entry's content into the form fields, for editing. */
function fromContent(c: api.EntryContent): typeof empty {
  const cols = c.columns;
  const t = (iso: string | undefined) => (iso && iso.length >= 16 ? iso.slice(11, 16) : "");
  return {
    date: cols?.date ?? "",
    blockStart: t(cols?.departureTime),
    blockEnd: t(cols?.arrivalTime),
    registration: c.aircraft?.registration ?? "",
    makeModelVariant: c.aircraft?.makeModelVariant ?? "",
    engineClass: c.aircraft?.engineClass ?? ((cols?.multiEngine ?? 0) > 0 ? "ME" : "SE"),
    category: c.aircraft?.category ?? cols?.category ?? "AEROPLANE",
    multiPilot: c.aircraft?.multiPilot ?? ((cols?.multiPilot ?? 0) > 0),
    crewSize: cols?.crewSize ?? 2,
    departurePlace: cols?.departurePlace ?? "",
    arrivalPlace: cols?.arrivalPlace ?? "",
    departurePlaceName: cols?.departurePlaceName ?? "",
    arrivalPlaceName: cols?.arrivalPlaceName ?? "",
    pilotFunction: functionKey(c.function?.primary, c.columns?.instructorPosition),
    tookControl: c.function?.tookControl ?? false,
    timeInControl: c.function?.timeInControl ? fmtHHMM(c.function.timeInControl) : "",
    operatingRole: cols?.operatingRole ?? "",
    flightRules: (cols?.attributes ?? []).includes("yz_flight")
      ? "MIXED"
      : (cols?.ifr ?? 0) > 0 ? "IFR" : "VFR",
    ifrTime: cols?.ifr ? fmtHHMM(cols.ifr) : "",
    launchMethod: cols?.launchMethod ?? "",
    balloonFlightType: cols?.balloonFlightType ?? "",
    balloonGroup: c.aircraft?.balloonGroup ?? "",
    inflations: cols?.inflations ?? 1,
    seriesTime: cols?.flightTimeMinutes ? fmtHHMM(cols.flightTimeMinutes) : "",
    landings: (cols?.dayLandings ?? 0) + (cols?.nightLandings ?? 0),
    dayLandings: cols?.dayLandings ?? 0,
    nightLandings: cols?.nightLandings ?? 0,
    picName: c.picName ?? "SELF",
    remarks: c.remarks ?? "",
    attributes: migrateLegacyAttributes(cols?.attributes ?? [], cols?.attributeDetails),
    attrDetails: migrateLegacyDetails(cols?.attributes ?? [], cols?.attributeDetails),
  };
}

/**
 * Older entries stored a single HESLO (or HEC) operation as `heslo` plus
 * `hesloLevel` + `hoistCycles`. The new model has one attribute per level
 * (`heslo_1` ... `heslo_4` and `hec_1`, `hec_2`) carrying its own cycle count.
 * Migrate on read so old entries open in the new UI without surprises.
 */
function migrateLegacyAttributes(attrs: string[], d?: api.AttributeDetails): string[] {
  if (!d) return [...attrs];
  const out = new Set(attrs);
  if (out.has("heslo") && d.hesloLevel) {
    out.delete("heslo");
    out.add(`heslo_${d.hesloLevel}`);
  }
  if (out.has("hec") && d.hecLevel) {
    out.delete("hec");
    out.add(`hec_${d.hecLevel}`);
  }
  return Array.from(out);
}

function migrateLegacyDetails(attrs: string[], d?: api.AttributeDetails): api.AttributeDetails {
  const out: api.AttributeDetails = { ...(d ?? {}) };
  if (attrs.includes("heslo") && d?.hesloLevel) {
    const k = `heslo${d.hesloLevel}Cycles` as keyof api.AttributeDetails;
    if (d.hoistCycles && !(out as Record<string, unknown>)[k]) {
      (out as Record<string, unknown>)[k] = d.hoistCycles;
    }
  }
  if (attrs.includes("hec") && d?.hecLevel) {
    const k = `hec${d.hecLevel}Cycles` as keyof api.AttributeDetails;
    if (d.hoistCycles && !(out as Record<string, unknown>)[k]) {
      (out as Record<string, unknown>)[k] = d.hoistCycles;
    }
  }
  delete out.hesloLevel;
  delete out.hecLevel;
  delete out.hoistCycles;
  return out;
}

/**
 * A select rendered as a full-width trigger (styled like the other dropdowns)
 * that opens a bottom-sheet picker, so a long regulated option list is chosen
 * with one tap on mobile instead of a cramped native popover. Option labels are
 * passed through verbatim.
 */
function BottomSheetSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: ReadonlyArray<{ value: string; label: string }>;
  onChange: (v: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const current = options.find((o) => o.value === value);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);
  return (
    <div>
      <label className="mb-1 block text-[11px] font-semibold uppercase tracking-wider text-slate-500">{label}</label>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex min-h-[2.25rem] w-full items-center justify-between gap-2 rounded-md border border-slate-200 bg-surface px-2.5 text-left text-sm outline-none transition placeholder:text-slate-400 focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20"
      >
        <span className="truncate text-slate-800">{current?.label ?? "Select…"}</span>
        <svg viewBox="0 0 20 20" className="h-4 w-4 shrink-0 text-slate-500" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <path d="M6 8l4 4 4-4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && createPortal(
        <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center" role="dialog" aria-modal="true" aria-label={label}>
          <button type="button" aria-label="Close" onClick={() => setOpen(false)} className="absolute inset-0 bg-slate-900/40" />
          <div className="relative z-10 flex max-h-[80vh] w-full flex-col overflow-hidden rounded-t-2xl bg-surface shadow-xl sm:max-w-sm sm:rounded-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
              <span className="text-sm font-semibold text-slate-800">{label}</span>
              <button type="button" onClick={() => setOpen(false)} className="rounded px-2 py-1 text-sm font-medium text-slate-500 hover:bg-slate-100">Close</button>
            </div>
            <ul className="overflow-y-auto overscroll-contain pb-[env(safe-area-inset-bottom)]">
              {options.map((o) => {
                const active = o.value === value;
                return (
                  <li key={o.value}>
                    <button
                      type="button"
                      onClick={() => { onChange(o.value); setOpen(false); }}
                      className={`flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-sm hover:bg-slate-50 ${active ? "font-semibold text-brand-700" : "text-slate-700"}`}
                    >
                      <span>{o.label}</span>
                      {active && (
                        <svg viewBox="0 0 20 20" className="h-4 w-4 shrink-0 text-brand-600" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                          <path d="M5 10l3 3 7-7" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

export function NewEntry() {
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();
  const { id: editId } = useParams();
  const editing = Boolean(editId);
  // A wildly wrong system clock would otherwise pre-fill the "now" defaults
  // (today's date, the current time) with junk. We let editing through because
  // those forms load times from the existing entry rather than from new Date().
  const clockSkew = useClockSkew();
  const clockBlocked = !editing && Math.abs(clockSkew) >= SEVERE_SKEW_MS;
  // A simulator session is reached from the same chooser but uses a separate
  // form; an existing flight is never converted into one.
  const [simulator, setSimulator] = useState(!editing && Boolean((location.state as { simulator?: boolean } | null)?.simulator));
  const [f, setF] = useState(empty);
  const [timeMode, setTimeMode] = useState<TimeMode>("utc");
  const [reason, setReason] = useState("");
  const [loadingEntry, setLoadingEntry] = useState(editing);
  const [editLocked, setEditLocked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [aircraftMsg, setAircraftMsg] = useState<string | null>(null);
  // True while a registration lookup is in flight (through the debounce and the
  // request), so the field can show a spinner and a "looking up" hint. The
  // lookup can take a few seconds; without this the field sits silent until the
  // result lands and the pilot can't tell it is working.
  const [aircraftLookingUp, setAircraftLookingUp] = useState(false);
  // The categories the looked-up registration may be logged under (more than one
  // for a motor-glider, which is an aeroplane or a sailplane).
  const [regAllowed, setRegAllowed] = useState<string[]>([]);
  const [depName, setDepName] = useState<string | null>(null);
  const [arrName, setArrName] = useState<string | null>(null);
  // The endorsements/tags picker is collapsed by default; only active tags and
  // their value inputs show until the pilot opens it to add one.
  const [tagsOpen, setTagsOpen] = useState(false);
  // Whether the looked-up aircraft's model/engine summary is expanded for manual
  // editing (the "Edit" affordance on the summary line).
  const [editAircraft, setEditAircraft] = useState(false);
  // Which wizard step is shown (1-based, see WIZARD_STEPS).
  const [step, setStep] = useState(1);
  // Inline validation: a field's error shows once it has been blurred
  // (`touched`) or once the pilot tries to advance/save (`showErrors`), and
  // clears live as it is corrected — no waiting for the save round-trip.
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [showErrors, setShowErrors] = useState(false);
  // Set true by the "Save & Next" button just before submit, so a successful
  // save re-opens a fresh form (carrying the aircraft and pilot) instead of
  // navigating away.
  const saveNext = useRef(false);

  useEffect(() => {
    if (!editId) return;
    api
      .getEntry(editId)
      .then((e) => {
        if (e.current?.content) setF(fromContent(e.current.content));
        setEditLocked(Boolean(e.current?.locked));
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Could not load the entry."))
      .finally(() => setLoadingEntry(false));
  }, [editId]);

  function set<K extends keyof typeof f>(k: K, v: (typeof f)[K]) {
    setF((prev) => ({ ...prev, [k]: v }));
  }

  function toggleAttr(key: string) {
    setF((prev) => ({
      ...prev,
      attributes: prev.attributes.includes(key)
        ? prev.attributes.filter((a) => a !== key)
        : [...prev.attributes, key],
    }));
  }

  // Swap departure and arrival (place and resolved name) in one tap.
  function swapPlaces() {
    setF((prev) => ({
      ...prev,
      departurePlace: prev.arrivalPlace,
      arrivalPlace: prev.departurePlace,
      departurePlaceName: prev.arrivalPlaceName,
      arrivalPlaceName: prev.departurePlaceName,
    }));
  }

  const has = (key: string) => f.attributes.includes(key);
  const isSeries = has("series_of_flights");

  // Departure and arrival aerodrome geo (coords + IANA timezone), resolved
  // offline-first. Declared before computedBlock so block time is computed the
  // way the server does for a cross-timezone local-time entry, and reused by the
  // civil-twilight split below.
  const departureAirport = useAirportGeo(f.departurePlace);
  const arrivalAirport = useAirportGeo(f.arrivalPlace);
  // Calculated flight time from the block times. Used as the ceiling for a
  // series of flights (which may only be logged with a reduced time) and to
  // auto-fill the IFR time, so it must match the block time the server stores:
  // timezone-aware once both aerodromes resolve (see blockMinutesTz).
  const computedBlock = f.blockStart && f.blockEnd
    ? blockMinutesTz(
        f.date || "1970-01-01",
        f.blockStart,
        f.blockEnd,
        timeMode,
        departureAirport?.timezone ?? null,
        arrivalAirport?.timezone ?? null,
      )
    : 0;
  // Arrival earlier than departure => the flight crossed midnight (next-day
  // arrival); surfaced as a "+1d" badge on the block-on field.
  const overnight = (() => {
    const toMin = (s: string) => {
      const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
      return m ? Number(m[1]) * 60 + Number(m[2]) : null;
    };
    const a = toMin(f.blockStart);
    const b = toMin(f.blockEnd);
    return a !== null && b !== null && b < a;
  })();

  // The automatically calculated loggable time: the block time with the
  // augmented-crew share (2/3 for three pilots, 1/2 for four) applied. This is
  // the ceiling the pilot may reduce below, either for a series of flights or an
  // augmented-crew operation (FOCA 2.3.5).
  const crewShareLogged =
    f.crewSize === 3 ? Math.round((computedBlock * 2) / 3)
    : f.crewSize === 4 ? Math.round(computedBlock / 2)
    : computedBlock;
  const canReduceTime = isSeries || f.crewSize > 2;

  // Civil-twilight detection: if the flight contains both day and night
  // minutes along its route (same per-minute great-circle sampling as the
  // server), the landings field splits into day and night inputs so the pilot
  // can record intermediate landings accurately. Uses the departure and arrival
  // aerodromes resolved above (departureAirport / arrivalAirport).
  const splitLandings = (() => {
    if (!arrivalAirport && !departureAirport) return false;
    if (!f.blockStart || !f.blockEnd || !f.date) return false;
    const arrDate = f.blockEnd > f.blockStart ? f.date : nextDay(f.date);
    // Local-mode entries are wall-clock at each aerodrome: the departure time
    // converts through the departure zone, the arrival time through the
    // arrival zone (as the server does). UTC-mode entries are absolute.
    let dep: Date | null;
    let arr: Date | null;
    if (timeMode === "local") {
      if (!departureAirport?.timezone || !arrivalAirport?.timezone) return false;
      dep = zonedWallClockToUtc(`${f.date}T${f.blockStart}`, departureAirport.timezone);
      arr = zonedWallClockToUtc(`${arrDate}T${f.blockEnd}`, arrivalAirport.timezone);
    } else {
      dep = new Date(`${f.date}T${f.blockStart}:00Z`);
      arr = new Date(`${arrDate}T${f.blockEnd}:00Z`);
    }
    if (!dep || !arr || Number.isNaN(dep.getTime()) || Number.isNaN(arr.getTime())) return false;
    return spansTwilight(dep, arr, departureAirport?.coords, arrivalAirport?.coords);
  })();
  // Keep day+night in sync with the single-input total when toggling modes.
  useEffect(() => {
    if (splitLandings) {
      // entering split mode: seed from the single total if both sub-fields are empty
      if (f.dayLandings === 0 && f.nightLandings === 0 && f.landings > 0) {
        setF((prev) => ({ ...prev, dayLandings: prev.landings, nightLandings: 0 }));
      }
    } else {
      // leaving split mode: collapse to the single total
      const total = (f.dayLandings || 0) + (f.nightLandings || 0);
      if (total !== f.landings) setF((prev) => ({ ...prev, landings: total }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [splitLandings]);
  // The entered series time, in minutes; extending beyond the calculated block
  // time is not allowed and is flagged rather than silently clamped.
  const seriesMinutes = parseHHMM(f.seriesTime);
  const seriesExceeds = canReduceTime && crewShareLogged > 0 && seriesMinutes > crewShareLogged;
  // Prefill the editable logged time (HH:MM) with the calculated time when it is
  // empty; the pilot may then reduce it (series of flights, or augmented crew).
  useEffect(() => {
    if (canReduceTime && crewShareLogged > 0 && parseHHMM(f.seriesTime) === 0) set("seriesTime", fmtHHMM(crewShareLogged));
  }, [canReduceTime, crewShareLogged]);

  // Only the attributes that apply to the chosen category. Sailplanes use a
  // strict whitelist; other categories use the per-attribute restrictions
  // (launch/cloud are sailplane-only, HESLO/HEC helicopter-only).
  // When the category changes, drop any selected attribute that no longer
  // applies, so the entry does not carry (and the server does not reject) one.
  useEffect(() => {
    const visible = visibleKeysForCategory(f.category);
    if (f.attributes.some((k) => !visible.has(k))) {
      setF((prev) => ({ ...prev, attributes: prev.attributes.filter((k) => visible.has(k)) }));
    }
  }, [f.category]);

  function buildAttributeDetails(): api.AttributeDetails | null {
    // Keep only fields whose attribute is currently selected, so unticking a
    // chip cleanly removes its data from the entry.
    const d = { ...f.attrDetails };
    if (!has("mountain_landings")) {
      delete d.mountainLandingGear;
      delete d.mountainLandings;
    }
    if (!has("mountain_landing_official")) delete d.mountainLandingsOfficial;
    if (!has("mountain_landing_2000")) delete d.mountainLandingsAbove2000;
    if (!has("mountain_landing_2700")) delete d.mountainLandingsAbove2700;
    if (!has("hdf")) delete d.hdfTakeoffs;
    if (!has("nvis")) delete d.nvisMinutes;
    if (!has("go_around")) delete d.goArounds;
    if (!has("touch_and_go")) delete d.touchAndGo;
    if (!has("heslo_1")) delete d.heslo1Cycles;
    if (!has("heslo_2")) delete d.heslo2Cycles;
    if (!has("heslo_3")) delete d.heslo3Cycles;
    if (!has("heslo_4")) delete d.heslo4Cycles;
    if (!has("hec_1")) delete d.hec1Cycles;
    if (!has("hec_2")) delete d.hec2Cycles;
    if (!has("hho")) delete d.hhoCycles;
    if (!has("aerobatic_privilege")) delete d.aerobaticLevel;
    if (!has("skill_test")) delete d.skillTestComment;
    if (!has("proficiency_check")) delete d.proficiencyCheckComment;
    if (!has("licence_proficiency_check")) delete d.licenceProficiencyCheckComment;
    if (!has("language_proficiency_check")) delete d.languageProficiencyComment;
    if (!has("aoc")) delete d.aocComment;
    if (!has("demo_flight")) delete d.demoFlightComment;
    return Object.keys(d).length > 0 ? d : null;
  }

  /** Update a nested attribute-detail field. */
  function setDetail<K extends keyof api.AttributeDetails>(field: K, value: api.AttributeDetails[K]) {
    setF((prev) => {
      const next: api.AttributeDetails = { ...prev.attrDetails };
      if (value === undefined || value === "" || value === 0) delete next[field];
      else next[field] = value;
      return { ...prev, attrDetails: next };
    });
  }

  // The model last auto-filled from a lookup, so it can be cleared again if the
  // registration is removed (but a model the pilot typed is left alone).
  const autofilledModel = useRef<string | null>(null);
  // Auto-fill aircraft details a moment after the registration stops changing.
  const reg = f.registration.trim().toUpperCase();
  useEffect(() => {
    if (reg.length < 2) {
      setAircraftLookingUp(false);
      setAircraftMsg(null);
      setRegAllowed([]);
      setF((prev) =>
        prev.makeModelVariant && prev.makeModelVariant === autofilledModel.current
          ? { ...prev, makeModelVariant: "" }
          : prev,
      );
      autofilledModel.current = null;
      return;
    }
    // Show the in-progress state right away (through the debounce and the
    // request), and tear it down if the registration changes mid-lookup so a
    // stale response can never overwrite a newer one.
    let cancelled = false;
    setAircraftLookingUp(true);
    const t = setTimeout(async () => {
      try {
        const { match, subtype, allowedCategories } = await ref.lookupAircraft(reg);
        if (cancelled) return;
        if (match) {
          const known = ["AEROPLANE", "HELICOPTER", "SAILPLANE", "BALLOON"].includes(match.category)
            ? match.category
            : null;
          const allowed = allowedCategories?.length ? allowedCategories : known ? [known] : [];
          setRegAllowed(allowed);
          if (match.model) autofilledModel.current = match.model;
          const detail = subtype ? `${match.model} (${subtype})` : match.model;
          setF((prev) => {
            // Keep the pilot's category when the type already permits it (a
            // motor-glider as aeroplane or sailplane); otherwise set the default.
            const next = allowed.includes(prev.category) ? prev.category : known ?? prev.category;
            const changed = next !== prev.category;
            const dual = allowed.length > 1 ? ` (may also be logged as ${allowed.filter((c) => c !== next).map((c) => CATEGORY_LABELS[c]).join(", ")})` : "";
            setAircraftMsg(
              changed
                ? `${reg} is registered as a ${CATEGORY_LABELS[next]}; category set to match. ${detail}`
                : `Found: ${detail}${dual}`,
            );
            return {
              ...prev,
              // Canonicalise to the stored registration (proper hyphenation and
              // case) so "hbsgz", "HBSGZ" and "hb-sgz" all settle on "HB-SGZ".
              registration: match.registration || prev.registration,
              makeModelVariant: match.model || prev.makeModelVariant,
              category: next,
              // More than one engine means multi-engine; a known single engine
              // sets single-engine. Leave the choice alone when unknown.
              engineClass:
                typeof match.engineCount === "number"
                  ? match.engineCount > 1
                    ? "ME"
                    : "SE"
                  : prev.engineClass,
              multiPilot: match.multiPilot ?? prev.multiPilot,
              balloonGroup: match.balloonGroup ?? prev.balloonGroup,
            };
          });
        } else {
          setRegAllowed([]);
          setAircraftMsg("Not found; enter the type manually.");
        }
      } catch {
        if (cancelled) return;
        setAircraftMsg(null);
        setRegAllowed([]);
      } finally {
        if (!cancelled) setAircraftLookingUp(false);
      }
    }, 600);
    return () => { cancelled = true; clearTimeout(t); };
  }, [reg]);

  // A new registration starts in the collapsed (summary) view, not edit mode.
  useEffect(() => { setEditAircraft(false); }, [reg]);

  // If the registration is known and the chosen category is not one the type
  // allows (a motor-glider permits aeroplane or sailplane), warn and block: the
  // registration is authoritative for the category.
  const categoryMismatch = regAllowed.length > 0 && !regAllowed.includes(f.category);
  const aircraftNotFound = aircraftMsg === "Not found; enter the type manually.";
  // The registration matched a known aircraft: its model/engine/category are
  // filled in, so they collapse into a summary line (expandable via "Edit").
  const aircraftFound = !simulator && !categoryMismatch && Boolean(aircraftMsg) && !aircraftNotFound;
  const showAircraftSummary = aircraftFound && f.makeModelVariant.trim() !== "" && !editAircraft;

  // EASA times the flight from first movement (block) for aeroplanes, but from
  // rotor start to rotor stop for helicopters (AMC1 FCL.050 (g)). Balloons log
  // a plain departure and arrival time.
  const timeLabels: { off: string; on: string; total: string } =
    f.category === "HELICOPTER"
      ? { off: "Rotor start", on: "Rotor stop", total: "Total rotor time" }
      : f.category === "BALLOON"
        ? { off: "Departure", on: "Arrival", total: "Total flight time" }
        : f.category === "SAILPLANE"
          ? { off: "Flight start", on: "Flight end", total: "Total flight time" }
          : { off: "Block off", on: "Block on", total: "Total block time" };

  // Show the airport name for entered ICAO codes.
  const dep = f.departurePlace.trim().toUpperCase();
  const arr = f.arrivalPlace.trim().toUpperCase();
  // Balloon places are free text, so no ICAO name lookup for them.
  useEffect(() => {
    if (f.category === "BALLOON") { setDepName(null); return; }
    return resolveAirport(dep, setDepName);
  }, [dep, f.category]);
  useEffect(() => {
    if (f.category === "BALLOON") { setArrName(null); return; }
    return resolveAirport(arr, setArrName);
  }, [arr, f.category]);

  // The date cannot be in the future, so cap the picker at today (device date).
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  // A new flight defaults to today's date (unless the device clock looks wrong).
  useEffect(() => {
    if (!editing && !clockBlocked && !f.date) set("date", today);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The selected pilot function resolves to a primary capacity plus, for the
  // instructor/examiner choices, a seat position.
  const fn = resolveFunction(f.pilotFunction);
  const isDual = fn.primary === "DUAL";
  const isSafety = fn.primary === "SAFETY_PILOT";

  // On a dual flight the PIC is the instructor, so SELF is not valid: clear it
  // when the function switches to dual so the pilot must type the instructor.
  // Switching back with the field still blank restores the SELF default, so a
  // PIC → Dual → PIC round-trip does not leave the name empty.
  useEffect(() => {
    if (isDual) {
      if (f.picName.trim().toUpperCase() === "SELF") set("picName", "");
    } else if (f.picName.trim() === "") {
      set("picName", "SELF");
    }
  }, [isDual]);

  // Balloons and sailplanes are not aeroplane/helicopter: they have no SE/ME or
  // multi-pilot columns and no IFR, but carry their own conditions (launch
  // method for sailplanes, free/tethered for balloons).
  const isSailplane = f.category === "SAILPLANE";
  const isBalloon = f.category === "BALLOON";
  const isPowered = !isSailplane && !isBalloon;
  // Functions offered for the category; keep the current value if it is not in
  // the list (e.g. a legacy safety-pilot entry, or after switching category).
  const baseFunctions = functionsForCategory(f.category);
  const functionOptions = baseFunctions.some((o) => o.key === f.pilotFunction)
    ? baseFunctions
    : [...baseFunctions, resolveFunction(f.pilotFunction)];
  useEffect(() => {
    if (!functionsForCategory(f.category).some((o) => o.key === f.pilotFunction)) set("pilotFunction", "PIC");
    // Balloon places are free text with no aerodrome timezone, so times are UTC.
    if (isBalloon && timeMode === "local") setTimeMode("utc");
  }, [f.category]);

  // ── Inline field validation ───────────────────────────────────────────────
  // The required/format rules the save would otherwise enforce, evaluated every
  // render so each field can surface its own message. Keys are the field
  // identifiers used by showErr()/markTouched() below and FIELD_STEP.
  const ICAO_RE = /^[A-Z]{4}$/;
  const HHMM_RE = /^([01]?\d|2[0-3]):[0-5]\d$/;
  const fieldErrors: Record<string, string | undefined> = {};
  if (!f.registration.trim()) fieldErrors.registration = "Enter the aircraft registration.";
  if (!f.makeModelVariant.trim()) fieldErrors.makeModelVariant = "Enter the aircraft type.";
  if (!f.date) fieldErrors.date = "Enter the date of flight.";
  else if (f.date > today) fieldErrors.date = "The date can’t be in the future.";
  if (isBalloon) {
    if (!f.departurePlace.trim()) fieldErrors.departurePlace = "Enter the departure place.";
    if (!f.arrivalPlace.trim()) fieldErrors.arrivalPlace = "Enter the arrival place.";
  } else {
    if (!dep) fieldErrors.departurePlace = "Enter the departure aerodrome.";
    else if (!ICAO_RE.test(dep)) fieldErrors.departurePlace = "Use the 4-letter ICAO code (e.g. LSZH).";
    if (!arr) fieldErrors.arrivalPlace = "Enter the arrival aerodrome.";
    else if (!ICAO_RE.test(arr)) fieldErrors.arrivalPlace = "Use the 4-letter ICAO code (e.g. LSGG).";
    if (dep === "ZZZZ" && !f.departurePlaceName.trim()) fieldErrors.departurePlaceName = "Enter the departure place name.";
    if (arr === "ZZZZ" && !f.arrivalPlaceName.trim()) fieldErrors.arrivalPlaceName = "Enter the arrival place name.";
  }
  // Flag a time in the future with the same rule the save enforces: the arrival
  // instant (block-on, rolled to the next day when it is at/before block-off)
  // against now. UTC entries get 60s of slack; a local-time entry's offset is
  // unknown, so — like the server — allow up to UTC+14 before it is certainly
  // in the future. Shown on the field instead of only after saving.
  const pad2 = (t: string) => { const [h, m] = t.split(":"); return `${(h ?? "").padStart(2, "0")}:${m ?? "00"}`; };
  const startValid = HHMM_RE.test(f.blockStart.trim());
  const endValid = HHMM_RE.test(f.blockEnd.trim());
  // The arrival instant vs now, exactly as the save guard computes it. In local
  // mode the wall-clock is resolved to true UTC through the arrival aerodrome's
  // timezone and checked tightly (60s); only when that timezone is unknown does
  // it fall back to the wide UTC+14 window the server uses as a last resort.
  let arrFutureMs = NaN;
  let futureGraceMs = 60_000;
  if (f.date && startValid && endValid) {
    const arrDate = parseHHMM(f.blockEnd) > parseHHMM(f.blockStart) ? f.date : nextDay(f.date);
    const wall = `${arrDate}T${pad2(f.blockEnd.trim())}`;
    if (timeMode === "local") {
      const tz = arrivalAirport?.timezone ?? null;
      const utc = tz ? zonedWallClockToUtc(wall, tz) : null;
      if (utc && !Number.isNaN(utc.getTime())) {
        arrFutureMs = utc.getTime();
      } else {
        arrFutureMs = Date.parse(`${wall}:00Z`);
        futureGraceMs = 14 * 60 * 60 * 1000 + 60_000;
      }
    } else {
      arrFutureMs = Date.parse(`${wall}:00Z`);
    }
  }
  const arrFuture = !Number.isNaN(arrFutureMs) && arrFutureMs > Date.now() + futureGraceMs;
  const FUTURE_MSG = "A flight can’t be logged with a time in the future.";

  if (!f.blockStart.trim()) fieldErrors.blockStart = `Enter the ${timeLabels.off.toLowerCase()} time.`;
  else if (!startValid) fieldErrors.blockStart = "Use 24-hour HH:MM.";
  if (!f.blockEnd.trim()) fieldErrors.blockEnd = `Enter the ${timeLabels.on.toLowerCase()} time.`;
  else if (!endValid) fieldErrors.blockEnd = "Use 24-hour HH:MM.";
  else if (arrFuture) fieldErrors.blockEnd = FUTURE_MSG;
  if (!f.picName.trim()) fieldErrors.picName = "Enter the name of the PIC.";

  // Which wizard step each validated field lives on, so "Next" can gate the
  // current step and "Save" can jump to the first step that still has an error.
  const FIELD_STEP: Record<string, number> = {
    registration: 1, makeModelVariant: 1,
    date: 2, departurePlace: 2, arrivalPlace: 2, departurePlaceName: 2, arrivalPlaceName: 2, blockStart: 2, blockEnd: 2,
    picName: 3,
  };
  const markTouched = (k: string) => setTouched((p) => (p[k] ? p : { ...p, [k]: true }));
  const showErr = (k: string): string | undefined => ((showErrors || touched[k]) ? fieldErrors[k] : undefined);
  // Border/focus classes for a raw <input>, turned red when its error shows.
  const ringCls = (k: string): string =>
    showErr(k)
      ? "border-rose-400 focus:border-rose-500 focus:ring-rose-500/30"
      : "border-slate-200 focus:border-brand-500 focus:ring-brand-500/20";
  const stepHasError = (n: number) => Object.keys(fieldErrors).some((k) => fieldErrors[k] && FIELD_STEP[k] === n);
  const firstErrorStep = (): number | null => {
    for (let n = 1; n <= WIZARD_STEPS.length; n++) if (stepHasError(n)) return n;
    return null;
  };
  // Advance only when the current step validates; otherwise reveal its errors.
  function goNext() {
    if (stepHasError(step)) { setShowErrors(true); return; }
    setStep((s) => Math.min(WIZARD_STEPS.length, s + 1));
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    // Reveal every field error and jump to the first offending step instead of
    // relying on the server to reject (the wizard only mounts the current step,
    // so native required validation never sees the others).
    if (Object.values(fieldErrors).some(Boolean)) {
      setShowErrors(true);
      const n = firstErrorStep();
      if (n) setStep(n);
      return;
    }
    if (categoryMismatch) {
      setError(`${reg} must be logged as ${indefinite(CATEGORY_LABELS[regAllowed[0]!]!)} ${regAllowed.map((c) => CATEGORY_LABELS[c]).join(" or ")}, not ${indefinite(CATEGORY_LABELS[f.category]!)} ${CATEGORY_LABELS[f.category]}. Correct the category or the registration.`);
      return;
    }
    if (seriesExceeds) {
      setError(`The logged flight time can only be reduced, not raised above the calculated ${fmtHHMM(crewShareLogged)}.`);
      return;
    }
    setBusy(true);
    try {
      const arrivalDate = f.blockEnd > f.blockStart ? f.date : nextDay(f.date);
      const submitBlock = blockMinutesTz(
        f.date,
        f.blockStart,
        f.blockEnd,
        timeMode,
        departureAirport?.timezone ?? null,
        arrivalAirport?.timezone ?? null,
      );
      const ifr = !isPowered
        ? 0
        : f.flightRules === "IFR"
          ? submitBlock
          : f.flightRules === "MIXED"
            ? Math.min(parseHHMM(f.ifrTime), submitBlock)
            : 0;
      const payload = {
        timeZone: timeMode === "local" ? "LOCAL" : "UTC",
        aircraft: {
          makeModelVariant: f.makeModelVariant,
          registration: reg,
          engineClass: f.engineClass as "SE" | "ME",
          multiPilot: f.multiPilot,
          category: f.category,
          ...(isBalloon && f.balloonGroup ? { balloonGroup: f.balloonGroup } : {}),
        },
        legs: [
          {
            departurePlace: isBalloon ? f.departurePlace.trim() : f.departurePlace.toUpperCase(),
            departureTime: toSubmitTime(`${f.date}T${f.blockStart}`, timeMode),
            arrivalPlace: isBalloon ? f.arrivalPlace.trim() : f.arrivalPlace.toUpperCase(),
            arrivalTime: toSubmitTime(`${arrivalDate}T${f.blockEnd}`, timeMode),
            ...(f.departurePlace.toUpperCase() === "ZZZZ" && f.departurePlaceName
              ? { departurePlaceName: f.departurePlaceName }
              : {}),
            ...(f.arrivalPlace.toUpperCase() === "ZZZZ" && f.arrivalPlaceName
              ? { arrivalPlaceName: f.arrivalPlaceName }
              : {}),
          },
        ],
        picName: f.picName,
        landings: splitLandings
          ? { day: Number(f.dayLandings), night: Number(f.nightLandings) }
          : { day: Number(f.landings), night: 0 },
        conditions: { night: 0, ifr },
        function: {
          primary: fn.primary,
          // Instructor time is derived server-side from the seat position.
          instructor: 0,
          ...(fn.instructorPosition ? { instructorPosition: fn.instructorPosition } : {}),
          ...(isSafety ? { tookControl: f.tookControl } : {}),
          // LOFT 2.3.5: a safety pilot logs only the time during which they had control.
          ...(isSafety && f.tookControl ? { timeInControl: parseHHMM(f.timeInControl) } : {}),
        },
        ...(isPowered && f.operatingRole ? { operatingRole: f.operatingRole } : {}),
        ...(isSailplane && f.launchMethod ? { launchMethod: f.launchMethod } : {}),
        ...(isBalloon && f.balloonFlightType ? { balloonFlightType: f.balloonFlightType } : {}),
        ...(isBalloon ? { inflations: Number(f.inflations) } : {}),
        // Only send the reduced time when the pilot has lowered it below the
        // calculated block time for a series of flights.
        // Reduced logged time (FOCA 2.3.5): sent only when the pilot lowered it
        // below the calculated value, for a series of flights or an augmented
        // crew. The server treats it as the final logged total.
        ...(canReduceTime && seriesMinutes > 0 && seriesMinutes < crewShareLogged
          ? { flightTimeMinutes: seriesMinutes }
          : {}),
        // Augmented operation: send the crew size only when more than the
        // minimum crew of two flew, so the server applies the FOCA 2.3.4 share
        // (2/3 for three pilots, 1/2 for four). Landings are never scaled.
        ...(isPowered && f.multiPilot && f.crewSize > 2 ? { crewSize: Number(f.crewSize) } : {}),
        ...(f.attributes.length ? { attributes: f.attributes } : {}),
        ...(buildAttributeDetails() ? { attributeDetails: buildAttributeDetails() } : {}),
        remarks: f.remarks,
      };
      if (editing && editId) {
        const amendPayload = reason.trim() ? { ...payload, reason: reason.trim() } : payload;
        await api.amendEntry(editId, amendPayload as never);
        navigate(`/entry/${editId}`);
      } else {
        // Local-first create: written to the device and queued, so it works
        // offline and syncs (idempotently) when a connection returns. pilotId is
        // only for the local estimate; the server derives the holder from the
        // session. This page is behind RequireAuth, so user is present.
        await repo.createEntry(payload as never, { pilotId: user?.id ?? "" });
        if (saveNext.current) {
          // Save & Next: keep the aircraft, date and pilot; start the next leg
          // from this flight's arrival. Everything else resets.
          setF((prev) => ({
            ...empty,
            date: prev.date,
            registration: prev.registration,
            makeModelVariant: prev.makeModelVariant,
            engineClass: prev.engineClass,
            category: prev.category,
            multiPilot: prev.multiPilot,
            crewSize: prev.crewSize,
            picName: prev.picName,
            pilotFunction: prev.pilotFunction,
            departurePlace: prev.arrivalPlace,
          }));
          setStep(1);
          setTouched({});
          setShowErrors(false);
          window.scrollTo({ top: 0, behavior: "smooth" });
        } else {
          navigate("/");
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the entry.");
    } finally {
      setBusy(false);
    }
  }

  if (loadingEntry) {
    return <p className="text-sm text-slate-500">Loading entry...</p>;
  }

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h1 className="text-2xl font-medium tracking-[-0.02em] text-ink">
          {editing ? "Edit flight entry" : simulator ? "New simulator session" : "New entry"}
        </h1>
      </div>

      <div>
        {/* Mobile: a compact, labelled dropdown instead of a two-row pill grid. */}
        <div className="sm:hidden">
          <label className="mb-1 block text-[11px] font-semibold uppercase tracking-wider text-slate-500">Category</label>
          <div className="relative">
            <select
              aria-label="Entry category"
              value={simulator ? "SIMULATOR" : f.category}
              onChange={(e) => {
                const v = e.target.value;
                if (v === "SIMULATOR") { setSimulator(true); return; }
                setSimulator(false);
                set("category", v);
              }}
              className="block w-full appearance-none rounded-md border border-slate-300 bg-surface py-2 pl-3 pr-9 text-base font-medium text-slate-800 outline-none transition placeholder:text-slate-400 focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20"
            >
              {ENTRY_CATEGORIES.map((c) => (
                <option key={c} value={c} disabled={regAllowed.length > 0 && !regAllowed.includes(c)}>
                  {CATEGORY_LABELS[c]}
                </option>
              ))}
              {!editing && (
                <option value="SIMULATOR" disabled={regAllowed.length > 0}>Simulator</option>
              )}
            </select>
            <svg viewBox="0 0 20 20" className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <path d="M6 8l4 4 4-4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </div>
        </div>

        {/* Desktop keeps the full pill row. */}
        <div className="hidden flex-wrap gap-1 rounded-md border border-slate-200 bg-slate-100 p-1 sm:inline-flex">
          {ENTRY_CATEGORIES.map((c) => (
            <CategoryTab
              key={c}
              active={!simulator && f.category === c}
              disabled={regAllowed.length > 0 && !regAllowed.includes(c)}
              label={CATEGORY_LABELS[c]!}
              onClick={() => {
                setSimulator(false);
                set("category", c);
              }}
            />
          ))}
          {!editing && (
            <CategoryTab
              active={simulator}
              disabled={regAllowed.length > 0}
              label="Simulator"
              onClick={() => setSimulator(true)}
            />
          )}
        </div>
      </div>

      {!simulator && categoryMismatch && (
        <div className="rounded-md border border-red-300 bg-red-50 px-4 py-3 text-sm font-medium text-red-800">
          {reg} must be logged as {indefinite(CATEGORY_LABELS[regAllowed[0]!]!)}{" "}
          {regAllowed.map((c) => CATEGORY_LABELS[c]).join(" or ")}, not {indefinite(CATEGORY_LABELS[f.category]!)}{" "}
          {CATEGORY_LABELS[f.category]}. Choose the highlighted category above.
        </div>
      )}

      {editing && editLocked && (
        <div className="rounded-md border-2 border-amber-400 bg-amber-50 px-4 py-3 text-sm text-amber-900 shadow-sm">
          <strong className="block">This entry is signed.</strong>
          Saving any change to it removes the sign-off and reopens the entry; the signer will need
          to countersign again. Only edit if you really need to.
        </div>
      )}

      {error && (
        // Fixed at the top so a save error is visible regardless of how far the
        // pilot has scrolled (the Save button is at the bottom of a long form).
        <div className="fixed left-1/2 top-4 z-40 w-[min(36rem,calc(100%-1.5rem))] -translate-x-1/2 rounded-md border-2 border-red-300 bg-red-50 px-4 py-3 text-sm font-medium text-red-800 shadow-lg">
          <div className="flex items-start gap-3">
            <span className="flex-1">{error}</span>
            <button
              type="button"
              aria-label="Dismiss"
              onClick={() => setError(null)}
              className="rounded px-2 text-red-700 hover:bg-red-100"
            >
              ×
            </button>
          </div>
        </div>
      )}

      {simulator ? (
        <SimulatorSession />
      ) : (
      <form id="entry-form" onSubmit={onSubmit}>
        <div className="overflow-hidden rounded-md border border-slate-200 bg-surface md:flex">
          {/* Mobile: a compact progress strip. */}
          <div className="border-b border-slate-200 bg-slate-100 px-4 py-3 md:hidden">
            <div className="flex items-center gap-1.5">
              {WIZARD_STEPS.map((_, i) => (
                <span key={i} className={`h-1.5 flex-1 rounded-md ${showErrors && stepHasError(i + 1) ? "bg-rose-400" : i + 1 <= step ? "bg-brand-500" : "bg-slate-300"}`} />
              ))}
            </div>
            <div className="mt-2 text-sm font-semibold text-slate-800">Step {step} of {WIZARD_STEPS.length} · {WIZARD_STEPS[step - 1]}</div>
          </div>

          {/* Desktop: the step rail. */}
          <aside className="hidden shrink-0 bg-slate-100 p-6 md:block md:w-60">
            <ol>
              {WIZARD_STEPS.map((label, i) => {
                const n = i + 1;
                const active = n === step;
                const done = n < step;
                const errored = showErrors && stepHasError(n);
                const last = i === WIZARD_STEPS.length - 1;
                return (
                  <li key={label} className="relative flex items-center gap-3 pb-6 last:pb-0">
                    {!last && <span className="absolute left-[13px] top-7 h-[calc(100%-1.75rem)] w-px bg-slate-300" aria-hidden="true" />}
                    <button
                      type="button"
                      onClick={() => setStep(n)}
                      className={`relative z-10 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold transition ${
                        errored ? "bg-rose-500 text-white ring-2 ring-rose-200" : active ? "bg-brand-600 text-white" : done ? "bg-brand-500 text-white" : "bg-slate-200 text-slate-500"
                      }`}
                      aria-current={active ? "step" : undefined}
                    >
                      {errored ? "!" : done ? (
                        <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true"><path d="M5 10l3 3 7-7" strokeLinecap="round" strokeLinejoin="round" /></svg>
                      ) : n}
                    </button>
                    <span className={`text-sm font-semibold ${active || done ? "text-slate-900" : "text-slate-400"}`}>{label}</span>
                  </li>
                );
              })}
            </ol>
          </aside>

          {/* Step content. */}
          <div className="flex min-w-0 flex-1 flex-col bg-slate-50 p-4 sm:p-6">
            <div className="flex-1 space-y-4">
              {step === 1 && (
                <>
        {editing && (
          <FormCard title="Change">
            <Field
              label="Reason for change (optional)"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              hint="Changes more than 48 hours after the entry are recorded in the change history."
            />
          </FormCard>
        )}

        {/* ── Card 1: aircraft identity ── */}
        <FormCard title="Aircraft">
          <div className="space-y-4">
            <div>
              <label className="mb-1 block text-[11px] font-semibold uppercase tracking-wider text-ink-2">Aircraft registration</label>
              <div className="relative">
                <input
                  aria-label="Aircraft registration"
                  aria-invalid={showErr("registration") ? true : undefined}
                  value={f.registration}
                  onChange={(e) => set("registration", e.target.value)}
                  onBlur={() => markTouched("registration")}
                  autoCapitalize="characters"
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder="e.g. HB-SGZ"
                  required
                  className={`block min-h-[2.25rem] w-full appearance-none rounded-md border bg-surface px-2.5 pr-9 font-mono text-sm tracking-wide outline-none transition placeholder:text-slate-400 focus:ring-2 ${ringCls("registration")}`}
                />
                {aircraftLookingUp ? (
                  <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-slate-400">
                    <svg className="h-4 w-4 animate-spin" viewBox="0 0 24 24" fill="none">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 0 1 8-8v4a4 4 0 0 0-4 4H4z" />
                    </svg>
                  </span>
                ) : aircraftFound ? (
                  <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-3 flex items-center font-semibold text-emerald-600">✓</span>
                ) : null}
              </div>
              {showErr("registration") ? (
                <p className="mt-1 text-xs text-rose-600">{showErr("registration")}</p>
              ) : aircraftLookingUp ? (
                <p className="mt-1 text-xs text-slate-500" role="status">Looking up {reg}…</p>
              ) : (
                !simulator && !categoryMismatch && aircraftNotFound && (
                  <p className="mt-1 text-xs text-amber-600">{aircraftMsg}</p>
                )
              )}
            </div>

            {/* The matched aircraft's model/engine/category collapse into one
                summary line; "Edit" reveals the fields to override them. */}
            {showAircraftSummary ? (
              <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2.5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold text-slate-800">{f.makeModelVariant}</div>
                    <div className="mt-0.5 text-xs text-slate-500">
                      {[isPowered ? (f.engineClass === "ME" ? "Multi-engine" : "Single-engine") : null, CATEGORY_LABELS[f.category]].filter(Boolean).join(" · ")}
                    </div>
                  </div>
                  <button type="button" onClick={() => setEditAircraft(true)} className="shrink-0 text-xs font-medium text-brand-600 hover:text-brand-700">
                    Edit
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <div>
                  <div className="mb-1 flex items-baseline justify-between gap-2">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Make / model / variant</span>
                    {f.makeModelVariant && <span className="truncate text-xs font-medium text-brand-700">{CATEGORY_LABELS[f.category]}</span>}
                  </div>
                  <input
                    aria-label="Make / model / variant"
                    aria-invalid={showErr("makeModelVariant") ? true : undefined}
                    value={f.makeModelVariant}
                    onChange={(e) => set("makeModelVariant", e.target.value)}
                    onBlur={() => markTouched("makeModelVariant")}
                    required
                    placeholder="Auto-filled from the registration"
                    className={`block min-h-[2.25rem] w-full appearance-none rounded-md border bg-surface px-2.5 text-sm outline-none transition placeholder:text-slate-400 focus:ring-2 ${ringCls("makeModelVariant")}`}
                  />
                  {showErr("makeModelVariant") && <p className="mt-1 text-xs text-rose-600">{showErr("makeModelVariant")}</p>}
                </div>
                {isPowered && (
                  <Select label="Engine class" value={f.engineClass} disabled={aircraftFound} title={aircraftFound ? "Taken from the aircraft register" : undefined} onChange={(e) => set("engineClass", e.target.value)}>
                    <option value="SE">Single-engine</option>
                    <option value="ME">Multi-engine</option>
                  </Select>
                )}
                {aircraftFound && (
                  <button type="button" onClick={() => setEditAircraft(false)} className="text-xs font-medium text-slate-500 hover:text-slate-700">
                    Done
                  </button>
                )}
              </div>
            )}

            {isPowered && (
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={f.multiPilot}
                  disabled={aircraftFound}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    // Back to a crew of two when multi-pilot is cleared; the logged
                    // time returns to the full block for a series, else it is reset.
                    setF((prev) => ({
                      ...prev,
                      multiPilot: checked,
                      crewSize: checked ? prev.crewSize : 2,
                      seriesTime: checked
                        ? prev.seriesTime
                        : prev.attributes.includes("series_of_flights") && computedBlock > 0
                          ? fmtHHMM(computedBlock)
                          : "",
                    }));
                  }}
                />
                Multi-pilot operation{aircraftFound ? " (from the aircraft register)" : ""}
              </label>
            )}
            {isPowered && f.multiPilot && (
              <Select
                label="Operating crew"
                value={String(f.crewSize)}
                onChange={(e) => {
                  // Recompute the logged time to the new crew share so the field
                  // tracks the selected crew (it is pre-filled, not left stale).
                  const crew = Number(e.target.value);
                  const share =
                    crew === 3 ? Math.round((computedBlock * 2) / 3)
                    : crew === 4 ? Math.round(computedBlock / 2)
                    : computedBlock;
                  setF((prev) => ({ ...prev, crewSize: crew, seriesTime: computedBlock > 0 ? fmtHHMM(share) : "" }));
                }}
              >
                <option value="2">2 pilots (standard — full time)</option>
                <option value="3">3 pilots (augmented — each logs ⅔)</option>
                <option value="4">4 pilots (augmented — each logs ½)</option>
              </Select>
            )}
          </div>
        </FormCard>
                </>
              )}
              {step === 2 && (
                <>
        {/* ── Card 2: route + times ── */}
        <FormCard
          title="Route &amp; times"
          right={
            <div className="inline-flex overflow-hidden rounded-md border border-slate-300 text-[11px] font-semibold">
              <button
                type="button"
                onClick={() => setTimeMode("utc")}
                aria-pressed={timeMode === "utc"}
                className={`px-2.5 py-1 transition ${timeMode === "utc" ? "bg-brand-600 text-white" : "bg-surface text-slate-600 hover:bg-slate-50"}`}
              >
                UTC
              </button>
              {!isBalloon && (
                <button
                  type="button"
                  onClick={() => setTimeMode("local")}
                  aria-pressed={timeMode === "local"}
                  className={`border-l border-slate-300 px-2.5 py-1 transition ${timeMode === "local" ? "bg-brand-600 text-white" : "bg-surface text-slate-600 hover:bg-slate-50"}`}
                >
                  Local
                </button>
              )}
            </div>
          }
        >
          <div className="space-y-4">
            <DateField value={f.date} max={today} onChange={(v) => set("date", v)} error={showErr("date")} onBlur={() => markTouched("date")} />

            <div className="grid grid-cols-[1fr_auto_1fr] items-start gap-2">
              <div className="min-w-0">
                <label className="mb-1 block text-[11px] font-semibold uppercase tracking-wider text-slate-500">{isBalloon ? "Departure (place)" : "Departure (ICAO)"}</label>
                {isBalloon ? (
                  <>
                    <input
                      aria-label="Departure (place)"
                      aria-invalid={showErr("departurePlace") ? true : undefined}
                      value={f.departurePlace}
                      onChange={(e) => set("departurePlace", e.target.value)}
                      onBlur={() => markTouched("departurePlace")}
                      placeholder="e.g. Hausen"
                      required
                      className={`block min-h-[2.25rem] w-full appearance-none rounded-md border bg-surface px-2.5 text-sm outline-none transition placeholder:text-slate-400 focus:ring-2 ${ringCls("departurePlace")}`}
                    />
                    {showErr("departurePlace") && <p className="mt-1 text-xs text-rose-600">{showErr("departurePlace")}</p>}
                  </>
                ) : (
                  <>
                    <input
                      aria-label="Departure (ICAO)"
                      aria-invalid={showErr("departurePlace") ? true : undefined}
                      value={f.departurePlace}
                      onChange={(e) => set("departurePlace", e.target.value)}
                      onBlur={() => markTouched("departurePlace")}
                      maxLength={4}
                      placeholder="LSZH"
                      autoCapitalize="characters"
                      autoCorrect="off"
                      spellCheck={false}
                      required
                      className={`block min-h-[2.25rem] w-full appearance-none rounded-md border bg-surface px-2.5 text-sm font-mono uppercase tabular-nums tracking-wide outline-none transition placeholder:text-slate-400 focus:ring-2 ${ringCls("departurePlace")}`}
                    />
                    {showErr("departurePlace") ? (
                      <p className="mt-1 min-h-[20px] text-xs text-rose-600">{showErr("departurePlace")}</p>
                    ) : (
                      <p className="mt-1 min-h-[20px] overflow-hidden text-ellipsis whitespace-nowrap text-xs text-slate-500">{depName ?? ""}</p>
                    )}
                    {dep === "ZZZZ" && (
                      <Field label="Departure place name" value={f.departurePlaceName} onChange={(e) => set("departurePlaceName", e.target.value)} onBlur={() => markTouched("departurePlaceName")} error={showErr("departurePlaceName")} required />
                    )}
                  </>
                )}
              </div>
              <div className="flex flex-col">
                  {/* Invisible label-height spacer keeps the button top level with the
                      input boxes, so the icon centres on the route pair. */}
                  <span aria-hidden="true" className="mb-1 block text-[11px] opacity-0">{" "}</span>
                  <button
                    type="button"
                    onClick={swapPlaces}
                    aria-label="Swap departure and arrival"
                    title="Swap departure and arrival"
                    className="flex h-9 w-9 items-center justify-center rounded-md border border-slate-200 bg-surface text-slate-500 hover:bg-slate-50"
                  >
                    ⇄
                </button>
              </div>
              <div className="min-w-0">
                <label className="mb-1 block text-[11px] font-semibold uppercase tracking-wider text-slate-500">{isBalloon ? "Arrival (place)" : "Arrival (ICAO)"}</label>
                {isBalloon ? (
                  <>
                    <input
                      aria-label="Arrival (place)"
                      aria-invalid={showErr("arrivalPlace") ? true : undefined}
                      value={f.arrivalPlace}
                      onChange={(e) => set("arrivalPlace", e.target.value)}
                      onBlur={() => markTouched("arrivalPlace")}
                      placeholder="e.g. Hausen"
                      required
                      className={`block min-h-[2.25rem] w-full appearance-none rounded-md border bg-surface px-2.5 text-sm outline-none transition placeholder:text-slate-400 focus:ring-2 ${ringCls("arrivalPlace")}`}
                    />
                    {showErr("arrivalPlace") && <p className="mt-1 text-xs text-rose-600">{showErr("arrivalPlace")}</p>}
                  </>
                ) : (
                  <>
                    <input
                      aria-label="Arrival (ICAO)"
                      aria-invalid={showErr("arrivalPlace") ? true : undefined}
                      value={f.arrivalPlace}
                      onChange={(e) => set("arrivalPlace", e.target.value)}
                      onBlur={() => markTouched("arrivalPlace")}
                      maxLength={4}
                      placeholder="LSGG"
                      autoCapitalize="characters"
                      autoCorrect="off"
                      spellCheck={false}
                      required
                      className={`block min-h-[2.25rem] w-full appearance-none rounded-md border bg-surface px-2.5 text-sm font-mono uppercase tabular-nums tracking-wide outline-none transition placeholder:text-slate-400 focus:ring-2 ${ringCls("arrivalPlace")}`}
                    />
                    {showErr("arrivalPlace") ? (
                      <p className="mt-1 min-h-[20px] text-xs text-rose-600">{showErr("arrivalPlace")}</p>
                    ) : (
                      <p className="mt-1 min-h-[20px] overflow-hidden text-ellipsis whitespace-nowrap text-xs text-slate-500">{arrName ?? ""}</p>
                    )}
                    {arr === "ZZZZ" && (
                      <Field label="Arrival place name" value={f.arrivalPlaceName} onChange={(e) => set("arrivalPlaceName", e.target.value)} onBlur={() => markTouched("arrivalPlaceName")} error={showErr("arrivalPlaceName")} required />
                    )}
                  </>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <TimeField label={timeLabels.off} value={f.blockStart} onChange={(v) => set("blockStart", v)} error={showErr("blockStart")} onBlur={() => markTouched("blockStart")} suffix={timeMode === "utc" ? "UTC" : "LOCAL"} />
              <TimeField
                label={timeLabels.on}
                value={f.blockEnd}
                onChange={(v) => set("blockEnd", v)}
                error={showErr("blockEnd")}
                onBlur={() => markTouched("blockEnd")}
                suffix={timeMode === "utc" ? "UTC" : "LOCAL"}
                action={overnight ? <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-700">+1d</span> : undefined}
              />
            </div>

            {isPowered && f.crewSize > 2 && !isSeries && (
              <div className="mt-3">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-slate-700">Logged flight time</span>
                  <AttrTimeInput value={f.seriesTime} onChange={(v) => set("seriesTime", v)} />
                </div>
                <p className={`mt-1 text-xs ${seriesExceeds ? "text-rose-600" : "text-slate-500"}`}>
                  {seriesExceeds
                    ? `Cannot exceed the calculated ${fmtHHMM(crewShareLogged)}.`
                    : `Calculated ${fmtHHMM(crewShareLogged) || "—"} for a ${f.crewSize}-pilot crew. Reduce it if you logged less — e.g. a relief pilot who rested.`}
                </p>
              </div>
            )}

            {timeMode === "local" && (
              <p className="mt-1 text-xs text-slate-500">
                Local times are read at the aerodromes and converted to UTC for storage; the export notes the entry was made in local time.
              </p>
            )}

            {/* Total block time: a neutral surface until both times are valid,
                then a soft blue highlight with the duration. */}
            <div className={`flex items-center justify-between gap-3 rounded-md border px-4 py-3 transition-colors ${computedBlock > 0 ? "border-brand-200 bg-brand-50" : "border-slate-200 bg-slate-50"}`}>
              <div>
                <div className={`text-[10px] font-semibold uppercase tracking-wider ${computedBlock > 0 ? "text-brand-500" : "text-slate-400"}`}>{timeLabels.total}</div>
                <div className="flex items-baseline gap-2">
                  <span className={`font-mono text-2xl font-bold tabular-nums ${computedBlock > 0 ? "text-brand-800" : "text-slate-400"}`}>
                    {computedBlock > 0
                      ? `${String(Math.floor(computedBlock / 60)).padStart(2, "0")}:${String(computedBlock % 60).padStart(2, "0")}`
                      : "--:--"}
                  </span>
                  {computedBlock > 0 && <span className="text-sm text-brand-600">({(computedBlock / 60).toFixed(2)} hrs)</span>}
                </div>
              </div>
              <div className="flex flex-col items-end gap-1 text-right">
                {has("cross_country") && <Pill tone="green">Cross-country (XC)</Pill>}
                {!isBalloon && (dep || arr) && <span className="font-mono text-[11px] tabular-nums text-slate-400">{dep || "—"} → {arr || "—"}</span>}
              </div>
            </div>
          </div>
        </FormCard>
                </>
              )}
              {step === 3 && (
                <>
        {/* ── Card 2: crew, rules, landings ── */}
        <FormCard title="Crew &amp; rules">
          <div className="space-y-4">
            <BottomSheetSelect
              label="Pilot function"
              value={f.pilotFunction}
              options={functionOptions.map((o) => ({ value: o.key, label: o.label }))}
              onChange={(v) => set("pilotFunction", v)}
            />
            <Field
              label={isDual ? "Name of PIC (flight instructor)" : "Name of PIC"}
              value={f.picName}
              onChange={(e) => set("picName", e.target.value)}
              onBlur={() => markTouched("picName")}
              hint={isDual ? "On a dual flight enter the instructor's name, not SELF." : undefined}
              error={showErr("picName")}
              required
            />

            {isSafety && (
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={f.tookControl} onChange={(e) => set("tookControl", e.target.checked)} />
                I took control (a safety pilot logs time only if they took control)
              </label>
            )}
            {isSafety && f.tookControl && (
              <Field
                label="Time in control (HH:MM)"
                value={f.timeInControl}
                onChange={(e) => set("timeInControl", e.target.value)}
                placeholder="00:30"
                hint="Only the time you actually had control is logged (FOCA Logging of Flight Time 2.3.5)."
              />
            )}

            {isPowered && (
              <Select label="Operating role" value={f.operatingRole} onChange={(e) => set("operatingRole", e.target.value)}>
                <option value="">Not recorded (single pilot)</option>
                <option value="PILOT_FLYING">Pilot flying</option>
                <option value="PILOT_MONITORING">Pilot monitoring</option>
              </Select>
            )}

            <hr className="border-t border-slate-200" />

            {isPowered && (
              <Select
                label="Flight rules"
                value={f.flightRules}
                onChange={(e) => {
                  const v = e.target.value;
                  // A changed-in-flight (Y/Z) flight is marked with the yz_flight
                  // attribute so the record and export show only the IFR portion.
                  setF((prev) => ({
                    ...prev,
                    flightRules: v,
                    attributes:
                      v === "MIXED"
                        ? prev.attributes.includes("yz_flight")
                          ? prev.attributes
                          : [...prev.attributes, "yz_flight"]
                        : prev.attributes.filter((a) => a !== "yz_flight"),
                  }));
                }}
              >
                <option value="VFR">VFR</option>
                <option value="IFR">IFR</option>
                <option value="MIXED">Part IFR, part VFR (changed in flight)</option>
              </Select>
            )}
            {isSailplane && (
              <Select label="Launch method" value={f.launchMethod} onChange={(e) => set("launchMethod", e.target.value)}>
                <option value="">Not recorded</option>
                <option value="WINCH">Winch</option>
                <option value="AEROTOW">Aerotow</option>
                <option value="SELF_LAUNCH">Self-launch</option>
                <option value="BUNGEE">Bungee</option>
                <option value="CAR_TOW">Car tow</option>
              </Select>
            )}
            {isBalloon && (
              <Select label="Flight type" value={f.balloonFlightType} onChange={(e) => set("balloonFlightType", e.target.value)}>
                <option value="">Not recorded</option>
                <option value="FREE">Free flight</option>
                <option value="TETHERED">Tethered flight</option>
              </Select>
            )}
              {isBalloon && (
                <Select
                  label="Balloon group"
                  value={f.balloonGroup}
                  onChange={(e) => set("balloonGroup", e.target.value)}
                >
                  <option value="">Unknown</option>
                  <option value="A">Group A (up to 3,400 m³)</option>
                  <option value="B">Group B (3,401 - 6,000 m³)</option>
                  <option value="C">Group C (6,001 - 10,500 m³)</option>
                  <option value="D">Group D (over 10,500 m³)</option>
                </Select>
              )}

            {isPowered && f.flightRules === "MIXED" && (
              <div className="rounded-md border border-slate-200 border-l-2 border-l-brand-400 bg-slate-50 p-3">
                <label className="mb-1 block text-[11px] font-semibold uppercase tracking-wider text-slate-500">Time flown under IFR</label>
                <input
                  aria-label="Time flown under IFR"
                  inputMode="numeric"
                  maxLength={5}
                  placeholder="HH:MM"
                  value={f.ifrTime}
                  onChange={(e) => set("ifrTime", autoFormatHHMM(e.target.value))}
                  className="block min-h-[2.25rem] w-32 rounded-md border border-slate-200 bg-surface px-2.5 text-left text-sm font-mono tabular-nums tracking-wider outline-none transition placeholder:text-slate-400 focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20"
                />
                <p className={`mt-1.5 text-xs ${parseHHMM(f.ifrTime) > computedBlock ? "text-rose-600" : "text-slate-500"}`}>
                  {parseHHMM(f.ifrTime) > computedBlock
                    ? `Cannot exceed the flight time ${fmtHHMM(computedBlock)}.`
                    : `The part of the flight flown under IFR; the rest counts as VFR (max ${fmtHHMM(computedBlock) || "—"}).`}
                </p>
              </div>
            )}

            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">{isBalloon ? "Landings & inflations" : "Total landings"}</div>
                <div className="mt-0.5 text-xs text-slate-400">
                  {splitLandings ? "Day / night entered separately (crosses twilight)" : "Day / night calculated automatically"}
                </div>
              </div>
              <div className="flex flex-wrap items-end gap-3">
                {splitLandings ? (
                  <>
                    <NumberStepperField label="Day" value={f.dayLandings} onChange={(v) => set("dayLandings", v)} />
                    <NumberStepperField label="Night" value={f.nightLandings} onChange={(v) => set("nightLandings", v)} />
                  </>
                ) : (
                  <NumberStepperField label="" value={f.landings} onChange={(v) => set("landings", v)} />
                )}
                {isBalloon && (
                  <NumberStepperField label="Inflations" value={f.inflations} onChange={(v) => set("inflations", v)} />
                )}
              </div>
            </div>
          </div>
        </FormCard>
                </>
              )}
              {step === 4 && (
                <>
        <AttributesSection
          category={f.category}
          attributes={f.attributes}
          details={f.attrDetails}
          launchMethod={f.launchMethod}
          balloonFlightType={f.balloonFlightType}
          seriesTimeHHMM={f.seriesTime}
          seriesExceeds={seriesExceeds}
          computedBlockMinutes={crewShareLogged}
          onToggleAttr={toggleAttr}
          onSetDetail={setDetail}
          onSetSeries={(v) => set("seriesTime", v)}
          onSetLaunch={(v) => set("launchMethod", v)}
          onSetBalloonType={(v) => set("balloonFlightType", v)}
          open={tagsOpen}
          onOpenChange={setTagsOpen}
        />
                </>
              )}
              {step === 5 && (
                <>
        <FormCard title="Remarks">
          <textarea
            value={f.remarks}
            onChange={(e) => set("remarks", e.target.value)}
            rows={3}
            placeholder="Any note for this entry — it appears in the logbook export."
            className="block w-full resize-y rounded-md border border-slate-200 bg-surface px-2.5 py-2 text-sm outline-none transition placeholder:text-slate-400 focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20"
          />
        </FormCard>
                </>
              )}
            </div>

            {/* Wizard navigation. */}
            <div className="mt-6 flex items-center justify-between gap-3 border-t border-slate-200 pt-4">
              <Button
                type="button"
                variant="ghost"
                onClick={() => (step === 1 ? navigate(editing && editId ? `/entry/${editId}` : "/") : setStep((s) => Math.max(1, s - 1)))}
              >
                {step === 1 ? "Cancel" : "Previous"}
              </Button>
              {step < WIZARD_STEPS.length ? (
                <Button type="button" onClick={goNext}>Next</Button>
              ) : (
                <div className="flex gap-2">
                  {!editing && (
                    <Button
                      type="submit"
                      variant="ghost"
                      onClick={() => { saveNext.current = true; }}
                      disabled={busy || clockBlocked}
                      className="border-brand-300 text-brand-700 hover:bg-brand-50"
                    >
                      Save &amp; add another
                    </Button>
                  )}
                  <Button
                    type="submit"
                    onClick={() => { saveNext.current = false; }}
                    disabled={busy || clockBlocked}
                    title={clockBlocked ? "Your computer's clock is off by more than 30 minutes. Fix it before saving." : undefined}
                  >
                    {busy ? "Saving..." : editing ? "Save changes" : "Save entry"}
                  </Button>
                </div>
              )}
            </div>
          </div>
        </div>
      </form>
      )}
    </div>
  );
}
