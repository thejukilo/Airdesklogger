import { useState } from "react";
import { useNavigate } from "react-router-dom";
import * as api from "../api";
import { Alert, Button, Field, Select } from "./ui";

export const CAPACITY_LABELS: Record<string, string> = {
  INSTRUCTOR: "Instructor",
  EXAMINER: "Examiner",
  SUPERVISING_PIC: "Supervising PIC (for PICUS)",
  ATO: "ATO",
  DTO: "DTO",
  HOT: "Head of training",
  AIRPORT: "Airport",
  OTHER: "Other",
};

/**
 * Ask one instructor/examiner to countersign one or more entries.
 *
 *   - By email: a single-use link goes to the signer's email address. The link
 *     is never shown here, so only the signer can use it.
 *   - In person: opens the signing page on this device for 15 minutes; the
 *     instructor types their name and licence and draws their signature.
 */
export function SignoffRequestForm({
  entryIds,
  onDone,
  onCancel,
}: {
  entryIds: string[];
  onDone?: () => void;
  onCancel?: () => void;
}) {
  const navigate = useNavigate();
  const [capacity, setCapacity] = useState("INSTRUCTOR");
  const [signerName, setSignerName] = useState("");
  const [signerEmail, setSignerEmail] = useState("");
  const [busy, setBusy] = useState<"email" | "inPerson" | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);

  const ready = signerName.trim().length > 0 && /\S+@\S+\.\S+/.test(signerEmail.trim()) && busy === null;

  async function submit(inPerson: boolean) {
    setErr(null);
    setSent(null);
    setBusy(inPerson ? "inPerson" : "email");
    try {
      const input = { signerName: signerName.trim(), signerEmail: signerEmail.trim(), capacity, inPerson };
      const r = entryIds.length === 1 ? await api.requestSignoff(entryIds[0]!, input) : await api.requestSignoffBatch({ ...input, entryIds });
      if (inPerson) {
        if (!r.handle) throw new Error("Could not open the signing page.");
        onDone?.();
        navigate(`/sign/${r.handle}`);
        return;
      }
      setSent(
        r.emailed
          ? `Sent to ${signerEmail.trim()}. The link covers ${r.entryCount} ${r.entryCount === 1 ? "entry" : "entries"} and expires in 72 hours.`
          : r.emailConfigured
            ? "The email could not be sent. Try again, or have the instructor sign in person."
            : "Email isn't set up on the server. Have the instructor sign in person instead.",
      );
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not create the sign-off request.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-3">
      {err && <Alert>{err}</Alert>}
      {sent && <p className="rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{sent}</p>}
      <Select label="Capacity" value={capacity} onChange={(e) => setCapacity(e.target.value)}>
        {Object.entries(CAPACITY_LABELS).map(([v, l]) => (
          <option key={v} value={v}>{l}</option>
        ))}
      </Select>
      <Field label="Signer name" value={signerName} onChange={(e) => setSignerName(e.target.value)} required />
      <Field
        label="Signer email"
        type="email"
        value={signerEmail}
        onChange={(e) => setSignerEmail(e.target.value)}
        hint="The instructor's own address. The signing link is sent only there."
        required
      />
      <div className="grid gap-2 sm:grid-cols-2">
        <Button onClick={() => submit(false)} disabled={!ready}>
          {busy === "email" ? "Sending..." : "Send by email"}
        </Button>
        <Button variant="ghost" onClick={() => submit(true)} disabled={!ready}>
          {busy === "inPerson" ? "Opening..." : "Sign in person on this device"}
        </Button>
      </div>
      <p className="text-xs text-slate-500">
        In-person signing opens the signing page here for 15 minutes. Editing an entry later withdraws any open
        request and removes an existing sign-off.
      </p>
      {onCancel && (
        <div className="flex justify-end">
          <Button variant="ghost" onClick={onCancel} disabled={busy !== null}>Close</Button>
        </div>
      )}
    </div>
  );
}
