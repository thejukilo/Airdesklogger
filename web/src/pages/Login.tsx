import { useState, useEffect, type FormEvent, type ReactNode, type ButtonHTMLAttributes } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../auth";
import * as api from "../api";
import { getBiometry } from "../lib/biometric";
import { Alert, Field } from "../components/ui";
import { Logo } from "../components/Logo";
import { PasswordField } from "../components/PasswordField";

function Wordmark() {
  return <Logo markClassName="h-8 w-8" textClassName="text-base" />;
}

/** Sky-accented primary button, local to the auth pages (the shared app Button
 * is brand blue; the auth design uses sky to match the registration screen). */
function SkyButton({ children, className = "", ...props }: { children: ReactNode } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      {...props}
      className={`inline-flex items-center justify-center rounded-md bg-sky-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-sky-700 focus:outline-none focus:ring-2 focus:ring-sky-500 focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 ${className}`}
    >
      {children}
    </button>
  );
}

/** Face ID / biometric glyph: a rounded viewfinder framing a simple face. */
function FaceIdIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2" />
      <path d="M9 10v1M15 10v1M12 9.5v3.5l-1 1M9.5 15.5a3.5 3.5 0 0 0 5 0" />
    </svg>
  );
}

export function Login() {
  const { login, sessionExpired, biometricEnabled, biometricLogin, disableBiometric } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [needsVerify, setNeedsVerify] = useState(false);
  const [resendMsg, setResendMsg] = useState<string | null>(null);
  const [mfaStep, setMfaStep] = useState(false);
  const [code, setCode] = useState("");
  const [bioLabel, setBioLabel] = useState<string | null>(null);

  // Offer biometric sign-in only on a device that has it and is enrolled.
  useEffect(() => {
    if (!biometricEnabled) return;
    let alive = true;
    void getBiometry().then((b) => {
      if (alive && b.available) setBioLabel(b.label);
    });
    return () => {
      alive = false;
    };
  }, [biometricEnabled]);

  const canBiometric = Boolean(bioLabel) && biometricEnabled && !mfaStep;

  async function onBiometric() {
    setError(null);
    setResendMsg(null);
    setNeedsVerify(false);
    setBusy(true);
    try {
      const ok = await biometricLogin();
      if (ok) {
        navigate("/");
        return;
      }
      // On a dead/cleared device token, biometricEnabled flips false and the
      // button hides itself; on a cancelled prompt it stays so the holder can
      // retry. Either way, point them at the password form.
      setError(`Could not sign in with ${bioLabel}. Enter your email and password, or try ${bioLabel} again.`);
    } finally {
      setBusy(false);
    }
  }

  async function useAnotherAccount() {
    await disableBiometric();
    setBioLabel(null);
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setResendMsg(null);
    setNeedsVerify(false);
    setBusy(true);
    try {
      const res = await login(email, password, mfaStep ? code.trim() : undefined);
      if (res.mfaRequired) {
        setMfaStep(true);
        return;
      }
      navigate("/");
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not sign in.";
      setError(message);
      if (message.toLowerCase().includes("verify")) setNeedsVerify(true);
    } finally {
      setBusy(false);
    }
  }

  async function resend() {
    setResendMsg(null);
    try {
      await api.resendVerification(email);
      setResendMsg("If that address has an unverified account, a new link is on its way.");
    } catch {
      setResendMsg("Could not send the email just now. Please try again.");
    }
  }

  return (
    <div className="safe-top flex min-h-dvh w-full bg-white text-slate-900">
      {/* Left: the form. Top-aligned on phone/tablet so it sits under the logo
          without a huge gap; vertically centred only on the large two-panel
          layout, where it shares the screen with the dark panel. */}
      <div className="relative flex flex-1 flex-col justify-start overflow-y-auto bg-white px-6 py-12 sm:px-16 lg:justify-center lg:px-24">
        <Link to="/" className="absolute left-6 top-6 sm:left-8 sm:top-8">
          <Wordmark />
        </Link>

        <div className="mx-auto mt-10 w-full max-w-sm lg:mt-0">
          <h1 className="mb-2 text-3xl font-bold tracking-tight text-slate-900">
            {mfaStep ? "Two-step verification" : "Sign in"}
          </h1>
          <p className="mb-8 text-sm text-slate-500">
            {mfaStep
              ? "Enter the 6-digit code from your authenticator app to finish signing in."
              : "Welcome back. Sign in to your logbook."}
          </p>

          {error && <div className="mb-5"><Alert>{error}</Alert></div>}

          {!error && sessionExpired && (
            <div className="mb-5 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              Your session expired. Please sign in again.
            </div>
          )}

          {needsVerify && (
            <div className="mb-5 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-600">
              <button type="button" onClick={resend} className="font-semibold text-sky-600 hover:text-sky-700 hover:underline">
                Resend verification email
              </button>
              {resendMsg && <p className="mt-2 text-xs text-slate-500">{resendMsg}</p>}
            </div>
          )}

          {canBiometric && (
            <div className="mb-6">
              <button
                type="button"
                onClick={() => void onBiometric()}
                disabled={busy}
                className="flex w-full items-center justify-center gap-2.5 rounded-md border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-800 shadow-sm transition hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-sky-500 focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <FaceIdIcon />
                Sign in with {bioLabel}
              </button>
              <div className="my-6 flex items-center gap-3">
                <span className="h-px flex-1 bg-slate-200" />
                <span className="text-xs font-medium uppercase tracking-wider text-slate-400">or</span>
                <span className="h-px flex-1 bg-slate-200" />
              </div>
            </div>
          )}

          <form onSubmit={onSubmit} className="space-y-4">
            <Field label="Email address" type="email" value={email} onChange={(e) => setEmail(e.target.value)} disabled={mfaStep} required />
            <PasswordField value={password} onChange={(e) => setPassword(e.target.value)} disabled={mfaStep} />
            {mfaStep && (
              <Field
                label="Authenticator code"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                inputMode="numeric"
                hint="Enter the 6-digit code from your authenticator app."
                autoFocus
                required
              />
            )}

            <div className="pt-2">
              <SkyButton type="submit" disabled={busy || (mfaStep && !code.trim())} className="w-full">
                {busy ? "Signing in..." : mfaStep ? "Verify and sign in" : "Sign in"}
              </SkyButton>
            </div>
          </form>

          <p className="mt-6 text-center text-sm text-slate-600">
            <Link to="/forgot" className="font-medium text-slate-500 hover:text-slate-700 hover:underline">Forgot your password?</Link>
          </p>
          <p className="mt-6 text-center text-sm text-slate-600">
            No account?{" "}
            <Link to="/register" className="font-semibold text-sky-600 hover:text-sky-700 hover:underline">Create one</Link>
          </p>
          {canBiometric && (
            <p className="mt-4 text-center text-xs text-slate-400">
              <button type="button" onClick={() => void useAnotherAccount()} className="hover:text-slate-600 hover:underline">
                Use a different account
              </button>
            </p>
          )}
        </div>
      </div>

      {/* Right: dark trust panel */}
      <div className="relative hidden flex-1 flex-col items-center justify-center overflow-hidden bg-slate-900 p-12 lg:flex">
        <div className="absolute inset-0 bg-[radial-gradient(#334155_1px,transparent_1px)] opacity-40 [background-size:24px_24px]" aria-hidden="true"></div>
        <div className="relative z-10 flex h-full w-full max-w-lg flex-col justify-center">
          <div className="flex flex-1 flex-col justify-center">
            <h2 className="mb-6 text-4xl font-bold leading-tight tracking-tight text-white lg:text-5xl">
              Your entire aviation career, secured in one immutable ledger.
            </h2>
          </div>
          <div className="shrink-0 border-t border-slate-800 pt-12">
            <ul className="space-y-4 text-sm font-medium text-slate-300 lg:text-base">
              {["EASA AMC1 FCL.050 compliant", "Seamless CSV imports", "Remote digital signatures"].map((t) => (
                <li key={t} className="flex items-center gap-3">
                  <span className="flex h-6 w-6 flex-none items-center justify-center rounded-full bg-sky-500/10 text-sky-400">
                    <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M5 13l4 4L19 7" />
                    </svg>
                  </span>
                  {t}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}
