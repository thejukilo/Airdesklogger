import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useAuth } from "../auth";
import * as api from "../api";
import { repo } from "../lib/offline";
import { Alert, Button, Card, Field, Select } from "../components/ui";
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

function capabilitiesFor(roles: string[]): string[] {
  const caps = new Set<string>();
  if (roles.includes("EXAMINER")) ["EXAMINER", "INSTRUCTOR", "SUPERVISING_PIC"].forEach((c) => caps.add(c));
  if (roles.includes("INSTRUCTOR")) ["INSTRUCTOR", "SUPERVISING_PIC"].forEach((c) => caps.add(c));
  if (roles.includes("PILOT")) caps.add("SUPERVISING_PIC");
  for (const r of ["ATO", "DTO", "HOT", "AIRPORT"]) if (roles.includes(r)) caps.add(r);
  if (roles.includes("ADMIN")) caps.add("OTHER");
  return [...caps];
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
  const capabilities = capabilitiesFor(user?.roles ?? []);
  const [role, setRole] = useState(capabilities[0] ?? "");
  const [code, setCode] = useState("");
  const [signedPlace, setSignedPlace] = useState("");
  const [hasSignature, setHasSignature] = useState(false);
  const [signError, setSignError] = useState<string | null>(null);
  const [signing, setSigning] = useState(false);

  const [reqCapacity, setReqCapacity] = useState("INSTRUCTOR");
  const [reqLink, setReqLink] = useState<{ url: string; token: string } | null>(null);
  const [reqErr, setReqErr] = useState<string | null>(null);
  const [reqCopied, setReqCopied] = useState(false);
  const [reqEmailOpen, setReqEmailOpen] = useState(false);
  const [reqSignerName, setReqSignerName] = useState("");
  const [reqSignerEmail, setReqSignerEmail] = useState("");
  const [reqEmailBusy, setReqEmailBusy] = useState(false);
  const [reqEmailMsg, setReqEmailMsg] = useState<string | null>(null);
  const [requesting, setRequesting] = useState(false);

  // Mint the single-use link up front with no email; the holder then shares it
  // by email, copies it, or opens it here for the instructor to sign now.
  async function generateSignoffLink() {
    if (!isOnlineNow()) {
      setReqErr("Creating a signing link needs a connection.");
      return;
    }
    setReqErr(null);
    setRequesting(true);
    try {
      const r = await api.requestSignoff(id, { capacity: reqCapacity, inPerson: true });
      const token = r.token ?? new URL(r.link).pathname.split("/sign/")[1];
      if (!token) throw new Error("Could not create the signing link.");
      setReqLink({ url: r.link, token });
    } catch (err) {
      setReqErr(err instanceof Error ? err.message : "Could not create the signing link.");
    } finally {
      setRequesting(false);
    }
  }

  async function copySignoffLink() {
    if (!reqLink) return;
    try {
      await navigator.clipboard?.writeText(reqLink.url);
      setReqCopied(true);
      setTimeout(() => setReqCopied(false), 2000);
    } catch {
      setReqErr("Could not copy — select the link above and copy it manually.");
    }
  }

  async function sendReqEmail() {
    if (!reqLink || !reqSignerEmail.trim()) return;
    setReqErr(null);
    setReqEmailMsg(null);
    setReqEmailBusy(true);
    try {
      const r = await api.emailSignoffLink(reqLink.token, {
        signerEmail: reqSignerEmail.trim(),
        ...(reqSignerName.trim() ? { signerName: reqSignerName.trim() } : {}),
      });
      setReqEmailMsg(
        r.emailed
          ? `Emailed to ${reqSignerEmail.trim()}.`
          : r.emailConfigured
            ? "Could not send the email — copy the link and share it instead."
            : "Email isn't set up on the server — copy the link and share it instead.",
      );
    } catch (e) {
      setReqErr(e instanceof Error ? e.message : "Could not send the email.");
    } finally {
      setReqEmailBusy(false);
    }
  }

  function signSignoffHere() {
    if (!reqLink) return;
    navigate(`/sign/${reqLink.token}`);
  }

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

  if (loading) return <p className="text-sm text-slate-500">Loading...</p>;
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
  const canSign = !locked && !isOwner && capabilities.length > 0;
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
        role,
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
        <div className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          Showing the saved copy of this flight. Change history and signatures need a connection, and
          editing or signing is unavailable offline.
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">Flight entry</h1>
        <div className="flex items-center gap-4 text-sm">
          {isOwner && !cols?.fstd && (
            <button
              type="button"
              onClick={() => {
                if (locked && !window.confirm("This entry is signed. Editing it removes the sign-off and reopens it for the instructor to sign again. Continue?")) return;
                navigate(`/entry/${id}/edit`);
              }}
              className="font-medium text-brand-700 hover:underline"
            >
              Edit
            </button>
          )}
          {isOwner && (
            <button type="button" onClick={deleteEntry} disabled={deleting} className="font-medium text-red-600 hover:underline disabled:opacity-50">
              {deleting ? "Deleting..." : "Delete"}
            </button>
          )}
          <Link to="/" className="text-slate-600 hover:text-ink">Back to logbook</Link>
        </div>
      </div>

      <Card>
        <div className="mb-3 flex items-center justify-between">
          <div>
            <div className="text-lg font-semibold">{String(cols?.date ?? "")}</div>
            <div className="text-sm text-slate-500">{cols?.timesLocal ? "Times in local time (L)" : "All times in UTC (Z = Zulu)"}</div>
          </div>
          {locked ? (
            <span className="rounded bg-emerald-50 px-2 py-1 text-xs font-medium text-emerald-700">
              Locked (signed)
            </span>
          ) : (
            <span className="rounded bg-slate-100 px-2 py-1 text-xs font-medium text-slate-600">Open</span>
          )}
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
            label="From"
            value={cols?.departurePlaceName ? `${cols.departurePlace} (${cols.departurePlaceName})` : cols?.departurePlace}
          />
          <Detail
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
          <p className="mt-4 break-words border-t pt-3 text-sm text-slate-600">
            <span className="font-medium text-slate-700">Remarks:</span> {c.remarks}
          </p>
        )}
      </Card>

      <Card>
        <h2 className="mb-3 font-medium">Time breakdown</h2>
        <dl className="grid grid-cols-3 gap-x-6 gap-y-3 sm:grid-cols-4">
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
          <h2 className="mb-3 font-medium">Flight track</h2>
          <TrackMap track={cols.track} />
          <p className="mt-2 text-xs text-slate-500">
            {cols.track.coordinates.length} points captured by the source system. Not part of the
            PDF export.
          </p>
        </Card>
      ) : null}

      <Card>
        <h2 className="mb-3 font-medium">Function and classification</h2>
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
          <div className="mt-4 border-t pt-3">
            <div className="mb-2 text-xs uppercase tracking-wide text-slate-400">Attributes</div>
            <div className="flex flex-wrap gap-2">
              {cols.attributes.map((a) => (
                <span key={a} className="rounded-full bg-slate-100 px-3 py-1 text-xs text-slate-700">
                  {ATTRIBUTE_LABELS[a] ?? a}{attributeChipSuffix(a, cols)}
                </span>
              ))}
            </div>
          </div>
        )}
        {cols?.signatureRequired && (
          <p className="mt-3 rounded bg-amber-50 px-3 py-2 text-sm text-amber-800">
            This entry records a check or test and is not creditable until it is countersigned.
          </p>
        )}
      </Card>

      <Card>
        <h2 className="mb-2 font-medium">Sign-offs</h2>
        {entry.signatures.length === 0 ? (
          <p className="text-sm text-slate-500">No sign-offs yet.</p>
        ) : (
          <ul className="space-y-3">
            {entry.signatures.map((s, i) => (
              <li key={i} className="flex items-center justify-between gap-4 border-b pb-3 last:border-0">
                <div className="min-w-0 break-words text-sm">
                  <div className="font-medium">{ROLE_LABELS[s.signerRole] ?? s.signerRole}</div>
                  <div className="text-slate-500">
                    {s.signerName}
                    {s.signerLicense ? ` (${s.signerLicense})` : ""}
                    {s.signedPlace ? ` · at ${s.signedPlace}` : ""}
                    {" · "}
                    {s.signedAt}
                  </div>
                </div>
                {s.signatureImage && <img src={s.signatureImage} alt="signature" className="h-12 max-w-full flex-none rounded border bg-white" />}
              </li>
            ))}
          </ul>
        )}
      </Card>

      {canSign && (
        <Card>
          <h2 className="mb-2 font-medium">Countersign this entry</h2>
          {!mfaEnabled ? (
            <p className="text-sm text-slate-600">
              You must enable two-factor authentication before signing.{" "}
              <Link to="/account" className="font-medium text-ink underline">Set it up</Link>.
            </p>
          ) : (
            <div className="space-y-3">
              {signError && <Alert>{signError}</Alert>}
              <p className="rounded-md bg-slate-50 px-3 py-2 text-sm text-slate-700">
                Signing as <strong>{user?.name}</strong>
              </p>
              <Select label="Signing as" value={role} onChange={(e) => setRole(e.target.value)}>
                {capabilities.map((cap) => (
                  <option key={cap} value={cap}>{ROLE_LABELS[cap] ?? cap}</option>
                ))}
              </Select>
              <Field
                label="Place"
                value={signedPlace}
                onChange={(e) => setSignedPlace(e.target.value)}
                hint="Where you are signing (e.g. LSGG, the aerodrome or city)."
                required
              />
              <div>
                <div className="mb-1 flex items-center justify-between text-sm">
                  <span className="font-medium text-slate-700">Signature <span className="text-red-500">*</span></span>
                  <button
                    type="button"
                    className="text-xs text-slate-500 underline"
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
          <h2 className="mb-2 font-medium">Request a sign-off</h2>
          <p className="mb-3 text-sm text-slate-500">
            Generate a single-use link for an instructor or examiner who does not have an account — then share it or
            have them sign on this device.
          </p>
          <div className="space-y-3">
            {reqErr && <Alert>{reqErr}</Alert>}
            {reqLink ? (
              <>
                <input
                  readOnly
                  value={reqLink.url}
                  onFocus={(e) => e.target.select()}
                  className="w-full rounded-md border bg-slate-50 px-3 py-2 text-xs"
                />
                <div className="grid gap-2 sm:grid-cols-3">
                  <Button onClick={() => setReqEmailOpen((v) => !v)}>Share via email</Button>
                  <Button variant="ghost" onClick={copySignoffLink}>{reqCopied ? "Copied!" : "Copy link"}</Button>
                  <Button variant="ghost" onClick={signSignoffHere}>Sign on this device</Button>
                </div>
                {reqEmailOpen && (
                  <div className="space-y-2 rounded-md border bg-slate-50 p-3">
                    <Field label="Signer email" type="email" value={reqSignerEmail} onChange={(e) => setReqSignerEmail(e.target.value)} />
                    <Field label="Signer name (optional)" value={reqSignerName} onChange={(e) => setReqSignerName(e.target.value)} />
                    {reqEmailMsg && <p className="text-xs text-slate-600">{reqEmailMsg}</p>}
                    <Button onClick={sendReqEmail} disabled={reqEmailBusy || !reqSignerEmail.trim()}>
                      {reqEmailBusy ? "Sending..." : "Send email"}
                    </Button>
                  </div>
                )}
                <p className="text-xs text-slate-500">
                  The link covers this entry and expires in 72 hours. "Sign on this device" hands your device to the
                  instructor to sign now.
                </p>
              </>
            ) : (
              <>
                <Select label="Capacity" value={reqCapacity} onChange={(e) => setReqCapacity(e.target.value)}>
                  {["INSTRUCTOR", "EXAMINER", "SUPERVISING_PIC", "ATO", "DTO", "HOT", "AIRPORT", "OTHER"].map((cap) => (
                    <option key={cap} value={cap}>{ROLE_LABELS[cap] ?? cap}</option>
                  ))}
                </Select>
                <Button onClick={generateSignoffLink} disabled={requesting}>
                  {requesting ? "Generating..." : "Generate link"}
                </Button>
              </>
            )}
          </div>
        </Card>
      )}

      <Card>
        <h2 className="mb-2 font-medium">Change history</h2>
        <ul className="space-y-1 text-sm text-slate-600">
          {entry.history.map((h) => (
            <li key={h.version_no} className="break-words">
              v{h.version_no} &middot; {h.created_at}
              {h.change_reason ? `: ${h.change_reason}` : ""}
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

function Detail({ label, value }: { label: string; value: ReactNode }) {
  if (value === null || value === undefined || value === "") return null;
  return (
    <div className="min-w-0">
      <dt className="text-xs uppercase tracking-wide text-slate-400">{label}</dt>
      <dd className="mt-0.5 break-words text-sm text-slate-800">{value}</dd>
    </div>
  );
}
