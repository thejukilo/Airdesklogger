import { Navigate, Route, Routes, Link, useLocation } from "react-router-dom";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Capacitor } from "@capacitor/core";
import { useAuth } from "./auth";
import { deployEnv } from "./lib/environment";
import { initOffline, shutdownOffline } from "./lib/offline";
import { getBiometry, runBiometric } from "./lib/biometric";
import { ClockSkewBanner } from "./components/ClockSkewBanner";
import { SubscriptionBanner } from "./components/SubscriptionBanner";
import { EnvTag } from "./components/EnvTag";
import { Logo } from "./components/Logo";
import { Login } from "./pages/Login";
import { Register } from "./pages/Register";
import { Impressum, Privacy, Terms } from "./pages/Legal";
import { Dashboard } from "./pages/Dashboard";
import { Logbook } from "./pages/Logbook";
import { BillingSuccess } from "./pages/BillingSuccess";
import { BillingCancelled } from "./pages/BillingCancelled";
import { NewEntry } from "./pages/NewEntry";
import { ImportLogbook } from "./pages/ImportLogbook";
import { EntryDetail } from "./pages/EntryDetail";
import { Account } from "./pages/Account";
import { Admin } from "./pages/Admin";
import { Sign } from "./pages/Sign";
import { Verify } from "./pages/Verify";
import { ForgotPassword } from "./pages/ForgotPassword";
import { ResetPassword } from "./pages/ResetPassword";

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return null;
  if (!user) return <Navigate to="/login" state={{ from: location }} replace />;
  return <>{children}</>;
}

/** Initials for the avatar chip, e.g. "Lode Van de Velde" -> "LV". */
function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function PlusIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

/** The app's one primary action, in signal orange (Manager's rule: one
 *  signal-coloured action per screen). From sm up it lives in the header; on
 *  phones the bottom tab bar's "Log" tab carries it instead. */
function LogFlightButton() {
  const { user } = useAuth();
  if (!user) return null;
  return (
    <Link
      to="/new"
      className="hidden h-9 items-center gap-1.5 rounded-md bg-signal px-3.5 text-[13px] font-semibold text-white transition hover:bg-signal-strong sm:inline-flex"
    >
      <PlusIcon />
      <span>Log a flight</span>
    </Link>
  );
}

