import { useEffect, useState, Fragment, type FormEvent, type ReactNode } from "react";
import QRCode from "qrcode";
import { useAuth } from "../auth";
import * as api from "../api";
import { Alert } from "../components/ui";
import { StreetAutocomplete } from "../components/AddressAutocomplete";
import { getBiometry, runBiometric } from "../lib/biometric";
import { usePrices, formatPrice } from "../lib/prices";
import { Capacitor } from "@capacitor/core";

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
  "inline-flex h-9 items-center justify-center rounded-[4px] bg-[#0066CC] px-4 font-dmsans text-[13px] font-semibold text-white transition hover:bg-[#0052A3] disabled:opacity-50";
const SECONDARY_BTN =
  "inline-flex h-[34px] items-center justify-center rounded-[4px] border border-[#E2E4E9] bg-white px-3.5 font-dmsans text-[13px] font-medium text-[#0C1F3F] transition hover:border-[#0C1F3F] disabled:opacity-60 disabled:hover:border-[#E2E4E9]";
const DANGER_BTN =
  "inline-flex h-9 items-center justify-center rounded-[4px] bg-[#B42318] px-4 font-dmsans text-[13px] font-semibold text-white transition hover:bg-[#8F1D14] disabled:opacity-50";
const LINK_BTN =
  "font-dmsans text-[13px] font-medium text-[#0066CC] transition hover:underline disabled:opacity-60";
const INPUT_EDIT =
  "block h-[38px] w-full rounded-[4px] border border-[#E2E4E9] bg-white px-3 font-dmsans text-sm text-[#0C1F3F] outline-none transition placeholder:text-[#9AA0A8] focus:border-[#0066CC] focus:ring-2 focus:ring-[#0066CC]/15";
const INPUT_LOCKED =
  "block h-[38px] w-full rounded-[4px] border border-[#E2E4E9] bg-[#FAFAFB] px-3 font-dmsans text-sm text-[#5F636A] outline-none";
const INPUT_LOCKED_MONO =
  "block h-[38px] w-full rounded-[4px] border border-[#E2E4E9] bg-[#FAFAFB] px-3 font-mono text-[13px] text-[#5F636A] outline-none";

