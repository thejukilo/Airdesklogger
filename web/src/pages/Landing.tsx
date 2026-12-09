import { useState } from "react";
import { useEffect } from "react";
import { Link } from "react-router-dom";
import { EnvTag } from "../components/EnvTag";

/**
 * FOCA acceptance status. Airdeck Log holds a FOCA Letter of Acceptance, so
 * this is `true` and the hero badge, the compliance band and the FAQ show the
 * accepted wording. Set to `false` to revert to pre-acceptance wording.
 */
const FOCA_APPROVED = true;
const FOCA_REFERENCE = ""; // e.g. "FOCA ref. 31-00-0000" if published

/**
 * Public landing page. Served bare at "/" for signed-out visitors and at
 * "/landing". Product-forward: it shows the actual logbook, a signed entry
 * and the PDF rather than decorative feature cards.
 */
export function Landing() {
  useEffect(() => {
    const prev = document.title;
    document.title = "Airdeck Log · pilot logbook for EASA licences";
    return () => { document.title = prev; };
  }, []);

  return (
    <div className="min-h-screen bg-white text-ink">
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
    <header className="sticky top-0 z-20 border-b border-slate-200/70 bg-white/85 shadow-sm backdrop-blur">
      <div className="mx-auto flex max-w-screen-xl items-center justify-between gap-3 px-4 py-3">
        <Link to="/landing" className="flex items-center gap-2 sm:gap-2.5">
          <BrandMark />
          <span className="whitespace-nowrap text-base font-semibold tracking-tight sm:text-lg">
            Airdeck<span className="font-normal text-slate-500"> Log</span>
          </span>
          <span className="hidden sm:inline-flex"><EnvTag /></span>
        </Link>
        <nav className="flex shrink-0 items-center gap-1 sm:gap-2">
          <a href="#compliance" className="hidden rounded-md px-3 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-100 sm:inline">Compliance</a>
          <a href="#features" className="hidden rounded-md px-3 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-100 sm:inline">Features</a>
          <a href="#pricing" className="hidden rounded-md px-3 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-100 sm:inline">Pricing</a>
          <Link to="/login" className="whitespace-nowrap rounded-md px-2.5 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-100 sm:px-3">Sign in</Link>
          <Link to="/register" className="whitespace-nowrap rounded-md bg-brand-600 px-3 py-1.5 text-sm font-semibold text-white shadow-sm hover:bg-brand-700 sm:px-3.5">
            Start free trial
          </Link>
        </nav>
      </div>
    </header>
  );
}

function Hero() {
  return (
    <section className="relative overflow-hidden border-b border-slate-200/70 bg-gradient-to-b from-brand-50/60 via-white to-white">
      <div className="mx-auto grid max-w-screen-xl items-center gap-10 px-4 pb-16 pt-12 sm:pt-16 lg:grid-cols-[1.05fr_1fr] lg:gap-12 lg:pb-24 lg:pt-24">
        <div className="min-w-0">
          <span className="inline-flex items-center gap-2 rounded-full border border-brand-200 bg-white px-3 py-1 text-xs font-semibold text-brand-800 shadow-sm">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500"></span>
            {FOCA_APPROVED ? "FOCA-Accepted · EASA Part-FCL" : "Digital logbook for EASA pilots"}
          </span>
          <h1 className="mt-4 text-4xl font-bold leading-[1.05] tracking-tight sm:text-5xl">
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
        <div className="min-w-0 lg:pl-4">
          <LogbookPanel />
        </div>
      </div>
    </section>
  );
}

