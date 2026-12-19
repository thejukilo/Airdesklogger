import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link, useNavigate } from "react-router-dom";
import * as api from "../api";
import { repo, syncNow, subscribeChange } from "../lib/offline";
import { SyncIndicator } from "../components/SyncIndicator";
import { SyncErrorsBanner } from "../components/SyncErrorsBanner";
import { useAuth } from "../auth";
import { Alert, Button, Field } from "../components/ui";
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

/** "HH:MM" straight through, or the time portion of an ISO datetime. */
function hm(t: string | undefined): string {
  if (!t) return "";
  return t.length <= 5 ? t : t.slice(11, 16);
}

/** Block time as "13:21 - 14:34Z" (or L when the pilot logged local time). */
function blockUtc(c: api.EntryColumns | undefined): string {
  if (!c) return "";
  const off = hm(c.departureTime);
  const on = hm(c.arrivalTime);
  if (!off && !on) return "";
  const suffix = c.timesLocal ? "L" : "Z";
  return `${off} - ${on}${suffix}`;
}

/** The pilot function label plus the time credited to it, e.g. "PIC · 01:13". */
function functionInfo(e: api.EntryRow): { label: string; time: string } | null {
  const fnKey = e.content.function?.primary;
  if (!fnKey) return null;
  const label = FUNCTION_LABELS[fnKey] ?? fnKey;
  const c = e.content.columns;
  const time =
    fnKey === "PIC" || fnKey === "PICUS" || fnKey === "SPIC"
      ? c?.pic
      : fnKey === "CO_PILOT" || fnKey === "CRUISE_RELIEF"
        ? c?.coPilot
        : fnKey === "DUAL"
          ? c?.dual
          : c?.total;
  return { label, time: hhmm(time) || "00:00" };
}

