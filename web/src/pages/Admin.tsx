import { useEffect, useState, type FormEvent } from "react";
import { useAuth } from "../auth";
import * as api from "../api";
import { Alert, Button, Card, Field } from "../components/ui";

/**
 * Administrator dashboard: a few database figures and one-click maintenance
 * actions. A signed-in user who is not yet an admin can become one here by
 * presenting the deployment's bootstrap token (the first-time setup).
 */
export function Admin() {
  const { user, refreshUser } = useAuth();
  const isAdmin = (user?.roles ?? []).includes("ADMIN");

  if (!isAdmin) return <Bootstrap onDone={refreshUser} />;
  return <Dashboard />;
}

function Bootstrap({ onDone }: { onDone: (u: api.SessionUser) => void }) {
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await api.adminBootstrap(token.trim());
      api.setToken(res.token);
      onDone(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not enable admin access.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-sm pt-6">
      <h1 className="mb-4 text-2xl font-medium tracking-[-0.02em] text-ink">Administrator access</h1>
      <Card>
        <form onSubmit={onSubmit} className="space-y-4">
          {error && <Alert>{error}</Alert>}
          <p className="text-sm text-slate-600">
            This area is for administrators. Enter the bootstrap token to grant your account admin
            access (this is the one-time setup).
          </p>
          <Field
            label="Bootstrap token"
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            required
          />
          <Button type="submit" disabled={busy || !token.trim()} className="w-full">
            {busy ? "Checking..." : "Enable admin access"}
          </Button>
        </form>
      </Card>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-lg border bg-surface p-4">
      <div className="text-2xl font-semibold">{value}</div>
      <div className="text-xs uppercase tracking-wide text-slate-500">{label}</div>
    </div>
  );
}

