import { useEffect, useRef, useState } from "react";
import { AuthHeading, AuthLayout, authSubmitClass } from "../components/AuthLayout";
import { Link, useSearchParams } from "react-router-dom";
import * as api from "../api";
import { Alert, Field } from "../components/ui";

/**
 * Confirms an email address from the one-time token issued at registration.
 * FOCA 2.1.3 requires the identity to be verified before the account is used, so
 * a new account cannot sign in until this step is done.
 */
export function Verify() {
  const [params] = useSearchParams();
  const [token, setToken] = useState(params.get("token") ?? "");
  const [status, setStatus] = useState<"idle" | "working" | "done" | "error">("idle");
  const [message, setMessage] = useState<string | null>(null);
  const tried = useRef(false);

  async function submit(t: string) {
    if (!t.trim()) return;
    setStatus("working");
    setMessage(null);
    try {
      await api.verifyEmail(t.trim());
      setStatus("done");
    } catch (err) {
      setStatus("error");
      setMessage(err instanceof Error ? err.message : "Could not verify the address.");
    }
  }

  // If a token arrived in the link, verify it once automatically.
  useEffect(() => {
    const t = params.get("token");
    if (t && !tried.current) {
      tried.current = true;
      void submit(t);
    }
  }, [params]);

  return (
    <AuthLayout>
      <AuthHeading title="Verify your email" />
      <div className="mt-6">
        {status === "done" ? (
          <div className="space-y-3">
            <p className="text-sm text-green-700">Your email address is verified.</p>
            <Link to="/login" className={authSubmitClass}>Continue to sign in</Link>
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submit(token);
            }}
            className="space-y-4"
          >
            {message && <Alert>{message}</Alert>}
            <p className="text-sm text-ink-2">
              Paste the verification token from your email, or open the link we sent you.
            </p>
            <Field label="Verification token" value={token} onChange={(e) => setToken(e.target.value)} required />
            <button type="submit" disabled={status === "working" || !token.trim()} className={authSubmitClass}>
              {status === "working" ? "Verifying..." : "Verify email"}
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
