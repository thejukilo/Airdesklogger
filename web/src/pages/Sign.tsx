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
    <div className="min-h-screen bg-paper text-ink">
      {/* Same night strip as the app header, so a signer opening the link from
          an email sees the product, not a bare form. */}
      <header className="ak-night safe-top bg-night">
        <div className="mx-auto flex h-14 max-w-2xl items-center justify-between gap-3 px-4">
          <Logo tone="dark" markClassName="h-7 w-7" textClassName="text-lg" />
          <span className="text-[13px] text-[#c3cbd8]">Countersignature</span>
        </div>
      </header>
      <main className="mx-auto max-w-2xl space-y-4 px-4 pb-16 pt-6 sm:pt-8">
        {data && !done && (
          <div className="pb-1">
            <h1 className="text-2xl font-medium tracking-[-0.02em] text-ink">
              Countersign {data.entries.length === 1 ? "a flight" : `${data.entries.length} flights`}
            </h1>
            <p className="mt-1 text-[13px] text-ink-2">
              Requested by {data.holderName || "a pilot"} · as {CAPACITY_LABELS[data.capacity] ?? data.capacity}
            </p>
          </div>
        )}

        {loading && <p className="text-sm text-ink-2">Loading…</p>}
        {error && <Alert>{error}</Alert>}

        {done ? (
          <Card>
            <h1 className="mb-2 text-xl font-medium tracking-[-0.02em] text-ink">Signed</h1>
            <p className="text-sm text-ink-2">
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
              <p className="text-sm text-ink-2">
                Please review every detail below. One signature applies to{" "}
                {count === 1 ? "the entry" : "all open entries"} exactly as shown.
              </p>

              {data.entries.map((e) => (
                <Card key={e.id}>
                  {e.stale && <Alert>This entry was changed after the sign-off was requested and can no longer be signed here.</Alert>}
                  {(e.signed || e.locked) && (
                    <p className="mb-2"><span className="rounded-[3px] border border-green-200 bg-green-100 px-1.5 py-px font-mono text-[11px] text-green-700">Already signed</span></p>
                  )}
                  <EntryContentSummary content={e.content} />
                </Card>
              ))}

              {count > 0 && (
                <Card>
                  <div className="space-y-3">
                    {signError && <Alert>{signError}</Alert>}
                    <label className="flex items-start gap-2 text-sm text-ink">
                      <input type="checkbox" className="mt-1" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} />
                      <span>I have reviewed the {count === 1 ? "entry" : `${count} entries`} above and confirm {count === 1 ? "it" : "them"} as {CAPACITY_LABELS[data.capacity] ?? data.capacity}.</span>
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
                      <div className="space-y-2 rounded-md border border-rule bg-paper-2 p-3">
                        <p className="text-xs text-ink-2">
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
                    <p className="text-xs leading-relaxed text-ink-2">
                      Signing permanently locks {count === 1 ? "the entry" : `all ${count} entries`}. Your name, licence,
                      place, drawn signature and the time, network address and approximate location of this signing are
                      recorded and sealed by Airdeck Log, so the signed entry cannot be changed afterwards.
                    </p>
                    <Button variant="signal" onClick={submit} disabled={!canSubmit} className="w-full sm:w-auto">
                      {signing ? "Signing..." : count === 1 ? "Sign and lock" : `Sign and lock all ${count}`}
                    </Button>
                  </div>
                </Card>
              )}
            </>
          )
        )}
      </main>
    </div>
  );
}
