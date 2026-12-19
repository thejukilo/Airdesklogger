# Requirements coverage and remaining work

This file tracks how the project maps onto the two binding sources and what is
still outstanding. It is an internal engineering tracker, kept in the repo so it
survives between work sessions.

Sources:
1. AMC1 FCL.050 (Easy Access Rules for Part-FCL, Aug 2020) in `Easy_Access_Rules_for_Part-FCL-Aug20.pdf`.
2. FOCA GM/INFO "Accepted Logbook Formats" (ISS 1 / REV 0, 01.02.2024) in `foca_gminfo_foca-acccepted-logbook_formats.pdf`.

Supporting detail: FOCA GM/INFO "Logging of Flight Time" in `gm-info_loft.pdf`.

Status key: `[x]` done, `[ ] PARTIAL` present but incomplete, `[ ] OPEN` not started.

## A. AMC1 FCL.050 (record content)

- [x] Pilot name and address (profile; PDF header)
- [x] Name of PIC per flight (`picName`)
- [x] Date of flight (column 1)
- [x] Place and time of departure and arrival (columns 2, 3)
- [x] Type make/model/variant and registration (column 4)
- [x] SE / ME indication (column 5)
- [x] Total time of flight, block time (column 7)
- [x] Accumulated total, page carry-over (`src/domain/totals.ts`), continuous page numbering, totals brought forward from earlier entries for period exports, and opening totals carried over from previous (paper) logbooks (`opening_totals`, Account page)
- [x] Pilot function PIC / solo / SPIC / PICUS / co-pilot / dual / instructor (column 10)
- [x] PICUS, SPIC and solo flagged as needing a countersignature (AMC1 FCL.050(b)(1)); PICUS and co-pilot only accepted on multi-pilot aircraft (server-side, `validateFunctionRules`)
- [x] Multi-flight single-entry rule, same day, return to base, gaps under 30 min (`src/domain/multiFlight.ts`)
- [x] Operational conditions night and IFR columns exist (column 9)
- [x] Electronic format and full 12-column layout, column notes honoured
- [x] FSTD session, with an entry screen (`web/src/pages/NewFstd.tsx`); a device not yet known is recorded provisionally from the session.
- [x] Night is calculated automatically: sun more than 6° below the horizon (end/beginning of civil twilight, FCL.010), sampled every minute at the aircraft's position along the great-circle route, correct at all longitudes, across midnight UTC and the date line (`src/domain/night.ts`). Landings are classified day/night at each leg's own arrival. IFR is validated server-side (≤ block time; partial IFR only with the Y/Z or series marker; none on balloons/sailplanes).
- [x] Same-day series of flights can be logged as one entry from the form.
- [x] Helicopter time is labelled rotor start to rotor stop on the form (AMC1 g).
- [ ] PARTIAL: airship flight-time basis (mast release to secured) is not specially handled; airship is not a selectable category.
- [ ] PARTIAL: cruise-relief co-pilot covered via co-pilot plus augmented-crew fractions, no dedicated flag.

## B. FOCA Accepted Logbook Formats, Chapter 2

### 2.1 Basic requirements
- [x] 2.1.1 / 2.1.2 Data stored off-device and recoverable (server-side Postgres / Supabase)
- [x] 2.1.4 Aircraft categories aeroplane, helicopter, sailplane, balloon (`AircraftCategory`)
- [x] 2.1.3 Identity verified by confirmed email, and the basic data (forenames, surname, date of birth, address) is required at registration and saved on the account, so the electronic record is tied to the physical person. Login is refused until the address is verified.
- [x] 2.1.5 Flight and FSTD entries with their properties, both with entry screens.

