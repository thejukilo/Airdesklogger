import { useEffect, useState, Fragment, type FormEvent, type ReactNode } from "react";
import QRCode from "qrcode";
import { useAuth } from "../auth";
import * as api from "../api";
import { Alert } from "../components/ui";
import { StreetAutocomplete } from "../components/AddressAutocomplete";
import { getBiometry, runBiometric } from "../lib/biometric";
import { usePrices, formatPrice } from "../lib/prices";
import { Capacitor } from "@capacitor/core";
import { repo, ref, syncNow, subscribeChange, type LocalEntry } from "../lib/offline";

// User-facing documentation destinations for the Import API. Point these at the
// published docs once a public docs URL exists.
const IMPORT_GUIDE_URL = "/docs/api-import-v1.md";
const OPENAPI_URL = "/docs/openapi-import-v1.yaml";

const emptyProfile = {
  firstName: "",
  lastName: "",
  dateOfBirth: "",
  addressStreet: "",
  addressZip: "",
  addressCountry: "",
  licenseNumber: "",
  instructorCertificate: "",
  examinerCertificate: "",
  paperSize: "A4" as "A4" | "LETTER",
};

/* ---- Shared surface + control primitives for the new design system ---- */

const PRIMARY_BTN =
  "inline-flex h-9 items-center justify-center rounded-[4px] bg-ink px-4 text-[13px] font-semibold text-white transition hover:bg-slate-800 disabled:opacity-50";
const SECONDARY_BTN =
  "inline-flex h-[34px] items-center justify-center rounded-[4px] border border-rule bg-surface px-3.5 text-[13px] font-medium text-ink transition hover:border-ink disabled:opacity-60 disabled:hover:border-rule";
const DANGER_BTN =
  "inline-flex h-9 items-center justify-center rounded-[4px] bg-red-600 px-4 text-[13px] font-semibold text-white transition hover:bg-red-800 disabled:opacity-50";
const LINK_BTN =
  "text-[13px] font-medium text-accent transition hover:underline disabled:opacity-60";
const INPUT_EDIT =
  "block h-[38px] w-full rounded-[4px] border border-rule bg-surface px-3 text-sm text-ink outline-none transition placeholder:text-ink-3 focus:border-accent focus:ring-2 focus:ring-accent/15";
const INPUT_LOCKED =
  "block h-[38px] w-full rounded-[4px] border border-rule bg-paper-2 px-3 text-sm text-ink-2 outline-none";
const INPUT_LOCKED_MONO =
  "block h-[38px] w-full rounded-[4px] border border-rule bg-paper-2 px-3 font-mono text-[13px] text-ink-2 outline-none";

function Section({ children }: { children: ReactNode }) {
  return <div className="rounded-[4px] border border-rule bg-surface p-6">{children}</div>;
}
function H2({ children }: { children: ReactNode }) {
  return <h2 className="text-base font-semibold text-ink">{children}</h2>;
}
function Desc({ children }: { children: ReactNode }) {
  return <p className="text-[13px] leading-relaxed text-ink-2">{children}</p>;
}
function FieldLabel({ children }: { children: ReactNode }) {
  return <span className="mb-1.5 block text-[13px] font-medium text-ink">{children}</span>;
}

function TextField({
  label, value, onChange, locked, mono, type = "text", placeholder, autoComplete,
}: {
  label: string;
  value: string;
  onChange?: (e: { target: { value: string } }) => void;
  locked?: boolean;
  mono?: boolean;
  type?: string;
  placeholder?: string;
  autoComplete?: string;
}) {
  return (
    <label className="block">
      <FieldLabel>{label}</FieldLabel>
      <input
        type={locked && type === "date" ? "text" : type}
        value={value}
        onChange={onChange}
        readOnly={locked}
        placeholder={placeholder}
        autoComplete={autoComplete}
        className={locked ? (mono ? INPUT_LOCKED_MONO : INPUT_LOCKED) : INPUT_EDIT}
      />
    </label>
  );
}

function SelectField({
  label, value, onChange, disabled, children,
}: {
  label: string;
  value: string;
  onChange: (e: { target: { value: string } }) => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <label className="block">
      <FieldLabel>{label}</FieldLabel>
      <div className="relative">
        <select
          value={value}
          onChange={onChange}
          disabled={disabled}
          className="block h-[38px] w-full appearance-none rounded-[4px] border border-rule bg-surface pl-3 pr-9 text-sm text-ink outline-none transition focus:border-accent disabled:opacity-60"
        >
          {children}
        </select>
        <svg viewBox="0 0 20 20" className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-2" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <path d="M6 8l4 4 4-4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </div>
    </label>
  );
}

function titleCase(s: string): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : s;
}
function rolesLabel(roles: string[] | undefined): string {
  const r = (roles ?? []).map(titleCase).filter(Boolean);
  return r.length > 0 ? r.join(", ") : "Pilot";
}

