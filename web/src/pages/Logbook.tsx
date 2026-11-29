import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link, useNavigate } from "react-router-dom";
import { Capacitor } from "@capacitor/core";
import * as api from "../api";
import { useAuth } from "../auth";
import { Alert, Button, Card, Field } from "../components/ui";
import { FilterBar } from "../components/FilterBar";
import { matchesFilter, activeCount as activeFilterCount, type FilterSpec } from "../lib/logbookFilter";
import { attributeChipSuffix } from "../lib/attributeDisplay";
import {
  ATTRIBUTE_LABELS,
  CATEGORY_LABELS,
  FUNCTION_LABELS,
  INSTRUCTOR_POSITION_LABELS,
  LAUNCH_METHOD_LABELS,
  OPERATING_ROLE_LABELS,
} from "../labels";

const SIGNER_ROLES = ["INSTRUCTOR", "EXAMINER", "ATO", "DTO", "HOT", "AIRPORT"];

function hhmm(v: number | string | null | undefined): string {
  const m = Number(v ?? 0);
  if (!Number.isFinite(m) || m <= 0) return "";
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

function clock(iso: string | undefined, local = false): string {
  return iso ? `${iso.slice(11, 16)}${local ? "L" : "Z"}` : "";
}

const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** ISO "YYYY-MM-DD" -> "DD MMM YYYY" (e.g. "29 Nov 2026"). */
function formatDMY(iso: string | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? "");
  if (!m) return iso ?? "";
  const mon = MONTHS_SHORT[Number(m[2]) - 1] ?? m[2]!;
  return `${m[3]!} ${mon} ${m[1]!}`;
}

