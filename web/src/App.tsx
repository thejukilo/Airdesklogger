import { Navigate, Route, Routes, Link, useLocation } from "react-router-dom";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Capacitor } from "@capacitor/core";
import { useAuth } from "./auth";
import { ClockSkewBanner } from "./components/ClockSkewBanner";
import { SubscriptionBanner } from "./components/SubscriptionBanner";
import { EnvTag } from "./components/EnvTag";
import { Logo } from "./components/Logo";
import { Login } from "./pages/Login";
import { Register } from "./pages/Register";
import { Landing } from "./pages/Landing";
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
    <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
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
      className="inline-flex items-center gap-1.5 rounded-md bg-brand-600 px-2.5 py-1.5 text-sm font-semibold text-white shadow-sm transition hover:bg-brand-700 sm:px-3"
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
        className="flex items-center gap-2 rounded-full border border-slate-200 bg-white py-1 pl-1.5 pr-3 text-slate-700 shadow-sm transition hover:bg-slate-50"
      >
        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-slate-900 text-[11px] font-bold text-white">
          {initials(user.name)}
        </span>
        <span className="hidden max-w-[10rem] truncate text-sm sm:block">{user.name}</span>
        <svg viewBox="0 0 24 24" className="h-4 w-4 text-slate-400" fill="none" stroke="currentColor" strokeWidth="2"><path d="M6 9l6 6 6-6" /></svg>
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
          <button type="button" onClick={() => { setOpen(false); logout(); }} className={item}>Sign out</button>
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
    <nav className="hidden items-center gap-1 sm:flex">
      {tabs.map((t) => {
        const active = t.match(location.pathname);
        return (
          <Link
            key={t.to}
            to={t.to}
            className={`px-3 py-1.5 text-sm font-medium transition ${
              active ? "text-ink" : "text-slate-500 hover:text-slate-900"
            }`}
          >
            <span className="relative inline-block py-0.5">
              {t.label}
              {active && (
                <span className="absolute inset-x-0 -bottom-0.5 h-0.5 rounded-full bg-brand-600" />
              )}
            </span>
          </Link>
        );
      })}
    </nav>
  );
}

function Shell({ children }: { children: ReactNode }) {
  const isNative = Capacitor.isNativePlatform();
  return (
    <div className="min-h-screen bg-slate-100 text-ink">
      <header className="safe-top sticky top-0 z-20 border-b border-slate-200/70 bg-white/80 shadow-sm backdrop-blur">
        <div className="mx-auto flex max-w-screen-2xl items-center justify-between gap-4 px-4 py-2.5">
          <div className="flex items-center gap-6 min-w-0">
            <Link to="/" className="flex items-center gap-2.5">
              <Logo markClassName="h-9 w-9" textClassName="text-lg" />
              <EnvTag />
            </Link>
            <NavTabs />
          </div>
          <div className="flex items-center gap-2 sm:gap-3">
            <LogFlightButton />
            <UserMenu />
          </div>
        </div>
        <ClockSkewBanner />
        <SubscriptionBanner />
      </header>
      <main className={`mx-auto max-w-screen-2xl px-4 py-6 ${isNative ? "pb-28" : ""}`}>{children}</main>
      {isNative && <BottomTabBar />}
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
        {/* Registration is a standalone full-screen page (its own logo + layout),
            so it is not wrapped in the authenticated app shell. */}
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

/**
 * On "/" with no session, render the public landing page bare (it brings its
 * own header and full-bleed sections). Everywhere else falls through to the
 * usual AppShell so the authenticated SPA chrome wraps the page.
 */
function MaybeLandingOrShell() {
  const { user, loading } = useAuth();
  const location = useLocation();
  // The native app is a tool, not a marketing surface: it never shows the
  // landing page, and an unauthenticated launch goes straight to sign-in. This
  // holds even after the landing is promoted to "/" on the web.
  if (Capacitor.isNativePlatform()) {
    if (location.pathname === "/landing") return <Navigate to="/" replace />;
    if (location.pathname === "/" && !user && !loading) return <Navigate to="/login" replace />;
    return <AppShell />;
  }
  // Public marketing page: the landing is the homepage for signed-out visitors
  // on the web, and is also reachable at /landing. Signed-in visitors fall
  // through to the authenticated app shell.
  if (location.pathname === "/landing") return <Landing />;
  if (location.pathname === "/" && !user && !loading) return <Landing />;
  return <AppShell />;
}

function AppShell() {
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
