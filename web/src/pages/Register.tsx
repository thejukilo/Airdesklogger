import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import * as api from "../api";
import { Alert, Field } from "../components/ui";
import { StreetAutocomplete } from "../components/AddressAutocomplete";
import { AuthHeading, AuthLayout, authSubmitClass } from "../components/AuthLayout";
import { PasswordField } from "../components/PasswordField";



export function Register() {
  const [form, setForm] = useState({
    firstName: "",
    lastName: "",
    email: "",
    password: "",
    dateOfBirth: "",
    addressStreet: "",
    addressZip: "",
    addressCountry: "",
    licenseNumber: "",
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [submittedEmail, setSubmittedEmail] = useState<string>("");
  const [resendBusy, setResendBusy] = useState(false);
  const [resendNote, setResendNote] = useState<string | null>(null);

  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await api.register({
        firstName: form.firstName,
        lastName: form.lastName,
        email: form.email,
        password: form.password,
        dateOfBirth: form.dateOfBirth,
        addressStreet: form.addressStreet,
        addressZip: form.addressZip,
        addressCountry: form.addressCountry,
        ...(form.licenseNumber ? { licenseNumber: form.licenseNumber } : {}),
      });
      // The account must confirm its email before it can sign in (FOCA 2.1.3).
      // The server answers the same way whether or not the address already has
      // an account (it emails the owner either way), and the verification link
      // only ever travels by email.
      setSubmittedEmail(form.email);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the account.");
    } finally {
      setBusy(false);
    }
  }

  async function resend() {
    setResendNote(null);
    setResendBusy(true);
    try {
      await api.resendVerification(submittedEmail);
      setResendNote(`If ${submittedEmail} has an unverified account, a new link is on its way.`);
    } catch (err) {
      setResendNote(err instanceof Error ? err.message : "Could not resend the email.");
    } finally {
      setResendBusy(false);
    }
  }

  // ── Post-submit: "check your inbox" confirmation ──
  if (submittedEmail) {
    return (
      <AuthLayout>
        <div>
          <AuthHeading title="Check your inbox" />
          <div className="mt-4 space-y-3 text-sm text-ink-2">
            <p>
              We sent an email to <span className="font-medium text-ink">{submittedEmail}</span>. Open
              it and click the link to activate your account. If that address already has an account, the
              email explains how to sign in instead.
            </p>
            <p className="text-xs text-ink-2">
              Didn't get it? Check your spam folder. The link expires after 48 hours.
            </p>
            <button className={authSubmitClass} onClick={resend} disabled={resendBusy}>
              {resendBusy ? "Resending..." : "Resend verification email"}
            </button>
            {resendNote && <p className="text-xs text-ink-2">{resendNote}</p>}
          </div>
          <p className="mt-5 text-center text-sm text-ink-2">
            <Link to="/login" className="font-semibold text-accent hover:underline">Back to sign in</Link>
          </p>
        </div>
      </AuthLayout>
    );
  }

  // ── Registration form: two-column split ──
  return (
    <AuthLayout>
          <AuthHeading title="Create your account" lead="14-day free trial. No card needed to start." />

          {error && <div className="mb-5"><Alert>{error}</Alert></div>}

          {/* Permanent identity lock */}
          <div className="mb-6 flex gap-3 rounded-[3px] border border-rule bg-paper-2 p-4">
            <svg className="mt-0.5 h-5 w-5 flex-none text-ink-2" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
              <path d="M7 11V7a5 5 0 0 1 10 0v4" />
            </svg>
            <div className="text-sm leading-relaxed text-ink-2">
              <strong className="mb-1 block font-semibold text-ink">Permanent identity lock</strong>
              To keep the logbook tied to one person (EASA AMC1 FCL.050), your{" "}
              <span className="font-medium text-ink">first name</span>,{" "}
              <span className="font-medium text-ink">last name</span> and{" "}
              <span className="font-medium text-ink">date of birth</span> are permanently locked as
              soon as you log your first flight. Your address and licence number stay editable.
            </div>
          </div>

          <form onSubmit={onSubmit} className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <Field label="First name" value={form.firstName} onChange={set("firstName")} required />
              <Field label="Last name" value={form.lastName} onChange={set("lastName")} required />
            </div>

            <Field label="Email address" type="email" value={form.email} onChange={set("email")} required />
            <PasswordField value={form.password} onChange={set("password")} hint="At least 12 characters." autoComplete="new-password" />
            <Field label="Date of birth" type="date" max={today} value={form.dateOfBirth} onChange={set("dateOfBirth")} required />

            <StreetAutocomplete
              label="Street / no."
              value={form.addressStreet}
              onChange={set("addressStreet")}
              required
              onResolved={(a) =>
                setForm((f) => ({
                  ...f,
                  addressStreet: a.street || f.addressStreet,
                  addressZip: [a.zip, a.place].filter(Boolean).join(" ") || f.addressZip,
                  addressCountry: a.country || f.addressCountry,
                }))
              }
            />
            <div className="grid grid-cols-2 gap-4">
              <Field label="ZIP / place" value={form.addressZip} onChange={set("addressZip")} required />
              <Field label="Country" value={form.addressCountry} onChange={set("addressCountry")} required />
            </div>

            <Field label="Licence number (optional)" mono value={form.licenseNumber} onChange={set("licenseNumber")} />

            <div className="pt-2">
              <button type="submit" disabled={busy} className={authSubmitClass}>
                {busy ? "Creating account..." : "Start your free trial"}
              </button>
            </div>
          </form>

          <p className="mt-8 text-center text-sm text-ink-2">
            Already have an account?{" "}
            <Link to="/login" className="font-semibold text-accent hover:underline">Sign in</Link>
          </p>
    </AuthLayout>
  );
}
