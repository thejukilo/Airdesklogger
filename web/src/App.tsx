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

/** Primary CTA in the header: full label on desktop, a compact + on mobile. */
function LogFlightButton() {
  const { user } = useAuth();
  if (!user) return null;
  return (
    <Link
      to="/new"
      className="inline-flex h-9 items-center gap-1.5 rounded-[4px] bg-[#0066CC] px-3.5 font-dmsans text-[13px] font-semibold text-white transition hover:bg-[#0052A3]"
    >
      <PlusIcon />
      <span className="hidden sm:inline">Log a flight</span>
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
  const item = "block w-full px-4 py-2 text-left text-sm text-slate-700 hover:bg-brand-50 hover:text-brand-700";

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex h-9 items-center gap-2 rounded-[4px] border border-[#E2E4E9] bg-white px-3 transition hover:border-[#C8CCD4]"
      >
        <span className="flex h-[22px] w-[22px] items-center justify-center rounded-[4px] bg-[#0A0A0A] font-mono text-[11px] text-white">
          {initials(user.name)}
        </span>
        <span className="hidden max-w-[12rem] truncate font-dmsans text-sm text-[#0C1F3F] sm:block">{user.name}</span>
        <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 text-[#5F636A]" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M6 9l6 6 6-6" /></svg>
      </button>
      {open && (
        <div className="absolute right-0 z-30 mt-2 w-56 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-card">
          <div className="border-b border-slate-100 px-4 py-2.5">
            <div className="truncate text-sm font-medium text-ink">{user.name}</div>
            {user.email && <div className="truncate text-xs text-slate-500">{user.email}</div>}
          </div>
          {user.roles.includes("ADMIN") && (
            <Link to="/admin" onClick={() => setOpen(false)} className={item}>Admin</Link>
          )}
          <Link to="/account" onClick={() => setOpen(false)} className={item}>Profile</Link>
          <a
            href="mailto:info@airdeck.ch?subject=Airdeck%20Log%20support"
            onClick={() => setOpen(false)}
            className={item}
          >
            Contact support
          </a>
          <button type="button" onClick={() => { setOpen(false); logout(); }} className={`${item} border-t border-slate-100`}>Sign out</button>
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
    <nav className="hidden h-full items-stretch gap-8 sm:flex">
      {tabs.map((t) => {
        const active = t.match(location.pathname);
        return (
          <Link
            key={t.to}
            to={t.to}
            className={`flex h-full items-center border-b-2 font-dmsans text-sm transition ${
              active
                ? "border-[#0C1F3F] font-semibold text-[#0C1F3F]"
                : "border-transparent font-medium text-[#5F636A] hover:text-[#0C1F3F]"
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
  return (
    <div className="min-h-screen bg-[#F6F7F9] text-ink">
      <header className="safe-top sticky top-0 z-20 border-b border-[#E2E4E9] bg-white">
        <div className="mx-auto flex h-[60px] max-w-6xl items-center justify-between px-6">
          <div className="flex h-full min-w-0 items-center gap-8">
            <Link to="/" className="flex items-center gap-2.5">
              <Logo markClassName="h-7 w-7" textClassName="text-lg" />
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
      <main className={`mx-auto max-w-6xl px-6 pt-8 ${isNative ? "pb-28" : "pb-16"}`}>{children}</main>
      {isNative && <BottomTabBar />}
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
    <div className="safe-top safe-bottom fixed inset-0 z-50 flex items-end justify-center bg-black/40 px-4 pb-8 sm:items-center sm:pb-4">
      <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-xl">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-sky-50 text-sky-600">
          <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2" />
            <path d="M9 10v1M15 10v1M12 9.5v3.5l-1 1M9.5 15.5a3.5 3.5 0 0 0 5 0" />
          </svg>
        </div>
        <h2 className="text-center text-lg font-semibold text-slate-900">Sign in faster with {label}</h2>
        <p className="mt-2 text-center text-sm text-slate-500">
          Use {label} to sign in next time — even after you sign out, so you never retype your password here.
        </p>
        {err && <p className="mt-3 text-center text-xs text-rose-600">{err}</p>}
        <div className="mt-5 space-y-2.5">
          <button
            type="button"
            onClick={() => void enable()}
            disabled={busy}
            className="w-full rounded-md bg-sky-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-sky-700 focus:outline-none focus:ring-2 focus:ring-sky-500 focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy ? "Turning on..." : `Enable ${label}`}
          </button>
          <button
            type="button"
            onClick={dismiss}
            disabled={busy}
            className="w-full rounded-md px-4 py-2.5 text-sm font-medium text-slate-500 transition-colors hover:text-slate-700 disabled:opacity-50"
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
function BottomTabBar() {
  const { user } = useAuth();
  const location = useLocation();
  if (!user) return null;
  const p = location.pathname;
  const tabs = [
    { to: "/", label: "Home", active: p === "/", icon: TabHomeIcon },
    { to: "/logbook", label: "Logbook", active: p === "/logbook" || p.startsWith("/entry"), icon: TabBookIcon },
    { to: "/new", label: "Log", active: p === "/new", icon: TabPlusIcon },
    { to: "/account", label: "Account", active: p === "/account", icon: TabUserIcon },
  ];
  return (
    <nav className="safe-bottom fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 backdrop-blur">
      <div className="mx-auto flex max-w-screen-sm items-stretch justify-around">
        {tabs.map((t) => (
          <Link
            key={t.to}
            to={t.to}
            className={`flex flex-1 flex-col items-center gap-0.5 py-2 text-[11px] font-medium ${t.active ? "text-brand-700" : "text-slate-500"}`}
          >
            <t.icon active={t.active} />
            <span>{t.label}</span>
          </Link>
        ))}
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
      <path d="M8 3v18" stroke={active ? "white" : "currentColor"} />
    </svg>
  );
}
function TabPlusIcon({ active }: { active: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth={active ? 2.4 : 1.8} strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 8v8M8 12h8" />
    </svg>
  );
}
function TabUserIcon({ active }: { active: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className="h-6 w-6" fill={active ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="8" r="3.5" />
      <path d="M5 20a7 7 0 0 1 14 0" />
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
        {/* Sign-in and registration are standalone full-screen pages (their own
            logo + layout), so they are not wrapped in the authenticated app shell. */}
        <Route path="/login" element={<Login />} />
        <Route path="/register" element={<Register />} />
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
    <div className="safe-top safe-bottom fixed inset-0 z-50 flex flex-col items-center justify-center gap-6 bg-brand-600 px-6 text-white">
      <Logo tone="dark" markClassName="h-12 w-12" textClassName="text-2xl" />
      <div className="text-sm text-white/80">Locked</div>
      <button
        type="button"
        onClick={attempt}
        disabled={busy}
        className="rounded-lg bg-white/15 px-6 py-3 text-base font-medium backdrop-blur transition hover:bg-white/25 disabled:opacity-60"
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
        <Route path="/login" element={<Login />} />
        <Route path="/register" element={<Register />} />
        <Route path="/verify" element={<Verify />} />
        <Route path="/forgot" element={<ForgotPassword />} />
        <Route path="/reset" element={<ResetPassword />} />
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
