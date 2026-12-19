import { useState, useEffect, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../auth";
import * as api from "../api";
import { getBiometry } from "../lib/biometric";
import { Alert, Field } from "../components/ui";
import { AuthHeading, AuthLayout, authSubmitClass } from "../components/AuthLayout";
import { PasswordField } from "../components/PasswordField";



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
    <AuthLayout>
          <AuthHeading
            title={mfaStep ? "Two-step verification" : "Sign in"}
            lead={mfaStep ? "Enter the 6-digit code from your authenticator app to finish signing in." : "Welcome back."}
          />

          {error && <div className="mb-5"><Alert>{error}</Alert></div>}

          {!error && sessionExpired && (
            <div className="mb-5 rounded-[3px] border border-amber-600 bg-amber-100 px-4 py-3 text-sm text-amber-800">
              Your session expired. Please sign in again.
            </div>
          )}

          {needsVerify && (
            <div className="mb-5 rounded-[3px] border border-rule bg-paper-2 px-4 py-3 text-sm text-ink-2">
              <button type="button" onClick={resend} className="font-semibold text-accent hover:underline">
                Resend verification email
              </button>
              {resendMsg && <p className="mt-2 text-xs text-ink-2">{resendMsg}</p>}
            </div>
          )}

          {canBiometric && (
            <div className="mb-6">
              <button
                type="button"
                onClick={() => void onBiometric()}
                disabled={busy}
                className="flex w-full items-center justify-center gap-2.5 rounded-md border border-line bg-surface px-4 py-2.5 text-sm font-semibold text-ink transition hover:border-line-strong disabled:cursor-not-allowed disabled:opacity-50"
              >
                <FaceIdIcon />
                Sign in with {bioLabel}
              </button>
              <div className="my-6 flex items-center gap-3">
                <span className="h-px flex-1 bg-rule" />
                <span className="text-xs font-medium uppercase tracking-wider text-ink-3">or</span>
                <span className="h-px flex-1 bg-rule" />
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
              <button type="submit" disabled={busy || (mfaStep && !code.trim())} className={authSubmitClass}>
                {busy ? "Signing in..." : mfaStep ? "Verify and sign in" : "Sign in"}
              </button>
            </div>
          </form>

          <p className="mt-6 text-center text-sm text-ink-2">
            <Link to="/forgot" className="font-medium text-ink-2 hover:text-slate-700 hover:underline">Forgot your password?</Link>
          </p>
          <p className="mt-6 text-center text-sm text-ink-2">
            No account?{" "}
            <Link to="/register" className="font-semibold text-accent hover:underline">Create one</Link>
          </p>
          {canBiometric && (
            <p className="mt-4 text-center text-xs text-ink-3">
              <button type="button" onClick={() => void useAnotherAccount()} className="hover:text-ink-2 hover:underline">
                Use a different account
              </button>
            </p>
          )}
    </AuthLayout>
  );
}
