import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { EnvTag } from "../components/EnvTag";

/**
 * FOCA acceptance status. Airdeck Log holds a FOCA Letter of Acceptance, so
 * this is `true` and the hero badge, the compliance card and the FAQ show the
 * accepted wording. Fill in FOCA_REFERENCE if a public reference is published.
 * Set to `false` only to revert to the pre-acceptance ("submitted") wording.
 */
const FOCA_APPROVED = true;
const FOCA_REFERENCE = ""; // e.g. "FOCA ref. 31-00-0000" if published

/**
 * Public landing page. Served bare (it brings its own header and footer) at
 * "/" for signed-out visitors and at "/landing". Plain copy, same brand
 * palette as the signed-in app, no external assets.
 */
export function Landing() {
  useEffect(() => {
    const prev = document.title;
    document.title = "Airdeck Log · pilot logbook for EASA licences";
    return () => { document.title = prev; };
  }, []);

  return (
    <div className="min-h-screen bg-gradient-to-b from-brand-50 via-slate-50 to-slate-100 text-ink">
      <TopBar />
      <Hero />
      <Compliance />
      <Features />
      <Migration />
      <Pricing />
      <Faq />
      <Footer />
    </div>
  );
}

function TopBar() {
  return (
    <header className="sticky top-0 z-20 border-b border-slate-200/70 bg-white/80 shadow-sm backdrop-blur">
      <div className="mx-auto flex max-w-screen-xl items-center justify-between px-4 py-3">
        <Link to="/landing" className="flex items-center gap-2.5">
          <BrandMark />
          <span className="text-lg font-semibold tracking-tight">
            Airdeck<span className="font-normal text-slate-500"> Log</span>
          </span>
          <EnvTag />
        </Link>
        <nav className="flex items-center gap-2">
          <a href="#compliance" className="hidden rounded-md px-3 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-100 sm:inline">Compliance</a>
          <a href="#features" className="hidden rounded-md px-3 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-100 sm:inline">Features</a>
          <a href="#pricing" className="hidden rounded-md px-3 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-100 sm:inline">Pricing</a>
          <Link to="/login" className="rounded-md px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-100">Sign in</Link>
          <Link to="/register" className="rounded-md bg-brand-600 px-3.5 py-1.5 text-sm font-semibold text-white shadow-sm hover:bg-brand-700">
            Start free trial
          </Link>
        </nav>
      </div>
    </header>
  );
}

function Hero() {
  return (
    <section className="mx-auto max-w-screen-xl px-4 pb-12 pt-16 sm:pt-24">
      <div className="grid items-center gap-12 md:grid-cols-2">
        <div>
          <span className="inline-flex items-center gap-2 rounded-full bg-brand-100 px-3 py-1 text-xs font-semibold text-brand-800">
            <span className="h-1.5 w-1.5 rounded-full bg-brand-600"></span>
            {FOCA_APPROVED ? "FOCA-Accepted · EASA Part-FCL" : "Digital logbook for EASA pilots"}
          </span>
          <h1 className="mt-4 text-4xl font-bold leading-tight tracking-tight sm:text-5xl">
            Your EASA pilot logbook, <span className="text-brand-600">online.</span>
          </h1>
          <p className="mt-5 max-w-xl text-base leading-relaxed text-slate-600 sm:text-lg">
            Log flights in the official EASA Part-FCL layout, automate your running totals,
            collect digital instructor sign-offs, and export an audit-ready PDF whenever an
            inspector asks.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <Link to="/register" className="rounded-md bg-brand-600 px-5 py-3 text-base font-semibold text-white shadow-sm hover:bg-brand-700">
              Start 14-day free trial
            </Link>
            <a href="#pricing" className="rounded-md border border-slate-300 bg-white px-5 py-3 text-base font-semibold text-slate-700 shadow-sm hover:bg-slate-50">
              See pricing
            </a>
          </div>
          <p className="mt-4 text-xs text-slate-500">
            14 days free, no card required. CHF 5.99 / month or CHF 59 / year after that.
          </p>
        </div>
        <div className="hidden md:block">
          <HeroIllustration />
        </div>
      </div>
    </section>
  );
}