function Dashboard() {
  const [stats, setStats] = useState<api.AdminStats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [audit, setAudit] = useState<api.AuditVerification | null>(null);

  async function loadStats() {
    setLoading(true);
    try {
      setStats(await api.adminStats());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load stats.");
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    void loadStats();
  }, []);

  async function run(label: string, fn: () => Promise<string>) {
    setBusy(label);
    setResult(null);
    setError(null);
    try {
      setResult(await fn());
      await loadStats();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The action failed.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <h1 className="text-2xl font-medium tracking-[-0.02em] text-ink">Admin</h1>
      {error && <Alert>{error}</Alert>}
      {result && <p className="text-sm text-emerald-700">{result}</p>}

      <UsersCard />

      <Card>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-medium">Database</h2>
          <button type="button" onClick={loadStats} className="text-sm text-slate-500 underline">
            Refresh
          </button>
        </div>
        {loading || !stats ? (
          <p className="text-sm text-slate-500">Loading...</p>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Stat label="Database size" value={stats.databaseSize} />
            <Stat label="Flight entries" value={stats.entries} />
            <Stat label="Users" value={stats.users} />
            <Stat label="Aircraft" value={stats.aircraft} />
            <Stat label="Airports" value={stats.airports} />
          </div>
        )}
      </Card>

      <Card>
        <h2 className="mb-1 font-medium">Reference data</h2>
        <p className="mb-3 text-sm text-slate-500">
          Load the public datasets. Airports come from OurAirports (with coordinates, needed for night
          time and local-time conversion). Aircraft come from the configured dataset, if any. Aircraft
          types load the bundled ICAO list used to classify a registration's category.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            onClick={() => run("airports", async () => {
              const r = await api.adminImportAirports();
              return `Imported ${r.imported} airports.`;
            })}
            disabled={busy !== null}
          >
            {busy === "airports" ? "Importing airports..." : "Import airports"}
          </Button>
          <Button
            variant="ghost"
            onClick={() => run("aircraft", async () => {
              const r = await api.adminImportAircraft();
              return r.configured ? `Imported ${r.imported} aircraft.` : (r.message ?? "Nothing to import.");
            })}
            disabled={busy !== null}
          >
            {busy === "aircraft" ? "Importing aircraft..." : "Import aircraft"}
          </Button>
          <Button
            variant="ghost"
            onClick={() => run("icao-types", async () => {
              const r = await api.adminSeedIcaoTypes();
              return `Seeded ${r.seeded} aircraft types.`;
            })}
            disabled={busy !== null}
          >
            {busy === "icao-types" ? "Seeding aircraft types..." : "Seed aircraft types"}
          </Button>
          <Button
            variant="ghost"
            onClick={() => run("aircraft", async () => {
              const r = await api.adminSeedAircraft();
              return `Seeded ${r.seeded} aircraft.`;
            })}
            disabled={busy !== null}
          >
            {busy === "aircraft" ? "Seeding aircraft..." : "Seed aircraft register (CH)"}
          </Button>
          <Button
            variant="ghost"
            onClick={() => run("aircraft-eu", async () => {
              const r = await api.adminSeedAircraftEurope();
              return `Added ${r.seeded} new aircraft from the Europe register.`;
            })}
            disabled={busy !== null}
          >
            {busy === "aircraft-eu" ? "Seeding Europe..." : "Seed aircraft register (Europe)"}
          </Button>
          <Button
            variant="ghost"
            onClick={() => run("simulators", async () => {
              const r = await api.adminSeedSimulators();
              return `Seeded ${r.seeded} simulators.`;
            })}
            disabled={busy !== null}
          >
            {busy === "simulators" ? "Seeding simulators..." : "Seed simulators"}
          </Button>
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-slate-200 bg-surface px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 aria-disabled:pointer-events-none aria-disabled:opacity-60"
                 aria-disabled={busy !== null}>
            <input
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              disabled={busy !== null}
              onChange={async (e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (!file) return;
                const csv = await file.text();
                await run("balloon-groups", async () => {
                  const r = await api.adminApplyBalloonGroups(csv);
                  return `Updated balloon group on ${r.updated} aircraft.`;
                });
              }}
            />
            {busy === "balloon-groups" ? "Applying balloon groups..." : "Apply balloon groups (CSV)"}
          </label>
        </div>
      </Card>

      <Card>
        <h2 className="mb-1 font-medium">Integrity</h2>
        <p className="mb-3 text-sm text-slate-500">
          Full audit verification: the hash chain, every version's content hash, every signature against the
          signer's registered key or the platform attestation key, the entries' locked / deleted state against the
          ledger, and signed checkpoints (which detect a truncated ledger). When everything is intact a new signed
          checkpoint of the chain head is recorded; note the head below somewhere outside this system.
        </p>
        {audit && (
          <div className={`mb-3 rounded-md p-3 text-sm ${audit.valid ? "bg-emerald-50 text-emerald-900" : "bg-red-50 text-red-900"}`}>
            <div className="font-medium">
              {audit.valid ? "Audit trail intact" : `Audit trail BROKEN: ${audit.errors.length} problem(s)`}
              {" — "}
              {audit.records} ledger records, {audit.checked.versions} versions, {audit.checked.signatures} signatures, {audit.checked.checkpoints} checkpoints checked.
            </div>
            {audit.head && (
              <div className="mt-1 break-all font-mono text-xs">
                Chain head: #{audit.head.seq} {audit.head.recordHash}
              </div>
            )}
            {audit.errors.slice(0, 20).map((e, i) => (
              <div key={i} className="mt-1 text-xs">
                {e.kind}{e.seq !== undefined ? ` @#${e.seq}` : ""}{e.entryId ? ` (entry ${e.entryId})` : ""}: {e.detail}
              </div>
            ))}
            {audit.warnings.length > 0 && (
              <div className="mt-1 text-xs text-slate-600">{audit.warnings.length} warning(s), e.g. {audit.warnings[0]!.kind}: {audit.warnings[0]!.detail}</div>
            )}
          </div>
        )}
        <Button
          variant="ghost"
          onClick={() => run("audit", async () => {
            const r = await api.adminVerifyAudit();
            setAudit(r);
            return r.valid ? `Audit trail intact — ${r.records} records verified.` : "Audit verification found problems (see above).";
          })}
          disabled={busy !== null}
        >
          {busy === "audit" ? "Verifying..." : "Verify audit trail"}
        </Button>
      </Card>
    </div>
  );
}

/**
 * Customer-side overview: every user with their subscription state, trial
 * countdown, flight count, last activity and MFA status. Gated by a TOTP code
 * step-up: the caller is already an authenticated admin via the route guard,
 * but every load of this card re-prompts for the 6-digit code so the data
 * here is never visible from an idle, abandoned session.
 */