/** Signature state badge: Signed / Sign-off required / Open / Deleted. 4px, no dots. */
function StatusBadge({ entry }: { entry: api.EntryRow }) {
  if (entry.voided) {
    return (
      <span className="inline-flex items-center rounded-[4px] border border-[#E2E4E9] bg-[#F6F7F9] px-2 py-0.5 font-mono text-[11px] text-[#8A5A00]">
        Deleted{entry.voided_at ? ` ${entry.voided_at.slice(0, 10)}` : ""}
      </span>
    );
  }
  // Offline-sync state takes precedence for an entry logged on this device: its
  // primary status is whether it has reached the server yet.
  if (entry.syncStatus === "error") {
    return (
      <span className="inline-flex items-center rounded-[4px] border border-red-200 bg-red-50 px-2 py-0.5 font-mono text-[11px] text-red-700">
        Not synced
      </span>
    );
  }
  if (entry.syncStatus === "pending") {
    return (
      <span className="inline-flex items-center rounded-[4px] border border-amber-200 bg-amber-50 px-2 py-0.5 font-mono text-[11px] text-amber-700">
        Pending sync
      </span>
    );
  }
  if (entry.locked) {
    return (
      <span className="inline-flex items-center rounded-[4px] border border-[#BCE3D6] bg-[#EFF8F5] px-2 py-0.5 font-mono text-[11px] text-[#0E7C5B]">
        Signed
      </span>
    );
  }
  if (entry.content.columns?.signatureRequired) {
    return (
      <span className="inline-flex items-center rounded-[4px] border border-[#F0DFB4] bg-[#FDF8EE] px-2 py-0.5 font-mono text-[11px] text-[#8A5A00]">
        Sign-off required
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded-[4px] border border-[#E2E4E9] bg-[#F6F7F9] px-2 py-0.5 font-mono text-[11px] text-[#5F636A]">
      Open
    </span>
  );
}

/** A full-width select for the mobile filters sheet, with the app's single chevron. */
function SheetSelect({
  label, value, onChange, options,
}: { label: string; value: string; onChange: (v: string) => void; options: ReadonlyArray<readonly [string, string]> }) {
  return (
    <label className="block">
      <span className="mb-1 block font-dmsans text-[13px] font-medium text-[#5F636A]">{label}</span>
      <div className="relative">
        <select
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="block w-full appearance-none rounded-[4px] border border-[#E2E4E9] bg-white py-2 pl-2.5 pr-8 font-dmsans text-sm text-[#0C1F3F] outline-none transition focus:border-[#0C1F3F] focus:ring-2 focus:ring-[#0C1F3F]/10"
        >
          {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <svg viewBox="0 0 20 20" className="pointer-events-none absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#5F636A]" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <path d="M6 8l4 4 4-4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </div>
    </label>
  );
}

/** Expand chevron on the left of each table row; rotates when its row is open. */
function Caret({ open }: { open: boolean }) {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`text-[#5F636A] transition-transform ${open ? "rotate-90" : ""}`}
      aria-hidden="true"
    >
      <path d="M9 5l7 7-7 7" />
    </svg>
  );
}

type SortKey = "date" | "aircraft" | "route" | "total";
type SortDir = "asc" | "desc";

function readStored(key: string, fallback: string): string {
  try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
}

function sortValue(e: api.EntryRow, key: SortKey): string | number {
  const c = e.content.columns;
  switch (key) {
    case "date": return c?.date ?? "";
    case "aircraft": return (e.content.aircraft?.registration ?? c?.fstd?.deviceType ?? "").toUpperCase();
    case "route": return (c?.departurePlace ?? "").toUpperCase();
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

/** Sentence-case column header; sortable columns carry a subtle direction caret. */
function HeadCell({
  label, sortKey: thisKey, current, dir, onToggle, align = "left", className = "",
}: {
  label: string;
  sortKey?: SortKey;
  current?: SortKey;
  dir?: SortDir;
  onToggle?: (k: SortKey) => void;
  align?: "left" | "right";
  className?: string;
}) {
  const base = `px-2.5 py-2.5 font-dmsans text-[12px] font-medium text-[#5F636A] ${align === "right" ? "text-right" : "text-left"} ${className}`;
  if (!thisKey || !onToggle) return <th className={base}>{label}</th>;
  const active = current === thisKey;
  return (
    <th className={base}>
      <button
        type="button"
        onClick={() => onToggle(thisKey)}
        className={`inline-flex items-center gap-1 ${align === "right" ? "flex-row-reverse" : ""} ${active ? "text-[#0C1F3F]" : "text-[#5F636A] hover:text-[#0C1F3F]"}`}
      >
        <span>{label}</span>
        <span className="text-[9px] leading-none">{active ? (dir === "asc" ? "▲" : "▼") : ""}</span>
      </button>
    </th>
  );
}

function PageControls({
  page, totalPages, pageSize, totalItems, onPage, onPageSize,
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
  const btn = "rounded-[4px] border border-[#E2E4E9] bg-white px-2 py-1 text-[#0C1F3F] transition hover:border-[#0C1F3F] disabled:opacity-40 disabled:hover:border-[#E2E4E9]";
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#E2E4E9] px-5 py-3 font-dmsans text-[13px]">
      <div className="flex items-center gap-2 text-[#5F636A]">
        <span>Rows per page</span>
        <select
          className="rounded-[4px] border border-[#E2E4E9] bg-white px-2 py-1 text-[#0C1F3F]"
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
      <div className="flex items-center gap-3 text-[#0C1F3F]">
        <span className="tabular-nums text-[#5F636A]">{first}-{last} of {totalItems}</span>
        <div className="flex items-center gap-1">
          <button type="button" className={btn} disabled={page <= 1} onClick={() => onPage(1)}>«</button>
          <button type="button" className={btn} disabled={page <= 1} onClick={() => onPage(page - 1)}>‹</button>
          <span className="px-2 tabular-nums">{page} / {totalPages}</span>
          <button type="button" className={btn} disabled={page >= totalPages} onClick={() => onPage(page + 1)}>›</button>
          <button type="button" className={btn} disabled={page >= totalPages} onClick={() => onPage(totalPages)}>»</button>
        </div>
      </div>
    </div>
  );
}

const SECONDARY_BTN =
  "inline-flex h-9 items-center rounded-[4px] border border-[#E2E4E9] bg-white px-3.5 font-dmsans text-[13px] font-medium text-[#0C1F3F] transition hover:border-[#0C1F3F] disabled:opacity-50 disabled:hover:border-[#E2E4E9]";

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
  // Mobile-only overlay: the filters bottom sheet.
  const [filtersOpen, setFiltersOpen] = useState(false);
  // Desktop advanced (field-by-field) filter disclosure.
  const [advancedOpen, setAdvancedOpen] = useState(false);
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
  // Open the one-signer request dialog for a single entry from its row drawer.
  function requestSignoff(id: string) {
    setSelected(new Set([id]));
    setRequestOpen(true);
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
  const [categoryFilter, setCategoryFilter] = useState<string>("");
  const [showDeleted, setShowDeleted] = useState(false);
  const [sourceFilter, setSourceFilter] = useState<"" | "IMPORTED" | "MANUAL">("");
  const [search, setSearch] = useState("");
  // Advanced, field-by-field filtering (drives both the visible list and the
  // export). All conditions combine with AND; see lib/logbookFilter.
  const [filter, setFilter] = useState<FilterSpec>({ match: "AND", conditions: [] });
  const nActiveFilters = activeFilterCount(filter);

  // Sorting and pagination, persisted to localStorage.
  const [sortKey, setSortKey] = useState<SortKey>(() => {
    const v = readStored("logbook.sortKey", "date");
    return (["date", "aircraft", "route", "total"] as const).includes(v as SortKey) ? (v as SortKey) : "date";
  });
  const [sortDir, setSortDir] = useState<SortDir>(() => (readStored("logbook.sortDir", "desc") === "asc" ? "asc" : "desc"));
  const [pageSize, setPageSize] = useState<number>(() => Number(readStored("logbook.pageSize", "25")));
  const [page, setPage] = useState(1);
  useEffect(() => { localStorage.setItem("logbook.sortKey", sortKey); }, [sortKey]);
  useEffect(() => { localStorage.setItem("logbook.sortDir", sortDir); }, [sortDir]);
  useEffect(() => { localStorage.setItem("logbook.pageSize", String(pageSize)); }, [pageSize]);

  const filteredEntries = entries.filter((e) => {
    if (!matchesFilter(e, filter)) return false;
    const c = e.content.columns;
    if (categoryFilter) {
      const isFstd = Boolean(c?.fstd);
      if (categoryFilter === "FSTD") {
        if (!isFstd) return false;
      } else {
        if (isFstd) return false;
        const cat = (c?.category ?? "AEROPLANE").toUpperCase();
        if (cat !== categoryFilter) return false;
      }
    }
    if (sourceFilter === "IMPORTED" && !e.import_source) return false;
    if (sourceFilter === "MANUAL" && e.import_source) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      const hay = [
        c?.departurePlace, c?.arrivalPlace, e.content.aircraft?.registration,
        e.content.aircraft?.makeModelVariant, e.content.remarks, c?.date, c?.fstd?.deviceType,
      ].filter(Boolean).join(" ").toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const sortedEntries = useMemo(
    () => sortEntries(filteredEntries, sortKey, sortDir),
    [filteredEntries, sortKey, sortDir],
  );
  const totalPages = Math.max(1, Math.ceil(sortedEntries.length / pageSize));
  useEffect(() => { if (page > totalPages) setPage(totalPages); }, [totalPages, page]);
  useEffect(() => { setPage(1); }, [categoryFilter, sourceFilter, showDeleted, pageSize, filter, search]);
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

  const activeFilterTotal = nActiveFilters + (categoryFilter ? 1 : 0) + (sourceFilter ? 1 : 0) + (search.trim() ? 1 : 0);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    const load = () =>
      repo
        .listEntries({ includeVoided: showDeleted })
        .then((r) => {
          if (alive) setEntries(r.entries);
        })
        .catch((e) => {
          if (alive) setError(e instanceof Error ? e.message : "Could not load entries.");
        })
        .finally(() => {
          if (alive) setLoading(false);
        });
    // Cached logbook first, then a background sync; re-read on any cache change.
    load();
    void syncNow();
    const unsub = subscribeChange(load);
    return () => {
      alive = false;
      unsub();
    };
  }, [showDeleted]);

  async function exportPdf() {
    setExporting(true);
    setError(null);
    try {
      // When any filter narrows the list, export exactly the visible entries by
      // id so the PDF matches what the pilot sees (FOCA 2.5.1 period exports);
      // otherwise export the complete logbook.
      const filtersActive = Boolean(categoryFilter) || sourceFilter !== "" || nActiveFilters > 0 || search.trim() !== "";
      await api.presentLogbookPdf(filtersActive ? { ids: filteredEntries.map((e) => e.id) } : undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not export.");
    } finally {
      setExporting(false);
    }
  }

  const COLS = (
    <colgroup>
      <col style={{ width: "48px" }} />
      <col style={{ width: "112px" }} />
      <col />
      <col />
      <col style={{ width: "140px" }} />
      <col style={{ width: "82px" }} />
      <col style={{ width: "130px" }} />
      <col style={{ width: "76px" }} />
      <col style={{ width: "168px" }} />
    </colgroup>
  );

  return (
    <div>
      <SyncErrorsBanner />
      {/* Header: title + inline totals on the left, secondary actions on the right. */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-archivo text-2xl font-bold tracking-[-0.02em] text-[#0C1F3F]">Logbook</h1>
          <p className="mt-1 font-mono text-[12px] text-[#5F636A]">
            {hhmm(totalMinutes) || "0:00"} total
            <span className="px-1.5 text-[#C8CCD4]">·</span>
            {totalLandings} {totalLandings === 1 ? "landing" : "landings"}
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <SyncIndicator />
          <Link to="/import" className={SECONDARY_BTN}>Import</Link>
          <button type="button" className={SECONDARY_BTN} onClick={exportPdf} disabled={exporting || filteredEntries.length === 0}>
            {exporting ? "Preparing..." : "Export PDF"}
          </button>
        </div>
      </div>

      {error && <div className="mt-4"><Alert>{error}</Alert></div>}

      {/* Desktop unified filter & control strip. */}
      {entries.length > 0 && (
        <div className="mt-5 hidden rounded-[4px] border border-[#E2E4E9] bg-white px-4 py-3 lg:block">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-4">
              <label className="inline-flex items-center gap-2">
                <span className="font-dmsans text-[13px] font-medium text-[#5F636A]">Category</span>
                <select
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value)}
                  className="h-8 rounded-[4px] border border-[#E2E4E9] bg-white px-2 font-dmsans text-[13px] text-[#0C1F3F] outline-none focus:border-[#0C1F3F]"
                >
                  <option value="">All ({entries.length})</option>
                  <option value="AEROPLANE">Aeroplane</option>
                  <option value="HELICOPTER">Helicopter</option>
                  <option value="SAILPLANE">Sailplane</option>
                  <option value="BALLOON">Balloon</option>
                  <option value="FSTD">Synthetic (FSTD)</option>
                </select>
              </label>
              <label className="inline-flex items-center gap-2">
                <span className="font-dmsans text-[13px] font-medium text-[#5F636A]">Source</span>
                <select
                  value={sourceFilter}
                  onChange={(e) => setSourceFilter(e.target.value as "" | "IMPORTED" | "MANUAL")}
                  className="h-8 rounded-[4px] border border-[#E2E4E9] bg-white px-2 font-dmsans text-[13px] text-[#0C1F3F] outline-none focus:border-[#0C1F3F]"
                >
                  <option value="">Any</option>
                  <option value="MANUAL">Logged in app</option>
                  <option value="IMPORTED">Imported</option>
                </select>
              </label>
              <label className="inline-flex cursor-pointer items-center gap-2 font-dmsans text-[13px] text-[#5F636A]">
                <input
                  type="checkbox"
                  className="h-[15px] w-[15px] rounded-[4px] border border-[#C8CCD4] accent-[#0C1F3F]"
                  checked={showDeleted}
                  onChange={(e) => setShowDeleted(e.target.checked)}
                />
                Show deleted
              </label>
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search route, registration, remarks..."
                className="h-8 min-w-[210px] rounded-[4px] border border-[#E2E4E9] bg-white px-2.5 font-dmsans text-[13px] text-[#0C1F3F] outline-none placeholder:text-[#9AA0A8] focus:border-[#0C1F3F]"
              />
            </div>
            <div className="flex items-center gap-4">
              <button
                type="button"
                onClick={() => setAdvancedOpen((v) => !v)}
                className="font-dmsans text-[13px] font-medium text-[#0066CC] hover:underline"
              >
                {advancedOpen ? "Hide filters" : "Advanced"}
                {nActiveFilters > 0 ? ` (${nActiveFilters})` : ""}
              </button>
              <button
                type="button"
                onClick={toggleExpandAll}
                className="font-dmsans text-[13px] font-medium text-[#0066CC] hover:underline"
              >
                {expanded.size > 0 ? "Collapse all" : "Expand all"}
              </button>
            </div>
          </div>
          {advancedOpen && (
            <div className="mt-3 border-t border-[#E2E4E9] pt-3">
              <FilterBar spec={filter} onChange={setFilter} activeCount={nActiveFilters} />
            </div>
          )}
          {filteredEntries.length !== entries.length && (
            <p className="mt-2 font-dmsans text-[12px] text-[#5F636A]">
              Showing <span className="tabular-nums">{filteredEntries.length}</span> of <span className="tabular-nums">{entries.length}</span>
            </p>
          )}
        </div>
      )}

      {/* Mobile filters + select row. */}
      {entries.length > 0 && (
        <div className="mt-5 flex items-center justify-between gap-2 lg:hidden">
          <button
            type="button"
            onClick={() => setFiltersOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-[4px] border border-[#E2E4E9] bg-white px-3 py-1.5 font-dmsans text-[13px] font-medium text-[#0C1F3F] hover:border-[#0C1F3F]"
          >
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 5h18l-7 8v5l-4 2v-7z" /></svg>
            Filters
            {activeFilterTotal > 0 && (
              <span className="inline-flex h-5 min-w-[1.25rem] items-center justify-center rounded-[4px] bg-[#0C1F3F] px-1 text-[11px] font-semibold text-white">
                {activeFilterTotal}
              </span>
            )}
          </button>
          {selectMode ? (
            <button type="button" onClick={exitSelectMode} className="font-dmsans text-[13px] font-medium text-[#5F636A] hover:text-[#0C1F3F]">Cancel</button>
          ) : (
            <button type="button" onClick={() => setSelectMode(true)} className="font-dmsans text-[13px] font-medium text-[#0066CC] hover:underline">Select</button>
          )}
        </div>
      )}

      {/* Desktop selection action bar. */}
      {selected.size > 0 && (
        <div className="mt-4 hidden items-center justify-between rounded-[4px] border border-[#E2E4E9] bg-[#F6F7F9] px-4 py-2.5 lg:flex">
          <span className="font-dmsans text-[13px] font-medium text-[#0C1F3F]">{selected.size} {selected.size === 1 ? "entry" : "entries"} selected</span>
          <div className="flex gap-2.5">
            <button type="button" className={SECONDARY_BTN} onClick={clearSelection}>Clear</button>
            <button
              type="button"
              onClick={() => setRequestOpen(true)}
              className="inline-flex h-9 items-center rounded-[4px] bg-[#0066CC] px-3.5 font-dmsans text-[13px] font-semibold text-white transition hover:bg-[#0052A3]"
            >
              Request sign-off
            </button>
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
          <div className="relative z-10 flex max-h-[85vh] w-full flex-col overflow-hidden rounded-t-2xl bg-white shadow-xl sm:max-w-md sm:rounded-[4px]">
            <div className="flex items-center justify-between border-b border-[#E2E4E9] px-4 py-3">
              <span className="font-dmsans text-sm font-semibold text-[#0C1F3F]">Filters</span>
              <button type="button" onClick={() => setFiltersOpen(false)} aria-label="Close" className="rounded p-1 text-[#5F636A] hover:bg-slate-100">
                <svg viewBox="0 0 20 20" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M6 6l8 8M14 6l-8 8" strokeLinecap="round" /></svg>
              </button>
            </div>
            <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
              <label className="block">
                <span className="mb-1 block font-dmsans text-[13px] font-medium text-[#5F636A]">Search</span>
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search route, registration, remarks..."
                  className="block w-full rounded-[4px] border border-[#E2E4E9] bg-white px-2.5 py-2 font-dmsans text-sm text-[#0C1F3F] outline-none placeholder:text-[#9AA0A8] focus:border-[#0C1F3F]"
                />
              </label>
              <SheetSelect label="Category" value={categoryFilter} onChange={setCategoryFilter} options={[["", `All (${entries.length})`], ["AEROPLANE", "Aeroplane"], ["HELICOPTER", "Helicopter"], ["SAILPLANE", "Sailplane"], ["BALLOON", "Balloon"], ["FSTD", "Synthetic (FSTD)"]]} />
              <SheetSelect label="Source" value={sourceFilter} onChange={(v) => setSourceFilter(v as "" | "IMPORTED" | "MANUAL")} options={[["", "Any"], ["MANUAL", "Logged in app"], ["IMPORTED", "Imported"]]} />
              <label className="flex items-center gap-2 font-dmsans text-sm text-[#0C1F3F]">
                <input type="checkbox" className="h-[15px] w-[15px] rounded-[4px] border border-[#C8CCD4] accent-[#0C1F3F]" checked={showDeleted} onChange={(e) => setShowDeleted(e.target.checked)} />
                Show deleted
              </label>
              <div>
                <div className="mb-2 font-dmsans text-[12px] font-semibold text-[#0C1F3F]">Advanced</div>
                <FilterBar spec={filter} onChange={setFilter} activeCount={nActiveFilters} />
              </div>
            </div>
            <div className="border-t border-[#E2E4E9] px-4 py-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)]">
              <button type="button" onClick={() => setFiltersOpen(false)} className="w-full rounded-[4px] bg-[#0066CC] px-4 py-2.5 font-dmsans text-sm font-semibold text-white transition hover:bg-[#0052A3]">Done</button>
            </div>
          </div>
        </div>,
        document.body,
      )}

      <div ref={listRef} className="scroll-mt-4" />

      {/* Desktop table (fit-to-width, zero horizontal scroll). */}
      <div className="mt-4 hidden overflow-hidden rounded-[4px] border border-[#E2E4E9] bg-white lg:block">
        {loading ? (
          <p className="px-5 py-4 font-dmsans text-sm text-[#5F636A]">Loading...</p>
        ) : entries.length === 0 ? (
          <p className="px-5 py-4 font-dmsans text-sm text-[#5F636A]">No entries yet. Record your first flight.</p>
        ) : (
          <>
            <table className="w-full table-fixed border-collapse">
              {COLS}
              <thead>
                <tr className="border-b border-[#E2E4E9] bg-[#FAFAFB]">
                  <th className="px-2.5 py-2.5 pl-5">
                    <input
                      type="checkbox"
                      aria-label="Select all unlocked entries"
                      className="h-[15px] w-[15px] rounded-[4px] border border-[#C8CCD4] accent-[#0C1F3F]"
                      checked={
                        filteredEntries.filter((e) => !e.locked && !e.voided).length > 0 &&
                        filteredEntries.filter((e) => !e.locked && !e.voided).every((e) => selected.has(e.id))
                      }
                      onChange={(ev) => {
                        const open = filteredEntries.filter((e) => !e.locked && !e.voided).map((e) => e.id);
                        setSelected(ev.target.checked ? new Set(open) : new Set());
                      }}
                    />
                  </th>
                  <HeadCell label="Date" sortKey="date" current={sortKey} dir={sortDir} onToggle={toggleSort} />
                  <HeadCell label="Aircraft" sortKey="aircraft" current={sortKey} dir={sortDir} onToggle={toggleSort} />
                  <HeadCell label="Route" sortKey="route" current={sortKey} dir={sortDir} onToggle={toggleSort} />
                  <HeadCell label="Block (UTC)" />
                  <HeadCell label="Total" sortKey="total" current={sortKey} dir={sortDir} onToggle={toggleSort} align="right" />
                  <HeadCell label="Function" />
                  <HeadCell label="Landings" align="right" />
                  <HeadCell label="Status" align="right" className="pr-5" />
                </tr>
              </thead>
              <tbody>
                {filteredEntries.length === 0 && (
                  <tr><td colSpan={9} className="px-5 py-6 text-center font-dmsans text-sm text-[#9AA0A8]">No entries match this filter.</td></tr>
                )}
                {pageEntries.map((e) => {
                  const c = e.content.columns;
                  const fstd = c?.fstd;
                  const open = expanded.has(e.id);
                  const isVoided = Boolean(e.voided);
                  const fn = functionInfo(e);
                  const ldg = (c?.dayLandings ?? 0) + (c?.nightLandings ?? 0);
                  const muted = isVoided ? "text-[#9AA0A8] line-through" : "";
                  const reg = fstd ? `FSTD ${fstd.deviceType ?? ""}`.trim() : e.content.aircraft?.registration ?? "";
                  const type = fstd ? fstd.qualificationNumber ?? "" : e.content.aircraft?.makeModelVariant ?? "";
                  const route = fstd ? "Simulator" : `${c?.departurePlace ?? ""} → ${c?.arrivalPlace ?? ""}`;
                  return (
                    <Fragment key={e.id}>
                      <tr
                        className="cursor-pointer border-b border-[#E2E4E9] last:border-0 hover:bg-[#F9FAFB]"
                        onClick={() => toggleExpanded(e.id)}
                        aria-expanded={open}
                      >
                        <td className="py-3.5 pl-5" onClick={(ev) => ev.stopPropagation()}>
                          <div className="flex items-center gap-1.5">
                            <input
                              type="checkbox"
                              aria-label={`Select entry ${c?.date ?? ""}`}
                              className="h-[15px] w-[15px] flex-none rounded-[4px] border border-[#C8CCD4] accent-[#0C1F3F] disabled:opacity-40"
                              checked={selected.has(e.id)}
                              disabled={e.locked || isVoided}
                              onChange={() => toggleSelected(e.id)}
                            />
                            <button type="button" aria-label={open ? "Collapse" : "Expand"} onClick={(ev) => { ev.stopPropagation(); toggleExpanded(e.id); }} className="flex-none">
                              <Caret open={open} />
                            </button>
                          </div>
                        </td>
                        <td className={`px-2.5 py-3.5 font-mono text-[13px] ${isVoided ? "text-[#9AA0A8] line-through" : "text-[#0C1F3F]"}`}>{c?.date}</td>
                        <td className="truncate px-2.5 py-3.5">
                          <span className={`font-mono text-[13px] font-semibold ${isVoided ? "text-[#9AA0A8] line-through" : "text-[#0C1F3F]"}`}>{reg}</span>
                          {type && <span className={`ml-1.5 font-mono text-[13px] ${isVoided ? "text-[#9AA0A8]" : "text-[#5F636A]"}`}>{type}</span>}
                        </td>
                        <td className={`truncate px-2.5 py-3.5 font-mono text-[13px] font-semibold ${isVoided ? "text-[#9AA0A8] line-through" : "text-[#0C1F3F]"}`}>{route}</td>
                        <td className={`px-2.5 py-3.5 font-mono text-[12px] ${muted || "text-[#5F636A]"}`}>{blockUtc(c)}</td>
                        <td className={`px-2.5 py-3.5 text-right font-mono text-[13px] font-semibold tabular-nums ${isVoided ? "text-[#9AA0A8] line-through" : "text-[#0C1F3F]"}`}>{fstd ? hhmm(fstd.totalMinutes) : hhmm(c?.total)}</td>
                        <td className={`px-2.5 py-3.5 font-mono text-[12px] ${muted || "text-[#0C1F3F]"}`}>{fn ? `${fn.label} · ${fn.time}` : ""}</td>
                        <td className={`px-2.5 py-3.5 text-right font-mono text-[13px] tabular-nums ${muted || "text-[#0C1F3F]"}`}>{ldg || ""}</td>
                        <td className="whitespace-nowrap px-2.5 py-3.5 pr-5 text-right"><StatusBadge entry={e} /></td>
                      </tr>
                      {open && (
                        <tr>
                          <td colSpan={9} className="p-0">
                            <EntryDetailPanel entry={e} onEdit={() => navigate(`/entry/${e.id}`)} onSignoff={() => requestSignoff(e.id)} />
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
          </>
        )}
      </div>

      {/* Mobile: a two-line card per entry. */}
      {!loading && entries.length > 0 && (
        <div className="mt-4 lg:hidden">
          {filteredEntries.length === 0 ? (
            <p className="rounded-[4px] border border-[#E2E4E9] bg-white px-4 py-4 font-dmsans text-sm text-[#9AA0A8]">No entries match this filter.</p>
          ) : (
            <>
              <ul className="space-y-2.5">
                {pageEntries.map((e) => {
                  const c = e.content.columns;
                  const fstd = c?.fstd;
                  const open = expanded.has(e.id);
                  const isVoided = Boolean(e.voided);
                  const selectable = !e.locked && !isVoided;
                  const isSelected = selected.has(e.id);
                  const route = fstd ? "Simulator" : `${c?.departurePlace ?? ""} → ${c?.arrivalPlace ?? ""}`;
                  const total = hhmm(fstd ? fstd.totalMinutes : c?.total) || "00:00";
                  const aircraft = fstd ? `FSTD ${fstd.deviceType ?? ""}`.trim() : e.content.aircraft?.registration ?? "";
                  const fn = functionInfo(e);
                  const block = blockUtc(c);
                  return (
                    <li key={e.id} className={`overflow-hidden rounded-[4px] border bg-white ${isSelected ? "border-[#0C1F3F]" : "border-[#E2E4E9]"} ${isVoided ? "opacity-70" : ""}`}>
                      <button
                        type="button"
                        onClick={() => { if (selectMode) { if (selectable) toggleSelected(e.id); } else toggleExpanded(e.id); }}
                        aria-expanded={!selectMode && open}
                        className="flex w-full items-start gap-3 px-4 py-3 text-left outline-none transition active:bg-[#F6F7F9]"
                      >
                        {selectMode && (
                          <span className={`mt-0.5 flex h-[18px] w-[18px] flex-none items-center justify-center rounded-[4px] border ${isSelected ? "border-[#0C1F3F] bg-[#0C1F3F] text-white" : "border-[#C8CCD4] bg-white"} ${selectable ? "" : "opacity-40"}`}>
                            {isSelected && (
                              <svg viewBox="0 0 20 20" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="2.6" aria-hidden="true"><path d="M5 10l3 3 7-7" strokeLinecap="round" strokeLinejoin="round" /></svg>
                            )}
                          </span>
                        )}
                        <span className={`min-w-0 flex-1 ${isVoided ? "line-through decoration-[#C8CCD4]" : ""}`}>
                          {/* Line 1: date · aircraft · route + total */}
                          <span className="flex items-baseline justify-between gap-3">
                            <span className="min-w-0 truncate font-mono text-[13px] font-semibold text-[#0C1F3F]">
                              <span className="text-[#5F636A]">{c?.date}</span>
                              {aircraft && <span className="px-1 text-[#C8CCD4]">·</span>}
                              {aircraft && <span className="text-[#5F636A]">{aircraft}</span>}
                              <span className="px-1 text-[#C8CCD4]">·</span>
                              <span>{route}</span>
                            </span>
                            <span className="flex-none font-mono text-[13px] font-semibold tabular-nums text-[#0C1F3F]">{total}</span>
                          </span>
                          {/* Line 2: block · function · status */}
                          <span className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[12px] text-[#5F636A]">
                            {block && <span className="tabular-nums">{block}</span>}
                            {fn && <><span aria-hidden="true" className="text-[#C8CCD4]">·</span><span>{fn.label} · {fn.time}</span></>}
                            <span className="ml-auto"><StatusBadge entry={e} /></span>
                          </span>
                        </span>
                        {!selectMode && <span className="mt-0.5 flex-none"><Caret open={open} /></span>}
                      </button>
                      {open && !selectMode && (
                        <div className="border-t border-[#E2E4E9]">
                          <EntryDetailPanel entry={e} onEdit={() => navigate(`/entry/${e.id}`)} onSignoff={() => requestSignoff(e.id)} compact />
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>

              {totalPages > 1 && (
                <div className="mt-4 flex items-center justify-center gap-4 font-dmsans text-sm">
                  <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)} className="rounded-[4px] border border-[#E2E4E9] bg-white px-3 py-1.5 font-medium text-[#0C1F3F] disabled:opacity-40">‹ Prev</button>
                  <span className="tabular-nums text-[#5F636A]">Page {page} of {totalPages}</span>
                  <button type="button" disabled={page >= totalPages} onClick={() => setPage(page + 1)} className="rounded-[4px] border border-[#E2E4E9] bg-white px-3 py-1.5 font-medium text-[#0C1F3F] disabled:opacity-40">Next ›</button>
                </div>
              )}

              {selectMode && <div className="h-24" aria-hidden="true" />}
            </>
          )}
        </div>
      )}

      {/* Sticky batch sign-off bar (mobile select mode). */}
      {selectMode && createPortal(
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-[#E2E4E9] bg-white/95 px-4 pt-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] backdrop-blur lg:hidden">
          {selected.size === 0 && (
            <p className="mb-2 text-center font-dmsans text-xs text-[#5F636A]">Pick the flights one signer should countersign together.</p>
          )}
          <button
            type="button"
            disabled={selected.size === 0}
            onClick={() => setRequestOpen(true)}
            className="w-full rounded-[4px] bg-[#0066CC] px-4 py-2.5 font-dmsans text-sm font-semibold text-white transition hover:bg-[#0052A3] disabled:opacity-50"
          >
            Request sign-off ({selected.size})
          </button>
        </div>,
        document.body,
      )}

      {isSigner && (
        <div className="mt-4 rounded-[4px] border border-[#E2E4E9] bg-white px-5 py-4">
          <h2 className="font-dmsans text-sm font-semibold text-[#0C1F3F]">Open an entry to sign</h2>
          <p className="mb-3 mt-1 font-dmsans text-[13px] text-[#5F636A]">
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
        </div>
      )}
    </div>
  );
}

/**
 * Inline expansion of a row: three columns mirroring the entry-detail page.
 * Driven by what `listEntries` already returns, so no extra request is needed.
 * Full signer details (name, place, date) still live on the full detail page.
 */
function EntryDetailPanel({
  entry,
  onEdit,
  onSignoff,
  compact = false,
}: {
  entry: api.EntryRow;
  onEdit: () => void;
  onSignoff: () => void;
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
        return hit ? `${hit[0]} · ${hhmm(hit[1])}` : undefined;
      })()
    : undefined;

  const nightIfr =
    (c?.night ?? 0) > 0 ? hhmm(c?.night) : (c?.ifr ?? 0) > 0 ? hhmm(c?.ifr) : "00:00";
  const dualCo = hhmm(c?.dual) || hhmm(c?.coPilot) || "00:00";

  return (
    <div className={`grid grid-cols-1 gap-8 border-y border-[#E2E4E9] bg-[#FAFAFB] px-6 py-5 ${compact ? "" : "md:grid-cols-3"}`}>
      {/* Column 1: time breakdown */}
      <div>
        <h3 className="mb-2 font-dmsans text-[12px] font-semibold text-[#0C1F3F]">Time breakdown</h3>
        <div>
          {fstd ? (
            <>
              <KV label="FSTD total" value={hhmm(fstd.totalMinutes) || "00:00"} />
              <KV label="Device" value={`${fstd.deviceType ?? ""}${fstd.qualificationNumber ? ` (${fstd.qualificationNumber})` : ""}`} />
            </>
          ) : isBalloon ? (
            <>
              {balloonGroup && <KV label="Hot-air group" value={balloonGroup} />}
              <KV label="Gas" value={hhmm(c?.balloonGas) || "00:00"} />
              <KV label="Night" value={hhmm(c?.night) || "00:00"} />
              <KV label="Landings" value={`${c?.dayLandings ?? 0} day · ${c?.nightLandings ?? 0} night`} />
            </>
          ) : (
            <>
              <KV label="Single-engine" value={hhmm(c?.singleEngine) || "00:00"} />
              <KV label="Multi-engine" value={hhmm(c?.multiEngine) || "00:00"} />
              <KV label="PIC" value={hhmm(c?.pic) || "00:00"} />
              <KV label="Dual / Co-pilot" value={dualCo} />
              <KV label="Night / IFR" value={nightIfr} />
              <KV label="Landings" value={`${c?.dayLandings ?? 0} day · ${c?.nightLandings ?? 0} night`} />
            </>
          )}
        </div>
      </div>

      {/* Column 2: classification & crew */}
      <div>
        <h3 className="mb-2 font-dmsans text-[12px] font-semibold text-[#0C1F3F]">Classification &amp; crew</h3>
        <div>
          {entry.content.function?.primary && (
            <KV label="Pilot function" value={FUNCTION_LABELS[entry.content.function.primary] ?? entry.content.function.primary} />
          )}
          <KV label="PIC name" value={entry.content.picName || "SELF"} />
          {c?.operatingRole && <KV label="Operating role" value={OPERATING_ROLE_LABELS[c.operatingRole] ?? c.operatingRole} />}
          {c?.crewSize !== undefined && c.crewSize > 0 && (
            <KV label="Operating crew" value={`${c.crewSize}${c.crewSize > 2 ? " (augmented)" : ""}`} />
          )}
          <KV label="Category" value={fstd ? "Synthetic (FSTD)" : CATEGORY_LABELS[c?.category ?? "AEROPLANE"] ?? c?.category ?? "Aeroplane"} />
          {c?.instructorPosition && <KV label="Instructor seat" value={INSTRUCTOR_POSITION_LABELS[c.instructorPosition] ?? c.instructorPosition} />}
          {c?.launchMethod && <KV label="Launch" value={LAUNCH_METHOD_LABELS[c.launchMethod] ?? c.launchMethod} />}
          {entry.import_source && <KV label="Source" value={`Imported (${entry.import_source})`} />}
        </div>
        {c?.attributes && c.attributes.length > 0 && (
          <div className="mt-2.5 flex flex-wrap gap-1.5">
            {c.attributes.map((a) => (
              <span key={a} className="inline-flex items-center rounded-[4px] border border-[#E2E4E9] bg-white px-2 py-0.5 font-mono text-[11px] text-[#5F636A]">
                {ATTRIBUTE_LABELS[a] ?? a}{attributeChipSuffix(a, c)}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Column 3: remarks & sign-off */}
      <div>
        <h3 className="mb-2 font-dmsans text-[12px] font-semibold text-[#0C1F3F]">Remarks &amp; sign-off</h3>
        {entry.content.remarks ? (
          <p className="font-dmsans text-[13px] text-[#5F636A]">{entry.content.remarks}</p>
        ) : (
          <p className="font-dmsans text-[13px] text-[#9AA0A8]">No remarks.</p>
        )}
        {entry.locked ? (
          <p className="mt-2 font-dmsans text-[12px] text-[#5F636A]">Countersigned. Open the full page for signer details.</p>
        ) : c?.signatureRequired ? (
          <div className="mt-2.5 rounded-[4px] border border-[#F0DFB4] bg-[#FDF8EE] px-3 py-2.5">
            <p className="whitespace-normal font-dmsans text-[12px] text-[#8A5A00]">
              Requires instructor or examiner sign-off before flight time can be credited.
            </p>
          </div>
        ) : (
          <p className="mt-2 font-dmsans text-[12px] text-[#5F636A]">No sign-off recorded.</p>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-2.5">
          {!entry.locked && !entry.voided && (
            <button
              type="button"
              onClick={(ev) => { ev.stopPropagation(); onSignoff(); }}
              className="inline-flex h-8 items-center rounded-[4px] border border-[#E2E4E9] bg-white px-3 font-dmsans text-[12px] font-medium text-[#0C1F3F] transition hover:border-[#0C1F3F]"
            >
              Sign off entry
            </button>
          )}
          <Link
            to={`/entry/${entry.id}`}
            className="inline-flex h-8 items-center rounded-[4px] border border-[#E2E4E9] bg-white px-3 font-dmsans text-[12px] font-medium text-[#0C1F3F] transition hover:border-[#0C1F3F]"
          >
            Open full page
          </Link>
          {!entry.locked && (
            <button
              type="button"
              onClick={(ev) => { ev.stopPropagation(); onEdit(); }}
              className="inline-flex h-8 items-center rounded-[4px] border border-[#E2E4E9] bg-white px-3 font-dmsans text-[12px] font-medium text-[#0C1F3F] transition hover:border-[#0C1F3F]"
            >
              Edit
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** One key/value line in the expanded drawer. */
function KV({ label, value }: { label: ReactNode; value: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-[#ECEEF2] py-1.5 last:border-0">
      <span className="font-dmsans text-[13px] text-[#5F636A]">{label}</span>
      <span className="text-right font-mono text-[13px] tabular-nums text-[#0C1F3F]">{value}</span>
    </div>
  );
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
  const [capacity, setCapacity] = useState("INSTRUCTOR");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [link, setLink] = useState<{ url: string; token: string; entryCount: number } | null>(null);
  const [emailOpen, setEmailOpen] = useState(false);
  const [signerName, setSignerName] = useState("");
  const [signerEmail, setSignerEmail] = useState("");
  const [emailBusy, setEmailBusy] = useState(false);
  const [emailMsg, setEmailMsg] = useState<string | null>(null);
  const navigate = useNavigate();

  // Step 1: mint the single-use link up front, with no email. The same link is
  // then shared however the holder likes — by email, copied, or opened here for
  // the instructor to sign on this device. inPerson=true tells the API to skip
  // sending any email and to return the token so we can open the signing page.
  async function generate() {
    setErr(null);
    setBusy(true);
    try {
      const r = await api.requestSignoffBatch({ entryIds, capacity, inPerson: true });
      const token = r.token ?? new URL(r.link).pathname.split("/sign/")[1];
      if (!token) throw new Error("Could not create the signing link.");
      setLink({ url: r.link, token, entryCount: r.entryCount });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not create the signing link.");
    } finally {
      setBusy(false);
    }
  }

  async function copyUrl() {
    if (!link) return;
    try {
      await navigator.clipboard?.writeText(link.url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setErr("Could not copy — select the link above and copy it manually.");
    }
  }

  // Share by email: the server sends the branded sign-off message for this same
  // link (no second token). The recipient is recorded so the stored signature
  // carries their email.
  async function sendEmail() {
    if (!link || !signerEmail.trim()) return;
    setErr(null);
    setEmailMsg(null);
    setEmailBusy(true);
    try {
      const r = await api.emailSignoffLink(link.token, {
        signerEmail: signerEmail.trim(),
        ...(signerName.trim() ? { signerName: signerName.trim() } : {}),
      });
      setEmailMsg(
        r.emailed
          ? `Emailed to ${signerEmail.trim()}.`
          : r.emailConfigured
            ? "Could not send the email — copy the link and share it instead."
            : "Email isn't set up on the server — copy the link and share it instead.",
      );
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not send the email.");
    } finally {
      setEmailBusy(false);
    }
  }

  // Hand the device over: open the signing page here so the instructor signs now.
  function signHere() {
    if (!link) return;
    onSuccess();
    navigate(`/sign/${link.token}`);
  }

  return (
    <div className="fixed inset-0 z-30 flex items-center justify-center bg-slate-900/40 p-4" onClick={onClose}>
      <div
        className="w-full max-w-md rounded-[4px] border border-[#E2E4E9] bg-white p-5 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        {link ? (
          <div className="space-y-4 text-sm">
            <div className="space-y-1">
              <h2 className="font-dmsans text-base font-semibold text-[#0C1F3F]">Signing link ready</h2>
              <p className="text-[#5F636A]">
                A single-use link now covers {link.entryCount} {link.entryCount === 1 ? "entry" : "entries"}. Share it
                with your instructor or examiner, or open it here for them to sign on this device. It expires in 72 hours.
              </p>
            </div>
            <div className="break-all rounded-[4px] bg-[#F6F7F9] p-2 font-mono text-xs text-[#0C1F3F]">{link.url}</div>
            {err && <Alert>{err}</Alert>}
            <div className="grid gap-2">
              <Button onClick={() => setEmailOpen((v) => !v)} className="w-full">Share via email</Button>
              {emailOpen && (
                <div className="space-y-2 rounded-[4px] border border-[#E2E4E9] bg-[#FAFBFC] p-3">
                  <Field label="Signer email" type="email" value={signerEmail} onChange={(e) => setSignerEmail(e.target.value)} />
                  <Field label="Signer name (optional)" value={signerName} onChange={(e) => setSignerName(e.target.value)} />
                  {emailMsg && <p className="text-xs text-[#5F636A]">{emailMsg}</p>}
                  <Button onClick={sendEmail} disabled={emailBusy || !signerEmail.trim()} className="w-full">
                    {emailBusy ? "Sending..." : "Send email"}
                  </Button>
                </div>
              )}
              <Button variant="ghost" onClick={copyUrl} className="w-full">{copied ? "Copied!" : "Copy link"}</Button>
              <Button variant="ghost" onClick={signHere} className="w-full">Open now — instructor signs here</Button>
            </div>
            <p className="text-xs text-[#5F636A]">
              Opening hands your device to the instructor to sign immediately.
            </p>
            <div className="flex justify-end">
              <Button variant="ghost" onClick={onSuccess}>Done</Button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <h2 className="font-dmsans text-base font-semibold text-[#0C1F3F]">Request sign-off</h2>
            <p className="text-sm text-[#5F636A]">
              One signer will countersign {entryIds.length} {entryIds.length === 1 ? "entry" : "entries"} with a single
              signature. You'll get a link to share or to sign on this device.
            </p>
            {err && <Alert>{err}</Alert>}
            <label className="block text-sm">
              <span className="mb-1 block font-medium text-[#0C1F3F]">Capacity</span>
              <select
                className="block min-h-[2.625rem] w-full rounded-[4px] border border-[#E2E4E9] bg-white px-3 py-2 text-base outline-none focus:border-[#0C1F3F] focus:ring-2 focus:ring-[#0C1F3F]/20"
                value={capacity}
                onChange={(e) => setCapacity(e.target.value)}
              >
                {Object.entries(CAPACITY_LABELS).map(([v, l]) => (
                  <option key={v} value={v}>{l}</option>
                ))}
              </select>
            </label>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
              <Button onClick={generate} disabled={busy}>{busy ? "Generating..." : "Generate link"}</Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
