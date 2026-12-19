# Airdeck Logger

Airdeck Logger is the backend for a digital flight crew logbook that records flying time the way EASA expects it to be recorded. It is built around the logbook format described in AMC1 to FCL.050 (the Acceptable Means of Compliance for the recording of flight time under Part-FCL), and the parts of the regulation that are easy to get wrong have been written as small, testable pieces of logic rather than left to the user interface.

This repository contains the compliance core: the data model, the validation rules, the tamper-evident audit trail, the cryptographic sign-off, and the PDF generator that reproduces the traditional paper layout. It does not yet contain the HTTP API or the web, iOS and Android clients. Those sit on top of this core and are intentionally kept separate so the rules below can be reviewed and tested in isolation.

The stack is TypeScript on Node, with PostgreSQL for storage. It is designed to deploy on Vercel, so the database access is connection-pool friendly and the PDF engine is pure JavaScript with no native binaries.

## Why this exists, and what it does not claim

A logbook application can only ever be one part of regulatory compliance. The pilot still has to enter truthful data, the training organisation still has to supervise sign-off, and the competent authority still has to be satisfied with the operator's procedures. What software can do, and what this code does, is make the recording rules enforceable rather than advisory: times are stored in one timezone and one unit, history cannot be quietly rewritten, and a signed entry cannot be edited afterwards.

We have tried to be conservative. Where the regulation is precise (the thirty minute gap, the return to the departure point, the requirement to record in UTC) the code enforces it strictly and rejects input that does not comply. Where a judgement call belongs to a human (whether a flight was genuinely conducted under supervision, for example) the code records the claim and the countersignature but does not pretend to verify the airmanship behind it.

## The twelve columns

EASA describes the logbook as a fixed table. Every value the system stores maps onto one of these twelve columns or one of their sub-fields. The mapping lives in `src/domain/columns.ts` and is treated as the single source of truth, so the database schema, the validation, the page totals and the PDF all derive their column identities from the same place and cannot drift apart.

1. Date of the flight, in UTC, shown as dd/mm/yyyy.
2. Departure: place and time (UTC).
3. Arrival: place and time (UTC).
4. Aircraft: make, model and variant, plus registration.
5. Single-pilot time, split into single-engine and multi-engine.
6. Multi-pilot time.
7. Total time of flight.
8. Name of the pilot in command (or SELF).
9. Landings, split into day and night.
10. Operational condition time: night and IFR.
11. Pilot function time: PIC, co-pilot, dual and instructor.
12. Remarks and endorsements.

## Design decisions that affect compliance

A few choices run through the whole codebase and are worth stating plainly, because a reviewer will want to know they were deliberate.

**Time is UTC, always.** There is no setting for local time. A timestamp entering the domain has to be expressed in UTC by the caller. A string carrying a non-zero offset such as `+02:00`, or one with no timezone at all, is treated as ambiguous local time and rejected outright rather than guessed at. The enforcement lives in `src/domain/time.ts` and the database columns are `timestamptz`.

**Durations are whole minutes, never floating point.** Every duration is stored and summed as an integer number of minutes, and only formatted to HH:MM for display. This means the page-by-page totals are exact and a logbook with thousands of entries cannot drift by a minute through accumulated rounding. See `src/domain/duration.ts`.

**History is appended, not overwritten.** Correcting an entry creates a new immutable version. The previous version stays exactly as it was. On top of that, every change to any entry across the whole logbook is written to a single hash-chained ledger, so the order and content of changes can be proven later. This is described in more detail below.

## Project layout

