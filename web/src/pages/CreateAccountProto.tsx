import { useState, type ReactNode } from "react";

/**
 * STANDALONE PROTOTYPE (staging only) — not part of the real app.
 *
 * A throwaway test of the "divided sections" multi-step account form idea from
 * the mockup: a left step rail + a right pane whose long form is split into
 * labelled sub-sections, with Previous/Next moving through the steps. Uses Inter
 * and a 6px corner radius throughout, as requested. Reachable at
 * /proto/create-account; nothing links to it.
 */

const STEPS = ["Personal Details", "Account Details", "Tax Details", "Summary", "Receipt"] as const;

const INTER = "'Inter', system-ui, -apple-system, sans-serif";

// ---------------------------------------------------------------------------
// Small building blocks (floating-label field + select), all at 6px radius.
// ---------------------------------------------------------------------------
function FField({
  label, value, onChange, type = "text", className = "",
}: { label: string; value: string; onChange: (v: string) => void; type?: string; className?: string }) {
  const [focused, setFocused] = useState(false);
  const up = focused || value.length > 0;
  return (
    <div className={`relative ${className}`}>
      <input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        placeholder={up ? "" : label}
        className={`h-14 w-full rounded-md border bg-white px-4 text-[15px] text-slate-900 outline-none transition placeholder:text-slate-400 ${
          focused ? "border-indigo-500 ring-2 ring-indigo-500/20" : "border-slate-200"
        }`}
      />
      {up && (
        <label className="pointer-events-none absolute -top-2 left-3 rounded bg-white px-1 text-xs font-medium text-indigo-600">
          {label}
        </label>
      )}
    </div>
  );
}

function FSelect({
  label, value, onChange, options, className = "", compact = false,
}: { label: string; value: string; onChange: (v: string) => void; options: readonly string[]; className?: string; compact?: boolean }) {
  const up = value.length > 0;
  return (
    <div className={`relative ${className}`}>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={`h-14 w-full appearance-none rounded-md border border-slate-200 bg-white pl-4 ${compact ? "pr-8" : "pr-10"} text-[15px] outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 ${
          up ? "text-slate-900" : "text-slate-400"
        }`}
      >
        <option value="" disabled hidden>{label}</option>
        {options.map((o) => <option key={o} value={o} className="text-slate-900">{o}</option>)}
      </select>
      {up && (
        <label className="pointer-events-none absolute -top-2 left-3 rounded bg-white px-1 text-xs font-medium text-indigo-600">
          {label}
        </label>
      )}
      <svg viewBox="0 0 20 20" className={`pointer-events-none absolute ${compact ? "right-2.5" : "right-3.5"} top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400`} fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
        <path d="M6 8l4 4 4-4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </div>
  );
}

function SectionTitle({ children }: { children: ReactNode }) {
  return <h2 className="text-lg font-bold text-slate-900">{children}</h2>;
}

type Form = Record<string, string>;

