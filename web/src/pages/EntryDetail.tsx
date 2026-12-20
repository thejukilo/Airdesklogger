import { useEffect, useRef, useState, type ReactNode } from "react";
import { EntryStatus } from "../components/EntryStatus";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useAuth } from "../auth";
import * as api from "../api";
import { repo } from "../lib/offline";
import { Alert, Button, Card, Field } from "../components/ui";
import { SignoffRequestForm } from "../components/SignoffRequestForm";
import { SignaturePad, type SignaturePadHandle } from "../components/SignaturePad";
import { TrackMap } from "../components/TrackMap";
import { attributeChipSuffix } from "../lib/attributeDisplay";
import {
  ATTRIBUTE_LABELS,
  CATEGORY_LABELS,
  FUNCTION_LABELS,
  INSTRUCTOR_POSITION_LABELS,
  LAUNCH_METHOD_LABELS,
  OPERATING_ROLE_LABELS,
} from "../labels";

function hhmm(v: unknown): string {
  const m = Number(v ?? 0);
  if (!Number.isFinite(m) || m <= 0) return "00:00";
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** Clock time from a stored ISO string: Z for UTC, L when the time is stored as local. */
function timeZ(iso: unknown, local = false): string {
  const s = typeof iso === "string" ? iso : "";
  return s.length >= 16 ? `${s.slice(11, 16)}${local ? "L" : "Z"}` : "";
}

/** Aircraft counter, stored as integer minutes since zero, rendered as hhh:mm. */
function counterHhMm(v: unknown): string {
  const m = Number(v);
  if (!Number.isFinite(m) || m < 0) return "";
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
}

const ROLE_LABELS: Record<string, string> = {
  INSTRUCTOR: "Instructor",
  EXAMINER: "Examiner",
  SUPERVISING_PIC: "Supervising PIC (for PICUS)",
  ATO: "ATO",
  DTO: "DTO",
  HOT: "Head of training",
  AIRPORT: "Airport",
  OTHER: "Other",
};

/** How the signature was given, in plain words for the pilot. */
function methodLabel(method: string, email?: string | null): string {
  switch (method) {
    case "account_mfa":
      return "Signed in Airdeck with the instructor's own account (two-factor)";
    case "email_link":
      return email ? `Signed via a link emailed to ${email}` : "Signed via an emailed link";
    case "email_otp":
      return email ? `Signed in person, confirmed with a code emailed to ${email}` : "Signed in person, confirmed with an emailed code";
    case "in_person":
      return "Signed in person on your device";
    default:
      return method;
  }
}

function isOnlineNow(): boolean {
  return typeof navigator === "undefined" ? true : navigator.onLine !== false;
}

/** A read-only detail view synthesized from the cached list row, for an entry
 * never opened online. The flight content is shown; history and signatures are
 * empty until a connection lets the full record load. */
function synthesizeDetail(row: api.EntryRow): api.EntryDetail {
  return {
    current: { version_no: 1, content: row.content, content_hash: "", locked: row.locked },
    history: [],
    signatures: [],
  };
}

export function EntryDetail() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const { user, mfaEnabled } = useAuth();
  const [entry, setEntry] = useState<api.EntryDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [deleting, setDeleting] = useState(false);
  // True when the view was served from the on-device cache (offline, or the
  // server was unreachable): the flight is shown read-only and the change
  // history and signatures may be incomplete until a connection returns.
  const [fromCache, setFromCache] = useState(false);

  async function deleteEntry() {
    if (!isOnlineNow()) {
      setError("Deleting an entry needs a connection.");
      return;
    }
    if (!window.confirm("Delete this entry? It will be removed from your logbook.")) return;
    setDeleting(true);
    try {
      await api.deleteEntry(id);
      navigate("/");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete the entry.");
      setDeleting(false);
    }
  }

  const pad = useRef<SignaturePadHandle>(null);
  const [code, setCode] = useState("");
  const [signedPlace, setSignedPlace] = useState("");
  const [hasSignature, setHasSignature] = useState(false);
  const [signError, setSignError] = useState<string | null>(null);
  const [signing, setSigning] = useState(false);

  async function load() {
    setLoading(true);
    setError(null);
    if (isOnlineNow()) {
      try {
        const detail = await api.getEntry(id);
        setEntry(detail);
        setFromCache(false);
        void repo.putLocalDetail(id, detail); // cache for offline viewing
        setLoading(false);
        return;
      } catch {
        // Fall through to the cache: the server may be unreachable.
      }
    }
    const cached = await repo.getLocalDetail(id);
    if (cached) {
      setEntry(cached);
      setFromCache(true);
    } else {
      const row = await repo.getLocal(id);
      if (row) {
        setEntry(synthesizeDetail(row));
        setFromCache(true);
      } else {
        setError("This entry isn't available offline yet. Reconnect to load it.");
      }
    }
    setLoading(false);
  }
  useEffect(() => {
    void load();
  }, [id]);

  if (loading) return <p className="text-sm text-ink-2">Loading...</p>;
  if (error) return <Alert>{error}</Alert>;
  if (!entry?.current) return <Alert>Entry not found.</Alert>;

  const c = entry.current.content;
  const cols = c.columns;
  const timeLabels =
    cols?.category === "HELICOPTER"
      ? { off: "Rotor start", on: "Rotor stop" }
      : cols?.category === "BALLOON"
        ? { off: "Departure time", on: "Arrival time" }
        : { off: "Block off", on: "Block on" };
  const locked = entry.current.locked;
  const isOwner = c.pilotId === user?.id;
  // A registered signer may only sign when the holder addressed a request to them.
  const pending = entry.pendingRequest ?? null;
  const canSign = !locked && !isOwner && pending !== null;
  const canRequest = !locked && isOwner;

  async function submitSignoff() {
    setSignError(null);
    if (!isOnlineNow()) {
      setSignError("Signing needs a connection.");
      return;
    }
    if (!signedPlace.trim()) {
      setSignError("The place where you are signing is required.");
      return;
    }
    if (!hasSignature || pad.current?.isEmpty()) {
      setSignError("Please draw your signature.");
      return;
    }
    setSigning(true);
    try {
      await api.signEntry(id, {
        code: code.trim(),
        // The version reviewed on this page; the server refuses if it changed since.
        contentHash: entry!.current!.content_hash,
        ...(pending ? { requestId: pending.requestId } : {}),
        signatureImage: pad.current!.toDataURL(),
        signedPlace: signedPlace.trim(),
      });
      setCode("");
      setSignedPlace("");
      setHasSignature(false);
      pad.current?.clear();
      void load();
    } catch (err) {
      setSignError(err instanceof Error ? err.message : "Could not sign the entry.");
    } finally {
      setSigning(false);
    }
  }

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      {fromCache && (
        <div className="rounded-[4px] border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-amber-800">
          Showing the saved copy of this flight. Change history and signatures need a connection, and
          editing or signing is unavailable offline.
        </div>
      )}
      {/* Back link above the title, as Manager's <BackLink>. It returns to the
          logbook (it used to point at "/", the overview). */}
      <Link to="/logbook" className="inline-flex items-center gap-1 text-[13px] text-ink-2 hover:text-ink">
        <span aria-hidden="true">←</span> Logbook
      </Link>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-medium tracking-[-0.02em] text-ink">Flight entry</h1>
        <div className="flex items-center gap-4 text-sm">
          {isOwner && !cols?.fstd && (
            <button
              type="button"
              onClick={() => {
                if (locked && !window.confirm("This entry is signed. Editing it supersedes the sign-off (the change is always logged) and the instructor is asked to sign again. Continue?")) return;
                navigate(`/entry/${id}/edit`);
              }}
              className="font-medium text-accent hover:underline"
            >
              Edit
            </button>
          )}
          {isOwner && !locked && (
            <button type="button" onClick={deleteEntry} disabled={deleting} className="font-medium text-red-600 hover:underline disabled:opacity-50">
              {deleting ? "Deleting..." : "Delete"}
            </button>
          )}
        </div>
      </div>

      <Card>
        <div className="mb-3 flex items-center justify-between">
          <div>
            <div className="text-lg font-semibold tabular-nums">{String(cols?.date ?? "")}</div>
            <div className="text-[13px] text-ink-2">{cols?.timesLocal ? "Times in local time (L)" : "All times in UTC (Z = Zulu)"}</div>
          </div>
          <EntryStatus entry={{ locked, content: c }} />
        </div>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3">
          <Detail
            label="Aircraft"
            value={
              cols?.fstd
                ? `FSTD ${cols.fstd.deviceType} (${cols.fstd.qualificationNumber})`
                : `${c.aircraft?.makeModelVariant ?? ""}${c.aircraft?.registration ? ` (${c.aircraft.registration})` : ""}`
            }
          />
          <Detail label="Category" value={CATEGORY_LABELS[cols?.category ?? ""] ?? cols?.category} />
          <Detail label="Name PIC" value={c.picName} />
          <Detail
            mono
            label="From"
            value={cols?.departurePlaceName ? `${cols.departurePlace} (${cols.departurePlaceName})` : cols?.departurePlace}
          />
          <Detail
            mono
            label="To"
            value={cols?.arrivalPlaceName ? `${cols.arrivalPlace} (${cols.arrivalPlaceName})` : cols?.arrivalPlace}
          />
          <Detail label="Total time" value={hhmm(cols?.total)} />
          <Detail label={timeLabels.off} value={timeZ(cols?.departureTime, cols?.timesLocal)} />
          <Detail label={timeLabels.on} value={timeZ(cols?.arrivalTime, cols?.timesLocal)} />
          {cols?.counters?.ftcStart != null ? (
            <Detail label="Counter start" value={counterHhMm(cols.counters.ftcStart)} />
          ) : null}
          {cols?.counters?.ftcEnd != null ? (
            <Detail label="Counter end" value={counterHhMm(cols.counters.ftcEnd)} />
          ) : null}
          {cols?.isMultiFlight ? <Detail label="Flight type" value="Series of flights" /> : null}
        </dl>
        {c.remarks && (
          <p className="mt-4 break-words border-t border-rule pt-3 text-sm text-ink">
            <span className="font-medium">Remarks:</span> {c.remarks}
          </p>
        )}
      </Card>

      <Card>
        <h2 className="mb-3 text-[15px] font-medium text-ink">Time breakdown</h2>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 min-[420px]:grid-cols-3 sm:grid-cols-4">
          <Detail label="Single-engine" value={hhmm(cols?.singleEngine)} />
          <Detail label="Multi-engine" value={hhmm(cols?.multiEngine)} />
          <Detail label="Multi-pilot" value={hhmm(cols?.multiPilot)} />
          <Detail label="Total" value={hhmm(cols?.total)} />
          <Detail label="PIC" value={hhmm(cols?.pic)} />
          <Detail label="Co-pilot" value={hhmm(cols?.coPilot)} />
          <Detail label="Dual" value={hhmm(cols?.dual)} />
          <Detail label="Instructor" value={hhmm(cols?.instructor)} />
          <Detail label="Night" value={hhmm(cols?.night)} />
          <Detail label="Day / night" value={cols?.dayNightPattern} />
          <Detail label="IFR" value={hhmm(cols?.ifr)} />
          <Detail label="Landings (day)" value={String(cols?.dayLandings ?? 0)} />
          <Detail label="Landings (night)" value={String(cols?.nightLandings ?? 0)} />
        </dl>
      </Card>

      {cols?.track && cols.track.coordinates.length >= 2 ? (
        <Card>
          <h2 className="mb-3 text-[15px] font-medium text-ink">Flight track</h2>
          <TrackMap track={cols.track} />
          <p className="mt-2 text-xs text-ink-2">
            {cols.track.coordinates.length} points captured by the source system. Not part of the
            PDF export.
          </p>
        </Card>
      ) : null}

      <Card>
        <h2 className="mb-3 text-[15px] font-medium text-ink">Function and classification</h2>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3">
          <Detail label="Pilot function" value={FUNCTION_LABELS[c.function?.primary ?? ""] ?? c.function?.primary} />
          <Detail label="Operating role" value={OPERATING_ROLE_LABELS[cols?.operatingRole ?? ""]} />
          <Detail
            label="Operating crew"
            value={cols?.crewSize ? `${cols.crewSize}${cols.crewSize > 2 ? " (augmented)" : ""}` : undefined}
          />
          <Detail label="Instructor seat" value={INSTRUCTOR_POSITION_LABELS[cols?.instructorPosition ?? ""]} />
          <Detail label="Launch method" value={LAUNCH_METHOD_LABELS[cols?.launchMethod ?? ""]} />
          <Detail
            label="Flight type"
            value={cols?.balloonFlightType === "TETHERED" ? "Tethered" : cols?.balloonFlightType === "FREE" ? "Free flight" : undefined}
          />
          <Detail label="Inflations" value={cols?.inflations !== undefined ? String(cols.inflations) : undefined} />
          {c.function?.primary === "SAFETY_PILOT" ? (
            <Detail label="Took control" value={c.function?.tookControl ? "Yes" : "No"} />
          ) : null}
          {cols?.attributeDetails?.lowVisibilityLandingType ? <Detail label="Low-visibility landing" value={cols.attributeDetails.lowVisibilityLandingType} /> : null}
        </dl>
        {cols?.attributes && cols.attributes.length > 0 && (
          <div className="mt-4 border-t border-rule pt-3">
            <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-ink-3">Attributes</div>
            <div className="flex flex-wrap gap-2">
              {cols.attributes.map((a) => (
                <span key={a} className="rounded-[3px] border border-rule bg-paper-2 px-1.5 py-px text-xs text-ink-2">
                  {ATTRIBUTE_LABELS[a] ?? a}{attributeChipSuffix(a, cols)}
                </span>
              ))}
            </div>
          </div>
        )}
        {cols?.signatureRequired && !locked && (
          <p className="mt-3 rounded-[3px] border border-amber-200 bg-amber-100 px-3 py-2 text-sm text-amber-800">
            This entry records a check or test and is not creditable until it is countersigned.
          </p>
        )}
      </Card>

      <Card>
        <h2 className="mb-2 text-[15px] font-medium text-ink">Sign-offs</h2>
        {entry.signatures.length === 0 ? (
          <p className="text-sm text-ink-2">No sign-offs yet.</p>
        ) : (
          <ul className="space-y-3">
            {entry.signatures.map((s, i) => (
              <li key={i} className={`flex items-center justify-between gap-4 border-b border-rule pb-3 last:border-0 ${s.status === "SUPERSEDED" ? "opacity-60" : ""}`}>
                <div className="min-w-0 break-words text-sm">
                  <div className="font-medium">
                    {ROLE_LABELS[s.signerRole] ?? s.signerRole}
                    {s.status === "SUPERSEDED" && (
                      <span className="ml-2 rounded-[3px] border border-rule bg-paper-2 px-1.5 py-px text-xs font-medium text-ink-2">
                        Superseded by a later amendment (v{s.versionNo})
                      </span>
                    )}
                    {s.valid === false && (
                      <span className="ml-2 rounded-[3px] border border-red-200 bg-red-100 px-1.5 py-px text-xs font-medium text-red-700">Signature does not verify</span>
                    )}
                  </div>
                  <div className="text-ink-2">
                    {s.signerName}
                    {s.signerLicense ? ` (${s.signerLicense})` : ""}
                    {s.signedPlace ? ` · at ${s.signedPlace}` : ""}
                    {" · "}
                    <span className="tabular-nums">{fmtStamp(s.signedAt)}</span>
                  </div>
                  {s.verificationMethod && (
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-2">
                      <span>{methodLabel(s.verificationMethod, s.signerEmail)}</span>
                      {/* Only the positive case is shown: an account-less signer is
                          the normal case and not a defect, so it gets no label. */}
                      {s.signerVerified && (
                        <span
                          className="rounded-[3px] border border-green-200 bg-green-100 px-1.5 py-px text-[11px] text-green-700"
                          title="An Airdeck administrator has checked this person's instructor or examiner certificate."
                        >
                          {s.signerRole === "EXAMINER" ? "Verified examiner" : "Verified instructor"}
                        </span>
                      )}
                    </div>
                  )}
                </div>
                {s.signatureImage && <img src={s.signatureImage} alt={`Signature of ${s.signerName}`} className="h-12 max-w-full flex-none rounded-[3px] border border-rule bg-white" />}
              </li>
            ))}
          </ul>
        )}
      </Card>

      {canSign && (
        <Card>
          <h2 className="mb-2 text-[15px] font-medium text-ink">Countersign this entry</h2>
          {!mfaEnabled ? (
            <p className="text-sm text-ink-2">
              You must enable two-factor authentication before signing.{" "}
              <Link to="/account" className="font-medium text-ink underline">Set it up</Link>.
            </p>
          ) : (
            <div className="space-y-3">
              {signError && <Alert>{signError}</Alert>}
              <p className="rounded-[3px] border border-rule bg-paper-2 px-3 py-2 text-sm text-ink">
                Signing as <strong>{user?.name}</strong>
              </p>
              <p className="text-sm text-ink-2">
                Requested capacity: <strong>{ROLE_LABELS[pending?.capacity ?? ""] ?? pending?.capacity}</strong>
              </p>
              <Field
                label="Place"
                value={signedPlace}
                onChange={(e) => setSignedPlace(e.target.value)}
                hint="Where you are signing (e.g. LSGG, the aerodrome or city)."
                required
              />
              <div>
                <div className="mb-1 flex items-center justify-between text-sm">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-ink-2">Signature <span className="text-red-600" aria-hidden="true">*</span></span>
                  <button
                    type="button"
                    className="text-xs font-medium text-accent hover:underline"
                    onClick={() => { pad.current?.clear(); setHasSignature(false); }}
                  >
                    Clear
                  </button>
                </div>
                <SignaturePad ref={pad} onChange={setHasSignature} />
              </div>
              <Field
                label="Two-factor code"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                inputMode="numeric"
                hint="Signing permanently locks the entry."
                required
              />
              <Button
                onClick={submitSignoff}
                disabled={signing || !code.trim() || !signedPlace.trim() || !hasSignature}
              >
                {signing ? "Signing..." : "Sign and lock"}
              </Button>
            </div>
          )}
        </Card>
      )}

      {canRequest && (
        <Card>
          <h2 className="mb-2 text-[15px] font-medium text-ink">Request a sign-off</h2>
          <p className="mb-3 text-sm text-ink-2">
            Ask your instructor or examiner to countersign: send a single-use link to their email, or let them sign
            in person on this device.
          </p>
          <SignoffRequestForm entryIds={[id]} />
        </Card>
      )}

      <Card>
        <h2 className="mb-2 text-[15px] font-medium text-ink">Change history</h2>
        <ul className="space-y-1 text-sm text-ink-2">
          {entry.history.map((h) => (
            <li key={h.version_no} className="break-words">
              <span className="tabular-nums">v{h.version_no} · {fmtStamp(h.created_at)}</span>
              {h.change_reason ? `: ${h.change_reason}` : ""}
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

function Detail({ label, value, mono }: { label: string; value: ReactNode; mono?: boolean }) {
  if (value === null || value === undefined || value === "") return null;
  return (
    <div className="min-w-0">
      <dt className="text-[11px] font-semibold uppercase tracking-wider text-ink-3">{label}</dt>
      <dd className={`mt-0.5 break-words text-ink ${mono ? "font-mono text-[13px]" : "text-sm tabular-nums"}`}>{value}</dd>
    </div>
  );
}

/** "2026-12-19T19:20:12.345Z" -> "2026-12-19 19:20Z" (UTC, as everywhere in the logbook). */
function fmtStamp(iso: unknown): string {
  const s = typeof iso === "string" ? iso : "";
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s) ? `${s.slice(0, 10)} ${s.slice(11, 16)}Z` : s;
}