/* The product itself: an EASA Part-FCL logbook page. */
function LogbookPanel() {
  const rows = [
    { date: "29.05.26", dep: "LSZH", dt: "07:40", arr: "LSGG", at: "09:00", type: "DA40", reg: "HB-PNT", total: "1:20", fn: "PIC", ldg: "1" },
    { date: "23.05.26", dep: "LSZN", dt: "14:10", arr: "LSZF", at: "14:48", type: "C172", reg: "HB-PEW", total: "0:38", fn: "DUAL", ldg: "1" },
    { date: "21.05.26", dep: "LSZH", dt: "18:30", arr: "LSZH", at: "19:40", type: "DA40", reg: "HB-PNT", total: "1:10", fn: "PIC", ldg: "1·1n" },
    { date: "13.05.26", dep: "FSTD", dt: "", arr: "", at: "", type: "FNPT II", reg: "A320", total: "4:00", fn: "SIM", ldg: "" },
  ];
  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl ring-1 ring-black/5">
      <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50/80 px-4 py-2.5">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-slate-700">Logbook</span>
          <span className="rounded bg-slate-200/70 px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-slate-600">AEROPLANE · SEP</span>
        </div>
        <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">AMC1 FCL.050</span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[480px] border-collapse text-left">
          <thead>
            <tr className="border-b border-slate-100 text-[9px] uppercase tracking-wider text-slate-400">
              <th className="px-3 py-2 font-semibold">Date</th>
              <th className="px-2 py-2 font-semibold">Dep</th>
              <th className="px-2 py-2 font-semibold">Arr</th>
              <th className="px-2 py-2 font-semibold">Aircraft</th>
              <th className="px-2 py-2 text-right font-semibold">Total</th>
              <th className="px-2 py-2 font-semibold">Func</th>
              <th className="px-2 py-2 text-center font-semibold">Ldg</th>
            </tr>
          </thead>
          <tbody className="text-[11px]">
            {rows.map((r) => (
              <tr key={r.date + r.reg} className="border-b border-slate-50 last:border-0">
                <td className="whitespace-nowrap px-3 py-2.5 font-mono tabular-nums text-slate-600">{r.date}</td>
                <td className="px-2 py-2.5">
                  <div className="font-mono font-semibold text-slate-800">{r.dep || "–"}</div>
                  <div className="font-mono text-[10px] tabular-nums text-slate-400">{r.dt || ""}</div>
                </td>
                <td className="px-2 py-2.5">
                  <div className="font-mono font-semibold text-slate-800">{r.arr || "–"}</div>
                  <div className="font-mono text-[10px] tabular-nums text-slate-400">{r.at || ""}</div>
                </td>
                <td className="px-2 py-2.5">
                  <div className="font-semibold text-slate-800">{r.type}</div>
                  <div className="font-mono text-[10px] text-slate-400">{r.reg}</div>
                </td>
                <td className="px-2 py-2.5 text-right font-mono font-bold tabular-nums text-slate-900">{r.total}</td>
                <td className="px-2 py-2.5">
                  <span className="rounded bg-brand-50 px-1.5 py-0.5 text-[10px] font-semibold text-brand-700">{r.fn}</span>
                </td>
                <td className="whitespace-nowrap px-2 py-2.5 text-center font-mono tabular-nums text-slate-500">{r.ldg || "–"}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="bg-slate-50 text-[11px]">
              <td className="px-3 py-2 font-semibold text-slate-500" colSpan={4}>Page total</td>
              <td className="px-2 py-2 text-right font-mono font-bold tabular-nums text-slate-900">7:08</td>
              <td colSpan={2}></td>
            </tr>
          </tfoot>
        </table>
      </div>
      <div className="flex items-center justify-between border-t border-slate-100 px-4 py-2.5">
        <span className="flex items-center gap-1.5 text-[10px] font-medium text-emerald-700">
          <IconCheck /> Signed &amp; hash-chained
        </span>
        <span className="font-mono text-[10px] text-slate-400">sha256 a1f9…c0e2</span>
      </div>
    </div>
  );
}

function Compliance() {
  return (
    <section id="compliance" className="bg-slate-900 py-16 text-white sm:py-20">
      <div className="mx-auto grid max-w-screen-xl items-center gap-10 px-4 lg:grid-cols-[1.1fr_1fr] lg:gap-14">
        <div>
          <span className="text-xs font-semibold uppercase tracking-wider text-brand-300">Regulatory status</span>
          <h2 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">
            {FOCA_APPROVED ? "Approved by an EASA member state" : "Built to the EASA Part-FCL standard"}
          </h2>
          <p className="mt-4 max-w-xl text-base leading-relaxed text-slate-300">
            {FOCA_APPROVED ? (
              <>
                Airdeck Log holds an official Letter of Acceptance from the Federal Office of Civil
                Aviation (FOCA), the civil aviation authority of Switzerland and an EASA member state.
                Keep your flight records fully electronic and replace the paper logbook.
                {FOCA_REFERENCE ? <> {FOCA_REFERENCE}.</> : null}
              </>
            ) : (
              <>
                Airdeck Log meets the EASA Part-FCL layout (AMC1 FCL.050) and has been submitted to the
                Federal Office of Civil Aviation (FOCA), the Swiss authority and an EASA member state,
                for acceptance.
              </>
            )}
          </p>
          <div className="mt-6 flex flex-wrap gap-2">
            {["Reg (EU) 1178/2011", "FCL.050", "SFCL.050", "BFCL.050", "AMC1"].map((t) => (
              <span key={t} className="rounded-md border border-white/15 bg-white/5 px-2.5 py-1 font-mono text-[11px] text-slate-200">{t}</span>
            ))}
          </div>
          <div className="mt-8 grid gap-x-6 gap-y-3 text-sm text-slate-300 sm:grid-cols-2">
            <ComplyLine>Tamper-evident, cryptographically signed entries</ComplyLine>
            <ComplyLine>Built and hosted in Switzerland</ComplyLine>
            <ComplyLine>Your records stay exportable, even after you cancel</ComplyLine>
            <ComplyLine>Verifiable revision history for inspections</ComplyLine>
          </div>
        </div>

        {/* Letter of Acceptance document */}
        <div className="lg:justify-self-end">
          <div className="mx-auto w-full max-w-sm rounded-xl bg-white p-5 text-slate-800 shadow-2xl ring-1 ring-black/10">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Federal Office of Civil Aviation</div>
                <div className="mt-0.5 text-sm font-bold tracking-tight">Letter of Acceptance</div>
              </div>
              <div className="flex h-10 w-10 flex-none items-center justify-center rounded-full bg-emerald-50 text-emerald-600">
                <IconSeal />
              </div>
            </div>
            <p className="mt-3 text-[12px] leading-relaxed text-slate-500">
              The Airdeck Log digital pilot logbook is accepted as an electronic logbook under
              AMC1 FCL.050. A pilot licensed by the authority may keep their flight experience solely
              in electronic form.
            </p>
            <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3">
              <span className="flex items-center gap-1.5 text-[11px] font-medium text-emerald-700">
                <span className="h-2 w-2 rounded-full bg-emerald-500"></span> Valid while compliant
              </span>
              <span className="font-mono text-[10px] text-slate-400">GM/INFO 20240201</span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function ComplyLine({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-2">
      <span className="mt-0.5 flex h-4 w-4 flex-none items-center justify-center rounded-full bg-emerald-500/15 text-emerald-400">
        <IconCheck />
      </span>
      <span>{children}</span>
    </div>
  );
}

function Features() {
  return (
    <section id="features" className="bg-white py-16 sm:py-24">
      <div className="mx-auto max-w-screen-xl px-4">
        <div className="max-w-2xl">
          <span className="text-xs font-semibold uppercase tracking-wider text-brand-700">The product</span>
          <h2 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">
            Built for ramp checks, proficiency checks and licence issues
          </h2>
        </div>

        <div className="mt-14 space-y-16 lg:space-y-24">
          <FeatureRow
            eyebrow="Every EASA category"
            title="Each category in its own regulatory table"
            body="Aeroplane, helicopter, sailplane and balloon, each formatted to its own FCL.050 columns. Night minutes and day and night landings are computed from your block times and the aerodrome coordinates."
            visual={<CategoryVisual />}
          />
          <FeatureRow
            flip
            eyebrow="Signed and tamper-evident"
            title="Instructor sign-off that cannot be altered unseen"
            body="Instructors and examiners sign entries with a cryptographic key and two-factor authentication. Each signature is bound to the exact flight record, and every entry is hash-chained, so any later change is detectable and logged."
            visual={<SignoffVisual />}
          />
          <FeatureRow
            eyebrow="Audit-ready export"
            title="The EASA Part-FCL PDF, on demand"
            body="Generate your official FCL.050 logbook PDF whenever you need it, complete with page and running totals, the change log, digital signatures and endorsements. Export your full records at any time, even after cancelling."
            visual={<PdfVisual />}
          />
          <FeatureRow
            flip
            eyebrow="UTC or local time"
            title="Local aerodrome time, converted correctly"
            body="Log block times in UTC or in local aerodrome time. Airdeck converts using the airport time zone, so your dates, night time and totals come out right without manual maths."
            visual={<TimeVisual />}
          />
        </div>

        {/* Compact "also included" strip, not cards */}
        <div className="mt-16 grid gap-x-8 gap-y-3 border-t border-slate-200 pt-8 text-sm text-slate-600 sm:grid-cols-2 lg:grid-cols-3">
          {[
            "Automatic page and running totals",
            "CSV import with pre-save validation",
            "Flight-school sync via write-only token",
            "Multi-pilot and augmented-crew time",
            "Simulator (FSTD) sessions",
            "Full data export at any time",
          ].map((t) => (
            <div key={t} className="flex items-center gap-2">
              <span className="flex h-4 w-4 flex-none items-center justify-center rounded-full bg-emerald-100 text-emerald-600"><IconCheck /></span>
              {t}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function FeatureRow({ eyebrow, title, body, visual, flip }: { eyebrow: string; title: string; body: string; visual: React.ReactNode; flip?: boolean }) {
  return (
    <div className="grid items-center gap-8 lg:grid-cols-2 lg:gap-14">
      <div className={flip ? "lg:order-2" : ""}>
        <span className="text-xs font-semibold uppercase tracking-wider text-brand-700">{eyebrow}</span>
        <h3 className="mt-2 text-2xl font-bold tracking-tight">{title}</h3>
        <p className="mt-3 text-base leading-relaxed text-slate-600">{body}</p>
      </div>
      <div className={flip ? "lg:order-1" : ""}>{visual}</div>
    </div>
  );
}

function CategoryVisual() {
  const cats = ["Aeroplane", "Helicopter", "Sailplane", "Balloon"];
  const cols = ["SE", "ME", "MCC", "Night", "IFR", "Total"];
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xl">
      <div className="flex flex-wrap gap-1 text-[11px] font-medium">
        {cats.map((c, i) => (
          <span key={c} className={i === 0 ? "rounded-md bg-brand-600 px-2.5 py-1 text-white" : "rounded-md px-2.5 py-1 text-slate-500"}>{c}</span>
        ))}
      </div>
      <div className="mt-3 overflow-hidden rounded-lg border border-slate-200">
        <div className="grid grid-cols-6 bg-slate-50 text-[9px] font-semibold uppercase tracking-wide text-slate-400">
          {cols.map((c) => <div key={c} className="border-r border-slate-100 px-2 py-1.5 text-center last:border-0">{c}</div>)}
        </div>
        {[["1:20", "", "", "", "", "1:20"], ["0:38", "", "", "", "0:12", "0:38"], ["", "2:05", "2:05", "0:30", "", "2:05"]].map((row, ri) => (
          <div key={ri} className="grid grid-cols-6 border-t border-slate-100 text-[10px]">
            {row.map((v, ci) => (
              <div key={ci} className="border-r border-slate-100 px-2 py-1.5 text-center font-mono tabular-nums text-slate-600 last:border-0">{v || "·"}</div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

function SignoffVisual() {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xl">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-900 text-xs font-bold text-white">MB</div>
          <div>
            <div className="text-sm font-semibold text-slate-800">M. Brunner</div>
            <div className="text-[11px] text-slate-400">FI(A) · Examiner</div>
          </div>
        </div>
        <span className="flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
          <IconCheck /> Verified
        </span>
      </div>
      <div className="mt-4 rounded-lg bg-slate-50 p-3 font-mono text-[11px] leading-relaxed text-slate-500">
        <div className="text-slate-700">entry 2026-05-29 · HB-PNT · 1:20 PIC</div>
        <div className="mt-1 text-slate-400">sig 3b9f…a1c0 · 2FA · 21:48Z</div>
        <div className="text-slate-400">prev 7e22…9b41 → chained</div>
      </div>
      <div className="mt-3 flex items-center gap-1.5 text-[11px] text-slate-500">
        <IconLock /> Any later edit breaks the seal and is recorded
      </div>
    </div>
  );
}

function PdfVisual() {
  return (
    <div className="flex justify-center">
      <div className="w-full max-w-[280px] rounded-lg border border-slate-200 bg-white p-5 shadow-2xl ring-1 ring-black/5">
        <div className="flex items-center justify-between border-b border-slate-200 pb-2">
          <div className="text-[10px] font-bold uppercase tracking-wide text-slate-700">EASA Part-FCL logbook</div>
          <div className="font-mono text-[9px] text-slate-400">p. 14</div>
        </div>
        <div className="mt-3 space-y-1.5">
          {[72, 88, 64, 80, 58].map((w, i) => (
            <div key={i} className="flex items-center gap-2">
              <div className="h-1.5 w-8 rounded-sm bg-slate-200"></div>
              <div className="h-1.5 rounded-sm bg-slate-100" style={{ width: `${w}%` }}></div>
            </div>
          ))}
        </div>
        <div className="mt-3 flex items-center justify-between border-t border-slate-200 pt-2 text-[10px]">
          <span className="font-semibold text-slate-500">Totals</span>
          <span className="font-mono font-bold tabular-nums text-slate-800">248:36</span>
        </div>
        <div className="mt-4 flex items-end justify-between">
          <div>
            <div className="h-6 w-20 rounded bg-gradient-to-r from-slate-200 to-slate-100"></div>
            <div className="mt-1 text-[9px] text-slate-400">Holder signature</div>
          </div>
          <span className="rounded bg-emerald-50 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-emerald-700">FCL.050</span>
        </div>
      </div>
    </div>
  );
}

function TimeVisual() {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xl">
      <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-[11px] font-medium">
        <span className="rounded-md px-3 py-1 text-slate-500">UTC</span>
        <span className="rounded-md bg-white px-3 py-1 text-slate-900 shadow-sm">Local</span>
      </div>
      <div className="mt-4 space-y-2 font-mono text-[12px]">
        <div className="flex items-center justify-between">
          <span className="text-slate-500">Off-block, local LSZH</span>
          <span className="font-semibold tabular-nums text-slate-800">21:40</span>
        </div>
        <div className="flex items-center justify-between text-slate-400">
          <span>Aerodrome zone</span>
          <span className="tabular-nums">UTC+2</span>
        </div>
        <div className="flex items-center justify-between border-t border-slate-100 pt-2">
          <span className="text-slate-500">Stored as UTC</span>
          <span className="font-semibold tabular-nums text-brand-700">19:40Z</span>
        </div>
      </div>
      <div className="mt-3 text-[11px] text-slate-500">Night time and dates computed from the converted time.</div>
    </div>
  );
}

function Migration() {
  const steps = [
    { n: "1", title: "Export your current logbook", body: "A CSV from your current app, or a PDF export by category from another digital logbook." },
    { n: "2", title: "Upload and validate", body: "Every row is checked before anything is written. Formatting problems are flagged, not silently imported." },
    { n: "3", title: "Review, then save", body: "Confirm the preview and only the valid rows are saved. Or enter historical totals by hand." },
  ];
  return (
    <section className="border-y border-slate-200 bg-slate-50 py-16 sm:py-20">
      <div className="mx-auto max-w-screen-xl px-4">
        <div className="max-w-2xl">
          <span className="text-xs font-semibold uppercase tracking-wider text-brand-700">Migration</span>
          <h2 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">Moving from paper or another logbook</h2>
          <p className="mt-3 text-base text-slate-600">Bring your existing hours across and verify every row before saving.</p>
        </div>
        <div className="mt-12 grid gap-8 sm:grid-cols-3">
          {steps.map((s) => (
            <div key={s.n} className="relative">
              <div className="flex h-9 w-9 items-center justify-center rounded-full bg-brand-600 text-sm font-bold text-white">{s.n}</div>
              <h3 className="mt-4 text-base font-semibold">{s.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">{s.body}</p>
            </div>
          ))}
        </div>
        <p className="mt-10 text-sm text-slate-500">
          Flight schools can also push completed training flights straight in, using a write-only token
          that cannot read or change existing records.
        </p>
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
    <section id="pricing" className="bg-white py-16 sm:py-24">
      <div className="mx-auto max-w-screen-xl px-4">
        <div className="mx-auto max-w-2xl text-center">
          <span className="text-xs font-semibold uppercase tracking-wider text-brand-700">Pricing</span>
          <h2 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">One plan</h2>
          <p className="mt-3 text-base text-slate-600">
            Full access to every aircraft category and export tool. Start with a 14-day free trial.
            No credit card required.
          </p>
        </div>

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
            <div className="bg-slate-900 px-8 py-7 text-white">
              <span className="text-xs font-semibold uppercase tracking-wider text-amber-300">Full access</span>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="text-5xl font-bold">{isAnnual ? "CHF 59" : "CHF 5.99"}</span>
                <span className="text-sm text-slate-300">{isAnnual ? "/ year" : "/ month"}</span>
              </div>
              <p className="mt-2 text-sm text-slate-300">
                {isAnnual ? "Billed yearly, two months free. Cancel any time." : "Billed monthly. Cancel any time."}
              </p>
            </div>
            <div className="space-y-3 px-8 py-7">
              {bullets.map((b) => (
                <div key={b} className="flex items-start gap-3">
                  <div className="mt-0.5 flex h-5 w-5 items-center justify-center rounded-full bg-emerald-100 text-emerald-600"><IconCheck /></div>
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
                <PaymentBadge label="TWINT" text="text-ink" weight="font-extrabold" />
                <PaymentBadge label="VISA" text="text-[#1A1F71]" weight="font-extrabold" />
                <PaymentBadge label="MASTERCARD" text="text-ink" weight="font-bold" />
                <PaymentBadge label="PayPal" text="text-[#003087]" weight="font-extrabold" />
              </div>
              <p className="mt-3 text-center text-xs text-slate-500">VAT included where applicable.</p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function PaymentBadge({ label, text, weight }: { label: string; text: string; weight: string }) {
  return (
    <span className={`inline-flex h-9 items-center rounded-md border border-slate-200 bg-white px-3 text-xs tracking-wider ${text} ${weight}`}>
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
        ? `Yes. Airdeck Log is compliant with EASA Part-FCL (AMC1 FCL.050) and holds an official Letter of Acceptance from FOCA, the civil aviation authority of Switzerland and an EASA member state. You can keep your flight records fully electronic and replace the paper logbook.${FOCA_REFERENCE ? ` (${FOCA_REFERENCE})` : ""}`
        : "It is built to the EASA Part-FCL layout (AMC1 FCL.050) and the FOCA rules for an electronic logbook, and we have submitted it to FOCA, the Swiss authority and an EASA member state, for acceptance. We will update this page when acceptance is granted.",
    },
    {
      q: "Can I move my existing logbook over?",
      a: "Yes. Import your flight history from a CSV file, including exports from other digital logbooks, and review the validation preview before saving. You can also enter historical flights or prior totals manually.",
    },
  ];
  return (
    <section className="border-t border-slate-200 bg-slate-50 py-16 sm:py-20">
      <div className="mx-auto max-w-screen-md px-4">
        <h2 className="text-3xl font-bold tracking-tight sm:text-4xl">Common questions</h2>
        <dl className="mt-8 space-y-4">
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
    <footer className="border-t border-slate-200 bg-white py-10">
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

/* Brand mark and the few small inline icons actually used. */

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

function IconCheck() {
  return <svg viewBox="0 0 20 20" className="h-3 w-3" fill="currentColor" aria-hidden="true"><path d="M16.7 5.3a1 1 0 0 1 0 1.4l-7 7a1 1 0 0 1-1.4 0l-3-3a1 1 0 1 1 1.4-1.4l2.3 2.3 6.3-6.3a1 1 0 0 1 1.4 0z"/></svg>;
}
function IconLock() {
  return <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>;
}
function IconSeal() {
  return (
    <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 2l2.4 1.8 3 .2.9 2.9 2.3 1.9-1 2.8 1 2.8-2.3 1.9-.9 2.9-3 .2L12 22l-2.4-1.8-3-.2-.9-2.9L3.4 15.2l1-2.8-1-2.8 2.3-1.9.9-2.9 3-.2z"/>
      <path d="M9 12l2 2 4-4"/>
    </svg>
  );
}