### 2.2 Format of the record and supported values
- [x] 2.2.1 Data tracked in a digitally processable way (structured JSONB columns)
- [x] 2.2.2 At least the Part-FCL columns and fields
- [x] 2.2.4 Pilot functions incl. instructor on pilot seat / jump seat / supervising / as examiner (`InstructorPosition`), and the cruise-relief co-pilot named in AMC1 FCL.050(4) (logged in the co-pilot column).
- [x] 2.2.5 Sailplane launch method, selectable on the form for a sailplane (`LaunchMethod`). Balloons record a free/tethered flight type (BFCL.050). For balloons and sailplanes the SE/ME and multi-pilot columns are left blank, the pilot functions are limited to PIC and dual, and there is no IFR.
- [x] 2.2.6 TMG and powered gliders loggable as aeroplane or sailplane (category is selectable)
- [x] 2.2.7 Local-time entry possible with UTC default. A local time is converted to true UTC against each aerodrome's own time zone before anything is computed or stored; the entry keeps an `enteredInLocalTime` flag and the export shows those times as local (marked L) in each aerodrome's own zone. When an aerodrome's time zone is unknown, a local-time entry is refused with a request to enter UTC, so night, landings and overlap checks never run on unconverted times.
- [x] 2.2.3 Additional attributes. The 25 attributes (`src/domain/attributes.ts`) plus the refinements: HESLO 1 to 4 and HEC 1 to 2 levels with a cycle count, mountain landing ski or wheels, and low-visibility landing type (`AttributeDetails`).

### 2.3 Integrity of the record
- [x] 2.3.1 Type and range validation, structured storage not free text
- [x] 2.3.7 Tamper-proof change log, integral to the export. Append-only versions plus hash-chained ledger; change-log appendix in the PDF. A change or deletion within 48 hours of the initial entry is not shown in the export change log (the permitted exception); after 48 hours it is logged and shown, including deletions. Any amendment of a signed entry is always logged, even inside 48 hours, and signed entries cannot be deleted at all. The database enforces the append-only model (immutability and transition triggers on versions, signatures, ledger and entry head state; TRUNCATE forbidden), and an integrity check (admin, and daily by cron) recomputes every content hash, re-verifies every signature against the registered/platform key, compares head state with the ledger and records signed checkpoints that detect a truncated ledger.
- [ ] PARTIAL: 2.3.2 Aircraft from a common database. All fields present incl. `balloonGroup` and `validFrom`; engine class and single/multi-pilot are taken from the aircraft record, never from the client. Imports only add missing registrations and never overwrite existing records. Depends on the full reference dataset being loaded operationally.
- [x] 2.3.3 Airports from a common database, valid ICAO or no-location indicator. ICAO table and ZZZZ supported; a free-text aerodrome name is captured and required for the ZZZZ case.
- [x] 2.3.4 All time values calculated automatically. SE/ME, single/multi-pilot, function split, augmented-crew fractions and night are auto-derived; IFR follows the flight rules. Night is computed from civil twilight. The operating crew size (2/3/4) is selectable on the flight form when the operation is multi-pilot, so the 2/3 (three pilots) and 1/2 (four pilots) shares apply from the UI, not only on import.
- [x] 2.3.5 Auto-calculated values not user-editable except for the Part-FCL reduce-only exceptions, which are gated by the matching entry marker and may only lower the calculated value. The pilot may reduce the logged flight time for a **series of flights** or an **augmented-crew operation** (e.g. a relief pilot who rested), and may log only the IFR portion of a **Y/Z flight** that changed between IFR and VFR in flight (`yz_flight` marker). After the 48-hour window an edit may not increase the flight time (enforced server-side, `amendEntry`).
- [ ] PARTIAL: 2.3.6 Rigorous validation on entry, import and save, including at the data store. The same server-side validation runs for the form, the CSV/capzlog import and the Import API (function-time rules, IFR, night, reference data). At the data store: immutability and state-transition triggers, no TRUNCATE, RLS on every table with no access for Supabase's API roles, and `docs/database-roles.sql` for a least-privilege application role. Validation of the flight content itself (jsonb) is not duplicated in SQL.

