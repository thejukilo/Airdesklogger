import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Logo } from "./Logo";

/**
 * Sign-in / registration frame, the same split as Airdeck Manager's login
 * (src/app/login/page.tsx): a night panel on the left carrying the identity
 * and one plain line of what this is, the form on paper on the right. Below
 * lg the panel is dropped and a compact lockup sits above the form instead.
 * No marketing copy, no feature checklist: this is a tool's front door.
 */
export function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="safe-top grid min-h-dvh w-full bg-paper text-ink lg:grid-cols-[1.15fr_0.85fr]">
      <aside className="hidden flex-col justify-between bg-night p-[clamp(28px,6vw,72px)] text-white lg:flex">
        <Link to="/" className="inline-flex w-fit" aria-label="Airdeck Log">
          <Logo tone="dark" markClassName="h-7 w-7" textClassName="text-xl" />
        </Link>
        <p className="my-auto text-[clamp(28px,4vw,44px)] font-medium leading-[1.05] tracking-[-0.025em]">
          Pilot logbook
          <span className="mt-3 block text-base font-normal leading-snug tracking-normal text-[#c3cbd8]">
            EASA Part-FCL format, signed entries, PDF export.
          </span>
        </p>
        <p className="text-xs tracking-[0.02em] text-white/60">
          © {new Date().getFullYear()} Airdeck ·{" "}
          <Link to="/impressum" className="hover:text-white">Impressum</Link> ·{" "}
          <Link to="/privacy" className="hover:text-white">Privacy</Link> ·{" "}
          <Link to="/terms" className="hover:text-white">Terms</Link>
        </p>
      </aside>

      <main className="flex flex-col justify-start px-6 py-10 sm:px-12 lg:justify-center lg:px-[clamp(24px,5vw,56px)]">
        <div className="mx-auto w-full max-w-[420px]">
          <Link to="/" className="mb-10 inline-flex lg:hidden" aria-label="Airdeck Log">
            <Logo markClassName="h-7 w-7" textClassName="text-lg" />
          </Link>
          {children}
          <p className="mt-10 text-center text-xs text-ink-3 lg:hidden">
            <Link to="/impressum" className="hover:text-ink">Impressum</Link> ·{" "}
            <Link to="/privacy" className="hover:text-ink">Privacy</Link> ·{" "}
            <Link to="/terms" className="hover:text-ink">Terms</Link>
          </p>
        </div>
      </main>
    </div>
  );
}

/** Form title + one-line lead, shared by the auth screens (Manager: 24px/700). */
export function AuthHeading({ title, lead }: { title: string; lead?: ReactNode }) {
  return (
    <>
      <h1 className="text-2xl font-bold tracking-[-0.02em] text-ink">{title}</h1>
      {lead && <p className="mb-7 mt-1.5 text-sm text-ink-2">{lead}</p>}
    </>
  );
}

/** Full-width submit for the auth forms: ink, as Manager's login button. */
export const authSubmitClass =
  "inline-flex w-full items-center justify-center rounded-md bg-ink px-4 py-2.5 text-sm font-semibold text-paper transition-colors hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50";