export function Account() {
  const { user, mfaEnabled, setMfaEnabled, refreshUser, logoutAll } = useAuth();
  const [secret, setSecret] = useState<string | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [code, setCode] = useState("");
  // MFA (re-)enrolment needs the current password, plus a current code when an
  // authenticator is already active. The form is shown on demand.
  const [setupOpen, setSetupOpen] = useState(false);
  const [setupPassword, setSetupPassword] = useState("");
  const [setupCode, setSetupCode] = useState("");
  // Turning off "code at sign-in" needs a current code.
  const [mfaOffPrompt, setMfaOffPrompt] = useState(false);
  const [mfaOffCode, setMfaOffCode] = useState("");
  const [signingOutAll, setSigningOutAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [profile, setProfile] = useState(emptyProfile);
  const [profileMsg, setProfileMsg] = useState<string | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);
  // True once a flight has been logged: forename, surname and DOB are frozen
  // server-side, and we mirror that in the UI as locked inputs.
  const [identityLocked, setIdentityLocked] = useState(false);

  const [mfaLogin, setMfaLogin] = useState(false);
  const [savingMfaLogin, setSavingMfaLogin] = useState(false);

  useEffect(() => {
    api
      .getProfile()
      .then((p) => {
        // The account is created with a single full name; split it as a starting
        // point for forename and surname when those are not yet set.
        const parts = (p.name ?? "").trim().split(/\s+/).filter(Boolean);
        setProfile({
          firstName: p.firstName ?? parts[0] ?? "",
          lastName: p.lastName ?? parts.slice(1).join(" "),
          dateOfBirth: p.dateOfBirth ?? "",
          addressStreet: p.addressStreet ?? "",
          addressZip: p.addressZip ?? "",
          addressCountry: p.addressCountry ?? "",
          licenseNumber: p.licenseNumber ?? "",
          instructorCertificate: p.instructorCertificate ?? "",
          examinerCertificate: p.examinerCertificate ?? "",
          paperSize: p.paperSize ?? "A4",
        });
        setMfaLogin(p.mfaRequiredForLogin);
        setIdentityLocked(p.identityLocked);
      })
      .catch((err) => setProfileMsg(err instanceof Error ? err.message : "Could not load your profile."));
  }, []);

  async function toggleMfaLogin(required: boolean, mfaCode?: string) {
    if (!required && !mfaCode) {
      // Dropping the second factor at sign-in needs a current code first.
      setMfaOffPrompt(true);
      return;
    }
    setError(null);
    setMfaLogin(required);
    setSavingMfaLogin(true);
    try {
      await api.updateProfile({ mfaRequiredForLogin: required, ...(mfaCode ? { mfaCode } : {}) });
      setMfaOffPrompt(false);
      setMfaOffCode("");
    } catch (err) {
      setMfaLogin(!required); // revert on failure
      setError(err instanceof Error ? err.message : "Could not change the setting.");
    } finally {
      setSavingMfaLogin(false);
    }
  }

  async function signOutEverywhere() {
    if (!window.confirm("Sign out of Airdeck Log on every device and browser, including this one?")) return;
    setSigningOutAll(true);
    try {
      await logoutAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not sign out everywhere.");
      setSigningOutAll(false);
    }
  }

  const setP = (k: Exclude<keyof typeof profile, "paperSize">) => (e: { target: { value: string } }) =>
    setProfile((p) => ({ ...p, [k]: e.target.value }));

  const [paperMsg, setPaperMsg] = useState<string | null>(null);
  const [savingPaper, setSavingPaper] = useState(false);

  async function savePaper(size: "A4" | "LETTER") {
    setProfile((p) => ({ ...p, paperSize: size }));
    setPaperMsg(null);
    setSavingPaper(true);
    try {
      await api.updateProfile({ paperSize: size });
      setPaperMsg("Export setting saved.");
    } catch (err) {
      setPaperMsg(err instanceof Error ? err.message : "Could not save the setting.");
    } finally {
      setSavingPaper(false);
    }
  }

  async function saveProfile(e: FormEvent) {
    e.preventDefault();
    setProfileMsg(null);
    setSavingProfile(true);
    try {
      const updated = await api.updateProfile(profile);
      refreshUser({ id: updated.id, email: updated.email, name: updated.name, roles: updated.roles });
      setProfileMsg("Profile saved.");
    } catch (err) {
      setProfileMsg(err instanceof Error ? err.message : "Could not save the profile.");
    } finally {
      setSavingProfile(false);
    }
  }

  async function startSetup(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const { secret, otpauthUri } = await api.mfaSetup(setupPassword, mfaEnabled ? setupCode.trim() : undefined);
      setSetupPassword("");
      setSetupCode("");
      setSetupOpen(false);
      setSecret(secret);
      setQr(await QRCode.toDataURL(otpauthUri, { margin: 1, width: 200 }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start MFA setup.");
    } finally {
      setBusy(false);
    }
  }

  async function activate(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      // The server signs out other devices and refreshes this session's token.
      await api.mfaActivate(code.trim());
      setMfaEnabled(true);
      setSecret(null);
      setQr(null);
      setCode("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "That code did not match.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-3xl">
      {/* Title row */}
      <div className="mb-6 flex items-baseline justify-between gap-4">
        <h1 className="text-2xl font-medium tracking-[-0.02em] text-ink">Account</h1>
        <span className="flex-none font-mono text-[12px] text-ink-2">
          {user?.email} · {rolesLabel(user?.roles)}
        </span>
      </div>

      <div className="space-y-5">
        <SubscriptionCard />

        <SyncCard />

        {/* Profile */}
        <Section>
          <div className="mb-4 flex items-center justify-between gap-4">
            <H2>Profile</H2>
            <span className="flex-none font-mono text-[12px] text-ink-2">
              {user?.email} · {rolesLabel(user?.roles)}
            </span>
          </div>
          <form onSubmit={saveProfile}>
            {identityLocked ? (
              <div className="mb-5 rounded-[4px] border border-amber-200 bg-amber-50 px-4 py-3">
                <p className="text-[13px] font-semibold text-amber-600">Identity locked</p>
                <p className="mt-0.5 text-[12px] leading-relaxed text-amber-600">
                  First name, last name, and date of birth can no longer be changed because flights have
                  been logged under this account. This protects the regulatory chain that ties every
                  signed entry to a single physical person.
                </p>
              </div>
            ) : (
              <div className="mb-5 rounded-[4px] border border-rule bg-paper px-4 py-3">
                <p className="text-[13px] font-semibold text-ink">
                  Your identity locks after the first flight
                </p>
                <p className="mt-0.5 text-[12px] leading-relaxed text-ink-2">
                  EASA logbook records must stay tied to one physical person. As soon as your first flight
                  is logged, first name, last name, and date of birth become permanent. Double-check them
                  now.
                </p>
              </div>
            )}

            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <TextField label="First name" value={profile.firstName} onChange={setP("firstName")} locked={identityLocked} autoComplete="off" />
                <TextField label="Last name" value={profile.lastName} onChange={setP("lastName")} locked={identityLocked} autoComplete="off" />
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <TextField label="Date of birth" type="date" value={profile.dateOfBirth} onChange={setP("dateOfBirth")} locked={identityLocked} mono />
                <TextField label="Pilot licence number" value={profile.licenseNumber} onChange={setP("licenseNumber")} />
              </div>
              <StreetAutocomplete
                label="Street and house number"
                labelClassName="mb-1.5 block text-[13px] font-medium text-ink"
                inputClassName={INPUT_EDIT}
                value={profile.addressStreet}
                onChange={setP("addressStreet")}
                onResolved={(a) =>
                  setProfile((p) => ({
                    ...p,
                    addressStreet: a.street || p.addressStreet,
                    addressZip: [a.zip, a.place].filter(Boolean).join(" ") || p.addressZip,
                    addressCountry: a.country || p.addressCountry,
                  }))
                }
              />
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <TextField label="Postal code and city" value={profile.addressZip} onChange={setP("addressZip")} />
                <TextField label="Country" value={profile.addressCountry} onChange={setP("addressCountry")} />
              </div>
            </div>

            {/* Countersignature credentials */}
            <div className="mt-5 rounded-[4px] border border-rule bg-paper-2 p-4">
              <p className="mb-3 text-[12px] leading-relaxed text-ink-2">
                Enter a certificate number to countersign entries in that capacity. The number is recorded
                on every sign-off you make.
              </p>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <TextField label="Instructor certificate (FI, CRI, IRI)" value={profile.instructorCertificate} onChange={setP("instructorCertificate")} />
                <TextField label="Examiner certificate (FE, CRE, IRE)" value={profile.examinerCertificate} onChange={setP("examinerCertificate")} />
              </div>
            </div>

            <div className="mt-5 flex items-center gap-3">
              <button type="submit" className={PRIMARY_BTN} disabled={savingProfile}>
                {savingProfile ? "Saving..." : "Save profile"}
              </button>
              {profileMsg && <span className="text-[13px] text-ink-2">{profileMsg}</span>}
            </div>
          </form>
        </Section>

        {/* Export settings */}
        <Section>
          <H2>Export settings</H2>
          <div className="mt-1">
            <Desc>Choose the paper size for your logbook PDF. Both render the EASA FCL.050 grid in landscape.</Desc>
          </div>
          <div className="mt-3.5 max-w-xs">
            <SelectField
              label="Paper size"
              value={profile.paperSize}
              disabled={savingPaper}
              onChange={(e) => savePaper(e.target.value === "LETTER" ? "LETTER" : "A4")}
            >
              <option value="A4">A4 (landscape)</option>
              <option value="LETTER">US Letter (landscape)</option>
            </SelectField>
          </div>
          {paperMsg && <p className="mt-2 text-[13px] text-ink-2">{paperMsg}</p>}
        </Section>

        <OpeningTotalsCard />

        <ImportTokensCard />

        <BiometricCard />

        {/* Two-factor authentication */}
        <Section>
          <H2>Two-factor authentication</H2>
          <div className="mt-1">
            <Desc>Required to countersign flight entries. Add the setup key to an authenticator app and confirm with a 6-digit code.</Desc>
          </div>
          {error && <div className="mt-3"><Alert>{error}</Alert></div>}

          {secret ? (
            <form onSubmit={activate} className="mt-3.5 space-y-3">
              {qr && <img src={qr} alt="Authenticator QR code" className="rounded-[4px] border border-rule" />}
              <p className="text-[12px] text-ink-2">
                Or enter this key manually: <code className="break-all font-mono text-ink">{secret}</code>
              </p>
              {mfaEnabled && (
                <p className="text-[12px] text-ink-2">
                  Your current authenticator keeps working until you confirm the new one.
                </p>
              )}
              <div className="max-w-xs">
                <TextField label="6-digit code from your app" value={code} onChange={(e) => setCode(e.target.value)} />
              </div>
              <button type="submit" className={PRIMARY_BTN} disabled={busy}>
                {busy ? "Verifying..." : "Activate"}
              </button>
            </form>
          ) : setupOpen ? (
            <form onSubmit={startSetup} className="mt-3.5 space-y-3">
              <div className="max-w-xs">
                <TextField
                  label="Current password"
                  type="password"
                  autoComplete="current-password"
                  value={setupPassword}
                  onChange={(e) => setSetupPassword(e.target.value)}
                />
              </div>
              {mfaEnabled && (
                <div className="max-w-xs">
                  <TextField
                    label="Code from your current authenticator"
                    autoComplete="one-time-code"
                    value={setupCode}
                    onChange={(e) => setSetupCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  />
                </div>
              )}
              <div className="flex gap-2">
                <button type="submit" className={PRIMARY_BTN} disabled={busy || !setupPassword || (mfaEnabled && setupCode.length !== 6)}>
                  {busy ? "Starting..." : "Continue"}
                </button>
                <button
                  type="button"
                  className="text-[13px] text-ink-2 underline"
                  onClick={() => {
                    setSetupOpen(false);
                    setSetupPassword("");
                    setSetupCode("");
                  }}
                >
                  Cancel
                </button>
              </div>
            </form>
          ) : mfaEnabled ? (
            <div className="mt-3.5 space-y-3">
              <p className="font-mono text-[12px] text-green-600">Two-factor authentication is enabled.</p>
              <label className="flex items-center gap-2 text-[13px] text-ink">
                <input
                  type="checkbox"
                  className="h-[15px] w-[15px] rounded-[4px] border border-line-strong accent-ink"
                  checked={mfaLogin}
                  disabled={savingMfaLogin}
                  onChange={(e) => toggleMfaLogin(e.target.checked)}
                />
                Also require a code when I sign in, not just when signing entries
              </label>
              {mfaOffPrompt && (
                <form
                  className="flex flex-wrap items-end gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void toggleMfaLogin(false, mfaOffCode.trim());
                  }}
                >
                  <div className="max-w-[12rem]">
                    <TextField
                      label="Current code to turn this off"
                      autoComplete="one-time-code"
                      value={mfaOffCode}
                      onChange={(e) => setMfaOffCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                    />
                  </div>
                  <button type="submit" className={PRIMARY_BTN} disabled={savingMfaLogin || mfaOffCode.length !== 6}>
                    Confirm
                  </button>
                  <button
                    type="button"
                    className="text-[13px] text-ink-2 underline"
                    onClick={() => {
                      setMfaOffPrompt(false);
                      setMfaOffCode("");
                    }}
                  >
                    Cancel
                  </button>
                </form>
              )}
              <button type="button" className="text-[13px] text-ink underline" onClick={() => setSetupOpen(true)}>
                Move to a new authenticator app
              </button>
            </div>
          ) : (
            <div className="mt-3.5">
              <button type="button" className={PRIMARY_BTN} onClick={() => setSetupOpen(true)} disabled={busy}>
                Set up MFA
              </button>
            </div>
          )}
          <div className="mt-5 border-t border-rule pt-4">
            <Desc>Lost a device, or signed in somewhere you no longer trust? Sign out of every device and browser.</Desc>
            <button
              type="button"
              className="mt-2 text-[13px] font-medium text-red-600 underline"
              onClick={signOutEverywhere}
              disabled={signingOutAll}
            >
              {signingOutAll ? "Signing out..." : "Sign out of all devices"}
            </button>
          </div>
        </Section>

        <DeleteAccountCard />
      </div>
    </div>
  );
}

/* ---- Import tokens ---- */

type SrcTz = api.ImportTokenSourceTz;
type DstTz = api.ImportTokenStoreTz;
type TmgF = api.ImportTokenTmgFiling;

interface TokenPrefsState {
  sourceTimeZone: SrcTz;
  storeTimeZone: DstTz;
  tmgCategory: TmgF;
}

const DEFAULT_PREFS: TokenPrefsState = {
  sourceTimeZone: "UTC",
  storeTimeZone: "UTC",
  tmgCategory: "AEROPLANE",
};

function RadioFieldset({
  legend, children,
}: { legend: string; children: ReactNode }) {
  return (
    <fieldset className="rounded-[4px] border border-rule p-3">
      <legend className="px-1 text-[12px] font-medium text-ink-2">{legend}</legend>
      <div className="space-y-1 text-sm text-ink">{children}</div>
    </fieldset>
  );
}

function RadioRow({
  checked, onChange, disabled, children,
}: { checked: boolean; onChange: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <label className="flex items-start gap-2">
      <input type="radio" className="mt-1 accent-accent" checked={checked} onChange={onChange} disabled={disabled} />
      <span>{children}</span>
    </label>
  );
}

function prefChips(t: api.ImportToken) {
  const arrow = "→";
  return [
    `Time: ${t.sourceTimeZone} ${arrow} ${t.storeTimeZone}`,
    `TMG: ${t.tmgCategory === "AEROPLANE" ? "Aeroplane" : "Sailplane"}`,
  ];
}

function ImportTokensCard() {
  const [tokens, setTokens] = useState<api.ImportToken[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [creatorOpen, setCreatorOpen] = useState(false);
  const [name, setName] = useState("");
  const [prefs, setPrefs] = useState<TokenPrefsState>(DEFAULT_PREFS);
  const [expiresInDays, setExpiresInDays] = useState<number>(365);
  const [newSecret, setNewSecret] = useState<{ token: string; name: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<TokenPrefsState | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  async function refresh() {
    try {
      const { tokens } = await api.listImportTokens();
      setTokens(tokens);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load tokens.");
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { void refresh(); }, []);

  async function create(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setError(null);
    setCreating(true);
    try {
      const { token, row } = await api.createImportToken(name.trim(), prefs, expiresInDays);
      setNewSecret({ token, name: row.name });
      setName("");
      setPrefs(DEFAULT_PREFS);
      setExpiresInDays(365);
      setCreatorOpen(false);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create token.");
    } finally {
      setCreating(false);
    }
  }

  async function revoke(id: string, tokenName: string) {
    if (!confirm(`Revoke "${tokenName}"? Any system using this token will stop being able to import flights.`)) return;
    setError(null);
    setRevokingId(id);
    try {
      await api.revokeImportToken(id);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not revoke token.");
    } finally {
      setRevokingId(null);
    }
  }

  function beginEdit(t: api.ImportToken) {
    setEditingId(t.id);
    setEditDraft({
      sourceTimeZone: t.sourceTimeZone,
      storeTimeZone: t.storeTimeZone,
      tmgCategory: t.tmgCategory,
    });
  }

  async function saveEdit(id: string) {
    if (!editDraft) return;
    setError(null);
    setSavingEdit(true);
    try {
      await api.updateImportToken(id, editDraft);
      setEditingId(null);
      setEditDraft(null);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update token.");
    } finally {
      setSavingEdit(false);
    }
  }

  const active = tokens.filter((t) => !t.revokedAt);
  const revoked = tokens.filter((t) => t.revokedAt);

  return (
    <Section>
      <H2>Import tokens</H2>
      <div className="mt-1">
        <Desc>
          Create a write-only token for an external system, such as your flight school platform, so it can
          append completed flights to your logbook. Tokens cannot sign, read, or modify existing entries, and they
          expire after the period you choose (one year by default); create a new one to continue.
        </Desc>
      </div>
      {error && <div className="mt-3"><Alert>{error}</Alert></div>}

      {newSecret && (
        <div className="mt-3.5 rounded-[4px] border border-green-200 bg-green-50 p-3">
          <p className="text-[13px] font-semibold text-green-600">Token created. Copy it now.</p>
          <p className="mt-0.5 text-[12px] text-green-600">
            This is the only time the full secret is shown. Paste it into <strong>{newSecret.name}</strong>'s
            settings before closing this notice.
          </p>
          <code className="mt-2 block break-all rounded-[4px] bg-surface px-2 py-1 font-mono text-xs text-ink">{newSecret.token}</code>
          <button
            type="button"
            className="mt-2 text-[12px] font-medium text-green-600 underline"
            onClick={() => setNewSecret(null)}
          >
            I have copied it, hide this
          </button>
        </div>
      )}

      {!creatorOpen ? (
        <div className="mt-3.5">
          <button type="button" className={PRIMARY_BTN} onClick={() => setCreatorOpen(true)}>
            Create token
          </button>
        </div>
      ) : (
        <form onSubmit={create} className="mt-3.5 space-y-3 rounded-[4px] border border-rule p-3">
          <div className="flex max-w-xl flex-wrap items-end gap-3">
            <div className="min-w-[14rem] flex-1">
              <TextField label="Token name" placeholder="e.g. Aero-Club logbook" value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <label className="block text-[13px] text-ink">
              <span className="mb-1 block font-medium">Expires after</span>
              <select
                className="min-h-[2.25rem] rounded-[4px] border border-rule bg-surface px-2 text-sm"
                value={expiresInDays}
                onChange={(e) => setExpiresInDays(Number(e.target.value))}
                disabled={creating}
              >
                <option value={30}>30 days</option>
                <option value={90}>90 days</option>
                <option value={180}>6 months</option>
                <option value={365}>1 year</option>
                <option value={730}>2 years</option>
              </select>
            </label>
          </div>
          <div className="grid gap-3 md:grid-cols-3">
            <RadioFieldset legend="Source time format">
              <RadioRow checked={prefs.sourceTimeZone === "UTC"} onChange={() => setPrefs((p) => ({ ...p, sourceTimeZone: "UTC" }))} disabled={creating}>UTC</RadioRow>
              <RadioRow checked={prefs.sourceTimeZone === "LOCAL"} onChange={() => setPrefs((p) => ({ ...p, sourceTimeZone: "LOCAL" }))} disabled={creating}>Local time</RadioRow>
              <p className="mt-2 text-[12px] text-ink-2">What the external system sends. Most modern school systems send UTC.</p>
            </RadioFieldset>
            <RadioFieldset legend="Store as">
              <RadioRow checked={prefs.storeTimeZone === "UTC"} onChange={() => setPrefs((p) => ({ ...p, storeTimeZone: "UTC" }))} disabled={creating}>UTC</RadioRow>
              <RadioRow checked={prefs.storeTimeZone === "LOCAL"} onChange={() => setPrefs((p) => ({ ...p, storeTimeZone: "LOCAL" }))} disabled={creating}>Local time</RadioRow>
              <p className="mt-2 text-[12px] text-ink-2">What appears in your logbook. UTC is the regulatory norm; local time is common at gliding clubs.</p>
            </RadioFieldset>
            <RadioFieldset legend="TMG aircraft">
              <RadioRow checked={prefs.tmgCategory === "AEROPLANE"} onChange={() => setPrefs((p) => ({ ...p, tmgCategory: "AEROPLANE" }))} disabled={creating}>Log under Aeroplane</RadioRow>
              <RadioRow checked={prefs.tmgCategory === "SAILPLANE"} onChange={() => setPrefs((p) => ({ ...p, tmgCategory: "SAILPLANE" }))} disabled={creating}>Log under Sailplane</RadioRow>
              <p className="mt-2 text-[12px] text-ink-2">Touring motor gliders. Match how you log your other TMG flights so totals line up.</p>
            </RadioFieldset>
          </div>
          <div className="flex items-center justify-end gap-3">
            <button
              type="button"
              className="text-[13px] font-medium text-ink-2 hover:underline"
              onClick={() => { setCreatorOpen(false); setName(""); setPrefs(DEFAULT_PREFS); }}
              disabled={creating}
            >
              Cancel
            </button>
            <button type="submit" className={PRIMARY_BTN} disabled={creating || !name.trim()}>
              {creating ? "Generating..." : "Generate token"}
            </button>
          </div>
          <p className="text-[12px] text-ink-2">
            Scope is fixed to <code className="font-mono text-ink">entries:append</code>. Tokens cannot sign, read, or edit anything else.
          </p>
        </form>
      )}

      {loading ? (
        <p className="mt-3.5 text-[13px] text-ink-2">Loading...</p>
      ) : active.length === 0 && revoked.length === 0 ? (
        <p className="mt-3.5 text-[13px] text-ink-2">No active import tokens.</p>
      ) : (
        <div className="mt-3.5 overflow-x-auto rounded-[4px] border border-rule">
          <table className="w-full min-w-[720px] text-sm">
            <thead className="bg-paper-2">
              <tr className="border-b border-rule text-left text-[12px] font-medium text-ink-2">
                <th className="px-3 py-2.5">Name</th>
                <th className="px-3 py-2.5">Token</th>
                <th className="px-3 py-2.5">Settings</th>
                <th className="px-3 py-2.5">Last used</th>
                <th className="px-3 py-2.5">Expires</th>
                <th className="px-3 py-2.5 text-right">Status</th>
              </tr>
            </thead>
            <tbody>
              {[...active, ...revoked].map((t) => {
                const editing = editingId === t.id && editDraft;
                return (
                  <Fragment key={t.id}>
                    <tr className="border-t border-rule">
                      <td className="px-3 py-2.5 font-medium text-ink">{t.name}</td>
                      <td className="px-3 py-2.5"><code className="font-mono text-xs text-ink-2">{t.tokenPrefix}...</code></td>
                      <td className="px-3 py-2.5">
                        <div className="flex flex-wrap gap-1">
                          {prefChips(t).map((chip) => (
                            <span key={chip} className="inline-flex items-center rounded-[4px] border border-rule bg-paper px-2 py-0.5 font-mono text-[11px] text-ink-2">{chip}</span>
                          ))}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-ink-2">
                        {t.lastUsedAt ? new Date(t.lastUsedAt).toLocaleString() : "never"}
                      </td>
                      <td className={`px-3 py-2.5 ${t.expired ? "text-red-600" : "text-ink-2"}`}>
                        {t.expired ? "Expired " : ""}{new Date(t.expiresAt).toLocaleDateString()}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        {t.revokedAt ? (
                          <span className="font-mono text-[11px] text-ink-3">Revoked</span>
                        ) : t.expired ? (
                          <span className="font-mono text-[11px] text-red-600">Expired</span>
                        ) : (
                          <div className="flex justify-end gap-3">
                            <button
                              type="button"
                              className="text-[12px] font-medium text-accent hover:underline disabled:opacity-50"
                              onClick={() => beginEdit(t)}
                              disabled={editingId === t.id}
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              className="text-[12px] font-medium text-red-600 hover:underline disabled:opacity-50"
                              onClick={() => revoke(t.id, t.name)}
                              disabled={revokingId === t.id}
                            >
                              {revokingId === t.id ? "Revoking..." : "Revoke"}
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                    {editing && (
                      <tr className="border-t border-rule bg-paper-2">
                        <td colSpan={6} className="px-3 py-3">
                          <div className="grid gap-3 md:grid-cols-3">
                            <RadioFieldset legend="Source time format">
                              <RadioRow checked={editDraft!.sourceTimeZone === "UTC"} onChange={() => setEditDraft((d) => d && ({ ...d, sourceTimeZone: "UTC" }))} disabled={savingEdit}>UTC</RadioRow>
                              <RadioRow checked={editDraft!.sourceTimeZone === "LOCAL"} onChange={() => setEditDraft((d) => d && ({ ...d, sourceTimeZone: "LOCAL" }))} disabled={savingEdit}>Local time</RadioRow>
                            </RadioFieldset>
                            <RadioFieldset legend="Store as">
                              <RadioRow checked={editDraft!.storeTimeZone === "UTC"} onChange={() => setEditDraft((d) => d && ({ ...d, storeTimeZone: "UTC" }))} disabled={savingEdit}>UTC</RadioRow>
                              <RadioRow checked={editDraft!.storeTimeZone === "LOCAL"} onChange={() => setEditDraft((d) => d && ({ ...d, storeTimeZone: "LOCAL" }))} disabled={savingEdit}>Local time</RadioRow>
                            </RadioFieldset>
                            <RadioFieldset legend="TMG aircraft">
                              <RadioRow checked={editDraft!.tmgCategory === "AEROPLANE"} onChange={() => setEditDraft((d) => d && ({ ...d, tmgCategory: "AEROPLANE" }))} disabled={savingEdit}>Log under Aeroplane</RadioRow>
                              <RadioRow checked={editDraft!.tmgCategory === "SAILPLANE"} onChange={() => setEditDraft((d) => d && ({ ...d, tmgCategory: "SAILPLANE" }))} disabled={savingEdit}>Log under Sailplane</RadioRow>
                            </RadioFieldset>
                          </div>
                          <div className="mt-3 flex items-center justify-end gap-3">
                            <button
                              type="button"
                              className="text-[13px] font-medium text-ink-2 hover:underline"
                              onClick={() => { setEditingId(null); setEditDraft(null); }}
                              disabled={savingEdit}
                            >
                              Cancel
                            </button>
                            <button type="button" className={PRIMARY_BTN} onClick={() => saveEdit(t.id)} disabled={savingEdit}>
                              {savingEdit ? "Saving..." : "Save"}
                            </button>
                          </div>
                          <p className="mt-2 text-[12px] text-ink-2">
                            Changes apply to future imports through this token. Entries already in your logbook are not modified.
                          </p>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <p className="mt-3 text-[12px] text-ink-2">
        For payload format and field mapping, view the{" "}
        <a href={IMPORT_GUIDE_URL} target="_blank" rel="noreferrer" className="text-accent hover:underline">API import guide</a>{" "}
        or <a href={OPENAPI_URL} target="_blank" rel="noreferrer" className="text-accent hover:underline">OpenAPI specification</a>.
      </p>
    </Section>
  );
}

/* ---- Subscription ---- */

function SubscriptionCard() {
  const { profile, refreshProfile } = useAuth();
  const sub = profile?.subscription;
  const [busy, setBusy] = useState<"checkout" | "portal" | "sync" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [plan, setPlan] = useState<"monthly" | "annual">("monthly");
  // Native app (App Store): no in-app purchase of the subscription and no
  // steering to an external purchase page. We hide the plan picker, the
  // checkout button and the Stripe billing-portal link on native, and show a
  // plain-text status note that does not reference where to subscribe. The
  // "Refresh status" button stays so a user who subscribed on the web can pull
  // the active state onto the phone.
  const isNative = Capacitor.isNativePlatform();
  const prices = usePrices();
  const monthlyLabel = formatPrice(prices.symbol, prices.monthly);
  const annualLabel = formatPrice(prices.symbol, prices.annual);

  if (!sub) return null;

  async function openCheckout(cadence: "monthly" | "annual") {
    setError(null);
    setBusy("checkout");
    try {
      const { url } = await api.startCheckout(cadence);
      window.location.href = url;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not open checkout.");
      setBusy(null);
    }
  }

  async function openPortal() {
    setError(null);
    setBusy("portal");
    try {
      const { url } = await api.openBillingPortal();
      window.location.href = url;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not open billing portal.");
      setBusy(null);
    }
  }

  // Pull the current state straight from Stripe, independent of the webhook.
  async function refreshFromStripe() {
    setError(null);
    setBusy("sync");
    try {
      await api.syncSubscription();
      await refreshProfile();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not refresh subscription status.");
    } finally {
      setBusy(null);
    }
  }

  const badges: Record<api.SubscriptionState, { title: string; cls: string }> = {
    trialing:  { title: "Trial",          cls: "border-amber-200 bg-amber-50 text-amber-600" },
    active:    { title: "Active",         cls: "border-green-200 bg-green-50 text-green-600" },
    past_due:  { title: "Payment failed", cls: "border-amber-200 bg-amber-50 text-amber-600" },
    cancelled: { title: "Cancelled",      cls: "border-rule bg-paper text-ink-2" },
    read_only: { title: "Read-only",      cls: "border-red-200 bg-red-50 text-red-600" },
  };
  const b = badges[sub.state];

  return (
    <Section>
      <div className="flex items-center justify-between gap-4">
        <div>
          <H2>Subscription</H2>
          <p className="mt-0.5 text-[13px] text-ink-2">{monthlyLabel} / month or {annualLabel} / year · Cancel anytime</p>
        </div>
        <span className={`inline-flex flex-none items-center rounded-[4px] border px-2 py-0.5 font-mono text-[11px] font-medium ${b.cls}`}>{b.title}</span>
      </div>

      {error && <div className="mt-3"><Alert>{error}</Alert></div>}

      {(sub.state === "trialing" && sub.trialEndsAt) || (sub.subscriptionPeriodEnd && (sub.state === "active" || sub.state === "cancelled" || sub.state === "past_due")) ? (
        <dl className="mt-4 grid max-w-xs grid-cols-2 gap-y-2 text-[13px]">
          {sub.state === "trialing" && sub.trialEndsAt && (
            <>
              <dt className="text-ink-2">Trial ends</dt>
              <dd className="text-right font-mono tabular-nums text-ink">{sub.trialEndsAt.slice(0, 10)}</dd>
            </>
          )}
          {sub.subscriptionPeriodEnd && (sub.state === "active" || sub.state === "cancelled" || sub.state === "past_due") && (
            <>
              <dt className="text-ink-2">{sub.state === "cancelled" ? "Access until" : "Next charge"}</dt>
              <dd className="text-right font-mono tabular-nums text-ink">{sub.subscriptionPeriodEnd.slice(0, 10)}</dd>
            </>
          )}
        </dl>
      ) : null}

      {!isNative && (sub.state === "trialing" || sub.state === "read_only" || sub.state === "cancelled") && (
        <div className="mt-4 inline-flex rounded-[4px] border border-rule bg-paper p-0.5 text-[12px] font-medium">
          <button
            type="button"
            onClick={() => setPlan("monthly")}
            className={`rounded-[4px] px-3 py-1 ${plan === "monthly" ? "bg-surface text-ink" : "text-ink-2 hover:text-ink"}`}
          >
            Monthly · {monthlyLabel}
          </button>
          <button
            type="button"
            onClick={() => setPlan("annual")}
            className={`flex items-center gap-1.5 rounded-[4px] px-3 py-1 ${plan === "annual" ? "bg-surface text-ink" : "text-ink-2 hover:text-ink"}`}
          >
            Yearly · {annualLabel}
            <span className="rounded-[4px] border border-green-200 bg-green-50 px-1.5 py-0.5 text-[10px] font-semibold text-green-600">2 months free</span>
          </button>
        </div>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-3">
        {isNative && (sub.state === "read_only" || sub.state === "past_due" || sub.state === "cancelled") && (
          <p className="w-full max-w-md text-[13px] leading-relaxed text-ink-2">
            {sub.state === "read_only" && "Your subscription is inactive. You can still view your logbook, but logging flights and exporting need an active plan."}
            {sub.state === "past_due" && "A payment failed, so your subscription is at risk."}
            {sub.state === "cancelled" && "Your subscription will end on the date shown above."}
          </p>
        )}
        {!isNative && (sub.state === "trialing" || sub.state === "read_only" || sub.state === "cancelled" || sub.state === "past_due") && (
          <button type="button" className={PRIMARY_BTN} onClick={() => openCheckout(sub.state === "past_due" ? "monthly" : plan)} disabled={busy !== null}>
            {busy === "checkout"
              ? "Opening checkout..."
              : sub.state === "past_due" ? "Update payment"
              : `${sub.state === "cancelled" ? "Resume" : "Subscribe"} · ${plan === "annual" ? `${annualLabel} / yr` : `${monthlyLabel} / mo`}`}
          </button>
        )}
        {!isNative && (sub.state === "active" || sub.state === "past_due" || sub.state === "cancelled") && (
          <button type="button" className={SECONDARY_BTN} onClick={openPortal} disabled={busy !== null}>
            {busy === "portal" ? "Opening portal..." : "Manage payment / cancel"}
          </button>
        )}
        <button type="button" className={LINK_BTN} onClick={refreshFromStripe} disabled={busy !== null}>
          {busy === "sync" ? "Refreshing..." : "Refresh status"}
        </button>
      </div>
    </Section>
  );
}

/* ---- Offline sync status ---- */

const SYNC_ERR_LINK = "text-[13px] font-medium text-red-700 underline underline-offset-2 hover:text-red-900";

/** A friendly "last synced" label from an ISO timestamp (null = never on this device). */
function syncedAgo(iso: string | null): string {
  if (!iso) return "Not synced on this device yet";
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "Not synced on this device yet";
  const secs = Math.max(0, Math.round((Date.now() - then) / 1000));
  if (secs < 45) return "Last synced just now";
  const mins = Math.round(secs / 60);
  if (mins < 60) return `Last synced ${mins} ${mins === 1 ? "minute" : "minutes"} ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `Last synced ${hrs} ${hrs === 1 ? "hour" : "hours"} ago`;
  const days = Math.round(hrs / 24);
  if (days < 30) return `Last synced ${days} ${days === 1 ? "day" : "days"} ago`;
  return `Last synced ${new Date(iso).toLocaleDateString()}`;
}

function syncEntryLabel(e: LocalEntry): string {
  const c = e.content.columns;
  if (!c) return e.id;
  const route = [c.departurePlace, c.arrivalPlace].filter(Boolean).join(" to ");
  return [c.date, route].filter(Boolean).join(" · ") || e.id;
}

/**
 * Sync status and controls. Shows the current state (online/offline, waiting,
 * synced), when the device last reconciled with the server, a manual "Sync now",
 * and inline resolution for any entry the server rejected (including the
 * "same flight logged twice" keep-or-replace choice). Auto-sync stays on; this
 * panel is visibility plus a manual nudge, not a set of switches.
 */
function SyncCard() {
  const [counts, setCounts] = useState<{ pending: number; error: number }>({ pending: 0, error: 0 });
  const [errors, setErrors] = useState<LocalEntry[]>([]);
  const [last, setLast] = useState<string | null>(null);
  const [ready, setReady] = useState(true);
  const [online, setOnline] = useState<boolean>(typeof navigator === "undefined" ? true : navigator.onLine !== false);
  const [syncing, setSyncing] = useState(false);

  useEffect(() => {
    let alive = true;
    const refresh = () => {
      void Promise.all([repo.syncCounts(), repo.listErrors(), repo.lastSyncedAt(), ref.isReferenceReady()]).then(
        ([c, errs, l, r]) => {
          if (!alive) return;
          setCounts(c);
          setErrors(errs);
          setLast(l);
          setReady(r);
        },
      );
    };
    refresh();
    const unsub = subscribeChange(refresh);
    const goOnline = () => setOnline(true);
    const goOffline = () => setOnline(false);
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    // Keep the relative "last synced" label fresh while the page stays open.
    const tick = setInterval(refresh, 30_000);
    return () => {
      alive = false;
      unsub();
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
      clearInterval(tick);
    };
  }, []);

  async function runSync() {
    setSyncing(true);
    try {
      await syncNow();
    } finally {
      setSyncing(false);
    }
  }

  const { pending, error } = counts;
  const status = !online
    ? {
        dot: "bg-slate-400",
        text:
          pending > 0
            ? `Offline. ${pending} ${pending === 1 ? "entry is" : "entries are"} saved on this device and will sync when you reconnect.`
            : "Offline. Your logbook is available on this device.",
      }
    : error > 0
      ? { dot: "bg-red-500", text: `${error} ${error === 1 ? "entry needs" : "entries need"} your attention below.` }
      : pending > 0 || syncing
        ? { dot: "bg-amber-500", text: pending > 0 ? `Syncing ${pending} ${pending === 1 ? "entry" : "entries"}...` : "Syncing..." }
        : { dot: "bg-green-500", text: "All entries synced." };

  return (
    <Section>
      <H2>Sync</H2>
      <div className="mt-1">
        <Desc>
          Flights you log are saved on this device first, then synced to your account. You can keep logging with
          no connection; entries upload on their own when you are back online.
        </Desc>
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-center gap-2 text-[13px] text-ink">
            <span className={`h-2 w-2 flex-none rounded-full ${status.dot}`} aria-hidden />
            {status.text}
          </p>
          <p className="mt-1 flex items-center gap-2 text-[13px] text-ink">
            <span className={`h-2 w-2 flex-none rounded-full ${ready ? "bg-green-500" : "bg-slate-400"}`} aria-hidden />
            {ready ? "Ready to log offline" : "Preparing offline data..."}
          </p>
          <p className="mt-1 font-mono text-[12px] text-ink-2">{syncedAgo(last)}</p>
        </div>
        <button
          type="button"
          className={SECONDARY_BTN}
          onClick={() => void runSync()}
          disabled={syncing || !online}
          title={online ? "Sync now" : "You are offline. Entries will sync when you reconnect."}
        >
          {syncing ? "Syncing..." : "Sync now"}
        </button>
      </div>

      {errors.length > 0 && (
        <div className="mt-4 rounded-[4px] border border-red-200 bg-red-50 p-3">
          <p className="text-[13px] font-semibold text-red-700">
            {errors.length} {errors.length === 1 ? "entry was" : "entries were"} not accepted
          </p>
          <ul className="mt-2 space-y-3">
            {errors.map((e) => {
              const overlap = e.conflict?.kind === "overlap" ? e.conflict : null;
              return (
                <li key={e.id} className="flex flex-col gap-1 border-t border-red-100 pt-3 first:border-0 first:pt-0">
                  <span className="font-mono text-[13px] text-red-900">{syncEntryLabel(e)}</span>
                  {overlap ? (
                    <>
                      <span className="text-[13px] text-red-700">
                        This looks like the same flight as one already in your logbook ({overlap.date}). A pilot
                        cannot be on two flights at once, so only one can be kept.
                      </span>
                      <span className="mt-0.5 flex flex-wrap gap-4">
                        <button type="button" onClick={() => void repo.discardLocal(e.id)} className={SYNC_ERR_LINK}>
                          Keep the saved one
                        </button>
                        {overlap.locked ? (
                          <span className="text-[13px] text-red-700">
                            The saved entry is signed. Open it to amend instead.
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void repo.replaceConflicting(e.id).catch(() => {})}
                            className={SYNC_ERR_LINK}
                          >
                            Replace it with this one
                          </button>
                        )}
                      </span>
                    </>
                  ) : (
                    <>
                      {e.syncError && <span className="text-[13px] text-red-700">{e.syncError}</span>}
                      <span className="mt-0.5 flex gap-4">
                        <button type="button" onClick={() => void repo.retryOne(e.id)} className={SYNC_ERR_LINK}>
                          Retry
                        </button>
                        <button type="button" onClick={() => void repo.discardLocal(e.id)} className={SYNC_ERR_LINK}>
                          Discard
                        </button>
                      </span>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </Section>
  );
}

/* ---- Delete account (danger zone) ---- */

function DeleteAccountCard() {
  const { user, deleteAccount } = useAuth();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [confirmText, setConfirmText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  if (!user) return null;

  const canSubmit = password.length > 0 && confirmText.trim().toUpperCase() === "DELETE" && !busy;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      await deleteAccount(password);
      // On success the auth context has cleared the session; the app redirects
      // to the sign-in screen on the next render. Nothing more to do here.
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : "Could not delete the account.");
      setBusy(false);
    }
  }

  function cancel() {
    setOpen(false);
    setErr(null);
    setPassword("");
    setConfirmText("");
  }

  return (
    <Section>
      <H2>Delete account</H2>
      <div className="mt-1">
        <Desc>
          Permanently closes your account. Your personal details — name, email, licence
          number, address and date of birth — are erased and you will not be able to sign
          in again. For audit integrity your signed logbook records are kept in anonymised
          form, and any sign-offs you made on other pilots' logbooks stay valid. Any active
          subscription is cancelled. This cannot be undone.
        </Desc>
      </div>
      <p className="mt-3 rounded-[4px] border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] leading-relaxed text-amber-600">
        Export your logbook to PDF first if you want to keep a copy — you won't be able to afterwards.
      </p>

      {!open ? (
        <button type="button" className={`${DANGER_BTN} mt-4`} onClick={() => setOpen(true)}>
          Delete account
        </button>
      ) : (
        <form onSubmit={submit} className="mt-4 max-w-sm space-y-3">
          {err && <Alert>{err}</Alert>}
          <div>
            <FieldLabel>Confirm your password</FieldLabel>
            <input
              type="password"
              autoComplete="current-password"
              className={`${INPUT_EDIT} mt-1`}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={busy}
            />
          </div>
          <div>
            <FieldLabel>Type DELETE to confirm</FieldLabel>
            <input
              type="text"
              className={`${INPUT_EDIT} mt-1`}
              value={confirmText}
              onChange={(e) => setConfirmText(e.target.value)}
              disabled={busy}
              placeholder="DELETE"
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
            />
          </div>
          <div className="flex items-center gap-3">
            <button type="submit" className={DANGER_BTN} disabled={!canSubmit}>
              {busy ? "Deleting..." : "Permanently delete account"}
            </button>
            <button type="button" className={LINK_BTN} onClick={cancel} disabled={busy}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </Section>
  );
}

/* ---- Biometric unlock (native app only) ---- */

function BiometricCard() {
  const { biometricEnabled, enrollBiometric, disableBiometric } = useAuth();
  const [info, setInfo] = useState<{ available: boolean; label: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    void getBiometry().then(setInfo);
  }, []);

  if (!info || !info.available) return null;

  async function toggle(on: boolean) {
    setErr(null);
    if (!on) {
      setBusy(true);
      await disableBiometric();
      setBusy(false);
      return;
    }
    setBusy(true);
    const confirmed = await runBiometric(`Turn on ${info!.label} sign-in`);
    if (!confirmed) {
      setBusy(false);
      setErr(`Could not confirm ${info!.label}. Nothing was changed.`);
      return;
    }
    const ok = await enrollBiometric();
    setBusy(false);
    if (!ok) {
      setErr(`Could not turn on ${info!.label} sign-in just now. Please try again.`);
    }
  }

  return (
    <Section>
      <H2>{info.label} sign-in</H2>
      <div className="mt-1">
        <Desc>
          Sign in with {info.label} on this device — even after you sign out, so you never retype your password
          here. The sign-in stays on this device only; turn it off to remove it.
        </Desc>
      </div>
      {err && <div className="mt-3"><Alert>{err}</Alert></div>}
      <label className="mt-3.5 flex items-center gap-2 text-[13px] text-ink">
        <input
          type="checkbox"
          className="h-[15px] w-[15px] rounded-[4px] border border-line-strong accent-ink"
          checked={biometricEnabled}
          disabled={busy}
          onChange={(e) => void toggle(e.target.checked)}
        />
        Sign in with {info.label}
      </label>
    </Section>
  );
}

/* ---- Opening balances (previous logbooks) ---- */

const OPENING_CATEGORY_LABELS: Record<api.OpeningCategory, string> = {
  AEROPLANE: "Aeroplane",
  HELICOPTER: "Helicopter",
  SAILPLANE: "Sailplane",
  BALLOON: "Balloon",
  FSTD: "FSTD (simulator)",
};
const OPENING_FIELD_LABELS: Record<string, string> = {
  total: "Total time",
  singleEngine: "Single-pilot SE",
  multiEngine: "Single-pilot ME",
  multiPilot: "Multi-pilot",
  night: "Night",
  ifr: "IFR",
  pic: "PIC",
  coPilot: "Co-pilot",
  dual: "Dual",
  instructor: "Instructor",
  dayLandings: "Day landings",
  nightLandings: "Night landings",
  balloonGroupA: "Hot-air group A",
  balloonGroupB: "Hot-air group B",
  balloonGroupC: "Hot-air group C",
  balloonGroupD: "Hot-air group D",
  balloonGas: "Gas balloon",
  fstdTotal: "FSTD total time",
};
const COUNT_FIELDS = new Set(["dayLandings", "nightLandings"]);

function fmtMinutes(m: number | undefined): string {
  const n = Number(m) || 0;
  return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, "0")}`;
}
/** "123:45" or "123" (hours) to minutes; null when malformed. */
function parseHoursMinutes(v: string): number | null {
  const t = v.trim();
  if (t === "") return 0;
  const hm = /^(\d{1,6}):([0-5]\d)$/.exec(t);
  if (hm) return Number(hm[1]) * 60 + Number(hm[2]);
  if (/^\d{1,6}$/.test(t)) return Number(t) * 60;
  return null;
}

/**
 * Totals brought forward from a previous (paper) logbook, per category. They
 * print as the first brought-forward line of the export and count in every
 * total. Records are append-only: a correction is recorded as a new version,
 * and every version stays visible on the export.
 */
function OpeningTotalsCard() {
  const [data, setData] = useState<Awaited<ReturnType<typeof api.getOpeningTotals>> | null>(null);
  const [category, setCategory] = useState<api.OpeningCategory>("AEROPLANE");
  const [source, setSource] = useState("");
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  useEffect(() => {
    api
      .getOpeningTotals()
      .then((d) => {
        setData(d);
        // Pre-fill the form with the version in effect, so a correction starts from it.
        const cur = d.current.find((r) => r.category === "AEROPLANE");
        if (cur) {
          const next: Record<string, string> = {};
          for (const [k, v] of Object.entries(cur.totals)) next[k] = COUNT_FIELDS.has(k) ? String(v) : fmtMinutes(v);
          setValues(next);
          setSource(cur.source);
        }
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load the opening balances."));
  }, []);

  const fields = data?.fields?.[category] ?? [];
  const current = data?.current.find((r) => r.category === category);

  function startFromCurrent(cat: api.OpeningCategory) {
    setCategory(cat);
    const cur = data?.current.find((r) => r.category === cat);
    const next: Record<string, string> = {};
    for (const [k, v] of Object.entries(cur?.totals ?? {})) next[k] = COUNT_FIELDS.has(k) ? String(v) : fmtMinutes(v);
    setValues(next);
    setSource(cur?.source ?? "");
    setSaved(null);
    setError(null);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSaved(null);
    const totals: Record<string, number> = {};
    for (const f of fields) {
      const raw = values[f] ?? "";
      if (COUNT_FIELDS.has(f)) {
        if (raw.trim() !== "" && !/^\d+$/.test(raw.trim())) { setError(`${OPENING_FIELD_LABELS[f] ?? f}: enter a whole number.`); return; }
        totals[f] = Number(raw.trim() || 0);
      } else {
        const m = parseHoursMinutes(raw);
        if (m === null) { setError(`${OPENING_FIELD_LABELS[f] ?? f}: enter hours:minutes, e.g. 123:45.`); return; }
        totals[f] = m;
      }
    }
    setBusy(true);
    try {
      const { record } = await api.addOpeningTotals({ category, totals, source });
      setSaved(`Recorded ${OPENING_CATEGORY_LABELS[category]} opening balance, version ${record.version}.`);
      setData(await api.getOpeningTotals());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not record the opening balance.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section>
      <H2>Opening balances from previous logbooks</H2>
      <div className="mt-1">
        <Desc>
          Totals carried over from a paper or earlier logbook. They are printed as the first brought-forward line of each
          category on your export and included in all totals. A correction is recorded as a new version; earlier versions
          stay on record.
        </Desc>
      </div>
      {error && <div className="mt-3"><Alert>{error}</Alert></div>}
      {saved && <p className="mt-3 text-[13px] text-green-600">{saved}</p>}

      {data && data.current.length > 0 && (
        <ul className="mt-3.5 space-y-1">
          {data.current.map((r) => (
            <li key={r.id} className="text-[13px] text-ink">
              <span className="font-semibold">{OPENING_CATEGORY_LABELS[r.category]}</span>{" "}
              v{r.version}: {r.category === "FSTD" ? fmtMinutes(r.totals.fstdTotal) : fmtMinutes(r.totals.total)} - {r.source}
              <span className="text-ink-2"> (recorded {r.createdAt.slice(0, 10)})</span>
            </li>
          ))}
        </ul>
      )}

      <form onSubmit={submit} className="mt-4 space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <SelectField label="Category" value={category} onChange={(e) => startFromCurrent(e.target.value as api.OpeningCategory)}>
            {(Object.keys(OPENING_CATEGORY_LABELS) as api.OpeningCategory[]).map((c) => (
              <option key={c} value={c}>{OPENING_CATEGORY_LABELS[c]}</option>
            ))}
          </SelectField>
          <TextField
            label="Source"
            value={source}
            placeholder="Paper logbook No. 2, last page 46"
            onChange={(e) => setSource(e.target.value)}
          />
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          {fields.map((f) => (
            <TextField
              key={f}
              label={`${OPENING_FIELD_LABELS[f] ?? f}${COUNT_FIELDS.has(f) ? "" : " (h:mm)"}`}
              value={values[f] ?? ""}
              placeholder={COUNT_FIELDS.has(f) ? "0" : "0:00"}
              onChange={(e) => setValues((prev) => ({ ...prev, [f]: e.target.value }))}
            />
          ))}
        </div>
        <button type="submit" className={PRIMARY_BTN} disabled={busy || !data}>
          {busy ? "Recording..." : current ? `Record version ${current.version + 1}` : "Record opening balance"}
        </button>
      </form>
    </Section>
  );
}
