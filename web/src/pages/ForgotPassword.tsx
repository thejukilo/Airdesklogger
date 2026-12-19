import { useState, type FormEvent } from "react";
import { AuthHeading, AuthLayout, authSubmitClass } from "../components/AuthLayout";
import { Link } from "react-router-dom";
import * as api from "../api";
import { Alert, Field } from "../components/ui";

/**
 * Starts a password reset. The response is the same whether or not the address
 * has an account, so the page never reveals which emails are registered.
 */
export function ForgotPassword() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await api.requestPasswordReset(email);
      setSent(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start the reset.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout>
      <AuthHeading title="Reset your password" />
      <div className="mt-6">
        {sent ? (
          <div className="space-y-3 text-sm text-ink-2">
            <p>
              If an account exists for {email}, a link to choose a new password is on its way. The link
              expires in an hour.
            </p>
            </div>
        ) : (
          <form onSubmit={onSubmit} className="space-y-4">
            {error && <Alert>{error}</Alert>}
            <p className="text-sm text-ink-2">
              Enter your email address and we will send you a link to set a new password.
            </p>
            <Field label="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
            <button type="submit" disabled={busy} className={authSubmitClass}>
              {busy ? "Sending..." : "Send reset link"}
            </button>
          </form>
        )}
      </div>
      <p className="mt-6 text-sm text-ink-2">
        <Link to="/login" className="font-semibold text-accent hover:underline">Back to sign in</Link>
      </p>
    </AuthLayout>
  );
}