function UsersCard() {
  const [mfaCode, setMfaCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [users, setUsers] = useState<api.AdminUserRow[] | null>(null);
  const [q, setQ] = useState("");
  const [roleUser, setRoleUser] = useState<api.AdminUserRow | null>(null);

  async function load(e?: FormEvent) {
    if (e) e.preventDefault();
    if (!/^\d{6}$/.test(mfaCode)) {
      setErr("Enter the 6-digit code from your authenticator.");
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const { users } = await api.adminListUsers(mfaCode);
      setUsers(users);
      setMfaCode("");
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not load users.");
    } finally {
      setBusy(false);
    }
  }

  if (!users) {
    return (
      <Card>
        <h2 className="mb-2 font-medium">Users</h2>
        <p className="mb-3 text-sm text-slate-500">
          Confirm your 6-digit code to reveal the user list. Every load re-prompts.
        </p>
        {err && <Alert>{err}</Alert>}
        <form onSubmit={load} className="flex items-end gap-2">
          <Field
            label="Authenticator code"
            value={mfaCode}
            onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
            inputMode="numeric"
            placeholder="123456"
            autoComplete="one-time-code"
          />
          <Button type="submit" disabled={busy || mfaCode.length !== 6}>
            {busy ? "Verifying..." : "Show users"}
          </Button>
        </form>
      </Card>
    );
  }

  const filtered = users.filter(
    (u) =>
      !q ||
      (u.email ?? "").toLowerCase().includes(q.toLowerCase()) ||
      u.name.toLowerCase().includes(q.toLowerCase()),
  );

  const counts = users.reduce(
    (acc, u) => {
      acc[u.subscription.state] = (acc[u.subscription.state] ?? 0) + 1;
      return acc;
    },
    {} as Record<string, number>,
  );

  return (
    <Card>
      <div className="mb-3 flex items-center justify-between">
        <h2 className="font-medium">Users ({users.length})</h2>
        <button
          type="button"
          onClick={() => setUsers(null)}
          className="text-xs text-slate-500 underline"
        >
          Hide (require code again)
        </button>
      </div>
      <div className="mb-3 flex flex-wrap gap-2 text-xs">
        {[
          ["trialing", "amber"],
          ["active", "emerald"],
          ["past_due", "amber"],
          ["cancelled", "slate"],
          ["read_only", "rose"],
        ].map(([state, color]) => (
          <span
            key={state}
            className={`rounded-full px-2 py-0.5 font-medium bg-${color}-50 text-${color}-800`}
          >
            {state}: {counts[state] ?? 0}
          </span>
        ))}
      </div>
      <input
        type="search"
        placeholder="Filter by email or name..."
        className="mb-3 w-full rounded border border-slate-200 bg-surface px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand-400"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-2 py-2 text-left">Name / email</th>
              <th className="px-2 py-2 text-left">State</th>
              <th className="px-2 py-2 text-right">Trial ends</th>
              <th className="px-2 py-2 text-right">Flights</th>
              <th className="px-2 py-2 text-right">Last login</th>
              <th className="px-2 py-2 text-center">MFA</th>
              <th className="px-2 py-2 text-center">Email ✓</th>
              <th className="px-2 py-2 text-left">Roles / certificates</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((u) => (
              <tr key={u.id} className="border-t border-slate-100">
                <td className="px-2 py-2">
                  <div className="font-medium">{u.name}</div>
                  <div className="text-xs text-slate-500">{u.email}</div>
                </td>
                <td className="px-2 py-2"><StateChip state={u.subscription.state} /></td>
                <td className="px-2 py-2 text-right tabular-nums text-xs">
                  {u.subscription.trialEndsAt ? u.subscription.trialEndsAt.slice(0, 10) : "—"}
                </td>
                <td className="px-2 py-2 text-right tabular-nums">{u.flightCount}</td>
                <td className="px-2 py-2 text-right text-xs text-slate-500">
                  {u.lastLoginAt ? u.lastLoginAt.slice(0, 10) : "—"}
                </td>
                <td className="px-2 py-2 text-center">{u.mfaEnabled ? "✓" : ""}</td>
                <td className="px-2 py-2 text-center">{u.emailVerified ? "✓" : ""}</td>
                <td className="px-2 py-2 text-xs">
                  <div>{u.roles.join(", ")}</div>
                  {(u.instructorCertificate || u.examinerCertificate) && (
                    <div className="text-slate-500">
                      {u.instructorCertificate ? `FI cert ${u.instructorCertificate}` : ""}
                      {u.instructorCertificate && u.examinerCertificate ? " · " : ""}
                      {u.examinerCertificate ? `FE cert ${u.examinerCertificate}` : ""}
                    </div>
                  )}
                  <button type="button" className="text-brand-700 underline" onClick={() => setRoleUser(u)}>
                    Signer roles...
                  </button>
                </td>
              </tr>
            ))}
            {filtered.length === 0 && (
              <tr>
                <td colSpan={8} className="px-2 py-6 text-center text-slate-400">
                  No users match.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {roleUser && (
        <SignerRolePanel
          user={roleUser}
          onClose={() => setRoleUser(null)}
          onChanged={(roles) => {
            setUsers((prev) => (prev ? prev.map((u) => (u.id === roleUser.id ? { ...u, roles } : u)) : prev));
            setRoleUser((prev) => (prev ? { ...prev, roles } : prev));
          }}
        />
      )}
    </Card>
  );
}

/**
 * Grant or revoke a signer role (decision 1). The admin checks the person's
 * certificate first; INSTRUCTOR / EXAMINER use the certificate number on the
 * profile, organisational roles need the approval reference. Every change is
 * recorded in the append-only role log and needs a fresh authenticator code.
 */
function SignerRolePanel({
  user,
  onClose,
  onChanged,
}: {
  user: api.AdminUserRow;
  onClose: () => void;
  onChanged: (roles: string[]) => void;
}) {
  const [role, setRole] = useState<string>("INSTRUCTOR");
  const [certificate, setCertificate] = useState("");
  const [reason, setReason] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const profileCert = role === "INSTRUCTOR" ? user.instructorCertificate : role === "EXAMINER" ? user.examinerCertificate : null;
  const holds = user.roles.includes(role);

  async function change(action: "grantRole" | "revokeRole") {
    setErr(null);
    setMsg(null);
    setBusy(true);
    try {
      const r = await api.adminChangeSignerRole(code, {
        action,
        userId: user.id,
        role,
        ...(certificate.trim() ? { certificate: certificate.trim() } : {}),
        ...(reason.trim() ? { reason: reason.trim() } : {}),
      });
      onChanged(r.roles);
      setMsg(action === "grantRole" ? `${role} granted.` : `${role} revoked.`);
      setCode("");
    } catch (e) {
      setErr(e instanceof Error ? e.message : "The change failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-4 space-y-3 rounded-md border bg-slate-50 p-3 text-sm">
      <div className="flex items-center justify-between">
        <div className="font-medium">Signer roles for {user.name} ({user.email ?? "no email"})</div>
        <button type="button" className="text-xs text-slate-500 underline" onClick={onClose}>Close</button>
      </div>
      <div className="text-xs text-slate-600">Current roles: {user.roles.join(", ") || "none"}</div>
      {err && <Alert>{err}</Alert>}
      {msg && <p className="text-xs text-emerald-700">{msg}</p>}
      <label className="block text-sm">
        <span className="mb-1 block font-medium text-slate-700">Role</span>
        <select className="w-full rounded border border-slate-200 bg-surface px-2 py-1.5" value={role} onChange={(e) => setRole(e.target.value)}>
          {api.SIGNER_ROLES.map((r) => (
            <option key={r} value={r}>{r}</option>
          ))}
        </select>
      </label>
      {role === "INSTRUCTOR" || role === "EXAMINER" ? (
        <p className="text-xs text-slate-600">
          Certificate on the profile: <strong>{profileCert ?? "none"}</strong>. Check it against the licence before granting.
        </p>
      ) : (
        <Field label="Approval / certificate reference checked" value={certificate} onChange={(e) => setCertificate(e.target.value)} />
      )}
      <Field label="Note (optional)" value={reason} onChange={(e) => setReason(e.target.value)} />
      <Field
        label="Authenticator code"
        value={code}
        onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
        inputMode="numeric"
        autoComplete="one-time-code"
      />
      <div className="flex gap-2">
        <Button onClick={() => change("grantRole")} disabled={busy || code.length !== 6 || holds}>Grant</Button>
        <Button variant="ghost" onClick={() => change("revokeRole")} disabled={busy || code.length !== 6 || !holds}>Revoke</Button>
      </div>
    </div>
  );
}

function StateChip({ state }: { state: api.SubscriptionState }) {
  const map: Record<api.SubscriptionState, string> = {
    trialing: "bg-amber-50 text-amber-800",
    active: "bg-emerald-50 text-emerald-800",
    past_due: "bg-amber-100 text-amber-900",
    cancelled: "bg-slate-100 text-slate-700",
    read_only: "bg-rose-50 text-rose-800",
  };
  return <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${map[state]}`}>{state}</span>;
}