### 2.4 Entry signatures
- [x] 2.4.1 Signable by instructor, examiner, ATO/DTO, HOT, airport, other. Signers need no account: the holder sends a request to the signer's email (the link is only emailed to the signer, never shown to the holder; the holder's own address is refused) or hands over the device for an in-person signature (optionally confirmed with an emailed one-time code, `SIGNOFF_INPERSON_OTP`). Signing in the app with a personal key requires a signer role granted by an administrator after checking the certificate (audit-logged in `role_changes`) plus MFA and a request addressed to that signer.
- [x] 2.4.2 Single and multiple entries signable at once (batch sign)
- [x] 2.4.3 Signature as on-screen image (`SignaturePad`), sealed with Ed25519: the signer's own key for account signers, otherwise a platform attestation key. The signed payload (v2) covers the entry content hash, signer name, licence, email, place, signature image hash, confirmation method and signing evidence (IP address, device, approximate location, time).
- [x] 2.4.4 Prevent tampering with the signature: the signer reviews the full entry and the signature is bound to the exact version shown (content hash echoed back; a changed entry is refused); swapping the image, name, licence or evidence breaks the signature; signatures are verified against the registered signer key or the platform key, never against a key stored with the signature itself. A same-party suspicion (signature from the holder's network, or with the holder's email/domain) is flagged on the entry and the export.
- [x] 2.4.5 Alteration invalidates the signature: amending a signed entry reopens it, marks the signature as superseded, withdraws open sign-off requests and is always recorded in the change log; the export re-verifies every signature and marks it valid or INVALID.
- [x] 2.4.6 Missing-but-required signatures clearly indicated on exports ("signature required" in remarks)

### 2.5 Exports and print-outs
- [x] 2.5.1 Complete experience exportable in printable form (PDF, A4 or US Letter), also when the subscription has lapsed. Period exports carry the correct totals brought forward; partial exports (period or selected entries) are marked EXTRACT on every page.
- [x] 2.5.2 Export includes AMC1 FCL.050 data, attributes, signatures (with how each was confirmed), complete change log, and the audit chain head at the time of export.

## C. FOCA Chapters 1 and 3, route to acceptance
- [x] 1.1 / 1.2 Paper and electronic PDF extract, signed page by page (per-page signature block)
- [ ] OPEN: 1.3 / 3.x FOCA accepted digital logbook with dLIS dataset submission. FOCA supplies the data format; the PDF is the accepted interim. The formal steps (declaration of conformity, test account, dLIS testing, acceptance letter) are administrative.

## Remaining work, shortlist
1. dLIS dataset export and the FOCA acceptance process (1.3 / 3.x). The dataset format is published by FOCA and the acceptance is administrative (declaration of conformity, test account, acceptance letter); the PDF is the accepted interim. This cannot be completed in code alone.
3. Airship flight-time basis (AMC1 g); airship is not a selectable category.
4. A dedicated cruise-relief co-pilot flag (covered today by co-pilot plus augmented-crew fractions).

## Operational notes
- Night time needs airport coordinates. The built-in starter set carries them; for full coverage, re-run the airport import so every aerodrome has a position. A leg from an aerodrome with no coordinates contributes no night time.
- Production configuration required since the December 2026 review: `APP_BASE_URL`, `CRON_SECRET`, `DATABASE_CA_CERT` (Supabase CA; the database certificate is now verified). Optional: `PLATFORM_ATTESTATION_KEY`, `AUDIT_CHECKPOINT_KEY` (otherwise derived from `AUTH_SIGNING_MASTER_KEY`), `SIGNOFF_INPERSON_OTP`, `VITE_GOOGLE_MAPS_API_KEY`.
- The production database contains four legacy tables not used by the code (`flights`, `flight_legs`, `flight_revisions`, `flight_signatures`). The migration enables RLS on them; check whether they hold data and drop them once they are confirmed obsolete.
- Enforcing email verification means an account must confirm its address before signing in. Existing unverified accounts (from before this change) will need to verify or be recreated.