function Compliance() {
  const pillars = [
    {
      title: "Official EASA Part-FCL layout",
      body: "Dedicated AMC1 FCL.050 columns for aeroplane, helicopter, sailplane, and balloon operations, with automatic page and running totals.",
      icon: <IconColumns />,
    },
    {
      title: "Tamper-evident audit trail",
      body: "Every entry is cryptographically signed and hash-chained. Any post-signature modification breaks the seal and records a permanent revision entry for authority inspections.",
      icon: <IconChain />,
    },
    {
      title: "Full data ownership",
      body: "Built and hosted in Switzerland. Export your complete FCL.050 PDF and flight records at any time, even after cancelling your subscription.",
      icon: <IconShield />,
    },
  ];
  return (
    <section id="compliance" className="border-y border-slate-200/60 bg-white py-20">
      <div className="mx-auto max-w-screen-xl px-4">
        <div className="mx-auto max-w-2xl text-center">
          <span className="text-xs font-semibold uppercase tracking-wider text-brand-700">Compliance</span>
          <h2 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">Engineered to AMC1 FCL.050 specifications</h2>
          <p className="mt-3 text-base text-slate-600">
            Airdeck Log follows the official EASA Part-FCL layout and the AMC1 FCL.050 requirements
            for electronic logbooks.
          </p>
        </div>

        {/* Letter of Acceptance card */}
        <div className="mx-auto mt-10 max-w-3xl overflow-hidden rounded-2xl border border-slate-200 bg-gradient-to-br from-brand-50 to-white shadow-sm">
          <div className="flex flex-col gap-5 p-6 sm:flex-row sm:items-center sm:gap-6 sm:p-8">
            <div className="flex h-16 w-16 flex-none items-center justify-center rounded-2xl bg-brand-600 text-white shadow-sm">
              <IconSeal />
            </div>
            <div className="min-w-0">
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${
                  FOCA_APPROVED ? "bg-emerald-100 text-emerald-800" : "bg-brand-100 text-brand-800"
                }`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${FOCA_APPROVED ? "bg-emerald-600" : "bg-brand-600"}`}></span>
                {FOCA_APPROVED ? "Letter of Acceptance" : "Swiss FOCA standard"}
              </span>
              <h3 className="mt-2 text-xl font-bold tracking-tight">
                {FOCA_APPROVED
                  ? "FOCA Letter of Acceptance"
                  : "Built to Switzerland's FOCA logbook standard"}
              </h3>
              <p className="mt-1.5 text-sm leading-relaxed text-slate-600">
                {FOCA_APPROVED ? (
                  <>
                    Issued by Switzerland&rsquo;s <strong>Federal Office of Civil Aviation (FOCA)</strong>, an EASA
                    member-state authority. Swiss-licensed pilots can keep their records exclusively in
                    Airdeck Log, with no paper backup. Pilots across the EASA area can use it as their
                    EASA Part-FCL logbook, subject to their own authority&rsquo;s rules on going fully
                    paperless.{FOCA_REFERENCE ? <> {FOCA_REFERENCE}.</> : null}
                  </>
                ) : (
                  <>
                    Airdeck Log meets the EASA Part-FCL layout (AMC1 FCL.050) and Switzerland&rsquo;s
                    FOCA requirements for an electronic logbook, and has been submitted to the{" "}
                    <strong>Federal Office of Civil Aviation (FOCA)</strong> for acceptance. FOCA is the
                    Swiss civil aviation authority and an EASA member state.
                  </>
                )}
              </p>
            </div>
          </div>
        </div>

        <div className="mt-12 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {pillars.map((p) => (
            <div key={p.title} className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-brand-100 text-brand-700">{p.icon}</div>
              <h3 className="mt-4 text-base font-semibold">{p.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">{p.body}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function Features() {
  const features = [
    {
      title: "Every EASA category",
      body: "Aeroplane, helicopter, sailplane, and balloon, each formatted to its own regulatory table. Night minutes and day/night landings are calculated from your block times and airport coordinates.",
      icon: <IconColumns />,
    },
    {
      title: "2FA instructor & examiner sign-offs",
      body: "Instructors and examiners sign entries using a cryptographic key and two-factor authentication. Each signature is bound to the exact flight record.",
      icon: <IconShield />,
    },
    {
      title: "Complete revision history",
      body: "Inspectors can verify the full chronological chain of edits and approvals alongside the current entry.",
      icon: <IconChain />,
    },
    {
      title: "FCL.050 PDF export",
      body: "Generate your official EASA Part-FCL logbook PDF on demand, complete with change logs, digital signatures, and endorsements.",
      icon: <IconDocument />,
    },
    {
      title: "UTC or local time",
      body: "Log block times in UTC or local airport time. Airdeck converts time zones automatically so dates and night flight hours stay accurate.",
      icon: <IconClock />,
    },
    {
      title: "CSV import & school sync",
      body: "Import past flights from CSV files with a pre-save validation check, or connect your flight school to receive signed lessons automatically.",
      icon: <IconImport />,
    },
  ];
  return (
    <section id="features" className="border-t border-slate-200/60 bg-gradient-to-b from-slate-50 to-white py-20">
      <div className="mx-auto max-w-screen-xl px-4">
        <div className="mx-auto max-w-2xl text-center">
          <h2 className="text-3xl font-bold tracking-tight sm:text-4xl">Built for ramp checks, proficiency checks, and licence issues</h2>
        </div>
        <div className="mt-12 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {features.map((f) => (
            <div key={f.title} className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-brand-100 text-brand-700">{f.icon}</div>
              <h3 className="mt-4 text-lg font-semibold">{f.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">{f.body}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function Migration() {
  const paths = [
    {
      title: "From a CSV file",
      body: "Upload a CSV export from your current logbook. Airdeck validates every row and displays a preview so you can resolve formatting errors before anything is saved.",
      icon: <IconImport />,
    },
    {
      title: "From another digital logbook",
      body: "Import aeroplane, helicopter, sailplane, balloon, and simulator records by category.",
      icon: <IconColumns />,
    },
    {
      title: "From your flight school",
      body: "Generate an API token for your school's scheduling software to push completed training flights straight into your logbook. The token grants write-only access to new entries and cannot read or alter existing records.",
      icon: <IconDocument />,
    },
  ];
  return (
    <section className="border-t border-slate-200/60 bg-slate-50 py-20">
      <div className="mx-auto max-w-screen-xl px-4">
        <div className="mx-auto max-w-2xl text-center">
          <h2 className="text-3xl font-bold tracking-tight sm:text-4xl">Moving from paper or another logbook?</h2>
          <p className="mt-3 text-base text-slate-600">
            Bring your existing flight hours across and verify every row before saving.
          </p>
        </div>
        <div className="mt-12 grid gap-6 sm:grid-cols-3">
          {paths.map((p) => (
            <div key={p.title} className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-brand-100 text-brand-700">{p.icon}</div>
              <h3 className="mt-4 text-base font-semibold">{p.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">{p.body}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function Pricing() {
  const [cadence, setCadence] = useState<"monthly" | "annual">("monthly");
  const isAnnual = cadence === "annual";
  const bullets = [
    "Unlimited flight and simulator entries",
    "Unlimited FCL.050-compliant PDF exports",
    "Digital instructor and examiner sign-offs",
    "CSV import and flight school sync",
  ];
  return (
    <section id="pricing" className="border-t border-slate-200/60 bg-white py-20">
      <div className="mx-auto max-w-screen-xl px-4">
        <div className="mx-auto max-w-2xl text-center">
          <h2 className="text-3xl font-bold tracking-tight sm:text-4xl">One plan</h2>
          <p className="mt-3 text-base text-slate-600">
            Full access to every aircraft category and export tool. Start with a 14-day free trial.
            No credit card required.
          </p>
        </div>

        {/* Monthly / yearly toggle */}
        <div className="mt-8 flex justify-center">
          <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-1 text-sm font-medium shadow-sm">
            <button
              type="button"
              onClick={() => setCadence("monthly")}
              className={`rounded-lg px-4 py-1.5 transition-colors ${!isAnnual ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-700"}`}
            >
              Monthly
            </button>
            <button
              type="button"
              onClick={() => setCadence("annual")}
              className={`flex items-center gap-2 rounded-lg px-4 py-1.5 transition-colors ${isAnnual ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-700"}`}
            >
              Yearly
              <span className="rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">2 months free</span>
            </button>
          </div>
        </div>

        <div className="mx-auto mt-8 max-w-lg">
          <div className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-xl">
            <div className="bg-ink px-8 py-7 text-white">
              <span className="text-xs font-semibold uppercase tracking-wider text-amber-300">Full access</span>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="text-5xl font-bold">{isAnnual ? "CHF 59" : "CHF 5.99"}</span>
                <span className="text-sm text-slate-300">{isAnnual ? "/ year" : "/ month"}</span>
              </div>
              <p className="mt-2 text-sm text-slate-300">
                {isAnnual ? "Billed yearly — two months free. Cancel any time." : "Billed monthly. Cancel any time."}
              </p>
            </div>
            <div className="space-y-3 px-8 py-7">
              {bullets.map((b) => (
                <div key={b} className="flex items-start gap-3">
                  <div className="mt-1 flex h-5 w-5 items-center justify-center rounded-full bg-emerald-100 text-emerald-600">
                    <svg viewBox="0 0 20 20" className="h-3 w-3" fill="currentColor"><path d="M16.7 5.3a1 1 0 0 1 0 1.4l-7 7a1 1 0 0 1-1.4 0l-3-3a1 1 0 1 1 1.4-1.4l2.3 2.3 6.3-6.3a1 1 0 0 1 1.4 0z"/></svg>
                  </div>
                  <span className="text-sm text-slate-700">{b}</span>
                </div>
              ))}
            </div>
            <div className="border-t border-slate-100 px-8 py-6">
              <Link to="/register" className="block w-full rounded-xl bg-brand-600 py-3 text-center text-base font-semibold text-white shadow-sm hover:bg-brand-700">
                Start 14-day free trial
              </Link>
              <p className="mt-3 text-center text-xs text-slate-500">
                No card required to start. Choose monthly or yearly billing when you subscribe.
              </p>
            </div>
            <div className="border-t border-slate-100 bg-slate-50 px-8 py-5">
              <p className="mb-3 text-center text-xs font-semibold uppercase tracking-wider text-slate-500">Accepted payment methods</p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <PaymentBadge label="TWINT" bg="bg-white" text="text-ink" weight="font-extrabold" />
                <PaymentBadge label="VISA" bg="bg-white" text="text-[#1A1F71]" weight="font-extrabold" />
                <PaymentBadge label="MASTERCARD" bg="bg-white" text="text-ink" weight="font-bold" />
                <PaymentBadge label="PayPal" bg="bg-white" text="text-[#003087]" weight="font-extrabold" />
              </div>
              <p className="mt-3 text-center text-xs text-slate-500">VAT included where applicable.</p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function PaymentBadge({ label, bg, text, weight }: { label: string; bg: string; text: string; weight: string }) {
  return (
    <span className={`inline-flex h-9 items-center rounded-md border border-slate-200 px-3 text-xs tracking-wider ${bg} ${text} ${weight}`}>
      {label}
    </span>
  );
}

function Faq() {
  const items = [
    {
      q: "What happens after the 14-day trial?",
      a: "If you have not added a payment method, your account switches to read-only mode. You can still view all entries and download your PDFs, and full logging resumes as soon as you subscribe.",
    },
    {
      q: "Can I cancel any time?",
      a: "Yes, directly from your profile. You retain full access until the end of your current billing period, after which your logbook switches to read-only mode. Your flight records are never deleted unless you close your account.",
    },
    {
      q: "Is this an officially accepted logbook?",
      a: FOCA_APPROVED
        ? `Yes. Airdeck Log complies with EASA Part-FCL (Commission Regulation (EU) No 1178/2011, FCL.050 / SFCL.050 / BFCL.050 and their AMC1) and holds an official Letter of Acceptance as a digital logbook issued by Switzerland's Federal Office of Civil Aviation (FOCA). Pilots licensed in Switzerland may keep their flight records solely in electronic form using Airdeck Log, provided the logbook continues to meet those requirements. Pilots licensed in other EASA states can use Airdeck Log as their Part-FCL logbook too; whether you can go fully paperless depends on your own national authority.${FOCA_REFERENCE ? ` (${FOCA_REFERENCE})` : ""}`
        : "It is built to the EASA Part-FCL layout (AMC1 FCL.050) and the FOCA rules for an electronic logbook, and we have submitted it to FOCA, the Swiss authority and an EASA member state, for acceptance. We will update this page when acceptance is granted.",
    },
    {
      q: "Can I move my existing logbook over?",
      a: "Yes. Import your flight history from a CSV file, including exports from other digital logbooks, and review the validation preview before saving. You can also enter historical flights or prior totals manually.",
    },
  ];
  return (
    <section className="border-t border-slate-200/60 bg-gradient-to-b from-slate-50 to-white py-20">
      <div className="mx-auto max-w-screen-md px-4">
        <h2 className="text-3xl font-bold tracking-tight sm:text-4xl">Common questions</h2>
        <dl className="mt-8 space-y-6">
          {items.map((it) => (
            <div key={it.q} className="rounded-xl border border-slate-200 bg-white p-5">
              <dt className="text-base font-semibold">{it.q}</dt>
              <dd className="mt-2 text-sm leading-relaxed text-slate-600">{it.a}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}

function Footer() {
  return (
    <footer className="border-t border-slate-200/60 bg-slate-50 py-10">
      <div className="mx-auto flex max-w-screen-xl flex-col items-start justify-between gap-6 px-4 sm:flex-row sm:items-center">
        <div className="flex items-center gap-2.5">
          <BrandMark />
          <span className="text-sm font-medium tracking-tight">Airdeck Log</span>
        </div>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-slate-500">
          <a href="mailto:lode@jukilo.com" className="hover:text-slate-700">Contact</a>
          <Link to="/login" className="hover:text-slate-700">Sign in</Link>
          <a href="#pricing" className="hover:text-slate-700">Pricing</a>
          <Link to="/impressum" className="hover:text-slate-700">Impressum</Link>
          <Link to="/privacy" className="hover:text-slate-700">Privacy</Link>
          <Link to="/terms" className="hover:text-slate-700">Terms</Link>
        </div>
        <p className="text-xs text-slate-400">© 2026 Jukilo, Switzerland</p>
      </div>
    </footer>
  );
}

/* Icons and illustration (inline SVG, no asset deps). */

function BrandMark() {
  return (
    <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-brand-500 to-brand-700 text-white shadow-sm">
      <svg viewBox="0 0 22 22" className="h-5 w-5" fill="none" aria-hidden="true">
        <path d="M3 11L11 3L19 11L11 19L3 11Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
        <path d="M7 11L11 7L15 11L11 15L7 11Z" fill="currentColor" />
      </svg>
    </span>
  );
}

function HeroIllustration() {
  return (
    <div className="relative rounded-3xl border border-slate-200 bg-white p-6 shadow-xl">
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">Logbook Preview · May 2026</div>
          <div className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">Signed</div>
        </div>
        {[
          { date: "29 May", reg: "HB-PNT", from: "LSZH", to: "LSGG", time: "1:20", tag: "PIC", tagBg: "bg-brand-50", tagText: "text-brand-700" },
          { date: "23 May", reg: "HB-PEW", from: "LSZN", to: "LSZF", time: "0:38", tag: "Dual", tagBg: "bg-amber-50", tagText: "text-amber-700" },
          { date: "21 May", reg: "HB-PNT", from: "LSZH", to: "LSZH", time: "1:10", tag: "PIC", tagBg: "bg-brand-50", tagText: "text-brand-700" },
          { date: "13 May", reg: "FSTD A320", from: "OPC", to: "LSZH", time: "4:00", tag: "Sim", tagBg: "bg-slate-100", tagText: "text-slate-700" },
        ].map((r) => (
          <div key={r.date + r.reg} className="flex items-center justify-between rounded-lg border border-slate-100 bg-white px-3 py-2 text-sm shadow-sm">
            <div className="flex items-center gap-3">
              <span className="w-14 text-xs font-semibold tabular-nums text-slate-500">{r.date}</span>
              <div>
                <div className="font-semibold tabular-nums">{r.reg}</div>
                <div className="text-xs text-slate-500">{r.from} → {r.to}</div>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <span className={`rounded-md px-2 py-0.5 text-[10px] font-semibold ${r.tagBg} ${r.tagText}`}>{r.tag}</span>
              <span className="w-12 text-right font-bold tabular-nums">{r.time}</span>
            </div>
          </div>
        ))}
        <div className="mt-4 flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-xs">
          <span className="font-semibold text-slate-500">Total this page</span>
          <span className="font-bold tabular-nums">7:08</span>
        </div>
      </div>
    </div>
  );
}

function IconColumns() {
  return <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M9 4v16M15 4v16"/></svg>;
}
function IconShield() {
  return <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M12 3l8 3v5c0 5-3.5 9-8 10-4.5-1-8-5-8-10V6l8-3z"/><path d="M9 12l2 2 4-4"/></svg>;
}
function IconChain() {
  return <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1"/><path d="M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1"/></svg>;
}
function IconDocument() {
  return <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/><path d="M8 13h8M8 17h5"/></svg>;
}
function IconImport() {
  return <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3v12m0 0l-4-4m4 4l4-4"/><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/></svg>;
}
function IconClock() {
  return <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>;
}
function IconSeal() {
  return (
    <svg viewBox="0 0 24 24" className="h-8 w-8" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 2l2.4 1.8 3 .2.9 2.9 2.3 1.9-1 2.8 1 2.8-2.3 1.9-.9 2.9-3 .2L12 22l-2.4-1.8-3-.2-.9-2.9L3.4 15.2l1-2.8-1-2.8 2.3-1.9.9-2.9 3-.2z"/>
      <path d="M9 12l2 2 4-4"/>
    </svg>
  );
}