/** A small neutral/semantic pill used in the mobile flight-card metadata row. */
function Tag({ children, tone = "slate" }: { children: ReactNode; tone?: "slate" | "green" | "amber" | "sky" | "rose" }) {
  const styles =
    tone === "green" ? "border-emerald-200 bg-emerald-50 text-emerald-700"
    : tone === "amber" ? "border-amber-200 bg-amber-50 text-amber-700"
    : tone === "sky" ? "border-sky-200 bg-sky-50 text-sky-700"
    : tone === "rose" ? "border-rose-200 bg-rose-50 text-rose-700"
    : "border-slate-200 bg-slate-50 text-slate-600";
  return <span className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[11px] font-medium ${styles}`}>{children}</span>;
}

/**
 * Compact silhouette per Part-FCL category, drawn inline so no icon library is
 * pulled in. currentColor inherits the text colour so it sits with the muted
 * registration text in the table.
 */
function CategoryIcon({ category }: { category?: string }) {
  const c = (category ?? "AEROPLANE").toUpperCase();
  const label = CATEGORY_LABELS[c] ?? "Aircraft";
  const common = { width: 14, height: 14, viewBox: "0 0 24 24", fill: "currentColor" as const, "aria-label": label };
  if (c === "HELICOPTER") {
    return (
      <svg {...common}>
        <rect x="2" y="5" width="20" height="1.4" rx=".7" />
        <rect x="11" y="6.4" width="2" height="2" />
        <path d="M3 12c0-2 2-3.6 5-3.6h5l5 2.5-2 2.5H4c-.6 0-1-.4-1-1z" />
        <path d="M14 11.6h7v1.2h-7z" />
        <path d="M20.5 9.5h1.2v3h-1.2z" />
        <rect x="3" y="15" width="14" height="1" />
        <rect x="4.5" y="13.5" width="1" height="2" />
        <rect x="14.5" y="13.5" width="1" height="2" />
      </svg>
    );
  }
  if (c === "SAILPLANE") {
    return (
      <svg {...common}>
        <path d="M12 2c-.5 0-.9.4-.9.9v6L1 11.8v1l10.1-1.2v6.8l-2 1.4v.7l2.9-.7 2.9.7v-.7l-2-1.4v-6.8L23 12.8v-1L12.9 8.9v-6c0-.5-.4-.9-.9-.9z" />
      </svg>
    );
  }
  if (c === "BALLOON") {
    return (
      <svg {...common}>
        <path d="M12 2c-4.4 0-8 3.6-8 8 0 3 1.6 5.6 4 7v.5h8V17c2.4-1.4 4-4 4-7 0-4.4-3.6-8-8-8z" />
        <path d="M9.4 17.4h1v3h-1zM13.6 17.4h1v3h-1z" />
        <path d="M8.5 20h7v2.5h-7z" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <path d="M12 2c-.6 0-1 .45-1 1v5.5L2 13v1.5l9-2.5V18l-2.5 1.5v1l3.5-1 3.5 1v-1L13 18v-6l9 2.5V13l-9-4.5V3c0-.55-.4-1-1-1z" />
    </svg>
  );
}

/** Caret on the left of each row; rotates when its row is expanded. */
/** Small native <select> to filter the logbook by aircraft category (or by
 * synthetic-training sessions). The count label reads "12 of 47" so the pilot
 * always sees how aggressive the filter is. */
function CategoryFilter({
  value, onChange, count, total,
}: { value: string; onChange: (v: string) => void; count: number; total: number }) {
  return (
    <label className="inline-flex items-center gap-2 text-xs text-slate-600">
      <span className="font-medium uppercase tracking-wide">Category</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="rounded-md border border-slate-300 bg-white px-2 py-1 text-sm text-slate-800 outline-none focus:border-brand-500 focus:ring-1 focus:ring-brand-500/30"
      >
        <option value="">All ({total})</option>
        <option value="AEROPLANE">Aeroplane</option>
        <option value="HELICOPTER">Helicopter</option>
        <option value="SAILPLANE">Sailplane</option>
        <option value="BALLOON">Balloon</option>
        <option value="FSTD">Synthetic (FSTD)</option>
      </select>
      {value && (
        <>
          <span className="tabular-nums text-slate-500">{count} of {total}</span>
          <button type="button" onClick={() => onChange("")} className="text-slate-400 underline hover:text-slate-600">clear</button>
        </>
      )}
    </label>
  );
}

/**
 * Source filter: split the list between flights logged in the app and flights
 * that arrived through the Import API (a flight school's logbook software).
 */
function SourceFilter({
  value, onChange,
}: { value: "" | "IMPORTED" | "MANUAL"; onChange: (v: "" | "IMPORTED" | "MANUAL") => void }) {
  return (
    <label className="inline-flex items-center gap-2 text-xs text-slate-600">
      <span className="font-medium uppercase tracking-wide">Source</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value as "" | "IMPORTED" | "MANUAL")}
        className="rounded-md border border-slate-300 bg-white px-2 py-1 text-sm text-slate-800 outline-none focus:border-brand-500 focus:ring-1 focus:ring-brand-500/30"
      >
        <option value="">Any</option>
        <option value="MANUAL">Logged in app</option>
        <option value="IMPORTED">Imported</option>
      </select>
    </label>
  );
}

/** A full-width select for the filters sheet, with the app's single chevron. */
function SheetSelect({
  label, value, onChange, options,
}: { label: string; value: string; onChange: (v: string) => void; options: ReadonlyArray<readonly [string, string]> }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[11px] font-semibold uppercase tracking-wider text-slate-500">{label}</span>
      <div className="relative">
        <select
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="block w-full appearance-none rounded-md border border-slate-200 bg-white py-2 pl-2.5 pr-8 text-sm outline-none transition focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20"
        >
          {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <svg viewBox="0 0 20 20" className="pointer-events-none absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <path d="M6 8l4 4 4-4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </div>
    </label>
  );
}

function Caret({ open }: { open: boolean }) {
  return (
    <svg
      width="10"
      height="10"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`text-slate-400 transition-transform ${open ? "rotate-90" : ""}`}
    >
      <path d="M9 5l7 7-7 7" />
    </svg>
  );
}

type SortKey = "date" | "aircraft" | "from" | "to" | "total";
type SortDir = "asc" | "desc";

function readStored(key: string, fallback: string): string {
  try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
}

function sortValue(e: api.EntryRow, key: SortKey): string | number {
  const c = e.content.columns;
  switch (key) {
    case "date": return c?.date ?? "";
    case "aircraft": return (e.content.aircraft?.registration ?? c?.fstd?.deviceType ?? "").toUpperCase();
    case "from": return (c?.departurePlace ?? "").toUpperCase();
    case "to": return (c?.arrivalPlace ?? "").toUpperCase();
    case "total": return Number(c?.total ?? c?.fstd?.totalMinutes ?? 0);
  }
}

function sortEntries(entries: api.EntryRow[], key: SortKey, dir: SortDir): api.EntryRow[] {
  const mult = dir === "asc" ? 1 : -1;
  return [...entries].sort((a, b) => {
    const va = sortValue(a, key);
    const vb = sortValue(b, key);
    if (typeof va === "number" && typeof vb === "number") return (va - vb) * mult;
    return String(va).localeCompare(String(vb)) * mult;
  });
}

function SortHeader({
  label,
  sortKey: thisKey,
  current,
  dir,
  onToggle,
  className,
}: {
  label: string;
  sortKey: SortKey;
  current: SortKey;
  dir: SortDir;
  onToggle: (k: SortKey) => void;
  className?: string;
}) {
  const active = current === thisKey;
  return (
    <th className={className}>
      <button
        type="button"
        onClick={() => onToggle(thisKey)}
        className={`-mx-1 inline-flex items-center gap-1 rounded px-1 py-0.5 hover:bg-slate-100 ${active ? "text-slate-900" : "text-slate-500"}`}
      >
        <span>{label}</span>
        <span className="text-[10px] leading-none">
          {active ? (dir === "asc" ? "▲" : "▼") : "▾"}
        </span>
      </button>
    </th>
  );
}

function PageControls({
  page,
  totalPages,
  pageSize,
  totalItems,
  onPage,
  onPageSize,
}: {
  page: number;
  totalPages: number;
  pageSize: number;
  totalItems: number;
  onPage: (p: number) => void;
  onPageSize: (n: number) => void;
}) {
  const first = totalItems === 0 ? 0 : (page - 1) * pageSize + 1;
  const last = Math.min(page * pageSize, totalItems);
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3 text-sm">
      <div className="flex items-center gap-2 text-slate-500">
        <span>Rows per page</span>
        <select
          className="rounded border border-slate-200 bg-white px-2 py-1 text-sm"
          value={pageSize}
          onChange={(e) => onPageSize(Number(e.target.value))}
        >
          <option value={10}>10</option>
          <option value={25}>25</option>
          <option value={50}>50</option>
          <option value={100}>100</option>
          <option value={250}>250</option>
        </select>
      </div>
      <div className="flex items-center gap-3 text-slate-600">
        <span className="tabular-nums">{first}–{last} of {totalItems}</span>
        <div className="flex items-center gap-1">
          <button type="button" className="rounded border border-slate-200 bg-white px-2 py-1 disabled:opacity-40" disabled={page <= 1} onClick={() => onPage(1)}>«</button>
          <button type="button" className="rounded border border-slate-200 bg-white px-2 py-1 disabled:opacity-40" disabled={page <= 1} onClick={() => onPage(page - 1)}>‹</button>
          <span className="px-2 tabular-nums">{page} / {totalPages}</span>
          <button type="button" className="rounded border border-slate-200 bg-white px-2 py-1 disabled:opacity-40" disabled={page >= totalPages} onClick={() => onPage(page + 1)}>›</button>
          <button type="button" className="rounded border border-slate-200 bg-white px-2 py-1 disabled:opacity-40" disabled={page >= totalPages} onClick={() => onPage(totalPages)}>»</button>
        </div>
      </div>
    </div>
  );
}

export function Logbook() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [entries, setEntries] = useState<api.EntryRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [openId, setOpenId] = useState("");
  const isSigner = (user?.roles ?? []).some((r) => SIGNER_ROLES.includes(r));
  const listRef = useRef<HTMLDivElement>(null);
  // Pilot can select unlocked entries and ask one signer to countersign the batch.
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [requestOpen, setRequestOpen] = useState(false);
  // Multi-select sign-off is on-demand on mobile: checkboxes and the batch bar
  // only appear once the pilot taps "Select".
  const [selectMode, setSelectMode] = useState(false);
  // Mobile-only overlays: the filters bottom sheet and the "⋯" overflow menu.
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  function toggleSelected(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function clearSelection() {
    setSelected(new Set());
  }
  function exitSelectMode() {
    setSelectMode(false);
    setSelected(new Set());
  }

  // Inline expansion of a row reveals its detail panel without navigating away.
  // The set lets several rows be open at once so the pilot can compare details.
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  function toggleExpanded(id: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function toggleExpandAll() {
    setExpanded((prev) => (prev.size > 0 ? new Set() : new Set(pageEntries.map((e) => e.id))));
  }

  // Filter the list by aircraft category (or by synthetic-training sessions).
  // The stats above and the bulk selection re-derive from the visible subset so
  // a filter immediately reshapes the page.
  const [categoryFilter, setCategoryFilter] = useState<string>("");
  const [showDeleted, setShowDeleted] = useState(false);
  const [sourceFilter, setSourceFilter] = useState<"" | "IMPORTED" | "MANUAL">("");
  // Advanced, field-by-field filtering (drives both the visible list and the
  // export). All conditions combine with AND; see lib/logbookFilter.
  const [filter, setFilter] = useState<FilterSpec>({ match: "AND", conditions: [] });
  const nActiveFilters = activeFilterCount(filter);

  // Sorting and pagination, persisted to localStorage so the pilot's chosen
  // page-size and sort order survive a reload.
  const [sortKey, setSortKey] = useState<SortKey>(() => {
    const v = readStored("logbook.sortKey", "date");
    return (["date","aircraft","from","to","total"] as const).includes(v as SortKey) ? (v as SortKey) : "date";
  });
  const [sortDir, setSortDir] = useState<SortDir>(() => (readStored("logbook.sortDir", "desc") === "asc" ? "asc" : "desc"));
  const [pageSize, setPageSize] = useState<number>(() => Number(readStored("logbook.pageSize", "25")));
  const [page, setPage] = useState(1);
  useEffect(() => { localStorage.setItem("logbook.sortKey", sortKey); }, [sortKey]);
  useEffect(() => { localStorage.setItem("logbook.sortDir", sortDir); }, [sortDir]);
  useEffect(() => { localStorage.setItem("logbook.pageSize", String(pageSize)); }, [pageSize]);

  const filteredEntries = entries.filter((e) => {
    if (!matchesFilter(e, filter)) return false;
    if (categoryFilter) {
      const isFstd = Boolean(e.content.columns?.fstd);
      if (categoryFilter === "FSTD") {
        if (!isFstd) return false;
      } else {
        if (isFstd) return false;
        const cat = (e.content.columns?.category ?? "AEROPLANE").toUpperCase();
        if (cat !== categoryFilter) return false;
      }
    }
    if (sourceFilter === "IMPORTED" && !e.import_source) return false;
    if (sourceFilter === "MANUAL" && e.import_source) return false;
    return true;
  });

  const sortedEntries = useMemo(
    () => sortEntries(filteredEntries, sortKey, sortDir),
    [filteredEntries, sortKey, sortDir],
  );
  const totalPages = Math.max(1, Math.ceil(sortedEntries.length / pageSize));
  // Clamp the current page when filters or page size change.
  useEffect(() => { if (page > totalPages) setPage(totalPages); }, [totalPages, page]);
  useEffect(() => { setPage(1); }, [categoryFilter, sourceFilter, showDeleted, pageSize, filter]);
  const pageEntries = useMemo(
    () => sortedEntries.slice((page - 1) * pageSize, page * pageSize),
    [sortedEntries, page, pageSize],
  );
  function toggleSort(key: SortKey) {
    if (key === sortKey) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else { setSortKey(key); setSortDir(key === "date" ? "desc" : "asc"); }
  }

  const totalMinutes = filteredEntries.reduce(
    (sum, e) => sum + (Number(e.content.columns?.total) || 0) + (Number(e.content.columns?.fstd?.totalMinutes) || 0),
    0,
  );
  const totalLandings = filteredEntries.reduce(
    (sum, e) => sum + (Number(e.content.columns?.dayLandings) || 0) + (Number(e.content.columns?.nightLandings) || 0),
    0,
  );

  useEffect(() => {
    setLoading(true);
    api
      .listEntries({ includeVoided: showDeleted })
      .then((r) => setEntries(r.entries))
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load entries."))
      .finally(() => setLoading(false));
  }, [showDeleted]);

  async function exportPdf() {
    setExporting(true);
    setError(null);
    try {
      // When any filter narrows the list, export exactly the visible entries by
      // id so the PDF matches what the pilot sees (FOCA 2.5.1 period exports);
      // otherwise export the complete logbook.
      const filtersActive = Boolean(categoryFilter) || sourceFilter !== "" || nActiveFilters > 0;
      await api.presentLogbookPdf(filtersActive ? { ids: filteredEntries.map((e) => e.id) } : undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not export.");
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* Header: title + inline KPIs on the left, desktop actions on the right. */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-ink">Logbook</h1>
          <p className="mt-0.5 text-sm text-slate-500">
            <span className="font-mono font-semibold tabular-nums text-slate-700">{hhmm(totalMinutes) || "0:00"}</span> total
            <span className="px-1.5 text-slate-300">·</span>
            <span className="font-mono font-semibold tabular-nums text-slate-700">{totalLandings}</span> ldg
          </p>
        </div>
        <div className="hidden gap-2 md:flex">
          <Link to="/import"><Button variant="ghost">Import</Button></Link>
          <Button variant="ghost" onClick={exportPdf} disabled={exporting || filteredEntries.length === 0}>
            {exporting ? "Preparing..." : "Export PDF"}
          </Button>
          <Link to="/new"><Button>New entry</Button></Link>
        </div>
      </div>

      {/* Mobile tabs. */}
      <div className="md:hidden">
        <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5 text-sm font-medium">
          <span className="rounded-md bg-white px-3 py-1 text-slate-800 shadow-sm">Flight log</span>
          <button type="button" onClick={() => navigate("/account")} className="rounded-md px-3 py-1 text-slate-500 hover:text-slate-700">Settings</button>
        </div>
      </div>

      {/* Mobile action bar: primary CTA + overflow menu. */}
      <div className="flex items-center gap-2 md:hidden">
        <button
          type="button"
          onClick={() => navigate("/new")}
          className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-brand-700"
        >
          <span className="text-base leading-none">+</span> New flight
        </button>
        <div className="relative">
          <button
            type="button"
            onClick={() => setMoreOpen((v) => !v)}
            aria-label="More actions"
            aria-expanded={moreOpen}
            className="flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
          >
            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="19" cy="12" r="1.6" /></svg>
          </button>
          {moreOpen && (
            <>
              <button type="button" aria-hidden="true" tabIndex={-1} onClick={() => setMoreOpen(false)} className="fixed inset-0 z-10 cursor-default" />
              <div className="absolute right-0 z-20 mt-1 w-48 overflow-hidden rounded-lg border border-slate-200 bg-white py-1 shadow-lg">
                <button type="button" onClick={() => { setMoreOpen(false); navigate("/import"); }} className="block w-full px-3 py-2.5 text-left text-sm text-slate-700 hover:bg-slate-50">Import CSV</button>
                <button type="button" onClick={() => { setMoreOpen(false); void exportPdf(); }} disabled={exporting || filteredEntries.length === 0} className="block w-full px-3 py-2.5 text-left text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50">{exporting ? "Preparing…" : "Download report"}</button>
              </div>
            </>
          )}
        </div>
      </div>

      {error && <Alert>{error}</Alert>}

      {/* Mobile filters + select row. */}
      {entries.length > 0 && (
        <div className="flex items-center justify-between gap-2 md:hidden">
          <button
            type="button"
            onClick={() => setFiltersOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-50"
          >
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 5h18l-7 8v5l-4 2v-7z" /></svg>
            Filters
            {nActiveFilters + (categoryFilter ? 1 : 0) + (sourceFilter ? 1 : 0) > 0 && (
              <span className="inline-flex h-5 min-w-[1.25rem] items-center justify-center rounded-full bg-brand-600 px-1 text-[11px] font-semibold text-white">
                {nActiveFilters + (categoryFilter ? 1 : 0) + (sourceFilter ? 1 : 0)}
              </span>
            )}
          </button>
          {selectMode ? (
            <button type="button" onClick={exitSelectMode} className="text-sm font-medium text-slate-600 hover:text-slate-800">Cancel</button>
          ) : (
            <button type="button" onClick={() => setSelectMode(true)} className="text-sm font-medium text-brand-600 hover:text-brand-700">Select</button>
          )}
        </div>
      )}

      {/* Desktop advanced filter bar. */}
      {entries.length > 0 && (
        <div className="hidden md:block">
          <FilterBar spec={filter} onChange={setFilter} activeCount={nActiveFilters} />
        </div>
      )}

      {/* Desktop selection action bar. */}
      {selected.size > 0 && (
        <div className="hidden items-center justify-between rounded-md border border-brand-200 bg-brand-50 px-3 py-2 text-sm md:flex">
          <span className="font-medium text-brand-800">{selected.size} {selected.size === 1 ? "entry" : "entries"} selected</span>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={clearSelection}>Clear</Button>
            <Button onClick={() => setRequestOpen(true)}>Request sign-off</Button>
          </div>
        </div>
      )}

      {requestOpen && (
        <BulkSignoffDialog
          entryIds={[...selected]}
          onClose={() => setRequestOpen(false)}
          onSuccess={() => {
            setRequestOpen(false);
            exitSelectMode();
          }}
        />
      )}

      {/* Mobile filters bottom sheet. */}
      {filtersOpen && createPortal(
        <div className="fixed inset-0 z-40 flex items-end justify-center sm:items-center" role="dialog" aria-modal="true" aria-label="Filters">
          <button type="button" aria-label="Close" onClick={() => setFiltersOpen(false)} className="absolute inset-0 bg-slate-900/40" />
          <div className="relative z-10 flex max-h-[85vh] w-full flex-col overflow-hidden rounded-t-2xl bg-white shadow-xl sm:max-w-md sm:rounded-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
              <span className="text-sm font-semibold text-slate-800">Filters</span>
              <button type="button" onClick={() => setFiltersOpen(false)} aria-label="Close" className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600">
                <svg viewBox="0 0 20 20" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M6 6l8 8M14 6l-8 8" strokeLinecap="round" /></svg>
              </button>
            </div>
            <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
              <SheetSelect label="Category" value={categoryFilter} onChange={setCategoryFilter} options={[["", `All (${entries.length})`], ["AEROPLANE", "Aeroplane"], ["HELICOPTER", "Helicopter"], ["SAILPLANE", "Sailplane"], ["BALLOON", "Balloon"], ["FSTD", "Synthetic (FSTD)"]]} />
              <SheetSelect label="Source" value={sourceFilter} onChange={(v) => setSourceFilter(v as "" | "IMPORTED" | "MANUAL")} options={[["", "Any"], ["MANUAL", "Logged in app"], ["IMPORTED", "Imported"]]} />
              <label className="flex items-center gap-2 text-sm text-slate-700">
                <input type="checkbox" checked={showDeleted} onChange={(e) => setShowDeleted(e.target.checked)} />
                Show deleted
              </label>
              <div>
                <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">Advanced</div>
                <FilterBar spec={filter} onChange={setFilter} activeCount={nActiveFilters} />
              </div>
            </div>
            <div className="border-t border-slate-200 px-4 py-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)]">
              <button type="button" onClick={() => setFiltersOpen(false)} className="w-full rounded-lg bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-brand-700">Done</button>
            </div>
          </div>
        </div>,
        document.body,
      )}

      <div ref={listRef} className="scroll-mt-4" />
      <Card>
        {loading ? (
          <p className="text-sm text-slate-500">Loading...</p>
        ) : entries.length === 0 ? (
          <p className="text-sm text-slate-500">No entries yet. Record your first flight.</p>
        ) : (
          <div className="hidden overflow-x-auto md:block">
            <div className="flex items-center justify-between gap-3 pb-2">
              <div className="flex flex-wrap items-center gap-3">
                <CategoryFilter value={categoryFilter} onChange={setCategoryFilter} count={filteredEntries.length} total={entries.length} />
                <SourceFilter value={sourceFilter} onChange={setSourceFilter} />
                <label className="flex cursor-pointer items-center gap-1.5 text-sm text-slate-600">
                  <input
                    type="checkbox"
                    className="h-3.5 w-3.5"
                    checked={showDeleted}
                    onChange={(e) => setShowDeleted(e.target.checked)}
                  />
                  Show deleted
                </label>
                {filteredEntries.length !== entries.length && (
                  <span className="text-xs text-slate-500">
                    Showing <span className="tabular-nums">{filteredEntries.length}</span> of <span className="tabular-nums">{entries.length}</span>
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={toggleExpandAll}
                className="text-xs text-slate-500 underline hover:text-slate-700"
              >
                {expanded.size > 0 ? "Collapse all" : "Expand all"}
              </button>
            </div>
            <table className="w-full whitespace-nowrap text-sm">
              <thead>
                <tr className="border-b text-left text-xs uppercase tracking-wide text-slate-500">
                  <th className="px-2 py-2">
                    <input
                      type="checkbox"
                      aria-label="Select all unlocked entries"
                      checked={
                        filteredEntries.filter((e) => !e.locked).length > 0 &&
                        filteredEntries.filter((e) => !e.locked).every((e) => selected.has(e.id))
                      }
                      onChange={(ev) => {
                        const open = filteredEntries.filter((e) => !e.locked).map((e) => e.id);
                        setSelected(ev.target.checked ? new Set(open) : new Set());
                      }}
                    />
                  </th>
                  <th className="w-3 px-2 py-2" aria-hidden="true"></th>
                  <SortHeader label="Date" sortKey="date" current={sortKey} dir={sortDir} onToggle={toggleSort} className="px-2 py-2 font-medium" />
                  <SortHeader label="Aircraft" sortKey="aircraft" current={sortKey} dir={sortDir} onToggle={toggleSort} className="px-2 py-2 font-medium" />
                  <SortHeader label="From" sortKey="from" current={sortKey} dir={sortDir} onToggle={toggleSort} className="px-2 py-2 font-medium" />
                  <SortHeader label="To" sortKey="to" current={sortKey} dir={sortDir} onToggle={toggleSort} className="px-2 py-2 font-medium" />
                  <th className="px-2 py-2 text-right font-medium">Off</th>
                  <th className="px-2 py-2 text-right font-medium">On</th>
                  <SortHeader label="Total" sortKey="total" current={sortKey} dir={sortDir} onToggle={toggleSort} className="px-2 py-2 text-right font-medium" />
                  <th className="px-2 py-2 font-medium">Function</th>
                  <th className="px-2 py-2 text-right font-medium">PIC</th>
                  <th className="px-2 py-2 text-right font-medium">Co</th>
                  <th className="px-2 py-2 text-right font-medium">Dual</th>
                  <th className="px-2 py-2 text-right font-medium">Instr</th>
                  <th className="px-2 py-2 text-right font-medium">Night</th>
                  <th className="px-2 py-2 text-right font-medium">IFR</th>
                  <th className="px-2 py-2 text-right font-medium">Ldg</th>
                  <th className="px-2 py-2 font-medium">PIC name</th>
                  <th className="px-2 py-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="font-mono text-[13px]">
                {filteredEntries.length === 0 && (
                  <tr><td colSpan={19} className="px-3 py-6 text-center text-sm italic text-slate-400">No entries match this filter.</td></tr>
                )}
                {pageEntries.map((e) => {
                  const c = e.content.columns;
                  const fstd = c?.fstd;
                  const open = expanded.has(e.id);
                  const isVoided = Boolean(e.voided);
                  return (
                    <Fragment key={e.id}>
                      <tr
                        className={`cursor-pointer border-b last:border-0 hover:bg-slate-50 ${isVoided ? "text-slate-400 line-through" : ""}`}
                        onClick={() => toggleExpanded(e.id)}
                        aria-expanded={open}
                      >
                        <td className="px-2 py-2 no-underline" onClick={(ev) => ev.stopPropagation()}>
                          <input
                            type="checkbox"
                            aria-label={`Select entry ${c?.date ?? ""}`}
                            checked={selected.has(e.id)}
                            disabled={e.locked || isVoided}
                            onChange={() => toggleSelected(e.id)}
                          />
                        </td>
                        <td className="px-2 py-2 no-underline"><Caret open={open} /></td>
                        <td className="px-2 py-2">
                          {c?.date}
                          {isVoided && e.voided_at ? (
                            <span className="ml-2 inline-block rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-rose-700 no-underline">
                              Deleted {e.voided_at.slice(0, 10)}
                            </span>
                          ) : null}
                        </td>
                        <td className="px-2 py-2">
                          {fstd ? (
                            <span className="text-slate-500">FSTD {fstd.deviceType}</span>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 text-slate-700">
                              <CategoryIcon category={c?.category} />
                              <span>{e.content.aircraft?.registration}</span>
                              <span className="text-slate-400">{e.content.aircraft?.makeModelVariant}</span>
                            </span>
                          )}
                        </td>
                        <td className="px-2 py-2">{c?.departurePlace}</td>
                        <td className="px-2 py-2">{c?.arrivalPlace}</td>
                        <td className="px-2 py-2 text-right">{clock(c?.departureTime, c?.timesLocal)}</td>
                        <td className="px-2 py-2 text-right">{clock(c?.arrivalTime, c?.timesLocal)}</td>
                        <td className="px-2 py-2 text-right font-semibold">{fstd ? hhmm(fstd.totalMinutes) : hhmm(c?.total)}</td>
                        <td className="px-2 py-2 font-sans">{FUNCTION_LABELS[e.content.function?.primary ?? ""] ?? ""}</td>
                        <td className="px-2 py-2 text-right">{hhmm(c?.pic)}</td>
                        <td className="px-2 py-2 text-right">{hhmm(c?.coPilot)}</td>
                        <td className="px-2 py-2 text-right">{hhmm(c?.dual)}</td>
                        <td className="px-2 py-2 text-right">{hhmm(c?.instructor)}</td>
                        <td className="px-2 py-2 text-right">{hhmm(c?.night)}</td>
                        <td className="px-2 py-2 text-right">{hhmm(c?.ifr)}</td>
                        <td className="px-2 py-2 text-right">
                          {(c?.dayLandings ?? 0) + (c?.nightLandings ?? 0) || ""}
                        </td>
                        <td className="px-2 py-2 font-sans">{e.content.picName}</td>
                        <td className="px-2 py-2 font-sans">
                          <div className="flex flex-wrap items-center gap-1">
                            {e.locked ? (
                              <span className="rounded bg-emerald-50 px-2 py-0.5 text-xs text-emerald-700">Signed</span>
                            ) : (
                              <span className="rounded bg-slate-100 px-2 py-0.5 text-xs text-slate-600">Open</span>
                            )}
                            {e.import_source && (
                              <span
                                className="rounded bg-sky-50 px-2 py-0.5 text-xs text-sky-700"
                                title={`Imported from ${e.import_source}`}
                              >
                                Imported
                              </span>
                            )}
                          </div>
                        </td>
                      </tr>
                      {open && (
                        <tr className="border-b bg-slate-50/70 last:border-0">
                          <td colSpan={19} className="px-0 py-0">
                            <EntryDetailPanel entry={e} onEdit={() => navigate(`/entry/${e.id}`)} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
            {totalPages > 1 && (
              <PageControls
                page={page}
                totalPages={totalPages}
                pageSize={pageSize}
                totalItems={sortedEntries.length}
                onPage={setPage}
                onPageSize={setPageSize}
              />
            )}
          </div>
        )}

        {/* Mobile: a scannable card per entry. */}
        {!loading && entries.length > 0 && (
          <div className="md:hidden">
            {filteredEntries.length === 0 ? (
              <p className="text-sm italic text-slate-400">No entries match this filter.</p>
            ) : (
              <>
                <ul className="space-y-3">
                  {pageEntries.map((e) => {
                    const c = e.content.columns;
                    const fstd = c?.fstd;
                    const open = expanded.has(e.id);
                    const isVoided = Boolean(e.voided);
                    const selectable = !e.locked && !isVoided;
                    const isSelected = selected.has(e.id);
                    const route = fstd ? "Simulator" : `${c?.departurePlace ?? "—"} → ${c?.arrivalPlace ?? "—"}`;
                    const block = hhmm(fstd ? fstd.totalMinutes : c?.total) || "00:00";
                    const times = fstd ? "" : `${clock(c?.departureTime, c?.timesLocal)}–${clock(c?.arrivalTime, c?.timesLocal)}`;
                    const aircraft = fstd
                      ? `FSTD ${fstd.deviceType ?? ""}`.trim()
                      : [e.content.aircraft?.registration, e.content.aircraft?.makeModelVariant].filter(Boolean).join(" · ");
                    const fnKey = e.content.function?.primary;
                    const fnLabel = fnKey ? FUNCTION_LABELS[fnKey] ?? fnKey : null;
                    const pic = e.content.picName;
                    const ldg = (c?.dayLandings ?? 0) + (c?.nightLandings ?? 0);
                    const sigMissing = !e.locked && !isVoided && c?.signatureRequired;
                    return (
                      <li key={e.id} className={`overflow-hidden rounded-xl border bg-white ${isSelected ? "border-brand-300 ring-1 ring-brand-200" : "border-slate-200"} ${isVoided ? "opacity-60" : ""}`}>
                        <button
                          type="button"
                          onClick={() => { if (selectMode) { if (selectable) toggleSelected(e.id); } else toggleExpanded(e.id); }}
                          aria-expanded={!selectMode && open}
                          className="flex w-full items-start gap-3 px-4 py-3 text-left outline-none transition active:bg-slate-50"
                        >
                          {selectMode && (
                            <span className={`mt-0.5 flex h-5 w-5 flex-none items-center justify-center rounded-full border ${isSelected ? "border-brand-600 bg-brand-600 text-white" : "border-slate-300 bg-white"} ${selectable ? "" : "opacity-40"}`}>
                              {isSelected && (
                                <svg viewBox="0 0 20 20" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true"><path d="M5 10l3 3 7-7" strokeLinecap="round" strokeLinejoin="round" /></svg>
                              )}
                            </span>
                          )}
                          <span className={`min-w-0 flex-1 ${isVoided ? "line-through decoration-rose-400" : ""}`}>
                            <span className="flex items-baseline justify-between gap-3">
                              <span className="truncate font-mono text-sm font-semibold text-slate-800">{route}</span>
                              <span className="flex-none font-mono text-sm font-semibold tabular-nums text-slate-800">{block}</span>
                            </span>
                            <span className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-slate-500">
                              <span className="font-mono tabular-nums">{formatDMY(c?.date)}</span>
                              {times && (<><span aria-hidden="true" className="text-slate-300">·</span><span className="font-mono tabular-nums">{times}</span></>)}
                              {aircraft && (<><span aria-hidden="true" className="text-slate-300">·</span><span className="truncate font-mono">{aircraft}</span></>)}
                            </span>
                            <span className="mt-2 flex flex-wrap items-center gap-1.5">
                              {fnLabel && <Tag>{fnLabel}{pic ? ` (${pic})` : ""}</Tag>}
                              {ldg > 0 && <Tag>{ldg} Ldg</Tag>}
                              {isVoided ? (
                                <Tag tone="rose">Deleted{e.voided_at ? ` ${e.voided_at.slice(0, 10)}` : ""}</Tag>
                              ) : e.locked ? (
                                <Tag tone="green">Signed</Tag>
                              ) : sigMissing ? (
                                <Tag tone="amber">Sig missing</Tag>
                              ) : null}
                              {e.import_source && <Tag tone="sky">Imported</Tag>}
                            </span>
                          </span>
                          {!selectMode && <span className="mt-0.5 flex-none"><Caret open={open} /></span>}
                        </button>
                        {open && !selectMode && (
                          <div className="border-t border-slate-100 px-4 pb-4 pt-3">
                            <EntryDetailPanel entry={e} onEdit={() => navigate(`/entry/${e.id}`)} compact />
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>

                {/* Smart pagination: only shown when the list spans more than one page. */}
                {totalPages > 1 && (
                  <div className="mt-4 flex items-center justify-center gap-4 text-sm">
                    <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)} className="rounded-md border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-600 disabled:opacity-40">‹ Prev</button>
                    <span className="tabular-nums text-slate-500">Page {page} of {totalPages}</span>
                    <button type="button" disabled={page >= totalPages} onClick={() => setPage(page + 1)} className="rounded-md border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-600 disabled:opacity-40">Next ›</button>
                  </div>
                )}

                {/* Spacer so the sticky sign-off bar never hides the last card. */}
                {selectMode && <div className="h-24" aria-hidden="true" />}
              </>
            )}
          </div>
        )}
      </Card>

      {/* Sticky batch sign-off bar (mobile select mode). */}
      {selectMode && createPortal(
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 px-4 pt-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] shadow-[0_-4px_12px_rgba(15,23,42,0.05)] backdrop-blur md:hidden">
          {selected.size === 0 && (
            <p className="mb-2 text-center text-xs text-slate-500">Pick the flights one signer should countersign together.</p>
          )}
          <button
            type="button"
            disabled={selected.size === 0}
            onClick={() => setRequestOpen(true)}
            className="w-full rounded-lg bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-brand-700 disabled:opacity-50"
          >
            Request sign-off ({selected.size})
          </button>
        </div>,
        document.body,
      )}

      {isSigner && (
        <Card>
          <h2 className="mb-1 font-medium">Open an entry to sign</h2>
          <p className="mb-3 text-sm text-slate-500">
            Paste the entry ID a pilot shared with you to review and countersign it.
          </p>
          <form
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (openId.trim()) navigate(`/entry/${openId.trim()}`);
            }}
          >
            <div className="flex-1">
              <Field label="Entry ID" value={openId} onChange={(e) => setOpenId(e.target.value)} />
            </div>
            <Button type="submit" variant="ghost" disabled={!openId.trim()}>
              Open
            </Button>
          </form>
        </Card>
      )}
    </div>
  );
}

/**
 * Inline expansion of a row: three short columns mirroring the entry-detail
 * page. Driven by what `listEntries` already returns, so no extra request is
 * needed to open a row. Signature signer details (name, place, date) still
 * live on the full detail page reached by "Open full page".
 */
function EntryDetailPanel({
  entry,
  onEdit,
  compact = false,
}: {
  entry: api.EntryRow;
  onEdit: () => void;
  compact?: boolean;
}) {
  const c = entry.content.columns;
  const fstd = c?.fstd;
  const isBalloon = (c?.category ?? "").toUpperCase() === "BALLOON";
  const balloonGroup = isBalloon
    ? (() => {
        const groups: Array<["A" | "B" | "C" | "D", number | undefined]> = [
          ["A", c?.balloonGroupA],
          ["B", c?.balloonGroupB],
          ["C", c?.balloonGroupC],
          ["D", c?.balloonGroupD],
        ];
        const hit = groups.find(([, v]) => (v ?? 0) > 0);
        return hit ? `${hit[0]} — ${hhmm(hit[1])}` : undefined;
      })()
    : undefined;

  return (
    <div className={`${compact ? "" : "px-5 pb-5 pt-4"} grid gap-5 ${compact ? "" : "md:grid-cols-3"}`}>
      <div>
        <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
          Time breakdown
        </h3>
        <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1.5 text-[13px]">
          {fstd ? (
            <>
              <Dt>FSTD total</Dt><Dd mono>{hhmm(fstd.totalMinutes)}</Dd>
              <Dt>Device</Dt><Dd>{fstd.deviceType} ({fstd.qualificationNumber})</Dd>
            </>
          ) : isBalloon ? (
            <>
              {balloonGroup && (<><Dt>Hot-air group</Dt><Dd mono>{balloonGroup}</Dd></>)}
              {(c?.balloonGas ?? 0) > 0 && (<><Dt>Gas</Dt><Dd mono>{hhmm(c?.balloonGas)}</Dd></>)}
              {(c?.night ?? 0) > 0 && (<><Dt>Night</Dt><Dd mono>{hhmm(c?.night)}</Dd></>)}
              <Dt>Landings</Dt><Dd>{c?.dayLandings ?? 0} day · {c?.nightLandings ?? 0} night</Dd>
              {c?.dayNightPattern && (<><Dt>Day/night</Dt><Dd mono>{c.dayNightPattern}</Dd></>)}
            </>
          ) : (
            <>
              {(c?.singleEngine ?? 0) > 0 && (<><Dt>Single-engine</Dt><Dd mono>{hhmm(c?.singleEngine)}</Dd></>)}
              {(c?.multiEngine ?? 0) > 0 && (<><Dt>Multi-engine</Dt><Dd mono>{hhmm(c?.multiEngine)}</Dd></>)}
              {(c?.multiPilot ?? 0) > 0 && (<><Dt>Multi-pilot</Dt><Dd mono>{hhmm(c?.multiPilot)}</Dd></>)}
              {(c?.night ?? 0) > 0 && (<><Dt>Night</Dt><Dd mono>{hhmm(c?.night)}</Dd></>)}
              {(c?.ifr ?? 0) > 0 && (<><Dt>IFR</Dt><Dd mono>{hhmm(c?.ifr)}</Dd></>)}
              <Dt>Landings</Dt><Dd>{c?.dayLandings ?? 0} day · {c?.nightLandings ?? 0} night</Dd>
              {c?.dayNightPattern && (<><Dt>Day/night</Dt><Dd mono>{c.dayNightPattern}</Dd></>)}
            </>
          )}
        </dl>
      </div>

      <div>
        <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
          Function &amp; classification
        </h3>
        <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1.5 text-[13px]">
          {entry.content.function?.primary && (
            <><Dt>Pilot function</Dt><Dd>{FUNCTION_LABELS[entry.content.function.primary] ?? entry.content.function.primary}</Dd></>
          )}
          {c?.operatingRole && (<><Dt>Operating role</Dt><Dd>{OPERATING_ROLE_LABELS[c.operatingRole] ?? c.operatingRole}</Dd></>)}
          {c?.crewSize && c.crewSize > 0 && (
            <><Dt>Operating crew</Dt><Dd>{c.crewSize}{c.crewSize > 2 ? " (augmented)" : ""}</Dd></>
          )}
          {c?.category && (<><Dt>Category</Dt><Dd>{CATEGORY_LABELS[c.category] ?? c.category}</Dd></>)}
          {c?.instructorPosition && (
            <><Dt>Instructor seat</Dt><Dd>{INSTRUCTOR_POSITION_LABELS[c.instructorPosition] ?? c.instructorPosition}</Dd></>
          )}
          {c?.launchMethod && (<><Dt>Launch</Dt><Dd>{LAUNCH_METHOD_LABELS[c.launchMethod] ?? c.launchMethod}</Dd></>)}
          {c?.balloonFlightType && (
            <><Dt>Flight type</Dt><Dd>{c.balloonFlightType === "TETHERED" ? "Tethered" : "Free flight"}</Dd></>
          )}
          {c?.inflations !== undefined && (<><Dt>Inflations</Dt><Dd mono>{c.inflations}</Dd></>)}
          {c?.departurePlaceName && (<><Dt>From name</Dt><Dd>{c.departurePlaceName}</Dd></>)}
          {c?.arrivalPlaceName && (<><Dt>To name</Dt><Dd>{c.arrivalPlaceName}</Dd></>)}
        </dl>
        {c?.attributes && c.attributes.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {c.attributes.map((a) => (
              <span key={a} className="rounded-full bg-slate-200/70 px-2.5 py-0.5 text-[11px] text-slate-700">
                {ATTRIBUTE_LABELS[a] ?? a}{attributeChipSuffix(a, c)}
              </span>
            ))}
          </div>
        )}
      </div>

      <div>
        <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
          Remarks &amp; sign-off
        </h3>
        {entry.content.remarks ? (
          <p className="text-[13px] italic text-slate-700">{entry.content.remarks}</p>
        ) : (
          <p className="text-[13px] text-slate-400">No remarks.</p>
        )}
        <p className="mt-2 text-[12.5px] text-slate-600">
          {entry.locked
            ? "Countersigned — open the full page for signer details."
            : c?.signatureRequired
              ? <span className="text-amber-700">Requires a sign-off before it can be credited.</span>
              : "No sign-off recorded."}
        </p>
        <div className="mt-3 flex gap-2">
          <Link to={`/entry/${entry.id}`} className="rounded-md border border-slate-300 bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50">
            Open full page
          </Link>
          {!entry.locked && (
            <button
              type="button"
              onClick={(ev) => { ev.stopPropagation(); onEdit(); }}
              className="rounded-md border border-slate-300 bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Edit
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function Dt({ children }: { children: ReactNode }) {
  return <dt className="text-slate-500">{children}</dt>;
}
function Dd({ children, mono = false }: { children: ReactNode; mono?: boolean }) {
  return <dd className={`m-0 text-right text-slate-900 ${mono ? "font-mono tabular-nums" : ""}`}>{children}</dd>;
}

const CAPACITY_LABELS: Record<string, string> = {
  INSTRUCTOR: "Instructor",
  EXAMINER: "Examiner",
  SUPERVISING_PIC: "Supervising PIC",
  ATO: "ATO",
  DTO: "DTO",
  HOT: "Head of training",
  AIRPORT: "Airport",
  OTHER: "Other",
};

/** Modal: ask one signer to countersign every entry in a batch with one link. */
function BulkSignoffDialog({
  entryIds,
  onClose,
  onSuccess,
}: {
  entryIds: string[];
  onClose: () => void;
  onSuccess: () => void;
}) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [capacity, setCapacity] = useState("INSTRUCTOR");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<{ link: string; emailed: boolean; emailConfigured: boolean; entryCount: number } | null>(null);
  const navigate = useNavigate();

  // Hand the device to the instructor to sign right here: create the same
  // one-time token with no email, then open the signing page on this device.
  async function signInPerson() {
    setErr(null);
    setBusy(true);
    try {
      const r = await api.requestSignoffBatch({ entryIds, capacity, inPerson: true });
      const token = r.token ?? new URL(r.link).pathname.split("/sign/")[1];
      if (!token) throw new Error("Could not open the signing page.");
      onSuccess();
      navigate(`/sign/${token}`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not start in-person sign-off.");
      setBusy(false);
    }
  }

  async function submit() {
    setErr(null);
    if (!name.trim() || !email.trim()) {
      setErr("Signer name and email are required.");
      return;
    }
    setBusy(true);
    try {
      const r = await api.requestSignoffBatch({
        entryIds,
        signerName: name.trim(),
        signerEmail: email.trim(),
        capacity,
      });
      setResult({ link: r.link, emailed: r.emailed, emailConfigured: r.emailConfigured, entryCount: r.entryCount });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not request sign-off.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-30 flex items-center justify-center bg-slate-900/40 p-4" onClick={onClose}>
      <div
        className="w-full max-w-md rounded-xl bg-white p-5 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        {result ? (
          <div className="space-y-3 text-sm">
            <h2 className="text-base font-semibold">
              Sign-off requested for {result.entryCount} {result.entryCount === 1 ? "entry" : "entries"}
            </h2>
            <p className="text-slate-600">
              {result.emailed
                ? "We emailed the signer the one-time link. You can also share it directly:"
                : result.emailConfigured
                  ? "We could not send the email; share the link directly:"
                  : "Email isn't configured on this server, so share the link directly:"}
            </p>
            <div className="rounded-md bg-slate-50 p-2 font-mono text-xs break-all">{result.link}</div>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => navigator.clipboard?.writeText(result.link)}>Copy link</Button>
              <Button onClick={onSuccess}>Done</Button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <h2 className="text-base font-semibold">Request sign-off</h2>
            <p className="text-sm text-slate-600">
              One signer will countersign {entryIds.length} {entryIds.length === 1 ? "entry" : "entries"} with a single
              signature.
            </p>
            {err && <Alert>{err}</Alert>}
            <label className="block text-sm">
              <span className="mb-1 block font-medium text-slate-700">Capacity</span>
              <select
                className="block min-h-[2.625rem] w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-base outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/30"
                value={capacity}
                onChange={(e) => setCapacity(e.target.value)}
              >
                {Object.entries(CAPACITY_LABELS).map(([v, l]) => (
                  <option key={v} value={v}>{l}</option>
                ))}
              </select>
            </label>

            {/* In-person hand-over: native app only, so the website is unchanged. */}
            {Capacitor.isNativePlatform() && (
              <>
                <Button onClick={signInPerson} disabled={busy} className="w-full">
                  {busy ? "Opening..." : "Instructor is here — sign on this device"}
                </Button>
                <p className="text-xs text-slate-500">
                  Hand your device to the instructor to sign now. No email needed.
                </p>
                <div className="flex items-center gap-3">
                  <span className="h-px flex-1 bg-slate-200" />
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">or send a link</span>
                  <span className="h-px flex-1 bg-slate-200" />
                </div>
              </>
            )}

            <Field label="Signer name" value={name} onChange={(e) => setName(e.target.value)} required />
            <Field label="Signer email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
              <Button onClick={submit} disabled={busy}>{busy ? "Sending..." : "Send request"}</Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
