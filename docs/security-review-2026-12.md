# Security and compliance review — December 2026

Summary of the findings of the December 2026 code review and how each was fixed.
Requirement references: AMC1 FCL.050, FCL.010, FOCA GM/INFO "Accepted Logbook
Formats" (§x.y) and FOCA GM/INFO "Logging of Flight Time" (LoFT).

## Before deploying — required configuration

| Variable | Why |
|---|---|
| `DATABASE_CA_CERT` (or `PGSSLROOTCERT`) | The database TLS certificate is now verified. Set it to the Supabase CA certificate (Dashboard → Database → SSL), or the app cannot connect. |
| `APP_BASE_URL` | Required in production; email links are never built from the request's Host header. |
| `CRON_SECRET` | Required in production; cron endpoints refuse requests without it. |
| `ADMIN_BOOTSTRAP_TOKEN` | Optional. Only works while no admin exists, only via the `X-Admin-Bootstrap` header, min. 16 characters. |
| `PLATFORM_ATTESTATION_KEY`, `AUDIT_CHECKPOINT_KEY` | Optional (Ed25519 seed hex or PKCS#8 PEM); derived from `AUTH_SIGNING_MASTER_KEY` if unset. Set explicitly to rotate independently. |
| `SIGNOFF_INPERSON_OTP` | Optional, default off. `true` requires an emailed one-time code for in-person sign-offs. |
| `VITE_GOOGLE_MAPS_API_KEY` | Build-time; the key is no longer hard-coded. **Rotate the old key** — it is in the git history. |

Other operational notes:
- `npm run migrate` upgrades an existing database in place (tested twice in a row
  on a database created by the previous version; existing signatures still verify).
  Open sign-off requests created before the upgrade are withdrawn and must be re-sent.
- Existing sessions stay valid at deploy; they are revoked at the next password
  reset, MFA change, role change or "log out everywhere".
- Signer roles: existing INSTRUCTOR/EXAMINER roles stay, but new ones are only
  granted by an admin (Admin → users → grant role). Typing a certificate number no
  longer grants a role; changing it revokes the matching role.
- The production database has four unused legacy tables (`flights`, `flight_legs`,
  `flight_revisions`, `flight_signatures`). RLS is enabled on them by the migration;
  check whether they contain data and drop them once confirmed obsolete.
- `docs/database-roles.sql` creates a least-privilege application role (no
  TRUNCATE/DDL, cannot disable triggers). Recommended for production.

## Fixed findings

### Signatures and record integrity (FOCA §2.3, §2.4)
- Signer roles are granted by an administrator only (audit-logged in `role_changes`);
  a self-typed certificate no longer makes anyone an instructor/examiner.
- External signers need no account (FOCA §2.4.3 accepts an on-screen drawn
  signature), but: the link is only emailed to the signer, never shown to the
  holder; the holder's own email is refused; in-person signing uses a short-lived
  single-use handle (optional emailed code).
- Signatures are bound to the exact version the signer reviewed (full content
  shown, content hash echoed back), and seal signer name, licence, email, place,
  signature image and signing evidence (IP, device, approximate location, method,
  time). Account signers use their own key; others a platform attestation key —
  no more throwaway keys. Verification never trusts a key stored with the signature.
- Same-party suspicion (holder's network, email or domain) is recorded with the sealed signing evidence (`same_party_suspected`) for disputes and admin review. It is not shown to the pilot or printed in the PDF (owner decision: alarming for normal users).
- Signed entries cannot be deleted; amending a signed entry is always logged and
  marks the signature superseded; after 48 h time may only be reduced (§2.3.5).
- Database: triggers enforce append-only versions/signatures/ledger and valid
  entry state transitions; TRUNCATE is forbidden; RLS on every table, no access
  for Supabase API roles; the `wipe-all-entries` endpoint is removed.
- The integrity check recomputes content hashes, re-verifies signatures, compares
  head state with the ledger and records signed checkpoints (admin + daily cron);
  the PDF prints the chain head.

### Authentication and accounts
- Sessions revocable (token version) on password reset, MFA/role change, deletion, logout-all; roles read from the database.
- Rate limiting and lockout on login, MFA, reset, verification, registration, signing and the public sign-off page; TOTP codes single-use.
- Changing or disabling MFA requires the password and a current code.
- Bootstrap token hardened; all admin endpoints require a fresh MFA step-up.
- Verification tokens hashed, expiring, never returned by the API; no account enumeration.
- Database TLS verified; cron fails closed; no internal errors leaked; correct client IP; encrypted secrets bound to their user (AES-GCM AAD).

### Flight-time rules and export (AMC1 FCL.050, FCL.010, LoFT)
- Night: sun > 6° below the horizon at the aircraft's position along the route, every minute; correct worldwide (previously e.g. Sydney 08:00 local counted as night).
- Local times converted to true UTC before any computation; entries without a known time zone must be in UTC.
- Engine class and single/multi-pilot from the aircraft database, not the client.
- PICUS/co-pilot only on multi-pilot aircraft; supervising instructor logs no time; safety pilot logs time in control; IFR validated; solo requires countersignature; landings per leg.
- Export: correct brought-forward totals for periods, EXTRACT marking for partial exports, opening totals from paper logbooks, combined totals, FSTD page totals and instruction field, continuous page numbers, chronological order, available to read-only accounts.

### Imports, billing, frontend
- Imports cannot overwrite the shared aircraft table; idempotent under concurrency; FSTD duplicates detected; input size caps.
- Stripe: state reconciled from Stripe (no event-order issues), unpaid/incomplete are read-only, past-due grace enforced, checkout race fixed.
- Unauthenticated `api/logbook-pdf` removed; Leaflet bundled (no unpkg in CSP); Maps key from env; import tokens expire.
- Dependencies upgraded (nodemailer 10, zod 4, react-router 7, pdfjs 6): `npm audit --omit=dev` reports 0 vulnerabilities. Remaining advisories are in dev-only tooling (vitest/Vite/Capacitor CLI).

## Verification
- `npm run typecheck` clean, `npm run build:web` passes.
- 390 tests pass against PostgreSQL 16, including new integration tests for signing, integrity, imports, auth hardening and export.
- End-to-end smoke test against the local stack (see `docs/local-development.md`).
