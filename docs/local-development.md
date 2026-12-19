# Local development and manual testing

Runs the whole app on your machine: PostgreSQL, the API (the same `api/` handlers
Vercel runs), the web app, and a mail catcher so every emailed link (verification,
password reset, sign-off requests, signing codes) can be opened locally.

## Prerequisites

- Node.js 22
- PostgreSQL 14+ running locally, with a role and database matching
  `scripts/dev/dev.env` (default `postgresql://dev:dev@localhost:5432/airdeck_dev`):

  ```bash
  sudo -u postgres psql -c "CREATE ROLE dev LOGIN SUPERUSER PASSWORD 'dev';" \
                        -c "CREATE DATABASE airdeck_dev OWNER dev;"
  ```

## First run

```bash
npm ci
# optional, for realistic routes: the full OurAirports list (~12 MB)
mkdir -p .dev && curl -fsSL -o .dev/airports.csv https://davidmegginson.github.io/ourairports-data/airports.csv
npm run dev:setup      # migrate, load reference data, create test accounts
```

Then, in two terminals:

```bash
npm run dev:api        # API on :3000, mail catcher (SMTP :1025)
npm run dev:web        # web app on http://localhost:5173
```

| What | Where |
|---|---|
| Web app | http://localhost:5173 |
| Dev inbox (all mail the app sends) | http://localhost:3000/__dev/mail |
| Current MFA codes of the test accounts | `npm run dev:totp` (or `npm run dev:totp -- --watch`) |

## Test accounts

Password for all: `Airdeck-dev-2026!`

| Account | Purpose |
|---|---|
| `pilot@dev.local` | Logbook holder (no MFA). Log flights, request sign-offs, export. |
| `instructor@dev.local` | Admin-verified instructor with MFA. Signs in-app when a request is addressed to this email. |
| `admin@dev.local` | Administrator with MFA. Admin area: grant/revoke signer roles, run the audit integrity check. |

MFA codes are single-use: after using one, wait for the next 30-second code.

## Things worth trying

1. **Night time outside Europe** — log YSSY→YSCN 22:00–23:00Z on a June day
   (08:00 local): 0 night minutes, day landing. KLAX→KSNA 01:00–02:00Z in June: 0.
2. **Sign-off by email (no account needed)** — as the pilot, request a sign-off
   for any email address. The pilot never sees the link; open it from the dev
   inbox, review the full entry, draw a signature and sign.
3. **In-person sign-off** — choose "in person" when requesting; the signing page
   opens on the same device. With `SIGNOFF_INPERSON_OTP=true` in
   `scripts/dev/dev.env`, a one-time code is emailed to the instructor first.
4. **Signed entries** — try deleting a signed entry (refused) or amending it
   (allowed, always logged in the change log, signature marked superseded).
5. **Export** — the PDF shows how each signature was confirmed, flags
   same-party suspicions, and prints the audit chain head in the change log.
6. **Admin** — log in as admin, open the admin area (MFA code prompt), grant the
   EXAMINER role to an account, run the integrity check.

## Resetting

```bash
sudo -u postgres psql -c "DROP DATABASE airdeck_dev;" -c "CREATE DATABASE airdeck_dev OWNER dev;"
rm -f .dev/totp.json && npm run dev:setup
```

The files in `scripts/dev/` and `.dev/` are for local development only and are
never deployed (Vercel deploys `api/` and the built web app).