```
src/
  domain/        Pure compliance logic. No database, no I/O. This is the part to read first.
    columns.ts       The twelve-column matrix, used as the single source of truth.
    attributes.ts    Structured FOCA entry attributes and the sign-off subset.
    icao.ts          ICAO location-indicator format and the no-location indicator.
    time.ts          UTC storage, with local-time entry parsing and date handling.
    duration.ts      Integer-minute durations and HH:MM formatting.
    types.ts         Core domain types for an entry, its legs and its function time.
    multiFlight.ts   The rule for combining several flights into one entry.
    functionTime.ts  PIC, co-pilot, dual, instructor, and the PICUS/SPIC countersign rules.
    crew.ts          The augmented-crew time share (two thirds / one half).
    validation.ts    Derives the twelve column values and checks the cross-column invariants.
    hashChain.ts     The tamper-evident append-only ledger.
    signature.ts     Ed25519 sign-off and verification.
    totals.ts        Page-by-page totals with brought-forward and carried-forward.
  db/
    schema.sql       Tables, constraints and the immutability triggers.
    pool.ts          PostgreSQL connection pool, sized for serverless.
    migrate.ts       Applies the schema.
    seedAirports.ts  Loads the airport reference data (built-in set or OurAirports CSV).
    repository.ts    Create, amend and sign operations, each writing a ledger record.
    authRepository.ts Accounts, MFA secrets and the security log.
    exportRepository.ts Assembles entries, sign-offs and change log for an export.
    referenceRepository.ts Airports, aircraft and FSTD devices, with lookups.
  pdf/
    logbook.ts       Renders the EASA grid, totals and signature block to PDF.
  auth/
    passwords.ts     Argon2id password hashing.
    totp.ts          RFC 6238 time-based one-time passwords (the second factor).
    tokens.ts        Session tokens (JWT).
    roles.ts         Roles and the authorisation rules.
    signingKeys.ts   Per-signer key pairs, with the private key wrapped at rest.
  http/
    parseEntry.ts    Turns a request body into a validated flight entry, enforcing UTC here.
    parseFstd.ts     Turns a request body into a validated FSTD session.
    validateReferences.ts Checks places and aircraft against the reference databases.
    auth.ts          Pulls and verifies the session token off a request.
  config.ts          Reads and checks the auth secrets from the environment.
  demo.ts            An end-to-end walk through the whole lifecycle.
api/               Vercel serverless functions. Thin handlers over the domain logic.
  health.ts          Liveness check.
  validate.ts        Validates one entry and returns the derived columns.
  auth/[action].ts   Register, login and verify-email (one function, path-dispatched).
  auth/mfa/[action].ts  MFA setup and activate (one function).
  entries/           Create, list, read, amend and sign-off endpoints.
  fstd/index.ts      Record a synthetic training session.
  export/logbook.ts  The full PDF export with sign-offs and change log.
  reference/[kind].ts Airport, aircraft and FSTD reference lookups and maintenance.
  audit/verify.ts    Recomputes the ledger chain (admin only).
web/               The web frontend (Vite + React + Tailwind), a separate workspace.
  src/
    api.ts           Typed client over the API; keeps the session token.
    auth.tsx         Session context (login, logout, restore).
    App.tsx          Routes and the app shell.
    pages/           Login, Register, Logbook, NewEntry, EntryDetail, Account.
    components/      Tailwind building blocks and the signature pad.
vercel.json        Builds the web app, publishes web/dist, deploys the api functions.
test/              One test file per domain module, plus database and PDF tests.
```

## The compliance features in detail

### Time: UTC storage, with local-time entry allowed

The database stores UTC only. What changed to meet FOCA 2.2.7 is the entry boundary. FOCA requires that a pilot be able to enter a time in local time as well as UTC, with UTC as the default. So `parseInstant` accepts either a UTC time (suffix `Z` or `+00:00`) or a local time with an explicit offset such as `+02:00`. A local time is converted to UTC for storage, and the fact that the pilot typed it in local time is preserved in the entry's stored content for audit. A time with no zone at all is still rejected, because without an offset there is no way to convert it. The strict `parseUtcInstant` is still available for places that must be UTC-only.

Every time the logbook shows, on screen and in the PDF export, is UTC and is printed with a `Z` (Zulu) suffix, so there is never any doubt that a recorded time is UTC. We do not put a "local" mark on the face of the logbook: the record itself is always UTC, in line with FCL.050, and a local mark next to a printed time would invite exactly the wrong reading.

### The multi-flight rule

AMC1 FCL.050(b)(1)(vi) reads: "if the holder of a licence carries out a number of flights upon the same day returning on each occasion to the same place of departure and the interval between successive flights does not exceed 30 minutes, such series of flights may be recorded as a single entry." Read carefully, this is the local-flying case: several flights from one base, each returning to that base (circuits, training details), with short turnarounds. It is deliberately not an out-and-back to a different airfield, because in an out-and-back the first flight does not return to its place of departure.

`validateMultiFlight` in `src/domain/multiFlight.ts` enforces exactly that: same UTC day, every leg departing from and returning to the one common base, gaps under thirty minutes, and legs in chronological order. A single-leg entry is always a valid entry; the combining conditions only bind when there is more than one leg. The function returns specific violation codes (`GAP_TOO_LARGE`, `NOT_RETURNING_TO_DEPARTURE_POINT`, `NOT_SAME_DAY`, and so on) so the interface can say precisely why a grouping was refused. The thirty minute limit is strict: a gap of exactly thirty minutes is too long, twenty-nine is fine, and there are tests for both sides of that boundary.

### Synthetic training (FSTD) sessions

AMC1 FCL.050(a)(3) requires simulator sessions to be recorded too, and the printed layout gives them column 11. An FSTD session is its own kind of logbook record, recorded on its own row with the flight columns left blank: device type and qualification number (or FNPT I / FNPT II for other devices), the date, and the total time of the session including pre- and after-flight checks, with the exercise noted in the remarks. `validateFstdSession` produces the row, the session time accumulates in its own running total separate from flight time, and the PDF prints it in the FSTD column.

### Structured entry attributes

FOCA 2.2.3 requires a set of attributes to be recorded as structured values rather than buried in free text, so they can be evaluated for licence and endorsement eligibility: skill test, proficiency check, operator proficiency and line checks, cross country, series of flights, towing, landing types, and others. `src/domain/attributes.ts` holds that list and validates entries against it. It also names the subset that is a check or a test and is therefore only creditable once countersigned, so that FOCA 2.4.6 ("flag an entry that needs a signature but does not have one") can be honoured. The attributes and the signature flag are shown in the remarks column of the export.