export function CreateAccountProto() {
  const [step, setStep] = useState(1);
  const [f, setF] = useState<Form>({});
  const set = (k: string) => (v: string) => setF((prev) => ({ ...prev, [k]: v }));
  const g = (k: string) => f[k] ?? "";

  const next = () => setStep((s) => Math.min(STEPS.length, s + 1));
  const prev = () => setStep((s) => Math.max(1, s - 1));
  const isLast = step === STEPS.length;

  return (
    <div className="min-h-screen w-full bg-[#211df2] p-4 sm:p-8" style={{ fontFamily: INTER }}>
      <div className="mx-auto flex min-h-[calc(100vh-4rem)] max-w-6xl flex-col overflow-hidden rounded-md bg-[#f7f7fb] shadow-2xl md:flex-row">
        {/* ── Step rail ── */}
        <aside className="shrink-0 bg-[#e7e6fb] p-6 md:w-80 md:p-8">
          <div className="mb-8 flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-md bg-indigo-600 text-white">
              <svg viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor" aria-hidden="true"><path d="M12 3c4 2 7 5 7 9a7 7 0 11-14 0c0-1.6.5-3 1.3-4.2C7.5 10 9 11 9 11s-.8-4 3-8z" /></svg>
            </span>
            <span className="text-xl font-bold tracking-tight text-slate-900">ATSIV</span>
          </div>

          <h1 className="mb-8 text-2xl font-bold tracking-tight text-slate-900">Create account</h1>

          <ol>
            {STEPS.map((label, i) => {
              const n = i + 1;
              const done = n < step;
              const active = n === step;
              const last = i === STEPS.length - 1;
              return (
                <li key={label} className="relative flex items-center gap-3 pb-7 last:pb-0">
                  {!last && <span className="absolute left-[15px] top-8 h-[calc(100%-2rem)] w-px bg-slate-300" aria-hidden="true" />}
                  <button
                    type="button"
                    onClick={() => setStep(n)}
                    className={`relative z-10 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-semibold transition ${
                      active ? "bg-indigo-700 text-white"
                      : done ? "bg-indigo-600 text-white"
                      : "bg-slate-200 text-slate-500"
                    }`}
                    aria-current={active ? "step" : undefined}
                  >
                    {done ? (
                      <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true"><path d="M5 10l3 3 7-7" strokeLinecap="round" strokeLinejoin="round" /></svg>
                    ) : n}
                  </button>
                  <span className={`text-[15px] font-semibold ${active || done ? "text-slate-900" : "text-slate-400"}`}>{label}</span>
                </li>
              );
            })}
          </ol>
        </aside>

        {/* ── Step content ── */}
        <div className="flex min-w-0 flex-1 flex-col p-6 sm:p-10">
          <div className="flex-1 space-y-8">
            {step === 1 && (
              <>
                <section className="space-y-4">
                  <SectionTitle>Personal Details</SectionTitle>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <FField label="First Name" value={g("firstName")} onChange={set("firstName")} />
                    <FField label="Last Name" value={g("lastName")} onChange={set("lastName")} />
                  </div>
                  <FField label="Other Names" value={g("otherNames")} onChange={set("otherNames")} />
                  <div className="grid grid-cols-1 sm:grid-cols-2">
                    <FField label="National Identity Number" value={g("nin")} onChange={set("nin")} />
                  </div>
                </section>

                <section className="space-y-4">
                  <SectionTitle>Residential Address</SectionTitle>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <FSelect label="Country" value={g("country")} onChange={set("country")} options={["Nigeria", "Ghana", "Kenya", "South Africa"]} />
                    <FSelect label="State" value={g("state")} onChange={set("state")} options={["Lagos", "Abuja (FCT)", "Oyo", "Rivers", "Kano"]} />
                  </div>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                    <FSelect label="City" value={g("city")} onChange={set("city")} options={["Ikeja", "Lekki", "Yaba", "Surulere"]} />
                    <FField label="Postal Code" value={g("postal")} onChange={set("postal")} />
                    <FField label="Street Address" value={g("street")} onChange={set("street")} />
                  </div>
                </section>

                <section className="space-y-4">
                  <SectionTitle>Contact Information</SectionTitle>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-[7rem_1fr_1fr]">
                    <FSelect label="+234" value={g("dialCode")} onChange={set("dialCode")} options={["+234", "+233", "+254", "+27"]} compact />
                    <FField label="Phone Number" value={g("phone")} onChange={set("phone")} type="tel" />
                    <FField label="Email Address" value={g("email")} onChange={set("email")} type="email" />
                  </div>
                </section>
              </>
            )}

            {step === 2 && (
              <section className="space-y-4">
                <SectionTitle>Account Details</SectionTitle>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <FField label="Username" value={g("username")} onChange={set("username")} />
                  <FSelect label="Account Type" value={g("accountType")} onChange={set("accountType")} options={["Individual", "Business", "Corporate"]} />
                </div>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <FField label="Password" value={g("password")} onChange={set("password")} type="password" />
                  <FField label="Confirm Password" value={g("password2")} onChange={set("password2")} type="password" />
                </div>
              </section>
            )}

            {step === 3 && (
              <section className="space-y-4">
                <SectionTitle>Tax Details</SectionTitle>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <FField label="Tax Identification Number (TIN)" value={g("tin")} onChange={set("tin")} />
                  <FSelect label="Tax Office" value={g("taxOffice")} onChange={set("taxOffice")} options={["Lagos Island", "Ikeja", "Victoria Island", "Abuja Central"]} />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2">
                  <FSelect label="VAT Registered" value={g("vat")} onChange={set("vat")} options={["Yes", "No"]} />
                </div>
              </section>
            )}

            {step === 4 && (
              <section className="space-y-4">
                <SectionTitle>Summary</SectionTitle>
                <p className="text-sm text-slate-500">Review the details you entered before submitting.</p>
                <dl className="divide-y divide-slate-200 overflow-hidden rounded-md border border-slate-200 bg-white">
                  {[
                    ["Name", [g("firstName"), g("lastName")].filter(Boolean).join(" ")],
                    ["Other names", g("otherNames")],
                    ["National ID", g("nin")],
                    ["Address", [g("street"), g("city"), g("state"), g("country")].filter(Boolean).join(", ")],
                    ["Phone", [g("dialCode"), g("phone")].filter(Boolean).join(" ")],
                    ["Email", g("email")],
                    ["Account type", g("accountType")],
                    ["TIN", g("tin")],
                  ].map(([k, v]) => (
                    <div key={k} className="flex items-start justify-between gap-4 px-4 py-3">
                      <dt className="text-sm text-slate-500">{k}</dt>
                      <dd className="text-right text-sm font-medium text-slate-900">{v || <span className="text-slate-300">—</span>}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            )}

            {step === 5 && (
              <section className="flex flex-col items-center justify-center py-16 text-center">
                <span className="mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-emerald-100 text-emerald-600">
                  <svg viewBox="0 0 24 24" className="h-7 w-7" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true"><path d="M5 12l4 4L19 7" strokeLinecap="round" strokeLinejoin="round" /></svg>
                </span>
                <SectionTitle>Account created</SectionTitle>
                <p className="mt-2 max-w-sm text-sm text-slate-500">
                  Welcome{g("firstName") ? `, ${g("firstName")}` : ""}. Your receipt has been emailed{g("email") ? ` to ${g("email")}` : ""}.
                </p>
              </section>
            )}
          </div>

          {/* Footer actions. */}
          <div className="mt-8 flex justify-end gap-3">
            <button
              type="button"
              onClick={prev}
              disabled={step === 1}
              className="rounded-md border border-indigo-300 px-7 py-2.5 text-sm font-semibold text-indigo-700 transition hover:bg-indigo-50 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Previous
            </button>
            <button
              type="button"
              onClick={isLast ? () => setStep(1) : next}
              className="rounded-md bg-indigo-500 px-9 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-600"
            >
              {isLast ? "Start over" : step === 4 ? "Submit" : "Next"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export default CreateAccountProto;
