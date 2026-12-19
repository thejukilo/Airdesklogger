import { useState } from "react";

/**
 * Password input with a show/hide toggle. Mirrors the shared Field styling (the
 * shared Field has no slot for a trailing control), so it sits flush with the
 * other auth fields. Shared by the sign-in and registration screens.
 */
export function PasswordField({
  label = "Password",
  value,
  onChange,
  disabled,
  hint,
  autoComplete = "current-password",
}: {
  label?: string;
  value: string;
  onChange: (e: { target: { value: string } }) => void;
  disabled?: boolean;
  hint?: string;
  autoComplete?: string;
}) {
  const [show, setShow] = useState(false);
  return (
    <label className="block">
      <span className="mb-1 block text-[11px] font-semibold uppercase tracking-wider text-slate-500">{label}</span>
      <div className="relative">
        <input
          type={show ? "text" : "password"}
          value={value}
          onChange={onChange}
          disabled={disabled}
          required
          autoComplete={autoComplete}
          className="block min-h-[2.25rem] w-full appearance-none rounded-md border border-slate-200 bg-surface px-2.5 pr-10 text-sm outline-none transition placeholder:text-slate-400 focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20 disabled:cursor-not-allowed disabled:bg-slate-50 disabled:text-slate-500"
        />
        {!disabled && (
          <button
            type="button"
            onClick={() => setShow((s) => !s)}
            tabIndex={-1}
            aria-label={show ? "Hide password" : "Show password"}
            aria-pressed={show}
            className="absolute right-1 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-md text-slate-400 transition hover:text-slate-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/30"
          >
            {show ? (
              <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 3l18 18" />
                <path d="M10.6 10.6a2 2 0 0 0 2.8 2.8" />
                <path d="M9.4 5.1A9.3 9.3 0 0 1 12 4.8c5 0 9 4.2 9 7.2a11 11 0 0 1-2.2 3.1M6.1 6.1A11.6 11.6 0 0 0 3 12c0 3 4 7.2 9 7.2a9.5 9.5 0 0 0 3.6-.7" />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M2.4 12S6 4.8 12 4.8 21.6 12 21.6 12 18 19.2 12 19.2 2.4 12 2.4 12Z" />
                <circle cx="12" cy="12" r="2.6" />
              </svg>
            )}
          </button>
        )}
      </div>
      {hint && <span className="mt-1 block text-xs text-slate-500">{hint}</span>}
    </label>
  );
}
