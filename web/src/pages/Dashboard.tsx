import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import * as api from "../api";
import { repo, syncNow, subscribeChange } from "../lib/offline";
import { SyncIndicator } from "../components/SyncIndicator";
import { SyncErrorsBanner } from "../components/SyncErrorsBanner";
import { Alert } from "../components/ui";

/**
 * Pilot's Overview screen. A functional page header, a four-column telemetry
 * strip, two quick actions, and a scannable recent-flights ledger. Everything
 * is derived client-side from the same listEntries call the logbook uses, so
 * the page has no extra server cost.
 */
export function Dashboard() {
  const navigate = useNavigate();
  const [entries, setEntries] = useState<api.EntryRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = () =>
      repo
        .listEntries()
        .then((r) => {
          if (alive) setEntries(r.entries);
        })
        .catch((e) => {
          if (alive) setError(e instanceof Error ? e.message : "Could not load your logbook.");
        })
        .finally(() => {
          if (alive) setLoading(false);
        });
    // Show the cached logbook immediately, refresh from the server in the
    // background, and re-read whenever a sync updates the local cache.
    load();
    void syncNow();
    const unsub = subscribeChange(load);
    return () => {
      alive = false;
      unsub();
    };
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

  const status =
    stats.totalFlights > 0
      ? `FCL.050 Verified · ${stats.totalFlights} ${stats.totalFlights === 1 ? "entry" : "entries"}`
      : "FCL.050";

  const cells = [
    {
      label: "Total flight time",
      value: hhmm(stats.totalMinutes),
      sub: `across ${stats.totalFlights} flight${stats.totalFlights === 1 ? "" : "s"}`,
    },
    {
      label: "Landings",
      value: String(stats.totalLandings),
      sub: `${stats.dayLandings} day · ${stats.nightLandings} night`,
    },
    {
      label: "90-day currency",
      value: hhmm(stats.last90Minutes),
      sub: `${stats.last90DayLandings}/3 day · ${stats.last90NightLandings}/1 night landings`,
    },
    {
      label: "PIC time",
      value: hhmm(stats.picMinutes),
      sub: stats.instructorMinutes > 0 ? `${hhmm(stats.instructorMinutes)} instructor` : "all-time",
    },
  ];

  return (
    <div>
      <SyncErrorsBanner />
      {/* Page header */}
      <div className="mb-6 flex items-baseline justify-between gap-4">
        <h1 className="font-archivo text-2xl font-bold tracking-[-0.02em] text-[#0C1F3F]">Overview</h1>
        <div className="flex flex-none items-center gap-2.5">
          <SyncIndicator />
          <span className="font-mono text-[12px] text-[#5F636A]">{status}</span>
        </div>
      </div>

      {error && (
        <div className="mb-5">
          <Alert>{error}</Alert>
        </div>
      )}

      {/* Four-column telemetry strip. The grey container plus 1px grid gaps draw
          clean internal hairlines across every responsive layout. */}
      <div className="overflow-hidden rounded-[4px] border border-[#E2E4E9] bg-[#E2E4E9]">
        <div className="grid grid-cols-1 gap-px sm:grid-cols-2 lg:grid-cols-4">
          {cells.map((c) => (
            <div key={c.label} className="bg-white px-6 py-5">
              <div className="font-dmsans text-[13px] font-medium text-[#5F636A]">{c.label}</div>
              <div className="mt-1.5 font-mono text-[28px] font-semibold leading-none tabular-nums text-[#0C1F3F]">
                {c.value}
              </div>
              <div className="mt-1.5 font-dmsans text-[12px] text-[#5F636A]">{c.sub}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Quick actions */}
      <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-2">
        <ActionCard
          icon={<TableIcon />}
          title="Open logbook"
          subtitle="Search, filter, sign off, and edit entries"
          onClick={() => navigate("/logbook")}
        />
        <ActionCard
          icon={<DocumentIcon />}
          title={exporting ? "Generating…" : "Generate logbook PDF"}
          subtitle="FCL.050-compliant export with audit digest"
          onClick={exportPdf}
          disabled={exporting || loading}
        />
      </div>

      {/* Recent flights ledger */}
      <section className="mt-8">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-dmsans text-sm font-semibold text-[#0C1F3F]">Recent flights</h2>
          {!loading && recent.length > 0 && (
            <Link to="/logbook" className="font-dmsans text-[13px] font-medium text-[#0066CC] hover:underline">
              View all →
            </Link>
          )}
        </div>

        {loading ? (
          <div className="rounded-[4px] border border-[#E2E4E9] bg-white px-5 py-6 font-dmsans text-sm text-[#5F636A]">
            Loading…
          </div>
        ) : recent.length === 0 ? (
          <div className="rounded-[4px] border border-[#E2E4E9] bg-white px-5 py-10 text-center">
            <AirplaneIcon className="mx-auto h-8 w-8 text-[#C8CCD4]" />
            <p className="mt-2 font-dmsans text-sm text-[#5F636A]">No flights yet.</p>
            <Link to="/new" className="mt-1 inline-block font-dmsans text-sm font-medium text-[#0066CC] hover:underline">
              Log your first flight →
            </Link>
          </div>
        ) : (
          <div className="overflow-hidden rounded-[4px] border border-[#E2E4E9] bg-white">
            {recent.map((e, i) => (
              <LedgerRow
                key={e.id}
                entry={e}
                last={i === recent.length - 1}
                onClick={() => navigate(`/entry/${e.id}`)}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

/** One ledger row: a desktop tabular grid, collapsing to a two-line layout on mobile. */
function LedgerRow({ entry, onClick, last }: { entry: api.EntryRow; onClick: () => void; last: boolean }) {
  const c = entry.content.columns;
  const isFstd = Boolean(c?.fstd);
  const route = isFstd ? "Simulator" : `${c?.departurePlace ?? "—"} → ${c?.arrivalPlace ?? "—"}`;
  const reg = isFstd ? `FSTD ${c?.fstd?.deviceType ?? ""}`.trim() : entry.content.aircraft?.registration ?? "—";
  const blockMin = isFstd ? c?.fstd?.totalMinutes : c?.total;
  const fn = isFstd
    ? "FSTD"
    : (c?.pic ?? 0) > 0
    ? "PIC"
    : (c?.dual ?? 0) > 0
    ? "DUAL"
    : (c?.coPilot ?? 0) > 0
    ? "CO-PILOT"
    : (c?.instructor ?? 0) > 0
    ? "INSTRUCTOR"
    : null;
  const rules = isFstd ? null : (c?.ifr ?? 0) > 0 ? ((c?.ifr ?? 0) >= (c?.total ?? 0) ? "IFR" : "Y/Z") : "VFR";
  const tags = [rules, fn].filter(Boolean) as string[];
  const signed = entry.locked;
  const pending = !entry.locked && Boolean(c?.signatureRequired);
  const date = formatDMY(c?.date);
  const dur = hhmmPad(blockMin);

  return (
    <button
      type="button"
      onClick={onClick}
      className={`block w-full text-left outline-none transition hover:bg-[#F6F7F9] focus-visible:bg-[#F6F7F9] ${
        last ? "" : "border-b border-[#E2E4E9]"
      }`}
    >
      {/* Desktop tabular row */}
      <div className="hidden items-center px-5 py-3.5 md:grid md:grid-cols-[110px_160px_110px_1fr_140px_80px]">
        <span className="font-mono text-[13px] text-[#5F636A]">{date}</span>
        <span className="truncate font-mono text-[13px] font-semibold text-[#0C1F3F]">{route}</span>
        <span className="font-mono text-[13px] text-[#0C1F3F]">{reg}</span>
        <span className="flex flex-wrap items-center gap-1.5">
          {tags.map((t) => (
            <Tag key={t}>{t}</Tag>
          ))}
        </span>
        <span>
          <SignatureStatus signed={signed} pending={pending} />
        </span>
        <span className="text-right font-mono text-[13px] font-semibold tabular-nums text-[#0C1F3F]">{dur}</span>
      </div>

      {/* Mobile two-line row */}
      <div className="px-5 py-3 md:hidden">
        <div className="flex items-baseline justify-between gap-3">
          <span className="min-w-0 truncate font-mono text-[13px] font-semibold text-[#0C1F3F]">{route}</span>
          <span className="flex-none font-mono text-[13px] font-semibold tabular-nums text-[#0C1F3F]">{dur}</span>
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-mono text-[12px] text-[#5F636A]">{date}</span>
          <span aria-hidden="true" className="text-[#C8CCD4]">·</span>
          <span className="font-mono text-[12px] text-[#0C1F3F]">{reg}</span>
          {tags.map((t) => (
            <Tag key={t}>{t}</Tag>
          ))}
          <SignatureStatus signed={signed} pending={pending} />
        </div>
      </div>
    </button>
  );
}

function Tag({ children }: { children: ReactNode }) {
  return (
    <span className="rounded-[4px] border border-[#E2E4E9] bg-[#F6F7F9] px-1.5 py-0.5 font-mono text-[11px] text-[#5F636A]">
      {children}
    </span>
  );
}

function SignatureStatus({ signed, pending }: { signed: boolean; pending: boolean }) {
  if (signed) return <span className="font-mono text-[12px] text-[#0E7C5B]">Signed</span>;
  if (pending)
    return (
      <span className="rounded-[4px] border border-[#F0DFB4] bg-[#FDF8EE] px-2 py-0.5 font-mono text-[11px] text-[#8A5A00]">
        Signature pending
      </span>
    );
  return <span className="font-mono text-[12px] text-[#5F636A]">—</span>;
}

function ActionCard({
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
      className="flex w-full items-center gap-3.5 rounded-[4px] border border-[#E2E4E9] bg-white px-5 py-4 text-left transition hover:border-[#0C1F3F] disabled:cursor-not-allowed disabled:opacity-60"
    >
      <span className="flex h-9 w-9 flex-none items-center justify-center rounded-[4px] border border-[#E2E4E9] bg-[#F6F7F9] text-[#0C1F3F]">
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block font-dmsans text-sm font-semibold text-[#0C1F3F]">{title}</span>
        <span className="mt-0.5 block font-dmsans text-[13px] text-[#5F636A]">{subtitle}</span>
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
  last90DayLandings: number;
  last90NightLandings: number;
  picMinutes: number;
  instructorMinutes: number;
}

function computeStats(entries: api.EntryRow[]): Stats {
  const cutoff = new Date();
  cutoff.setUTCDate(cutoff.getUTCDate() - 90);
  const cutoffIso = cutoff.toISOString().slice(0, 10);
  const s: Stats = {
    totalMinutes: 0,
    totalLandings: 0,
    dayLandings: 0,
    nightLandings: 0,
    totalFlights: 0,
    last90Minutes: 0,
    last90Flights: 0,
    last90DayLandings: 0,
    last90NightLandings: 0,
    picMinutes: 0,
    instructorMinutes: 0,
  };
  for (const e of entries) {
    const c = e.content.columns;
    const fstdMins = Number(c?.fstd?.totalMinutes ?? 0);
    const flightMins = Number(c?.total ?? 0);
    const mins = fstdMins + flightMins;
    const dayLdg = Number(c?.dayLandings ?? 0);
    const nightLdg = Number(c?.nightLandings ?? 0);
    s.totalMinutes += mins;
    s.totalFlights += 1;
    s.dayLandings += dayLdg;
    s.nightLandings += nightLdg;
    s.picMinutes += Number(c?.pic ?? 0);
    s.instructorMinutes += Number(c?.instructor ?? 0);
    if (c?.date && c.date >= cutoffIso) {
      s.last90Minutes += mins;
      s.last90Flights += 1;
      s.last90DayLandings += dayLdg;
      s.last90NightLandings += nightLdg;
    }
  }
  s.totalLandings = s.dayLandings + s.nightLandings;
  return s;
}

/** "H:MM" for telemetry figures ("0:00", "142:35"). */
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

const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** ISO "YYYY-MM-DD" -> "DD MMM YYYY" (e.g. "03 Dec 2026"). */
function formatDMY(iso: string | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? "");
  if (!m) return iso ?? "—";
  const mon = MONTHS_SHORT[Number(m[2]) - 1] ?? m[2]!;
  return `${m[3]!} ${mon} ${m[1]!}`;
}

function ChevronRight() {
  return (
    <svg viewBox="0 0 20 20" className="h-4 w-4 flex-none text-[#5F636A]" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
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
    <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14 3H6a2 2 0 00-2 2v14a2 2 0 002 2h12a2 2 0 002-2V9z" />
      <path d="M14 3v6h6" />
      <path d="M8 13h8M8 17h5" />
    </svg>
  );
}
function TableIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 10h18M9 4v16" />
    </svg>
  );
}

// Keep the export available for places that re-export Dashboard if needed later.
export default Dashboard;