### Reference databases

FOCA 2.3.2 and 2.3.3 require places and aircraft to be chosen from a maintained database rather than typed freely. There are three reference tables: airports (keyed by ICAO code), aircraft (with the model, ICAO type, variant, category, engine type and count, multi-pilot certification and a valid-from date so a registration can change over its life), and FSTD devices (with kind and level). When an entry is created or amended, `validateReferences.ts` checks that each place is either an ICAO code present in the airport table or the ZZZZ no-location indicator, and that the aircraft registration exists in the reference database as of the flight date; an FSTD session checks its device the same way. The mechanism is complete; loading the full ICAO airport and aircraft-type datasets is an operational step, done through the reference endpoint, since FOCA expects the provider to maintain that data.

Aircraft registration is public, so the reference lookup also fills the table on demand: when a registration is not yet known, `aircraftLookup.ts` asks a free public registry (adsbdb), normalises what it returns, and caches it as an aircraft record. The result is a prefill the pilot can correct, not an authority, and the cached record then becomes part of the maintained set so the flight entry validates against it. The normaliser is unit tested; the network call itself only runs in a deployment with outbound access.

### Pilot function time, including PICUS and SPIC

The four function sub-columns are PIC, co-pilot, dual and instructor. The first three are mutually exclusive ways of accounting for the same flight, so together they always add up to the total time. Instructor time is different: a flight instructor is normally also the pilot in command, so instructor time is recorded as an independent annotation alongside the PIC time rather than instead of it.

Two cases need a countersignature before the time counts:

- PICUS, pilot in command under supervision. The hours are credited as PIC time, but the supervising commander has to countersign that the flight was conducted as PICUS.
- SPIC, student pilot in command. A student acts as commander under instruction. The hours are credited as PIC, and the instructor countersigns. The instructor is not supposed to influence the conduct of the flight.

`functionMinutes` works out how the total splits across the four columns, and `countersignRequirement` returns who has to sign (the supervising PIC for PICUS, the instructor for SPIC) and why. The remarks annotation that EASA expects in these cases is produced by `functionRemark`.

### Augmented crew

On a flight flown by more than the minimum crew, FOCA's "Logging of Flight Time" document (2.3.4) says each pilot logs only a share of the time: two thirds with three pilots, one half with four, applied to total time, function time, night and IFR alike (landings are counts and are never scaled). An entry carries a crew size; `src/domain/crew.ts` computes the share, and the validation applies it to the logged columns after checking the entered times against the actual block time. Augmented crew is only valid on a multi-pilot operation, and the export notes it in the remarks.

### Instructor seat, aircraft category and launch method

An entry can record where the instructor or examiner sat (FOCA 2.2.4). Time on the jump seat cannot be logged as PIC or instructor time, so the validation rejects an entry that tries to. It can also record the aircraft category and, for a sailplane, the launch method (FOCA 2.2.5); a touring motor glider is free to be logged as an aeroplane or a sailplane (2.2.6). A launch method is only accepted on a sailplane. These appear in the remarks column of the export.

### Signing parties and batch signing

Beyond instructors and examiners, FOCA 2.4.1 lets a training organisation, a head of training, an airport or another party sign an entry; `roles.ts` carries those capacities and the role each needs. Several entries can be signed in one request (2.4.2) after a single second-factor step-up, through `POST /api/entries/batch/sign`. Each entry is still checked individually (not your own logbook, not already locked) and signed with its own ledger record.

### The immutable audit trail

There are two layers here, and they do different jobs.

The first layer is versioning. An entry has a stable identity and a chain of versions. The current data lives in `flight_entry_versions`, one row per version, and that table is append-only. Editing an entry inserts a new version; it never updates an existing row. So the full history is always present and the original is never lost.

The second layer is the ledger. Every create, amend and sign-off across the entire logbook appends one record to `audit_ledger`. Each record carries the hash of the previous record, so the records form a chain. If anyone alters or removes a past record, every record after it stops verifying, and `verifyChain` reports the sequence number where the chain broke. This is what turns "we did not overwrite the row" into something that can actually be demonstrated to an auditor.

Both of these are also enforced by the database itself, not just the application. `schema.sql` installs triggers that raise an exception on any UPDATE or DELETE against `flight_entry_versions`, `signatures` and `audit_ledger`. A direct SQL connection cannot rewrite the trail either. There is an integration test that connects to a real database and confirms the UPDATE and DELETE are refused.

### Cryptographic sign-off and locking

When an instructor or examiner signs off a training flight or a skill test, they sign over a canonical payload that binds the entry identity, the exact content hash being attested, who they are, their role, and the time of signing. The algorithm is Ed25519, from Node's built-in crypto, so there is no third-party cryptography dependency to audit.

A valid signature locks the entry. After that point the database trigger refuses any new version for that entry, which is how "permanently locked from future editing" is achieved. The signing functions take the key material as an argument rather than generating or holding it internally, so a deployment can keep the private key in a key management service and store only the public key in the database for later verification.