function UserMenu() {
  const { user, logout } = useAuth();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function onDocClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, []);

  if (!user) return null;
  const item = "block w-full px-4 py-2 text-left text-sm text-ink-2 hover:bg-paper-2 hover:text-ink";

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Account menu for ${user.name}`}
        className="flex h-9 items-center gap-2 rounded-md border border-white/15 px-2 transition hover:border-white/30 sm:px-2.5"
      >
        <span className="flex h-[22px] w-[22px] items-center justify-center rounded-[3px] bg-white font-mono text-[11px] font-medium text-ink">
          {initials(user.name)}
        </span>
        <span className="hidden max-w-[12rem] truncate text-sm text-white/90 sm:block">{user.name}</span>
        <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 text-white/60" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M6 9l6 6 6-6" /></svg>
      </button>
      {open && (
        <div className="absolute right-0 z-30 mt-2 w-56 overflow-hidden rounded-md border border-line bg-surface shadow-pop">
          <div className="border-b border-rule-light px-4 py-2.5">
            <div className="truncate text-sm font-medium text-ink">{user.name}</div>
            {user.email && <div className="truncate text-xs text-ink-3">{user.email}</div>}
          </div>
          {user.roles.includes("ADMIN") && (
            <Link to="/admin" onClick={() => setOpen(false)} className={item}>Admin</Link>
          )}
          <Link to="/account" onClick={() => setOpen(false)} className={item}>Account</Link>
          <a
            href="mailto:info@airdeck.ch?subject=Airdeck%20Log%20support"
            onClick={() => setOpen(false)}
            className={item}
          >
            Contact support
          </a>
          <button type="button" onClick={() => { setOpen(false); logout(); }} className={`${item} border-t border-rule-light`}>Sign out</button>
        </div>
      )}
    </div>
  );
}

function NavTabs() {
  const { user } = useAuth();
  const location = useLocation();
  if (!user) return null;
  const tabs: Array<{ to: string; label: string; match: (p: string) => boolean }> = [
    { to: "/", label: "Overview", match: (p) => p === "/" },
    { to: "/logbook", label: "Logbook", match: (p) => p === "/logbook" || p.startsWith("/entry") },
  ];
  return (
    <nav aria-label="Main" className="hidden h-full items-stretch gap-7 sm:flex">
      {tabs.map((t) => {
        const active = t.match(location.pathname);
        return (
          <Link
            key={t.to}
            to={t.to}
            aria-current={active ? "page" : undefined}
            className={`relative flex h-full items-center text-sm transition ${
              active
                ? "font-medium text-white after:absolute after:inset-x-0 after:bottom-0 after:h-[3px] after:rounded-t-[2px] after:bg-signal"
                : "text-[#c3cbd8] hover:text-white"
            }`}
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}

function Shell({ children }: { children: ReactNode }) {
  const isNative = Capacitor.isNativePlatform();
  const { user } = useAuth();
  // Phones get the bottom tab bar (the header tabs are hidden below sm). On
  // the web it is shown only at phone widths; in the native app always.
  const hasTabBar = !!user;
  return (
    <div className="min-h-screen bg-paper text-ink">
      {/* Night header: the Logger's counterpart of Manager's night sidebar. */}
      <header className="ak-night safe-top sticky top-0 z-20 bg-night text-white">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-3 px-4 sm:h-[60px] sm:px-6">
          <div className="flex h-full min-w-0 items-center gap-8">
            <Link to="/" aria-label="Airdeck Log, overview" className="flex min-w-0 items-center gap-2.5">
              <Logo tone="dark" markClassName="h-7 w-7" textClassName="text-lg" />
              <EnvTag />
            </Link>
            <NavTabs />
          </div>
          <div className="flex items-center gap-2.5">
            <LogFlightButton />
            <UserMenu />
          </div>
        </div>
        <ClockSkewBanner />
        <SubscriptionBanner />
      </header>
      <main className={`mx-auto max-w-6xl px-4 pt-6 sm:px-6 sm:pt-8 ${hasTabBar ? (isNative ? "pb-28" : "pb-28 sm:pb-16") : "pb-16"}`}>{children}</main>
      {hasTabBar && <BottomTabBar native={isNative} />}
      {isNative && <BiometricEnrollPrompt />}
    </div>
  );
}

const BIO_PROMPTED_KEY = "airdesk.bioPrompted";

/**
 * One-time offer to turn on biometric sign-in, shown over the app the first time
 * a signed-in holder lands in it on a biometrics-capable device that is not yet
 * enrolled. It makes Face ID / Touch ID discoverable without hunting through
 * Account; "Not now" (or a success) marks it so it is not shown again. Native
 * only — the whole feature is gated off on the web.
 */
function BiometricEnrollPrompt() {
  const { user, biometricEnabled, enrollBiometric } = useAuth();
  const [label, setLabel] = useState<string | null>(null);
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!user || biometricEnabled) return;
    try {
      if (localStorage.getItem(BIO_PROMPTED_KEY) === "true") return;
    } catch {
      return;
    }
    let alive = true;
    void getBiometry().then((b) => {
      if (alive && b.available) {
        setLabel(b.label);
        setShow(true);
      }
    });
    return () => {
      alive = false;
    };
  }, [user, biometricEnabled]);

  if (!show || !label) return null;

  function remember() {
    try {
      localStorage.setItem(BIO_PROMPTED_KEY, "true");
    } catch {
      /* ignore */
    }
  }

  function dismiss() {
    remember();
    setShow(false);
  }

  async function enable() {
    setErr(null);
    setBusy(true);
    const confirmed = await runBiometric(`Turn on ${label} sign-in`);
    if (!confirmed) {
      setBusy(false);
      setErr(`Could not confirm ${label}. Nothing was changed.`);
      return;
    }
    const ok = await enrollBiometric();
    setBusy(false);
    if (!ok) {
      setErr(`Could not turn on ${label} sign-in just now. You can enable it later in Account.`);
      return;
    }
    remember();
    setShow(false);
  }

  return (
    <div role="dialog" aria-modal="true" className="safe-top safe-bottom fixed inset-0 z-50 flex items-end justify-center bg-night/50 px-4 pb-8 sm:items-center sm:pb-4">
      <div className="w-full max-w-sm rounded-xl border border-line bg-surface p-6 shadow-pop">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-accent-bg text-accent">
          <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2" />
            <path d="M9 10v1M15 10v1M12 9.5v3.5l-1 1M9.5 15.5a3.5 3.5 0 0 0 5 0" />
          </svg>
        </div>
        <h2 className="text-center text-lg font-medium text-ink">Sign in faster with {label}</h2>
        <p className="mt-2 text-center text-sm text-ink-2">
          Use {label} to sign in next time — even after you sign out, so you never retype your password here.
        </p>
        {err && <p className="mt-3 text-center text-xs text-rose-600">{err}</p>}
        <div className="mt-5 space-y-2.5">
          <button
            type="button"
            onClick={() => void enable()}
            disabled={busy}
            className="w-full rounded-md bg-ink px-4 py-2.5 text-sm font-semibold text-paper transition-colors hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy ? "Turning on..." : `Enable ${label}`}
          </button>
          <button
            type="button"
            onClick={dismiss}
            disabled={busy}
            className="w-full rounded-md px-4 py-2.5 text-sm font-medium text-ink-2 transition-colors hover:text-ink disabled:opacity-50"
          >
            Not now
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Native bottom tab bar. Shown only inside the app (not on the web), it gives
 * the logbook a real app navigation instead of the desktop header tabs. The
 * safe-bottom padding keeps it clear of the home indicator.
 */
function BottomTabBar({ native }: { native: boolean }) {
  const { user } = useAuth();
  const location = useLocation();
  if (!user) return null;
  const p = location.pathname;
  const overview = p === "/";
  const logbook = p === "/logbook" || p.startsWith("/entry");
  const logging = p === "/new";
  const side = (active: boolean) =>
    `relative flex flex-1 flex-col items-center justify-end gap-0.5 pb-2 pt-2 text-[11px] font-medium ${
      active ? "text-ink before:absolute before:inset-x-8 before:top-0 before:h-[3px] before:rounded-b-[2px] before:bg-signal" : "text-ink-3"
    }`;
  // Three slots so the main action sits dead centre under the thumb: logging a
  // flight is what the app is opened for (often right after landing). Account
  // stays one tap away in the header avatar menu.
  return (
    <nav aria-label="Main" className={`safe-bottom fixed inset-x-0 bottom-0 z-30 border-t border-rule bg-surface ${native ? "" : "sm:hidden"}`}>
      <div className="mx-auto grid max-w-screen-sm grid-cols-3 items-end">
        <Link to="/" aria-current={overview ? "page" : undefined} className={side(overview)}>
          <TabHomeIcon active={overview} />
          <span>Overview</span>
        </Link>
        <Link
          to="/new"
          aria-current={logging ? "page" : undefined}
          className="flex flex-col items-center gap-0.5 pb-2 text-[11px] font-semibold text-signal"
        >
          <span className="-mt-5 flex h-14 w-14 items-center justify-center rounded-full bg-signal text-white ring-4 ring-surface transition active:bg-signal-strong">
            <svg viewBox="0 0 24 24" className="h-7 w-7" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
              <path d="M12 5v14M5 12h14" />
            </svg>
          </span>
          <span>Log flight</span>
        </Link>
        <Link to="/logbook" aria-current={logbook ? "page" : undefined} className={side(logbook)}>
          <TabBookIcon active={logbook} />
          <span>Logbook</span>
        </Link>
      </div>
    </nav>
  );
}

function TabHomeIcon({ active }: { active: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className="h-6 w-6" fill={active ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 11l9-7 9 7v8a2 2 0 0 1-2 2h-3v-6H8v6H5a2 2 0 0 1-2-2z" />
    </svg>
  );
}
function TabBookIcon({ active }: { active: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className="h-6 w-6" fill={active ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 5a2 2 0 0 1 2-2h12v18H6a2 2 0 0 1-2-2z" />
      <path d="M8 3v18" stroke={active ? "#fdfcf9" : "currentColor"} />
    </svg>
  );
}

/**
 * Reset the window scroll to the top on every navigation. A client-side route
 * change otherwise keeps the previous page's scroll offset, which left pages
 * (the dashboard right after login especially) starting part-scrolled.
 */
function ScrollToTop() {
  const { pathname } = useLocation();
  // Own the scroll position ourselves so the browser's automatic restoration
  // can't re-apply a previous page's offset after we reset it.
  useEffect(() => {
    if ("scrollRestoration" in window.history) window.history.scrollRestoration = "manual";
  }, []);
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  return null;
}

export function App() {
  const { locked } = useAuth();
  return (
    <>
      <ScrollToTop />
      <Routes>
        {/* Public, no account: external signers reach the signing page by token. */}
        <Route path="/sign/:token" element={<Sign />} />
        {/* Sign-in, registration, email verification and password reset are
            standalone pages in the shared AuthLayout, not in the app shell. */}
        <Route path="/login" element={<Login />} />
        <Route path="/register" element={<Register />} />
        <Route path="/verify" element={<Verify />} />
        <Route path="/forgot" element={<ForgotPassword />} />
        <Route path="/reset" element={<ResetPassword />} />
        {/* Public legal pages, reachable signed in or out, served bare. */}
        <Route path="/impressum" element={<Impressum />} />
        <Route path="/privacy" element={<Privacy />} />
        <Route path="/terms" element={<Terms />} />
        <Route path="/*" element={<MaybeLandingOrShell />} />
      </Routes>
      {locked && <LockScreen />}
    </>
  );
}

/**
 * Full-screen biometric gate (native app only). Shown over everything while a
 * restored session is locked; it runs the Face ID / Touch ID prompt on mount,
 * and offers a password fallback (sign out) if that is cancelled or fails.
 */
function LockScreen() {
  const { unlock, logout } = useAuth();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const tried = useRef(false);

  async function attempt() {
    setBusy(true);
    setFailed(false);
    const ok = await unlock();
    setBusy(false);
    if (!ok) setFailed(true);
  }

  useEffect(() => {
    if (tried.current) return;
    tried.current = true;
    void attempt();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="safe-top safe-bottom fixed inset-0 z-50 flex flex-col items-center justify-center gap-6 bg-night px-6 text-white">
      <Logo tone="dark" markClassName="h-12 w-12" textClassName="text-2xl" />
      <div className="text-sm text-white/80">Locked</div>
      <button
        type="button"
        onClick={attempt}
        disabled={busy}
        className="rounded-md bg-white px-6 py-3 text-base font-semibold text-ink transition hover:bg-paper disabled:opacity-60"
      >
        {busy ? "Unlocking..." : "Unlock"}
      </button>
      {failed && (
        <button type="button" onClick={logout} className="text-sm text-white/80 underline">
          Sign in with password instead
        </button>
      )}
    </div>
  );
}

/** The canonical marketing landing lives on the marketing site, not in this
 *  app. The old in-app landing (web/src/pages/Landing.tsx) has been retired:
 *  signed-out web visitors are sent here instead. */
const MARKETING_LANDING_URL = "https://airdeck.ch/log";

/** Full-page redirect to an external URL. Used to retire the in-app landing;
 *  a React-Router <Navigate> can't leave this origin, so we replace the
 *  location (no history entry, so Back doesn't trap the visitor here). */
function ExternalRedirect({ to }: { to: string }) {
  useEffect(() => {
    window.location.replace(to);
  }, [to]);
  return null;
}

/**
 * Decides what a visitor at "/" (or the legacy "/landing") sees. Signed-in
 * visitors get the authenticated AppShell (their dashboard). Signed-out web
 * visitors no longer see an in-app landing — they are redirected to the
 * canonical marketing page at airdeck.ch/log. The native app is a tool, not a
 * marketing surface, so it goes straight to sign-in instead.
 */
function MaybeLandingOrShell() {
  const { user, loading } = useAuth();
  const location = useLocation();
  // The marketing bounce is for production web only. The native app and every
  // non-production web deployment (staging / preview) are test surfaces, not
  // marketing ones: a signed-out visitor goes to the app's own sign-in and
  // "/landing" maps to "/", so a preview URL stays usable instead of redirecting
  // out to the live site.
  const marketingBounce = !Capacitor.isNativePlatform() && deployEnv() === "production";
  if (!marketingBounce) {
    if (location.pathname === "/landing") return <Navigate to="/" replace />;
    if (location.pathname === "/" && !user && !loading) return <Navigate to="/login" replace />;
    return <AppShell />;
  }
  // Production web: signed-out visitors at the root (or the legacy "/landing") are
  // sent to the canonical marketing landing. Signed-in visitors fall through to
  // the authenticated app shell. While auth is still loading we fall through too,
  // so a signed-in reload is never bounced out to marketing.
  if (location.pathname === "/landing") return <ExternalRedirect to={MARKETING_LANDING_URL} />;
  if (location.pathname === "/" && !user && !loading) return <ExternalRedirect to={MARKETING_LANDING_URL} />;
  return <AppShell />;
}

function AppShell() {
  const { user } = useAuth();
  // Prepare the offline store and start syncing once a holder is signed in; stop
  // (without wiping) on sign-out. Keyed on the user id so a user switch re-runs.
  useEffect(() => {
    if (user?.id) void initOffline(user.id);
    else shutdownOffline();
  }, [user?.id]);

  return (
    <Shell>
      <Routes>
        <Route
          path="/"
          element={
            <RequireAuth>
              <Dashboard />
            </RequireAuth>
          }
        />
        <Route
          path="/logbook"
          element={
            <RequireAuth>
              <Logbook />
            </RequireAuth>
          }
        />
        <Route
          path="/new"
          element={
            <RequireAuth>
              <NewEntry />
            </RequireAuth>
          }
        />
        <Route
          path="/import"
          element={
            <RequireAuth>
              <ImportLogbook />
            </RequireAuth>
          }
        />
        <Route
          path="/entry/:id"
          element={
            <RequireAuth>
              <EntryDetail />
            </RequireAuth>
          }
        />
        <Route
          path="/entry/:id/edit"
          element={
            <RequireAuth>
              <NewEntry />
            </RequireAuth>
          }
        />
        <Route
          path="/account"
          element={
            <RequireAuth>
              <Account />
            </RequireAuth>
          }
        />
        <Route
          path="/billing/success"
          element={
            <RequireAuth>
              <BillingSuccess />
            </RequireAuth>
          }
        />
        <Route
          path="/billing/cancelled"
          element={
            <RequireAuth>
              <BillingCancelled />
            </RequireAuth>
          }
        />
        <Route
          path="/admin"
          element={
            <RequireAuth>
              <Admin />
            </RequireAuth>
          }
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Shell>
  );
}
