import type {
  ButtonHTMLAttributes,
  InputHTMLAttributes,
  SelectHTMLAttributes,
  ReactNode,
} from "react";

export function Card({ children }: { children: ReactNode }) {
  return <div className="rounded-md border border-rule bg-surface p-5">{children}</div>;
}

export function Button({
  children,
  variant = "primary",
  ...props
}: {
  children: ReactNode;
  /** primary: ink (default action). ghost: outlined secondary. signal: the one
   *  main action on a screen (orange, as in Manager): use at most once. */
  variant?: "primary" | "ghost" | "signal" | "danger";
} & ButtonHTMLAttributes<HTMLButtonElement>) {
  const base =
    "inline-flex min-h-[2.25rem] items-center justify-center gap-1.5 rounded-md px-3.5 py-1.5 text-[13px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50";
  const styles =
    variant === "primary"
      ? "bg-ink text-paper hover:bg-slate-800"
      : variant === "signal"
        ? "bg-signal text-white hover:bg-signal-strong"
        : variant === "danger"
          ? "border border-red-600 bg-surface text-red-600 hover:bg-red-50"
          : "border border-line bg-surface font-medium text-ink-2 hover:border-line-strong hover:text-ink";
  return (
    <button {...props} className={`${base} ${styles} ${props.className ?? ""}`}>
      {children}
    </button>
  );
}

// Compact, instrument-panel field: an uppercase micro-label over a tight input.
// `mono` renders the value in the monospace face, for data (times, codes, regs).
export function Field({
  label,
  hint,
  mono,
  error,
  ...props
}: { label: string; hint?: string; mono?: boolean; error?: string } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="block">
      <span className={`mb-1 block text-[11px] font-semibold uppercase tracking-wider text-ink-2`}>{label}</span>
      <input
        {...props}
        aria-invalid={error ? true : undefined}
        // min-height keeps empty native date/time inputs from collapsing on iOS.
        className={`block min-h-[2.25rem] w-full appearance-none rounded-md border bg-surface px-2.5 text-sm text-ink outline-none transition placeholder:text-ink-3 focus:ring-2 disabled:cursor-not-allowed disabled:bg-paper-2 disabled:text-ink-3 ${
          error
            ? "border-red-600 focus:border-red-600 focus:ring-red-600/20"
            : "border-line focus:border-accent focus:ring-accent/20"
        } ${mono ? "font-mono tracking-wide" : ""}`}
      />
      {error ? (
        <span className="mt-1 block text-xs text-rose-600">{error}</span>
      ) : (
        hint && <span className="mt-1 block text-xs text-slate-500">{hint}</span>
      )}
    </label>
  );
}

export function Select({
  label,
  children,
  mono,
  ...props
}: { label: string; children: ReactNode; mono?: boolean } & SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <label className="block">
      <span className={`mb-1 block text-[11px] font-semibold uppercase tracking-wider text-ink-2`}>{label}</span>
      <div className="relative">
        <select
          {...props}
          className={`min-h-[2.25rem] w-full appearance-none rounded-md border border-line bg-surface pl-2.5 pr-8 text-sm text-ink outline-none transition focus:border-accent focus:ring-2 focus:ring-accent/20 disabled:cursor-not-allowed disabled:bg-paper-2 disabled:text-ink-3 ${
            mono ? "font-mono" : ""
          }`}
        >
          {children}
        </select>
        <svg viewBox="0 0 20 20" className="pointer-events-none absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <path d="M6 8l4 4 4-4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </div>
    </label>
  );
}

export function Alert({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className="rounded-[3px] border border-red-600 bg-red-100 px-3 py-2 text-sm text-red-700">
      {children}
    </div>
  );
}

/** Outer titled panel: a single header bar with an optional right-aligned note,
 * then a flush body. Used for the record, endorsements and recent entries. */
export function Panel({ title, badge, right, children }: { title: string; badge?: ReactNode; right?: ReactNode; children: ReactNode }) {
  return (
    <div className="overflow-hidden rounded-md border border-rule bg-surface">
      <div className="flex min-h-[2.5rem] flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-rule bg-paper-2 px-4 py-2">
        <div className="flex items-center gap-2">
          <span className="text-[12px] font-semibold uppercase tracking-wider text-slate-600">{title}</span>
          {badge}
        </div>
        {right != null && <span className="text-[11px] text-ink-3">{right}</span>}
      </div>
      {children}
    </div>
  );
}

/** Lightweight inline subheading inside a panel column (not a full header bar). */
export function SubHead({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="mb-3 flex items-center justify-between gap-3">
      <span className="text-[11px] font-semibold uppercase tracking-wider text-ink-3">{children}</span>
      {right}
    </div>
  );
}

/** Small pill badge, e.g. the green "Matched in fleet" / "Cross-country" markers. */
export function Pill({ children, tone = "slate" }: { children: ReactNode; tone?: "slate" | "green" | "blue" }) {
  const styles =
    tone === "green" ? "border-green-200 bg-green-100 text-green-700"
    : tone === "blue" ? "border-blue-200 bg-blue-100 text-blue-700"
    : "border-rule bg-paper-2 text-ink-2";
  return (
    <span className={`inline-flex items-center gap-1 rounded-[3px] border px-2 py-0.5 text-[11px] font-medium uppercase tracking-wide ${styles}`}>
      {children}
    </span>
  );
}

/** Compact labelled stepper for small counts (landings, inflations): [−][ n ][+]. */
export function NumberStepperField({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return (
    <label className="block">
      {label && <span className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-slate-500">{label}</span>}
      <span className="inline-flex h-11 items-stretch overflow-hidden rounded-md border border-line bg-surface">
        <button type="button" aria-label={`${label}: decrease`} onClick={() => onChange(Math.max(0, value - 1))} disabled={value <= 0} className="w-11 border-r border-line bg-paper-2 text-lg font-semibold leading-none text-slate-600 hover:bg-slate-100 disabled:cursor-not-allowed disabled:text-slate-300 disabled:hover:bg-slate-50">−</button>
        <input
          type="number"
          min={0}
          inputMode="numeric"
          value={value || ""}
          onChange={(e) => onChange(Math.max(0, Number(e.target.value) || 0))}
          className="w-12 border-0 bg-transparent text-center font-mono text-sm font-semibold tabular-nums outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
        />
        <button type="button" aria-label={`${label}: increase`} onClick={() => onChange(value + 1)} className="w-11 border-l border-line bg-paper-2 text-lg font-semibold leading-none text-slate-600 hover:bg-slate-100">+</button>
      </span>
    </label>
  );
}