Verification is offline and repeatable. `verifySignature` recomputes the payload from the stored fields and checks it against the stored public key, so an auditor can confirm a sign-off years later without trusting the running service.

### Authentication, roles and the second factor

Every change to a logbook is now tied to an authenticated person, which is what makes the audit trail and the sign-off meaningful. Authentication is self-hosted in our own Postgres rather than handed to an outside provider, so the identity data stays where the flight data is.

Passwords are hashed with Argon2id (the WASM build, so it runs the same in tests and in a serverless function). Sessions are short-lived JSON Web Tokens that carry the user id and roles. A person can hold more than one role, because an instructor is usually also a pilot and an examiner is usually also an instructor; the rules in `roles.ts` work that out. A pilot can only write to their own logbook, and the holder id always comes from the session rather than the request body, so one pilot cannot post into another's logbook.

Sign-off is the one action that demands a second factor. Each account has its own Ed25519 signing key. The public half is stored in the clear so signatures stay verifiable for the life of the record; the private half is wrapped with AES-256-GCM under a server master key before it is stored, and it is only unwrapped for the moment of signing, after the signer has presented a valid time-based one-time code (TOTP, implemented from RFC 6238 and checked against the standard's own test vectors). A signer cannot countersign their own logbook. Both the successful and the failed step-ups are written to a security log that is append-only in the same way the flight trail is, so an attempt to sign is itself a recorded event.

The master key and the session secret come from the environment, never the database, so a database leak on its own exposes neither a usable private key nor a way to mint sessions.

### Page totals and carry-over

A paper logbook shows three total rows at the foot of every page: the total for that page, the total brought forward from earlier pages, and the running total carried forward. `paginate` in `src/domain/totals.ts` reproduces this exactly. The carried-forward total of one page is the brought-forward total of the next, so the grand total threads through the whole book. Because everything is integer minutes, the totals are exact.

### PDF generation

`generateLogbookPdf` lays the data out on a landscape grid whose columns are the twelve mandatory columns and their sub-columns. Each page shows the entry rows, the three total rows with the carry-over described above, and a signature block where the pilot certifies that the entries on the page are true. There is room on the signature block for an instructor or examiner signature where a page contains signed-off training. The generator is built on pdf-lib using the standard Helvetica fonts, which keeps it working unchanged inside a serverless function with no font files to ship and no native code.

The export uses a standard page size, A4 or US Letter, chosen by the holder in their account settings and stored on their profile. The grid is drawn at its natural width and then scaled to fit the chosen page, so the layout is identical on either size; only the sheet around it changes. The grid pages are landscape and the appendix that carries the sign-offs and the change log is the same paper in portrait. Every time printed on the grid carries a `Z` suffix to mark it as UTC.

## Database schema

The tables are:

- `pilots`: a person, which can be the logbook holder or a signer. A signer's public key is kept here so old signatures stay verifiable.
- `flight_entries`: the stable identity of an entry, plus the small amount of mutable metadata (which version is current, and whether it is locked). The flight data itself does not live here.
- `flight_entry_versions`: the append-only snapshots, one per version, with the content as JSON, its content hash, who made the change and why.
- `signatures`: a sign-off against a specific version, with the signature, the public key and the role.
- `audit_ledger`: the global hash chain, one record per change.

The append-only behaviour and the lock-on-sign behaviour are enforced by triggers in the same file, so the guarantees hold at the database level rather than depending on the application being well behaved.

## Running it locally

You need Node 20 or newer and a PostgreSQL database.

```
npm install
```

Point the application at your database. Either set `DATABASE_URL`, or use the standard `PGHOST`, `PGUSER`, `PGDATABASE` variables. Then create the schema:

```
npm run migrate
```

Load the airport reference data. With no argument a small built-in starter set is loaded so the app is usable straight away; pass the OurAirports CSV to load the full ICAO set:

```
npm run seed:airports                 # built-in starter set
npm run seed:airports -- ./airports.csv   # full set from ourairports.com/data/airports.csv
```

Run the test suite. The pure domain tests run with no database. The integration test runs only when a connection is configured, and skips itself otherwise.

```
npm test
```

Walk through the whole lifecycle and produce a sample PDF (`logbook-sample.pdf`):

```
npm run demo
```

To run the whole app locally (API, web app, test accounts and a mail catcher for emailed links), see [docs/local-development.md](docs/local-development.md): `npm run dev:setup`, then `npm run dev:api` and `npm run dev:web`.

For a local database during development you can run a throwaway PostgreSQL on a Unix socket and talk to it like this:

```
PGHOST=/tmp PGUSER=postgres PGDATABASE=airdesklogger npm test
```

There is also a type check:

```
npm run typecheck
```

## The web frontend

The `web` folder is a Vite + React single-page app, styled with Tailwind, kept as a separate workspace so the audited backend and the user interface stay cleanly apart. It talks to the same API over relative `/api` paths and keeps the session token in the browser. The screens are sign-in and registration; the logbook list, shown as a wide table that lays out every recorded column (date, aircraft, route, block off and on, total, function, the PIC, co-pilot, dual and instructor splits, night, IFR and landings) with a PDF export button; a form to record a flight; an entry view that lays out the full detail of the flight (every time column, the function and operating role, crew, instructor seat, launch method and the structured attributes) alongside the change history and the sign-offs; an account page that holds the profile and certificates, lets the holder pick the export paper size (A4 or US Letter), and enrols the second factor (a TOTP QR code); and a countersigning panel where an instructor or examiner draws their signature, presents a code, and locks the entry.

The flight form follows the order of the paper logbook. The date comes first, then the aircraft, which fills itself in from the registration as the pilot types (the lookup runs in the background, with no button to press). Departure and arrival are entered as ICAO codes with the matched airport name shown beside each so a typo is obvious. Block off and block on are entered as clock times against the flight date, and the pilot chooses whether those times are UTC or local; a local entry is converted to UTC before it is stored, because the record itself is always UTC. The pilot function is a dropdown (PIC, co-pilot, dual, PICUS, SPIC and safety pilot) with the operating role kept as a separate field, since whether a pilot was flying or monitoring is independent of the capacity they logged. Instructor time has its own field, the flight rules select between VFR and IFR, and the structured FOCA attributes (skill test, proficiency check, cross country and the rest) are a grid of checkboxes so a check that needs a sign-off is recorded as a value rather than buried in the remarks. Instructors and examiners do not need an account to sign: the holder sends a sign-off request to the signer's email (the link is only ever emailed to the signer, never shown to the holder) or hands over their device for an in-person signature. The signer reviews the full entry, types name and licence, draws the signature, and the platform seals the signature image, identity fields and signing evidence (IP address, device, approximate location, confirmation method, time) into a platform-attested signature (FOCA GM/INFO 2.4.3-2.4.5). Signing inside the app with a personal signing key requires an account whose signer role (instructor, examiner, ATO, ...) an administrator has granted after checking the certificate; declaring a certificate number on the profile does not grant any role. It is web first; a React Native app for iOS and Android can later reuse the same API and the domain types.

Run it in development against a running API by pointing the dev proxy at that API:

```
VITE_API_PROXY=https://your-deployment npm run dev -w airdesklogger-web
```

Build it (this is what the deployment runs):

```
npm run build:web
```

In production the SPA and the API are served from the same origin, so no proxy or API base URL is needed.

## Continuous integration

`.github/workflows/ci.yml` runs on every push and pull request. It starts a
throwaway PostgreSQL service container, installs dependencies, runs the type
check for both `src` and `api`, applies the schema, and runs the full test
suite. Because a database is present, the integration tests run for real rather
than skipping, so the append-only triggers, the sign-off locking and the export
are all exercised in CI.

## Provisioning the database in production

The application needs a PostgreSQL database and, in serverless, a pooled
connection. Any of these work; pick one and set `DATABASE_URL` to the pooled
connection string it gives you.

- Vercel Postgres: create it from the project's Storage tab. Vercel adds the
  connection environment variables to the project automatically; use the pooled
  one.
- Neon: create a project, then use the connection string from the pooler
  endpoint (the host contains `-pooler`).
- Supabase: create a project, then take the connection string from the
  connection pooler (Transaction mode), not the direct connection.

Once `DATABASE_URL` is set in the Vercel project, apply the schema and load the
airports once, either from a machine that can reach the database or from a
one-off job:

```
DATABASE_URL=... npm run migrate
DATABASE_URL=... npm run seed:airports -- ./airports.csv
```

Keep `PGPOOL_MAX` at 1 in serverless, and set `AUTH_JWT_SECRET` and
`AUTH_SIGNING_MASTER_KEY` as described above before the account and logbook
endpoints will work.

## The HTTP API

The functions in `api/` are deliberately thin. They parse and check the request, call into the domain logic, and shape the response. None of the logic that matters lives in the handler itself, which keeps the rules in one place and easy to test.

Open endpoints (no database needed):

- `GET /api/health` reports that the service is running and returns the current UTC time.
- `POST /api/validate` (login required) takes one flight entry as JSON and runs the full server-side validation as a dry run (reference data, function-time rules, night computation), returning the derived column values without storing anything. Local times are converted to UTC using the aerodrome time zone; if that is not possible the request comes back as a 422. A rule failure (for example a multi-flight grouping that does not return to its origin) comes back as a 422 with the list of issues.

Account endpoints:

- `POST /api/auth/register` creates an account. Anyone may register as a pilot. Granting instructor, examiner or admin needs a bootstrap token in the `x-admin-bootstrap` header, so a user cannot make themselves an examiner.
- `POST /api/auth/login` checks the password and returns a session token. A single factor here on purpose; the second factor is required at sign-off.
- `GET /api/account` returns the signed-in user's profile; `PATCH /api/account` updates personal details and the professional certificates. Declaring an instructor or examiner certificate grants the matching signer role.
- `POST /api/auth/verify-email` confirms an email address from the token issued at registration (FOCA 2.1.3).
- `POST /api/auth/mfa/setup` and `POST /api/auth/mfa/activate` enrol and turn on the second factor for the signed-in account.

Logbook endpoints (require a session):

- `GET /api/entries` lists the holder's own entries; `POST /api/entries` records a new flight for the signed-in holder.
- `POST /api/fstd` records a synthetic training (simulator) session for the signed-in holder.
- `GET /api/entries/{id}` returns the current version and its full change history; `PATCH /api/entries/{id}` records a correction as a new version, and returns 409 if the entry is already locked.
- `POST /api/entries/{id}/sign` countersigns and locks an entry (account signer, with an MFA step-up). The signer must hold a permitting role, have the second factor enabled, and present a current code. `POST /api/entries/batch/sign` with `{ entryIds: [...] }` signs several at once after a single step-up (FOCA 2.4.2).
- `POST /api/entries/{id}/request-signoff` (holder) creates a one-time link for an external signer and emails it if SMTP is configured. `GET` and `POST /api/signoff/{token}` are the public, token-authenticated pages where that signer reviews and signs without an account.
- `GET /api/export/logbook` returns the holder's complete logbook as a PDF, including the sign-offs and the full change log appendix (FOCA 2.5). Accepts `?from=&to=` to cover only a revalidation period (FOCA 2.5.1).
- `GET /api/reference/{airports|aircraft}?q=` searches the reference databases; `GET /api/reference/aircraft?registration=HB-SFU` looks one aircraft up by registration, falling back to a public registry and caching the result; `POST /api/reference/{airports|aircraft|fstd}` adds a record (administrator only). Places and aircraft on an entry are validated against these.
- `GET /api/audit/verify` recomputes the whole ledger chain. Administrator only.

Several of these URLs are served by a smaller number of serverless functions (the auth and MFA actions each share one function via a path parameter, the reference kinds share one, and batch signing reuses the sign function). This keeps the public URLs unchanged and the function count low.

The open endpoints work on a fresh deployment before any storage is set up. The rest need a configured database and the auth secrets described below.

A request to `POST /api/validate` looks like this:

```
{
  "pilotId": "00000000-0000-0000-0000-000000000000",
  "aircraft": { "makeModelVariant": "Cessna 172S", "registration": "G-ABCD", "engineClass": "SE", "multiPilot": false },
  "legs": [
    { "departurePlace": "EGKB", "departureTime": "2026-05-25T08:00:00Z", "arrivalPlace": "LFAT", "arrivalTime": "2026-05-25T09:30:00Z" }
  ],
  "picName": "SELF",
  "landings": { "day": 1, "night": 0 },
  "conditions": { "night": 0, "ifr": 20 },
  "function": { "primary": "PIC", "instructor": 0 },
  "remarks": "training"
}
```

## Deploying on Vercel

The project is configured for Vercel in `vercel.json`. The build type checks the backend and builds the web app, the built SPA in `web/dist` is published, and the files in `api` are deployed as serverless functions. A rewrite sends every path that is not under `/api` to the SPA's `index.html`, so client-side routes such as `/new` resolve on a direct visit while the API keeps its own paths.

Three things are worth knowing for a serverless deployment.

Use a pooled database connection. Set `DATABASE_URL` to a pooled endpoint such as Vercel Postgres, the Neon pooler, or Supabase with pgbouncer, so that a burst of function invocations does not exhaust direct connections. The pool size is read from `PGPOOL_MAX` and defaults to one, because each warm function instance keeps its own pool. The validate and PDF endpoints work without any of this; only the storage endpoints need it.

The PDF generator is already serverless-safe. It is pure JavaScript and uses the standard fonts, so there are no font files to include in the deployment and nothing native to compile.

A note on the function count. Every file under `api/` is one serverless function. Several related actions share a function through a path parameter (the auth actions in `api/auth/[action].ts`, the MFA steps in `api/auth/mfa/[action].ts`, the reference kinds in `api/reference/[kind].ts`, and batch signing through the `batch` route on the sign function). That keeps the function count low and the public URLs unchanged; it was originally needed for the Hobby plan's limit of twelve and remains a tidy arrangement on the Pro plan.

Set the auth secrets. Two environment variables are required for anything beyond the open endpoints, and the service refuses to use weak values: `AUTH_JWT_SECRET` (at least 32 characters, signs session tokens) and `AUTH_SIGNING_MASTER_KEY` (exactly 64 hex characters, wraps each signer's private key). An optional `ADMIN_BOOTSTRAP_TOKEN` lets a registration request grant elevated roles. The `.env.example` file shows how to generate each one. These come from the environment, never the database.

Keep signing keys out of reach. Private signing keys are wrapped under the master key before they are stored, and the master key lives only in the environment, so a database leak alone does not expose a usable key.

Address autocomplete (optional). The sign-up and profile pages can suggest addresses through Google Places. Set `VITE_GOOGLE_MAPS_API_KEY` at build time (in Vercel, as an environment variable available to the build) to enable it; restrict the key by HTTP referer to your domain(s) and to the Maps JavaScript and Places APIs in the Google Cloud console. When it is unset, the address fields are plain inputs and no Google script is loaded. The key is never committed to the repository.

## How an auditor can check the data

Two checks can be run at any time without trusting the live service.

To check that history has not been tampered with, read the whole `audit_ledger` ordered by sequence and pass it to `verifyChain`. It recomputes every record hash and confirms each record points at the previous one. If it returns a broken sequence number, the trail was altered at that point.

To check a sign-off, read the signature row and call `verifySignature`. It rebuilds the signed payload from the stored fields and verifies it against the stored public key. A passing check means that signer, holding that key, attested exactly that content hash at that time.

## Tests and the compliance mapping

Each requirement has code that implements it and tests that exercise it.

| Requirement | Implemented in | Tested in |
| --- | --- | --- |
| UTC only, no local time | `domain/time.ts` | `test/time.test.ts` |
| The twelve column matrix | `domain/columns.ts`, `domain/validation.ts` | `test/validation.test.ts` |
| Multi-flight rule (same day, each flight returns to base, gap under 30 min) | `domain/multiFlight.ts` | `test/multiFlight.test.ts` |
| Synthetic training (FSTD) sessions, column 11 | `domain/validation.ts`, `pdf/logbook.ts`, `api/fstd` | `test/fstd.test.ts` |
| PICUS and SPIC, with countersigning | `domain/functionTime.ts` | `test/functionTime.test.ts` |
| Immutable audit trail | `domain/hashChain.ts`, `db/schema.sql`, `db/repository.ts` | `test/hashChain.test.ts`, `test/db.integration.test.ts` |
| Cryptographic signatures and locking | `domain/signature.ts`, `db/repository.ts` | `test/signature.test.ts`, `test/db.integration.test.ts` |
| Page-by-page totals with carry-over | `domain/totals.ts` | `test/totals.test.ts` |
| PDF in the EASA layout | `pdf/logbook.ts` | `test/pdf.test.ts` |
| Authenticated identity tied to every change | `auth/passwords.ts`, `auth/tokens.ts`, `db/authRepository.ts` | `test/auth.test.ts`, `test/authFlow.integration.test.ts` |
| Roles and own-logbook authorisation | `auth/roles.ts`, `api/entries` | `test/auth.test.ts` |
| Second factor (TOTP) required for sign-off | `auth/totp.ts`, `api/entries/[id]/sign.ts` | `test/totp.test.ts`, `test/authFlow.integration.test.ts` |
| Signer private keys wrapped at rest | `auth/signingKeys.ts` | `test/auth.test.ts` |
| Security log of logins and step-ups | `db/schema.sql`, `db/authRepository.ts` | `test/authFlow.integration.test.ts` |
| Local-time entry accepted, stored and shown as UTC (FOCA 2.2.7) | `domain/time.ts`, `http/parseEntry.ts` | `test/time.test.ts` |
| Structured entry attributes and missing-signature flag (FOCA 2.2.3, 2.4.6) | `domain/attributes.ts` | `test/attributes.test.ts` |
| Confirmed email and personal details (FOCA 2.1.3) | `db/authRepository.ts`, `api/auth/[action].ts` | `test/authFlow.integration.test.ts` |
| Export with sign-offs and full change log (FOCA 2.4.6, 2.5) | `db/exportRepository.ts`, `pdf/logbook.ts`, `api/export/logbook.ts` | `test/export.integration.test.ts` |
| Reference databases for places and aircraft (FOCA 2.3.2, 2.3.3) | `domain/icao.ts`, `db/referenceRepository.ts`, `http/validateReferences.ts` | `test/icao.test.ts`, `test/reference.integration.test.ts` |
| Augmented-crew time share (FOCA 2.3.4) | `domain/crew.ts`, `domain/validation.ts` | `test/crew.test.ts` |
| Instructor seat positions and the jump-seat rule (FOCA 2.2.4) | `domain/validation.ts` | `test/validation.test.ts` |
| Aircraft category and sailplane launch method (FOCA 2.2.5, 2.2.6) | `domain/validation.ts` | `test/validation.test.ts` |
| Expanded signing parties and batch signing (FOCA 2.4.1, 2.4.2) | `auth/roles.ts`, `api/entries/[id]/sign.ts` | `test/auth.test.ts` |
| Date-range export for a revalidation period (FOCA 2.5.1) | `db/exportRepository.ts`, `api/export/logbook.ts` | `test/export.integration.test.ts` |

## FOCA acceptance (Swiss competent authority)

FOCA, the Swiss authority, publishes two relevant documents: "Accepted Logbook Formats" (the acceptance criteria) and "Logging of Flight Time" (national rules for how function time is logged in particular cases). FOCA accepts a logbook by one of three routes: paper or electronic submitted as a hand-signed PDF in the AMC1 FCL.050 format (routes 1.1 and 1.2), or a listed "accepted digital logbook" that submits datasets into the dLIS licensing system (route 1.3). We are building toward route 1.3.

Chapter 2 of the acceptance document lists concrete conditions. Where they stand:

Done or substantially done:
- Server-side storage of all data (2.1.1, 2.1.2), via PostgreSQL.
- Flight entries and FSTD sessions (2.1.5).
- The Part-FCL columns and values, calculated automatically (2.2.2, 2.3.4).
- Structured entry attributes (2.2.3), with the sign-off subset flagged.
- Local-time entry possible with UTC default; stored and shown as UTC (2.2.7).
- Strong validation on entry, structured storage (2.3.1).
- An immutable change log the user cannot edit (2.3.7).
- Tamper-evident sign-off that locks the entry (2.4.4, 2.4.5).
- Account identity with a confirmed-email step, and the basic personal data the authority asks for: names, date of birth, licence number, address (2.1.3).
- An export that carries the AMC1 FCL.050 grid, the applied attributes, the sign-offs and the complete change log, and that flags an entry that needs a signature but does not have one (2.4.6, 2.5).
- Aircraft, airport and FSTD-device reference databases, with entries validated against them (2.3.2, 2.3.3). The mechanism and the validation are in place; loading the full ICAO airport and aircraft-type datasets is an operational step the provider performs through the reference endpoint.
- The augmented-crew share for logged time: two thirds with three pilots, one half with four, applied to every category of time (from the "Logging of Flight Time" document, 2.3.4).
- Instructor and examiner seat positions, with the rule that time on the jump seat cannot be logged as PIC or instructor time (2.2.4).
- Aircraft category on an entry and the sailplane launch method, with a TMG free to be logged as aeroplane or sailplane (2.2.5, 2.2.6).
- The expanded set of signing parties (instructor, examiner, supervising PIC, ATO, DTO, head of training, airport, other) and signing several entries at once (2.4.1, 2.4.2).
- A date-range export covering a single revalidation period (2.5.1).

Two deliberate choices worth noting for a reviewer:
- The change log records every correction. FOCA 2.3.7 allows an exception, a 48-hour window in which edits need not be tracked, but recording everything is stronger rather than weaker, so that window is intentionally not used.
- The full sailplane and balloon column layout, which differs from the aeroplane logbook, is not reproduced as a separate printed layout yet. The category-specific data is captured, and the aeroplane-format export carries it.

Signing works two ways. A signer with an account countersigns with an MFA step-up. A signer without an account (an instructor who already uses another logbook and will not register) can be sent a one-time link: the holder requests a sign-off with the signer's name, email and capacity, the system creates a single-use, expiring token (only its hash is stored), emails the link over SMTP if configured and always returns it to share, and the signer opens a public page, confirms their name, optionally adds a licence number, draws their signature, and signs. The entry locks either way.

The handwritten signature image (2.4.3) is captured in the web app: an instructor or examiner draws their signature on a canvas when they countersign, and it is stored on the (append-only) signature record. An external signer has no account, so that signature row carries a null user id and the signer's name, email and licence as a snapshot; a throwaway key pair signs the content hash for tamper-evidence. What remains is not backend code. Route 1.3 finishes with a FOCA process: a declaration of conformity, testing against a FOCA test account, the dLIS data format which FOCA releases only after acceptance, an acceptance letter, and fees; the acceptance decision is FOCA's. A small follow-up is embedding that signature image into the printed PDF export (it is stored and shown in the app today).

## Scope and limitations

This is the backend. It includes accounts, authentication with a second factor for sign-off, the flight and FSTD logbook endpoints, the validation and the PDF rendering. The column layout, the multi-flight rule and the FSTD session were checked against the text of AMC1 FCL.050 (the August 2020 Easy Access Rules consolidation), and the Swiss FOCA acceptance criteria were read and partly implemented as set out in the FOCA section above, with the remaining route 1.3 items listed there. What is not here yet: a client application, and the route 1.3 items. The software does not validate a pilot's licence privileges or currency, and it does not decide whether a particular flight was lawfully conducted as PICUS or SPIC; it records the claim and the countersignature and leaves the judgement to the people responsible for it. The PDF reproduces the column layout and the totals faithfully, but the exact typography of any one published paper logbook will differ in small ways.

## Glossary

- PIC: pilot in command.
- PICUS: pilot in command under supervision. Credited as PIC, requires the supervising commander to countersign.
- SPIC: student pilot in command. A student acting as commander under instruction. Credited as PIC, requires the instructor to countersign.
- Dual: instruction received, logged by the student.
- Block time: from the moment the aircraft first moves under its own power for the purpose of taking off, to the moment it comes to rest at the end of the flight. Used here as the total time of flight.
- IFR: instrument flight rules.
- AMC1 FCL.050: the Acceptable Means of Compliance describing how flight time is recorded in a logbook under Part-FCL.
- FSTD: flight simulation training device (a simulator). FNPT I and FNPT II are flight and navigation procedures trainers, lower-fidelity devices, recorded in the same column.