function Section({ children }: { children: ReactNode }) {
  return <div className="rounded-[4px] border border-[#E2E4E9] bg-white p-6">{children}</div>;
}
function H2({ children }: { children: ReactNode }) {
  return <h2 className="font-dmsans text-base font-semibold text-[#0C1F3F]">{children}</h2>;
}
function Desc({ children }: { children: ReactNode }) {
  return <p className="font-dmsans text-[13px] leading-relaxed text-[#5F636A]">{children}</p>;
}
function FieldLabel({ children }: { children: ReactNode }) {
  return <span className="mb-1.5 block font-dmsans text-[13px] font-medium text-[#0C1F3F]">{children}</span>;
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
          className="block h-[38px] w-full appearance-none rounded-[4px] border border-[#E2E4E9] bg-white pl-3 pr-9 font-dmsans text-sm text-[#0C1F3F] outline-none transition focus:border-[#0066CC] disabled:opacity-60"
        >
          {children}
        </select>
        <svg viewBox="0 0 20 20" className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#5F636A]" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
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
  const { user, mfaEnabled, setMfaEnabled, refreshUser } = useAuth();
  const [secret, setSecret] = useState<string | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [code, setCode] = useState("");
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

  async function toggleMfaLogin(required: boolean) {
    setMfaLogin(required);
    setSavingMfaLogin(true);
    try {
      await api.updateProfile({ mfaRequiredForLogin: required });
    } catch {
      setMfaLogin(!required); // revert on failure
    } finally {
      setSavingMfaLogin(false);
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

  async function startSetup() {
    setError(null);
    setBusy(true);
    try {
      const { secret, otpauthUri } = await api.mfaSetup();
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
        <h1 className="font-archivo text-2xl font-bold tracking-[-0.02em] text-[#0C1F3F]">Account</h1>
        <span className="flex-none font-mono text-[12px] text-[#5F636A]">
          {user?.email} · {rolesLabel(user?.roles)}
        </span>
      </div>

      <div className="space-y-5">
        <SubscriptionCard />

        {/* Profile */}
        <Section>
          <div className="mb-4 flex items-center justify-between gap-4">
            <H2>Profile</H2>
            <span className="flex-none font-mono text-[12px] text-[#5F636A]">
              {user?.email} · {rolesLabel(user?.roles)}
            </span>
          </div>
          <form onSubmit={saveProfile}>
            {identityLocked ? (
              <div className="mb-5 rounded-[4px] border border-[#F0DFB4] bg-[#FDF8EE] px-4 py-3">
                <p className="font-dmsans text-[13px] font-semibold text-[#8A5A00]">Identity locked</p>
                <p className="mt-0.5 font-dmsans text-[12px] leading-relaxed text-[#8A5A00]">
                  First name, last name, and date of birth can no longer be changed because flights have
                  been logged under this account. This protects the regulatory chain that ties every
                  signed entry to a single physical person.
                </p>
              </div>
            ) : (
              <div className="mb-5 rounded-[4px] border border-[#E2E4E9] bg-[#F6F7F9] px-4 py-3">
                <p className="font-dmsans text-[13px] font-semibold text-[#0C1F3F]">
                  Your identity locks after the first flight
                </p>
                <p className="mt-0.5 font-dmsans text-[12px] leading-relaxed text-[#5F636A]">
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
                labelClassName="mb-1.5 block font-dmsans text-[13px] font-medium text-[#0C1F3F]"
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
            <div className="mt-5 rounded-[4px] border border-[#E2E4E9] bg-[#FAFAFB] p-4">
              <p className="mb-3 font-dmsans text-[12px] leading-relaxed text-[#5F636A]">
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
              {profileMsg && <span className="font-dmsans text-[13px] text-[#5F636A]">{profileMsg}</span>}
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
          {paperMsg && <p className="mt-2 font-dmsans text-[13px] text-[#5F636A]">{paperMsg}</p>}
        </Section>

        <ImportTokensCard />

        <BiometricCard />

        {/* Two-factor authentication */}
        <Section>
          <H2>Two-factor authentication</H2>
          <div className="mt-1">
            <Desc>Required to countersign flight entries. Add the setup key to an authenticator app and confirm with a 6-digit code.</Desc>
          </div>
          {error && <div className="mt-3"><Alert>{error}</Alert></div>}

          {mfaEnabled ? (
            <div className="mt-3.5 space-y-3">
              <p className="font-mono text-[12px] text-[#0E7C5B]">Two-factor authentication is enabled.</p>
              <label className="flex items-center gap-2 font-dmsans text-[13px] text-[#0C1F3F]">
                <input
                  type="checkbox"
                  className="h-[15px] w-[15px] rounded-[4px] border border-[#C8CCD4] accent-[#0C1F3F]"
                  checked={mfaLogin}
                  disabled={savingMfaLogin}
                  onChange={(e) => toggleMfaLogin(e.target.checked)}
                />
                Also require a code when I sign in, not just when signing entries
              </label>
            </div>
          ) : !secret ? (
            <div className="mt-3.5">
              <button type="button" className={PRIMARY_BTN} onClick={startSetup} disabled={busy}>
                {busy ? "Starting..." : "Set up MFA"}
              </button>
            </div>
          ) : (
            <form onSubmit={activate} className="mt-3.5 space-y-3">
              {qr && <img src={qr} alt="Authenticator QR code" className="rounded-[4px] border border-[#E2E4E9]" />}
              <p className="font-dmsans text-[12px] text-[#5F636A]">
                Or enter this key manually: <code className="break-all font-mono text-[#0C1F3F]">{secret}</code>
              </p>
              <div className="max-w-xs">
                <TextField label="6-digit code from your app" value={code} onChange={(e) => setCode(e.target.value)} />
              </div>
              <button type="submit" className={PRIMARY_BTN} disabled={busy}>
                {busy ? "Verifying..." : "Activate"}
              </button>
            </form>
          )}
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
    <fieldset className="rounded-[4px] border border-[#E2E4E9] p-3">
      <legend className="px-1 font-dmsans text-[12px] font-medium text-[#5F636A]">{legend}</legend>
      <div className="space-y-1 font-dmsans text-sm text-[#0C1F3F]">{children}</div>
    </fieldset>
  );
}

function RadioRow({
  checked, onChange, disabled, children,
}: { checked: boolean; onChange: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <label className="flex items-start gap-2">
      <input type="radio" className="mt-1 accent-[#0066CC]" checked={checked} onChange={onChange} disabled={disabled} />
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
      const { token, row } = await api.createImportToken(name.trim(), prefs);
      setNewSecret({ token, name: row.name });
      setName("");
      setPrefs(DEFAULT_PREFS);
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
          append completed flights to your logbook. Tokens cannot sign, read, or modify existing entries.
        </Desc>
      </div>
      {error && <div className="mt-3"><Alert>{error}</Alert></div>}

      {newSecret && (
        <div className="mt-3.5 rounded-[4px] border border-[#BCE3D6] bg-[#EFF8F5] p-3">
          <p className="font-dmsans text-[13px] font-semibold text-[#0E7C5B]">Token created. Copy it now.</p>
          <p className="mt-0.5 font-dmsans text-[12px] text-[#0E7C5B]">
            This is the only time the full secret is shown. Paste it into <strong>{newSecret.name}</strong>'s
            settings before closing this notice.
          </p>
          <code className="mt-2 block break-all rounded-[4px] bg-white px-2 py-1 font-mono text-xs text-[#0C1F3F]">{newSecret.token}</code>
          <button
            type="button"
            className="mt-2 font-dmsans text-[12px] font-medium text-[#0E7C5B] underline"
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
        <form onSubmit={create} className="mt-3.5 space-y-3 rounded-[4px] border border-[#E2E4E9] p-3">
          <div className="max-w-md">
            <TextField label="Token name" placeholder="e.g. Aero-Club logbook" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="grid gap-3 md:grid-cols-3">
            <RadioFieldset legend="Source time format">
              <RadioRow checked={prefs.sourceTimeZone === "UTC"} onChange={() => setPrefs((p) => ({ ...p, sourceTimeZone: "UTC" }))} disabled={creating}>UTC</RadioRow>
              <RadioRow checked={prefs.sourceTimeZone === "LOCAL"} onChange={() => setPrefs((p) => ({ ...p, sourceTimeZone: "LOCAL" }))} disabled={creating}>Local time</RadioRow>
              <p className="mt-2 font-dmsans text-[12px] text-[#5F636A]">What the external system sends. Most modern school systems send UTC.</p>
            </RadioFieldset>
            <RadioFieldset legend="Store as">
              <RadioRow checked={prefs.storeTimeZone === "UTC"} onChange={() => setPrefs((p) => ({ ...p, storeTimeZone: "UTC" }))} disabled={creating}>UTC</RadioRow>
              <RadioRow checked={prefs.storeTimeZone === "LOCAL"} onChange={() => setPrefs((p) => ({ ...p, storeTimeZone: "LOCAL" }))} disabled={creating}>Local time</RadioRow>
              <p className="mt-2 font-dmsans text-[12px] text-[#5F636A]">What appears in your logbook. UTC is the regulatory norm; local time is common at gliding clubs.</p>
            </RadioFieldset>
            <RadioFieldset legend="TMG aircraft">
              <RadioRow checked={prefs.tmgCategory === "AEROPLANE"} onChange={() => setPrefs((p) => ({ ...p, tmgCategory: "AEROPLANE" }))} disabled={creating}>Log under Aeroplane</RadioRow>
              <RadioRow checked={prefs.tmgCategory === "SAILPLANE"} onChange={() => setPrefs((p) => ({ ...p, tmgCategory: "SAILPLANE" }))} disabled={creating}>Log under Sailplane</RadioRow>
              <p className="mt-2 font-dmsans text-[12px] text-[#5F636A]">Touring motor gliders. Match how you log your other TMG flights so totals line up.</p>
            </RadioFieldset>
          </div>
          <div className="flex items-center justify-end gap-3">
            <button
              type="button"
              className="font-dmsans text-[13px] font-medium text-[#5F636A] hover:underline"
              onClick={() => { setCreatorOpen(false); setName(""); setPrefs(DEFAULT_PREFS); }}
              disabled={creating}
            >
              Cancel
            </button>
            <button type="submit" className={PRIMARY_BTN} disabled={creating || !name.trim()}>
              {creating ? "Generating..." : "Generate token"}
            </button>
          </div>
          <p className="font-dmsans text-[12px] text-[#5F636A]">
            Scope is fixed to <code className="font-mono text-[#0C1F3F]">entries:append</code>. Tokens cannot sign, read, or edit anything else.
          </p>
        </form>
      )}

      {loading ? (
        <p className="mt-3.5 font-dmsans text-[13px] text-[#5F636A]">Loading...</p>
      ) : active.length === 0 && revoked.length === 0 ? (
        <p className="mt-3.5 font-dmsans text-[13px] text-[#5F636A]">No active import tokens.</p>
      ) : (
        <div className="mt-3.5 overflow-x-auto rounded-[4px] border border-[#E2E4E9]">
          <table className="w-full min-w-[620px] text-sm">
            <thead className="bg-[#FAFAFB]">
              <tr className="border-b border-[#E2E4E9] text-left font-dmsans text-[12px] font-medium text-[#5F636A]">
                <th className="px-3 py-2.5">Name</th>
                <th className="px-3 py-2.5">Token</th>
                <th className="px-3 py-2.5">Settings</th>
                <th className="px-3 py-2.5">Last used</th>
                <th className="px-3 py-2.5 text-right">Status</th>
              </tr>
            </thead>
            <tbody>
              {[...active, ...revoked].map((t) => {
                const editing = editingId === t.id && editDraft;
                return (
                  <Fragment key={t.id}>
                    <tr className="border-t border-[#E2E4E9]">
                      <td className="px-3 py-2.5 font-dmsans font-medium text-[#0C1F3F]">{t.name}</td>
                      <td className="px-3 py-2.5"><code className="font-mono text-xs text-[#5F636A]">{t.tokenPrefix}...</code></td>
                      <td className="px-3 py-2.5">
                        <div className="flex flex-wrap gap-1">
                          {prefChips(t).map((chip) => (
                            <span key={chip} className="inline-flex items-center rounded-[4px] border border-[#E2E4E9] bg-[#F6F7F9] px-2 py-0.5 font-mono text-[11px] text-[#5F636A]">{chip}</span>
                          ))}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 font-dmsans text-[#5F636A]">
                        {t.lastUsedAt ? new Date(t.lastUsedAt).toLocaleString() : "never"}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        {t.revokedAt ? (
                          <span className="font-mono text-[11px] text-[#9AA0A8]">Revoked</span>
                        ) : (
                          <div className="flex justify-end gap-3">
                            <button
                              type="button"
                              className="font-dmsans text-[12px] font-medium text-[#0066CC] hover:underline disabled:opacity-50"
                              onClick={() => beginEdit(t)}
                              disabled={editingId === t.id}
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              className="font-dmsans text-[12px] font-medium text-[#B42318] hover:underline disabled:opacity-50"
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
                      <tr className="border-t border-[#E2E4E9] bg-[#FAFAFB]">
                        <td colSpan={5} className="px-3 py-3">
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
                              className="font-dmsans text-[13px] font-medium text-[#5F636A] hover:underline"
                              onClick={() => { setEditingId(null); setEditDraft(null); }}
                              disabled={savingEdit}
                            >
                              Cancel
                            </button>
                            <button type="button" className={PRIMARY_BTN} onClick={() => saveEdit(t.id)} disabled={savingEdit}>
                              {savingEdit ? "Saving..." : "Save"}
                            </button>
                          </div>
                          <p className="mt-2 font-dmsans text-[12px] text-[#5F636A]">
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

      <p className="mt-3 font-dmsans text-[12px] text-[#5F636A]">
        For payload format and field mapping, view the{" "}
        <a href={IMPORT_GUIDE_URL} target="_blank" rel="noreferrer" className="text-[#0066CC] hover:underline">API import guide</a>{" "}
        or <a href={OPENAPI_URL} target="_blank" rel="noreferrer" className="text-[#0066CC] hover:underline">OpenAPI specification</a>.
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
    trialing:  { title: "Trial",          cls: "border-[#F0DFB4] bg-[#FDF8EE] text-[#8A5A00]" },
    active:    { title: "Active",         cls: "border-[#BCE3D6] bg-[#EFF8F5] text-[#0E7C5B]" },
    past_due:  { title: "Payment failed", cls: "border-[#F0DFB4] bg-[#FDF8EE] text-[#8A5A00]" },
    cancelled: { title: "Cancelled",      cls: "border-[#E2E4E9] bg-[#F6F7F9] text-[#5F636A]" },
    read_only: { title: "Read-only",      cls: "border-[#FECDCA] bg-[#FEF3F2] text-[#B42318]" },
  };
  const b = badges[sub.state];

  return (
    <Section>
      <div className="flex items-center justify-between gap-4">
        <div>
          <H2>Subscription</H2>
          <p className="mt-0.5 font-dmsans text-[13px] text-[#5F636A]">{monthlyLabel} / month or {annualLabel} / year · Cancel anytime</p>
        </div>
        <span className={`inline-flex flex-none items-center rounded-[4px] border px-2 py-0.5 font-mono text-[11px] font-medium ${b.cls}`}>{b.title}</span>
      </div>

      {error && <div className="mt-3"><Alert>{error}</Alert></div>}

      {(sub.state === "trialing" && sub.trialEndsAt) || (sub.subscriptionPeriodEnd && (sub.state === "active" || sub.state === "cancelled" || sub.state === "past_due")) ? (
        <dl className="mt-4 grid max-w-xs grid-cols-2 gap-y-2 font-dmsans text-[13px]">
          {sub.state === "trialing" && sub.trialEndsAt && (
            <>
              <dt className="text-[#5F636A]">Trial ends</dt>
              <dd className="text-right font-mono tabular-nums text-[#0C1F3F]">{sub.trialEndsAt.slice(0, 10)}</dd>
            </>
          )}
          {sub.subscriptionPeriodEnd && (sub.state === "active" || sub.state === "cancelled" || sub.state === "past_due") && (
            <>
              <dt className="text-[#5F636A]">{sub.state === "cancelled" ? "Access until" : "Next charge"}</dt>
              <dd className="text-right font-mono tabular-nums text-[#0C1F3F]">{sub.subscriptionPeriodEnd.slice(0, 10)}</dd>
            </>
          )}
        </dl>
      ) : null}

      {!isNative && (sub.state === "trialing" || sub.state === "read_only" || sub.state === "cancelled") && (
        <div className="mt-4 inline-flex rounded-[4px] border border-[#E2E4E9] bg-[#F6F7F9] p-0.5 font-dmsans text-[12px] font-medium">
          <button
            type="button"
            onClick={() => setPlan("monthly")}
            className={`rounded-[4px] px-3 py-1 ${plan === "monthly" ? "bg-white text-[#0C1F3F]" : "text-[#5F636A] hover:text-[#0C1F3F]"}`}
          >
            Monthly · {monthlyLabel}
          </button>
          <button
            type="button"
            onClick={() => setPlan("annual")}
            className={`flex items-center gap-1.5 rounded-[4px] px-3 py-1 ${plan === "annual" ? "bg-white text-[#0C1F3F]" : "text-[#5F636A] hover:text-[#0C1F3F]"}`}
          >
            Yearly · {annualLabel}
            <span className="rounded-[4px] border border-[#BCE3D6] bg-[#EFF8F5] px-1.5 py-0.5 text-[10px] font-semibold text-[#0E7C5B]">2 months free</span>
          </button>
        </div>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-3">
        {isNative && (sub.state === "read_only" || sub.state === "past_due" || sub.state === "cancelled") && (
          <p className="w-full max-w-md font-dmsans text-[13px] leading-relaxed text-[#5F636A]">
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
      <p className="mt-3 rounded-[4px] border border-[#F0DFB4] bg-[#FDF8EE] px-3 py-2 font-dmsans text-[12px] leading-relaxed text-[#8A5A00]">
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
      <label className="mt-3.5 flex items-center gap-2 font-dmsans text-[13px] text-[#0C1F3F]">
        <input
          type="checkbox"
          className="h-[15px] w-[15px] rounded-[4px] border border-[#C8CCD4] accent-[#0C1F3F]"
          checked={biometricEnabled}
          disabled={busy}
          onChange={(e) => void toggle(e.target.checked)}
        />
        Sign in with {info.label}
      </label>
    </Section>
  );
}
