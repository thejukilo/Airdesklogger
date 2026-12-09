import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import * as api from "../api";
import { useAuth } from "../auth";
import { Alert } from "../components/ui";

/**
 * Pilot's home screen. A glance at what they've logged (the 2×2 KPI grid), a
 * prominent "Log a flight" call to action, grouped utilities (logbook + PDF),
 * and a scannable preview of the most recent flights. Everything is derived
 * client-side from the same listEntries call the logbook uses, so the dashboard
 * has no extra server cost.
 */
export function Dashboard() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [entries, setEntries] = useState<api.EntryRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    api
      .listEntries()
      .then((r) => setEntries(r.entries))
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load your logbook."))
      .finally(() => setLoading(false));
  }, []);

  const stats = useMemo(() => computeStats(entries), [entries]);
  const recent = useMemo(() => entries.slice(0, 3), [entries]);

  async function exportPdf() {
    setExporting(true);
    setError(null);
    try {
      await api.presentLogbookPdf();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not generate the export.");
    } finally {
      setExporting(false);
    }
  }

  const firstName = (user?.name ?? "").split(" ")[0] ?? "";

  // The four at-a-glance figures. Border classes give a clean 2×2 grid on mobile
  // and a single divided row on desktop.
  const cells = [
    { label: "Total flight time", value: hhmm(stats.totalMinutes), sub: `across ${stats.totalFlights} flight${stats.totalFlights === 1 ? "" : "s"}`, cls: "" },
    { label: "Landings", value: String(stats.totalLandings), sub: `${stats.dayLandings} day · ${stats.nightLandings} night`, cls: "border-l border-slate-200" },
    { label: "Last 90 days", value: hhmm(stats.last90Minutes), sub: `${stats.last90Flights} flight${stats.last90Flights === 1 ? "" : "s"}`, cls: "border-t border-slate-200 md:border-l md:border-t-0" },
    { label: "PIC time", value: hhmm(stats.picMinutes), sub: stats.instructorMinutes > 0 ? `${hhmm(stats.instructorMinutes)} instructor` : "all-time", cls: "border-l border-t border-slate-200 md:border-t-0" },
  ];

  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-semibold tracking-tight text-ink">
        {firstName ? `Welcome back, ${firstName}` : "Welcome back"}
      </h1>

      {error && <Alert>{error}</Alert>}

      {/* 2×2 KPI grid: one card, internal dividers, muted figures until there's
          something logged (so an empty dashboard reads calm, not like zeros). */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="grid grid-cols-2 md:grid-cols-4">
          {cells.map((c) => (
            <div key={c.label} className={`px-5 py-4 ${c.cls}`}>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">{c.label}</div>
              <div className={`mt-1 font-mono text-[28px] font-bold leading-tight tabular-nums ${isZeroValue(c.value) ? "text-slate-400" : "text-slate-900"}`}>{c.value}</div>
              <div className="mt-1 text-xs text-slate-500">{c.sub}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Primary call to action. */}
      <button
        type="button"
        onClick={() => navigate("/new")}
        className="flex min-h-[3.25rem] w-full items-center justify-center gap-2 rounded-xl bg-brand-600 px-4 text-base font-semibold text-white shadow-sm transition hover:bg-brand-700"
      >
        <PlusIcon />
        Log a flight
      </button>

      {/* Secondary utilities, grouped in one divided card. */}
      <div className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white">
        <UtilityRow
          icon={<TableIcon />}
          title="Open logbook"
          subtitle="Search, filter, sign off, edit"
          onClick={() => navigate("/logbook")}
        />
        <UtilityRow
          icon={<DocumentIcon />}
          title={exporting ? "Generating…" : "Generate logbook PDF"}
          subtitle="FCL.050-format export with audit appendix"
          onClick={exportPdf}
          disabled={exporting || loading}
        />
      </div>

      {/* Recent flights. */}
      <section>
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Recent flights</h2>
          {!loading && recent.length > 0 && (
            <Link to="/logbook" className="text-xs font-medium text-brand-600 hover:underline">View all →</Link>
          )}
        </div>

        {loading ? (
          <div className="rounded-xl border border-slate-200 bg-white px-4 py-6 text-sm text-slate-500">Loading…</div>
        ) : recent.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white px-4 py-8 text-center">
            <AirplaneIcon className="mx-auto h-8 w-8 text-slate-300" />
            <p className="mt-2 text-sm text-slate-500">No flights yet.</p>
            <Link to="/new" className="mt-1 inline-block text-sm font-medium text-brand-600 hover:underline">
              Log your first flight →
            </Link>
          </div>
        ) : (
          <div className="divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200 bg-white">
            {recent.map((e) => (
              <RecentRow key={e.id} entry={e} onClick={() => navigate(`/entry/${e.id}`)} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

/** One scannable recent-flight row: route + block time on top, metadata below. */
function RecentRow({ entry, onClick }: { entry: api.EntryRow; onClick: () => void }) {
  const c = entry.content.columns;
  const isFstd = Boolean(c?.fstd);
  const sigMissing = !entry.locked && c?.signatureRequired;
  const route = isFstd ? "Simulator" : `${c?.departurePlace ?? "—"} → ${c?.arrivalPlace ?? "—"}`;
  const reg = isFstd ? `FSTD ${c?.fstd?.deviceType ?? ""}`.trim() : entry.content.aircraft?.registration ?? "—";
  const blockMin = isFstd ? c?.fstd?.totalMinutes : c?.total;
  const fn = isFstd
    ? "FSTD"
    : (c?.pic ?? 0) > 0 ? "PIC"
    : (c?.dual ?? 0) > 0 ? "DUAL"
    : (c?.coPilot ?? 0) > 0 ? "CO-PILOT"
    : (c?.instructor ?? 0) > 0 ? "INSTRUCTOR"
    : null;
  const rules = isFstd ? null : (c?.ifr ?? 0) > 0 ? ((c?.ifr ?? 0) >= (c?.total ?? 0) ? "IFR" : "Y/Z") : "VFR";

  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full flex-col gap-1 px-4 py-3 text-left outline-none transition focus-visible:bg-slate-50 hover:bg-slate-50 ${sigMissing ? "bg-amber-50/60" : ""}`}
    >
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 truncate font-mono text-sm font-semibold text-slate-800">{route}</span>
        <span className="flex-none font-mono text-sm font-semibold tabular-nums text-slate-800">{hhmmPad(blockMin)}</span>
      </div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
        <span className="font-mono tabular-nums">{formatDMY(c?.date)}</span>
        <span aria-hidden="true" className="text-slate-300">·</span>
        <span className="font-mono">{reg}</span>
        {rules && <MetaTag>{rules}</MetaTag>}
        {fn && <MetaTag>{fn}</MetaTag>}
        {sigMissing && (
          <span className="inline-flex items-center gap-1 rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-700">
            <span className="h-1.5 w-1.5 rounded-full bg-amber-400" aria-hidden="true" />
            Sig missing
          </span>
        )}
      </div>
    </button>
  );
}

function MetaTag({ children }: { children: ReactNode }) {
  return (
    <span className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
      {children}
    </span>
  );
}

function UtilityRow({
  icon,
  title,
  subtitle,
  onClick,
  disabled,
}: {
  icon: ReactNode;
  title: string;
  subtitle: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="flex w-full items-center gap-3 px-4 py-3.5 text-left transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
    >
      <span className="flex h-9 w-9 flex-none items-center justify-center rounded-lg bg-slate-100 text-slate-500">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold text-slate-800">{title}</span>
        <span className="mt-0.5 block text-xs text-slate-500">{subtitle}</span>
      </span>
      <ChevronRight />
    </button>
  );
}

interface Stats {
  totalMinutes: number;
  totalLandings: number;
  dayLandings: number;
  nightLandings: number;
  totalFlights: number;
  last90Minutes: number;
  last90Flights: number;
  picMinutes: number;
  instructorMinutes: number;
}

function computeStats(entries: api.EntryRow[]): Stats {
  const cutoff = new Date();
  cutoff.setUTCDate(cutoff.getUTCDate() - 90);
  const cutoffIso = cutoff.toISOString().slice(0, 10);
  const s: Stats = {
    totalMinutes: 0, totalLandings: 0, dayLandings: 0, nightLandings: 0,
    totalFlights: 0, last90Minutes: 0, last90Flights: 0, picMinutes: 0, instructorMinutes: 0,
  };
  for (const e of entries) {
    const c = e.content.columns;
    const fstdMins = Number(c?.fstd?.totalMinutes ?? 0);
    const flightMins = Number(c?.total ?? 0);
    const mins = fstdMins + flightMins;
    s.totalMinutes += mins;
    s.totalFlights += 1;
    s.dayLandings += Number(c?.dayLandings ?? 0);
    s.nightLandings += Number(c?.nightLandings ?? 0);
    s.picMinutes += Number(c?.pic ?? 0);
    s.instructorMinutes += Number(c?.instructor ?? 0);
    if (c?.date && c.date >= cutoffIso) {
      s.last90Minutes += mins;
      s.last90Flights += 1;
    }
  }
  s.totalLandings = s.dayLandings + s.nightLandings;
  return s;
}

/** "H:MM" for KPI figures ("0:00", "142:35"). */
function hhmm(m: unknown): string {
  const n = Number(m ?? 0);
  if (!Number.isFinite(n) || n <= 0) return "0:00";
  return `${Math.floor(n / 60)}:${String(Math.round(n) % 60).padStart(2, "0")}`;
}

/** Zero-padded "HH:MM" for a single flight's block time ("01:25", "00:00"). */
function hhmmPad(m: unknown): string {
  const n = Number(m ?? 0);
  if (!Number.isFinite(n) || n <= 0) return "00:00";
  return `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(Math.round(n) % 60).padStart(2, "0")}`;
}

function isZeroValue(v: string): boolean {
  return v === "0" || v === "0:00";
}

const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** ISO "YYYY-MM-DD" -> "DD MMM YYYY" (e.g. "29 Nov 2026"). */
function formatDMY(iso: string | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? "");
  if (!m) return iso ?? "—";
  const mon = MONTHS_SHORT[Number(m[2]) - 1] ?? m[2]!;
  return `${m[3]!} ${mon} ${m[1]!}`;
}

function PlusIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}
function ChevronRight() {
  return (
    <svg viewBox="0 0 20 20" className="h-4 w-4 flex-none text-slate-300" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <path d="M8 6l4 4-4 4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
function AirplaneIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M10.5 3.5a1.5 1.5 0 013 0V9l8 5v2l-8-2.5V19l2.5 1.5V22L12 21l-3.5 1v-1.5L11 19v-5.5L3 16v-2l7.5-5V3.5z" />
    </svg>
  );
}
function DocumentIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14 3H6a2 2 0 00-2 2v14a2 2 0 002 2h12a2 2 0 002-2V9z" />
      <path d="M14 3v6h6" />
      <path d="M8 13h8M8 17h5" />
    </svg>
  );
}
function TableIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 10h18M9 4v16" />
    </svg>
  );
}

// Keep the export available for places that re-export Dashboard if needed later.
export default Dashboard;
