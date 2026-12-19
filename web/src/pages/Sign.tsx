import { useEffect, useRef, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { Capacitor } from "@capacitor/core";
import * as api from "../api";
import { Alert, Button, Card, Field } from "../components/ui";
import { SignaturePad, type SignaturePadHandle } from "../components/SignaturePad";
import { EntryContentSummary } from "../components/EntryContentSummary";
import { Logo } from "../components/Logo";
import { CAPACITY_LABELS } from "../components/SignoffRequestForm";

// Letters, digits and the separators real licence/certificate numbers use,
// e.g. "CH.FCL.12345", "FI(A) 1234", "CRI(SPA)/TRI(H) CH-567", "DE.FCL.0815,A".
const LICENCE = /^[A-Za-z0-9\-./()',:+ ]{1,40}$/;

/**
 * Signing page for an instructor or examiner without an account: opened from
 * the emailed single-use link, or in person on the pilot's device through a
 * short-lived handle. The signer reviews the full content of every entry, types
 * their name and licence, gives the place and draws their signature. The server
 * stores a platform-attested, email-confirmed signature bound to exactly the
 * versions shown here (their content hashes are sent back with the signature).
 */
export function Sign() {
  const { token = "" } = useParams();
  const navigate = useNavigate();
  const [data, setData] = useState<api.PublicSignoff | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [done, setDone] = useState(false);

  const pad = useRef<SignaturePadHandle>(null);
  const [name, setName] = useState("");
  const [license, setLicense] = useState("");
  const [place, setPlace] = useState("");
  const [reviewed, setReviewed] = useState(false);
  // True once the signer has put pen to canvas. Kept in state because
  // SignaturePad does not re-render its parent on draw.
  const [hasSignature, setHasSignature] = useState(false);
  const [signError, setSignError] = useState<string | null>(null);
  const [signing, setSigning] = useState(false);
  // Optional one-time code (server flag SIGNOFF_INPERSON_OTP).
  const [codeEmail, setCodeEmail] = useState("");
  const [code, setCode] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [codeBusy, setCodeBusy] = useState(false);

  useEffect(() => {
    api
      .getSignoffPublic(token)
      .then((d) => {
        setData(d);
        setName(d.signerName);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "This link is not valid."))
      .finally(() => setLoading(false));
  }, [token]);

  const signable = (data?.entries ?? []).filter((e) => !e.signed && !e.locked && !e.stale);
  const licenceOk = LICENCE.test(license.trim());
  const canSubmit =
    signable.length > 0 &&
    reviewed &&
    name.trim().length > 0 &&
    licenceOk &&
    place.trim().length > 0 &&
    hasSignature &&
    (!data?.otpRequired || /^\d{6}$/.test(code)) &&
    !signing;

  async function sendCode() {
    setSignError(null);
    setCodeBusy(true);
    try {
      await api.sendSignoffCode(token, codeEmail.trim());
      setCodeSent(true);
    } catch (e) {
      setSignError(e instanceof Error ? e.message : "Could not send the code.");
    } finally {
      setCodeBusy(false);
    }
  }

  async function submit() {
    setSignError(null);
    if (!hasSignature || pad.current?.isEmpty()) {
      setSignError("Please draw your signature.");
      return;
    }
    setSigning(true);
    try {
      await api.submitSignoffPublic(token, {
        signerName: name.trim(),
        signerLicense: license.trim(),
        signedPlace: place.trim(),
        signatureImage: pad.current!.toDataURL(),
        entries: signable.map((e) => ({ entryId: e.id, contentHash: e.contentHash })),
        ...(data?.otpRequired ? { code } : {}),
      });
      setDone(true);
      setCode("");
    } catch (err) {
      setSignError(err instanceof Error ? err.message : "Could not sign.");
    } finally {
      setSigning(false);
    }
  }

  const count = signable.length;
  return (
    <div className="min-h-screen bg-slate-50 px-4 py-8 text-ink">
      <div className="mx-auto max-w-2xl space-y-4">
        <div className="flex items-center gap-3">
          <Logo markClassName="h-8 w-8" textClassName="text-base" />
          <span className="text-sm font-medium text-slate-400">Sign-off</span>
        </div>

        {loading && <p className="text-sm text-slate-500">Loading...</p>}
        {error && <Alert>{error}</Alert>}

        {done ? (
          <Card>
            <p className="text-sm text-emerald-700">
              Thank you. {count > 1 ? `All ${count} entries have been signed` : "The entry has been signed"} and locked.{" "}
              {data?.inPerson ? "Please hand the device back to the pilot." : "You can close this page."}
            </p>
            {data?.inPerson && Capacitor.isNativePlatform() && (
              <div className="mt-3">
                <Button onClick={() => navigate("/logbook")}>Back to the logbook</Button>
              </div>
            )}
          </Card>
        ) : (
          data && (
            <>
              <Card>
                <p className="text-sm text-slate-600">
                  {data.holderName || "A pilot"} asks you to countersign{" "}
                  {data.entries.length === 1 ? "this flight" : <strong>{data.entries.length} flights</strong>} as{" "}
                  <strong>{CAPACITY_LABELS[data.capacity] ?? data.capacity}</strong>. Please review every detail below.
                  One signature applies to {count === 1 ? "the entry" : "all open entries"} exactly as shown.
                </p>
              </Card>

              {data.entries.map((e) => (
                <Card key={e.id}>
                  {e.stale && <Alert>This entry was changed after the sign-off was requested and can no longer be signed here.</Alert>}
                  {(e.signed || e.locked) && <p className="mb-2 text-xs font-medium text-emerald-700">Already signed.</p>}
                  <EntryContentSummary content={e.content} />
                </Card>
              ))}

              {count > 0 && (
                <Card>
                  <div className="space-y-3">
                    {signError && <Alert>{signError}</Alert>}
                    <label className="flex items-start gap-2 text-sm text-slate-700">
                      <input type="checkbox" className="mt-1" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} />
                      <span>I have reviewed the {count === 1 ? "entry" : `${count} entries`} above and confirm them as {CAPACITY_LABELS[data.capacity] ?? data.capacity}.</span>
                    </label>
                    <Field label="Your full name" value={name} onChange={(e) => setName(e.target.value)} required />
                    <Field
                      label="Licence / certificate number"
                      value={license}
                      onChange={(e) => setLicense(e.target.value)}
                      {...(license && !licenceOk ? { hint: "Use letters, digits, spaces and - . / ( ) , : + (max 40)." } : {})}
                      required
                    />
                    <Field label="Place" value={place} onChange={(e) => setPlace(e.target.value)} hint="Where you are signing (e.g. LSGG, the aerodrome or city)." required />
                    {data.otpRequired && (
                      <div className="space-y-2 rounded-md border bg-slate-50 p-3">
                        <p className="text-xs text-slate-600">
                          Enter the email address the pilot requested the sign-off from. A 6-digit code will be sent there.
                        </p>
                        <Field label="Your email" type="email" value={codeEmail} onChange={(e) => setCodeEmail(e.target.value)} />
                        <Button variant="ghost" onClick={sendCode} disabled={codeBusy || !codeEmail.trim()}>
                          {codeBusy ? "Sending..." : codeSent ? "Send a new code" : "Send code"}
                        </Button>
                        {codeSent && (
                          <Field
                            label="Code from the email"
                            value={code}
                            onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                            inputMode="numeric"
                            autoComplete="one-time-code"
                          />
                        )}
                      </div>
                    )}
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
                    <p className="text-xs text-slate-500">
                      Signing permanently locks {count === 1 ? "the entry" : `all ${count} entries`}. Your name, licence,
                      place, drawn signature and the time, network address and approximate location of this signing are
                      recorded and sealed by Airdeck Log (a platform-attested{data.inPerson ? "" : ", email-confirmed"} signature).
                    </p>
                    <Button onClick={submit} disabled={!canSubmit}>
                      {signing ? "Signing..." : count === 1 ? "Sign and lock" : `Sign and lock all ${count}`}
                    </Button>
                  </div>
                </Card>
              )}
            </>
          )
        )}
      </div>
    </div>
  );
}
