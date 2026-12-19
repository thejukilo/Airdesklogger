-- AirdeskLogger schema. UTC-only, append-only audit trail, signature locking.
-- All timestamps are timestamptz stored in UTC; the application refuses any
-- non-UTC input before it ever reaches the database.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Pilots / signers. A signer (instructor/examiner/supervising PIC) is also a row
-- here; their public key is retained so signatures stay verifiable forever.
CREATE TABLE IF NOT EXISTS pilots (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name           text NOT NULL,
  license_number text,
  public_key     text,
  created_at     timestamptz NOT NULL DEFAULT now()
);

-- Logical entry: a stable id plus the mutable "head" metadata (which version is
-- current, and whether sign-off has locked it). The canonical flight data lives
-- in the append-only versions table, never here.
CREATE TABLE IF NOT EXISTS flight_entries (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pilot_id        uuid NOT NULL REFERENCES pilots(id),
  current_version integer NOT NULL DEFAULT 0,
  locked          boolean NOT NULL DEFAULT false,
  locked_at       timestamptz,
  voided          boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now()
);
-- An unsigned entry can be removed from the logbook by voiding it: the row and
-- its history stay for the audit trail, but it no longer appears or counts. A
-- void after the 48-hour window is logged (void_logged) and shown on the export.
ALTER TABLE flight_entries ADD COLUMN IF NOT EXISTS voided boolean NOT NULL DEFAULT false;
ALTER TABLE flight_entries ADD COLUMN IF NOT EXISTS voided_at timestamptz;
ALTER TABLE flight_entries ADD COLUMN IF NOT EXISTS void_logged boolean NOT NULL DEFAULT false;

-- Append-only snapshots. A modification is a NEW row, never an UPDATE. The full
-- 12-column payload is stored as jsonb (times as UTC ISO strings) alongside its
-- content hash, which the ledger and signatures reference.
CREATE TABLE IF NOT EXISTS flight_entry_versions (
  entry_id     uuid NOT NULL REFERENCES flight_entries(id),
  version_no   integer NOT NULL,
  content      jsonb NOT NULL,
  content_hash text NOT NULL,
  change_reason text,
  logged       boolean NOT NULL DEFAULT true,
  created_by   uuid NOT NULL REFERENCES pilots(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (entry_id, version_no)
);
-- A change made within 48 hours of the initial entry need not appear in the
-- exported change log (FOCA 2.3.7); such a version is recorded with logged=false.
ALTER TABLE flight_entry_versions ADD COLUMN IF NOT EXISTS logged boolean NOT NULL DEFAULT true;

-- Cryptographic sign-off. Presence of a row here flips flight_entries.locked.
CREATE TABLE IF NOT EXISTS signatures (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_id     uuid NOT NULL REFERENCES flight_entries(id),
  version_no   integer NOT NULL,
  signer_id    uuid NOT NULL REFERENCES pilots(id),
  signer_role  text NOT NULL,
  content_hash text NOT NULL,
  signature    text NOT NULL,
  public_key   text NOT NULL,
  signed_at    timestamptz NOT NULL,
  FOREIGN KEY (entry_id, version_no) REFERENCES flight_entry_versions(entry_id, version_no)
);

-- Global tamper-evident ledger: one chained record per mutation across the whole
-- logbook. seq is contiguous from 0; record_hash chains via prev_hash.
CREATE TABLE IF NOT EXISTS audit_ledger (
  seq          bigint PRIMARY KEY,
  prev_hash    text NOT NULL,
  event_type   text NOT NULL CHECK (event_type IN ('CREATE','MODIFY','SIGN','VOID')),
  entry_id     uuid NOT NULL REFERENCES flight_entries(id),
  payload_hash text NOT NULL,
  actor_id     uuid NOT NULL REFERENCES pilots(id),
  recorded_at  timestamptz NOT NULL,
  record_hash  text NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_versions_entry ON flight_entry_versions(entry_id);
CREATE INDEX IF NOT EXISTS idx_ledger_entry ON audit_ledger(entry_id);

-- ---- Immutability enforcement -------------------------------------------------

-- Reject any UPDATE/DELETE on append-only tables at the database level, so the
-- audit trail cannot be rewritten even by a direct SQL connection.
CREATE OR REPLACE FUNCTION forbid_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Table % is append-only; % is not permitted', TG_TABLE_NAME, TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_versions_immutable ON flight_entry_versions;
CREATE TRIGGER trg_versions_immutable
  BEFORE UPDATE OR DELETE ON flight_entry_versions
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

DROP TRIGGER IF EXISTS trg_signatures_immutable ON signatures;
CREATE TRIGGER trg_signatures_immutable
  BEFORE UPDATE OR DELETE ON signatures
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

DROP TRIGGER IF EXISTS trg_ledger_immutable ON audit_ledger;
CREATE TRIGGER trg_ledger_immutable
  BEFORE UPDATE OR DELETE ON audit_ledger
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- Once an entry is locked by sign-off, no further versions may be appended.
CREATE OR REPLACE FUNCTION forbid_version_when_locked() RETURNS trigger AS $$
DECLARE is_locked boolean;
BEGIN
  SELECT locked INTO is_locked FROM flight_entries WHERE id = NEW.entry_id;
  IF is_locked THEN
    RAISE EXCEPTION 'Entry % is locked by sign-off; no further edits permitted', NEW.entry_id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_no_edit_when_locked ON flight_entry_versions;
CREATE TRIGGER trg_no_edit_when_locked
  BEFORE INSERT ON flight_entry_versions
  FOR EACH ROW EXECUTE FUNCTION forbid_version_when_locked();

-- ---- Accounts and authentication ----------------------------------------------

-- The pilots table doubles as the account table: a holder, instructor or
-- examiner all authenticate as a row here. These columns are added with IF NOT
-- EXISTS so the migration stays idempotent on an existing database.
ALTER TABLE pilots ADD COLUMN IF NOT EXISTS email              text;
ALTER TABLE pilots ADD COLUMN IF NOT EXISTS address            text;
-- Address kept as structured parts (FOCA 2.1.3); `address` holds the composed
-- one-line form used on the export.
ALTER TABLE pilots ADD COLUMN IF NOT EXISTS address_street     text;
ALTER TABLE pilots ADD COLUMN IF NOT EXISTS address_zip        text;
ALTER TABLE pilots ADD COLUMN IF NOT EXISTS address_country    text;
ALTER TABLE pilots ADD COLUMN IF NOT EXISTS first_name         text;
ALTER TABLE pilots ADD COLUMN IF NOT EXISTS last_name          text;
ALTER TABLE pilots ADD COLUMN IF NOT EXISTS date_of_birth      date;
ALTER TABLE pilots ADD COLUMN IF NOT EXISTS email_verified     boolean NOT NULL DEFAULT false;
ALTER TABLE pilots ADD COLUMN IF NOT EXISTS email_verification_token text;
-- Self-declared professional credentials. Holding an instructor or examiner
-- certificate is what lets a user countersign in that capacity; the number is
-- recorded on every sign-off they make.
ALTER TABLE pilots ADD COLUMN IF NOT EXISTS instructor_certificate text;
ALTER TABLE pilots ADD COLUMN IF NOT EXISTS examiner_certificate   text;
ALTER TABLE pilots ADD COLUMN IF NOT EXISTS password_hash      text;
ALTER TABLE pilots ADD COLUMN IF NOT EXISTS roles              text[] NOT NULL DEFAULT '{PILOT}';
ALTER TABLE pilots ADD COLUMN IF NOT EXISTS mfa_secret_wrapped text;
ALTER TABLE pilots ADD COLUMN IF NOT EXISTS mfa_enabled        boolean NOT NULL DEFAULT false;
ALTER TABLE pilots ADD COLUMN IF NOT EXISTS mfa_activated_at   timestamptz;
-- When true, the second factor is also required at sign-in, not only for signing.
ALTER TABLE pilots ADD COLUMN IF NOT EXISTS mfa_required_for_login boolean NOT NULL DEFAULT false;
ALTER TABLE pilots ADD COLUMN IF NOT EXISTS signing_public_key text;
ALTER TABLE pilots ADD COLUMN IF NOT EXISTS signing_key_wrapped text;
-- Subscription / trial state (single plan, CHF 5.99/month, 3-day trial). The
-- subscription_state is the source of truth for the write-gate; trial_ends_at
-- drives the in-app banner countdown and the daily expire cron. No PSP fields
-- yet - those land when the payment integration ships.
ALTER TABLE pilots ADD COLUMN IF NOT EXISTS subscription_state text
  NOT NULL DEFAULT 'trialing'
  CHECK (subscription_state IN ('trialing','active','past_due','cancelled','read_only'));
ALTER TABLE pilots ADD COLUMN IF NOT EXISTS trial_started_at timestamptz;
ALTER TABLE pilots ADD COLUMN IF NOT EXISTS trial_ends_at    timestamptz;
ALTER TABLE pilots ADD COLUMN IF NOT EXISTS subscription_started_at timestamptz;
ALTER TABLE pilots ADD COLUMN IF NOT EXISTS subscription_period_end  timestamptz;
CREATE INDEX IF NOT EXISTS idx_pilots_trial_ends ON pilots(trial_ends_at)
  WHERE subscription_state = 'trialing';
-- Stripe linkage. customer_id is one-to-one with the pilot; subscription_id
-- moves over the lifetime of the account as plans cancel and resubscribe;
-- price_id is denormalised so the admin overview can show the plan name
-- without an extra Stripe round-trip.
ALTER TABLE pilots ADD COLUMN IF NOT EXISTS stripe_customer_id     text;
ALTER TABLE pilots ADD COLUMN IF NOT EXISTS stripe_subscription_id text;
ALTER TABLE pilots ADD COLUMN IF NOT EXISTS stripe_price_id        text;
CREATE INDEX IF NOT EXISTS idx_pilots_stripe_customer ON pilots(stripe_customer_id);
CREATE INDEX IF NOT EXISTS idx_pilots_stripe_subscription ON pilots(stripe_subscription_id);
-- One-off backfill: grandfather every pre-existing account so it is not
-- caught by the trial gate the moment this migration runs. New accounts get
-- trial_started_at set explicitly in createUser(); a pre-existing one has
-- NULL there and is therefore a tester, the owner, or a test fixture.
UPDATE pilots
   SET subscription_state = 'active'
 WHERE subscription_state = 'trialing'
   AND trial_started_at IS NULL;

-- Append-only log of every Stripe webhook delivery. Used for idempotency
-- (Stripe retries every event up to 3 days) and as the audit trail when the
-- state machine and Stripe disagree. UNIQUE (stripe_event_id) catches a
-- duplicate at insert time; the handler then short-circuits to a 200.
CREATE TABLE IF NOT EXISTS stripe_events (
  stripe_event_id text PRIMARY KEY,
  type            text NOT NULL,
  user_id         uuid REFERENCES pilots(id),
  payload         jsonb NOT NULL,
  received_at     timestamptz NOT NULL DEFAULT now(),
  processed_at    timestamptz,
  result          text
);
CREATE INDEX IF NOT EXISTS idx_stripe_events_user ON stripe_events(user_id, received_at DESC);
DROP TRIGGER IF EXISTS trg_stripe_events_immutable ON stripe_events;
CREATE TRIGGER trg_stripe_events_immutable
  BEFORE DELETE ON stripe_events
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
-- Password reset: a hashed, single-use, time-limited token (FOCA-agnostic, a
-- standard account-recovery measure). The token itself is only ever emailed.
ALTER TABLE pilots ADD COLUMN IF NOT EXISTS password_reset_token_hash  text;
ALTER TABLE pilots ADD COLUMN IF NOT EXISTS password_reset_expires_at  timestamptz;
-- Preferred paper size for the PDF export ('A4' or 'LETTER').
ALTER TABLE pilots ADD COLUMN IF NOT EXISTS export_paper_size  text NOT NULL DEFAULT 'A4';
ALTER TABLE pilots ADD COLUMN IF NOT EXISTS updated_at         timestamptz NOT NULL DEFAULT now();
-- Account deletion (App Store Guideline 5.1.1(v) / GDPR-FADP erasure). A deleted
-- account is anonymised in place, never row-deleted: the append-only flight
-- ledger is a single global hash-chain and any countersignatures this person
-- made on other pilots' logbooks must stay intact and verifiable forever. On
-- deletion every personal column is cleared, the account is marked with
-- deleted_at, and sign-in (password and biometric) is refused from then on. The
-- public signing key is deliberately kept - it is verification material, not
-- personal data, and is needed to re-check signatures this person made.
ALTER TABLE pilots ADD COLUMN IF NOT EXISTS deleted_at         timestamptz;

-- One account per email address, case-insensitively.
CREATE UNIQUE INDEX IF NOT EXISTS uq_pilots_email ON pilots (lower(email)) WHERE email IS NOT NULL;

-- Security log, separate from the flight audit trail. Records who authenticated
-- and when, and every second-factor step-up used to sign an entry. Append-only,
-- like the flight trail, so it cannot be quietly edited after the fact. A failed
-- login keeps the attempted email but no user id.
CREATE TABLE IF NOT EXISTS account_events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid REFERENCES pilots(id),
  email       text,
  event_type  text NOT NULL CHECK (event_type IN
                ('REGISTER','LOGIN_SUCCESS','LOGIN_FAILED','MFA_SETUP','MFA_ACTIVATED','SIGN_STEP_UP','SIGN_STEP_UP_FAILED','PASSWORD_RESET_REQUEST','ACCOUNT_DELETED')),
  detail      jsonb,
  ip          text,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Keep the allowed event types in sync on a database that predates a new one.
-- NOT VALID: later migration blocks extend this list; existing rows may already
-- use those newer types, so they must not be re-checked against this one.
ALTER TABLE account_events DROP CONSTRAINT IF EXISTS account_events_event_type_check;
ALTER TABLE account_events ADD CONSTRAINT account_events_event_type_check CHECK (event_type IN
  ('REGISTER','LOGIN_SUCCESS','LOGIN_FAILED','MFA_SETUP','MFA_ACTIVATED','SIGN_STEP_UP','SIGN_STEP_UP_FAILED','PASSWORD_RESET_REQUEST','ACCOUNT_DELETED')) NOT VALID;

CREATE INDEX IF NOT EXISTS idx_account_events_user ON account_events(user_id);

DROP TRIGGER IF EXISTS trg_account_events_immutable ON account_events;
CREATE TRIGGER trg_account_events_immutable
  BEFORE UPDATE OR DELETE ON account_events
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- ---- Reference data (FOCA 2.3.2, 2.3.3) ---------------------------------------

-- Airports the provider maintains. Places on an entry must be a code present
-- here, or the no-location indicator ZZZZ. Seed with the ICAO dataset in
-- production; the reference endpoint can load it.
CREATE TABLE IF NOT EXISTS airports (
  icao       char(4) PRIMARY KEY,
  name       text NOT NULL,
  country    text,
  latitude   double precision,
  longitude  double precision,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Coordinates are used to compute night time automatically (FOCA 2.3.4). Added
-- with IF NOT EXISTS so the migration stays idempotent on an existing database.
ALTER TABLE airports ADD COLUMN IF NOT EXISTS latitude  double precision;
ALTER TABLE airports ADD COLUMN IF NOT EXISTS longitude double precision;

-- Aircraft, with the properties FOCA asks for. A registration may appear more
-- than once over its life (variant change, re-registration), distinguished by
-- valid_from, so the entry refers to the record current at the flight date.
CREATE TABLE IF NOT EXISTS aircraft (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  registration    text NOT NULL,
  model           text NOT NULL,
  icao_type       text,
  variant         text,
  category        text NOT NULL CHECK (category IN ('AEROPLANE','HELICOPTER','SAILPLANE','BALLOON')),
  engine_type     text,
  engine_count    integer,
  multi_pilot     boolean NOT NULL DEFAULT false,
  balloon_group   text,
  valid_from      date NOT NULL DEFAULT '1970-01-01',
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (registration, valid_from)
);

CREATE INDEX IF NOT EXISTS idx_aircraft_registration ON aircraft (registration);

-- Bring an aircraft table created before these columns existed up to date
-- (CREATE TABLE IF NOT EXISTS does not alter an existing table). The unique
-- index backs the ON CONFLICT (registration, valid_from) upsert used by imports.
ALTER TABLE aircraft ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'AEROPLANE'
  CHECK (category IN ('AEROPLANE','HELICOPTER','SAILPLANE','BALLOON'));
ALTER TABLE aircraft ADD COLUMN IF NOT EXISTS icao_type text;
ALTER TABLE aircraft ADD COLUMN IF NOT EXISTS variant text;
ALTER TABLE aircraft ADD COLUMN IF NOT EXISTS engine_type text;
ALTER TABLE aircraft ADD COLUMN IF NOT EXISTS engine_count integer;
ALTER TABLE aircraft ADD COLUMN IF NOT EXISTS multi_pilot boolean NOT NULL DEFAULT false;
ALTER TABLE aircraft ADD COLUMN IF NOT EXISTS balloon_group text;
ALTER TABLE aircraft ADD COLUMN IF NOT EXISTS valid_from date NOT NULL DEFAULT '1970-01-01';
CREATE UNIQUE INDEX IF NOT EXISTS uq_aircraft_reg_valid_from ON aircraft (registration, valid_from);

-- ICAO Doc 8643 type designators. A registration lookup gives an aircraft's
-- ICAO type code (e.g. EC35, PC12, BALL); this table says what that code is
-- (LandPlane, Helicopter, Balloon, ...), which classifies the Part-FCL category
-- and prefills the engine fields. Reference data the provider maintains: seed it
-- from the bundled list with `npm run seed:icao-types`.
CREATE TABLE IF NOT EXISTS icao_types (
  code           text PRIMARY KEY,
  description    text NOT NULL,
  aircraft_model text,
  engine_type    text,
  engine_count   integer,
  created_at     timestamptz NOT NULL DEFAULT now()
);
-- The Doc 8643 "role" (e.g. Glider, Motor-Glider), which distinguishes types
-- that may be logged under more than one category (a motor-glider as an
-- aeroplane or a sailplane). Added with IF NOT EXISTS for an existing database.
ALTER TABLE icao_types ADD COLUMN IF NOT EXISTS role text;
-- A representative model name for the type designator, so a registration that
-- carries only the ICAO type can still show a human model name.
ALTER TABLE icao_types ADD COLUMN IF NOT EXISTS aircraft_model text;

-- Synthetic training devices, including kind and level (FNPT I/II, FTD, FFS).
CREATE TABLE IF NOT EXISTS fstd_devices (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  qualification_number text NOT NULL UNIQUE,
  device_kind          text NOT NULL CHECK (device_kind IN ('FNPT_I','FNPT_II','FTD','FFS','BITD','OTHER')),
  level                text,
  aircraft_type        text,
  created_at           timestamptz NOT NULL DEFAULT now()
);

-- Certified simulators (FSTDs) the pilot can log a session against, picked by
-- autocomplete on the EASA code or serial number. Seeded from the bundled list
-- (npm run seed:simulators); users may also add a device that is not yet listed.
-- easa_code is not unique in the source data (a code can cover several devices),
-- so the key is synthetic and easa_code/serial_number are indexed for search.
CREATE TABLE IF NOT EXISTS simulators (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  easa_code             text NOT NULL,
  serial_number         text,
  aircraft_type         text,
  qualification         text,
  eval_type             text,
  aircraft_manufacturer text,
  sim_manufacturer      text,
  location              text,
  created_at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_simulators_easa_code ON simulators (lower(easa_code));
CREATE INDEX IF NOT EXISTS idx_simulators_serial ON simulators (lower(serial_number));

-- Permitted signer roles (FOCA 2.4.1). A named constraint so it can be updated
-- on an existing database; the older inline constraint is dropped if present.
ALTER TABLE signatures DROP CONSTRAINT IF EXISTS signatures_signer_role_check;
ALTER TABLE signatures DROP CONSTRAINT IF EXISTS signatures_signer_role_ck;
ALTER TABLE signatures ADD CONSTRAINT signatures_signer_role_ck
  CHECK (signer_role IN ('INSTRUCTOR','EXAMINER','SUPERVISING_PIC','ATO','DTO','HOT','AIRPORT','OTHER'));

-- The handwritten signature image FOCA 2.4.3 accepts (a PNG data URL drawn on a
-- device screen). The signatures table is append-only, so once stored it cannot
-- be altered. The Ed25519 signature remains the integrity proof; the image is
-- the human-facing signature.
ALTER TABLE signatures ADD COLUMN IF NOT EXISTS signature_image text;
-- Snapshot of who signed, captured at signing time so it is stable and works
-- for an external signer who has no account (filled in the one-time-link flow).
ALTER TABLE signatures ADD COLUMN IF NOT EXISTS signer_name    text;
ALTER TABLE signatures ADD COLUMN IF NOT EXISTS signer_email   text;
ALTER TABLE signatures ADD COLUMN IF NOT EXISTS signer_license text;
-- An external signer (one-time link) has no account, so the FK signer_id is null
-- for them and the snapshot columns above carry who signed.
ALTER TABLE signatures ALTER COLUMN signer_id DROP NOT NULL;

-- One-time signing links for external instructors/examiners who do not have an
-- account. Only the token hash is stored; the link carries the token. A request
-- is single-use (used_at) and expires.
CREATE TABLE IF NOT EXISTS signoff_requests (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_id     uuid NOT NULL REFERENCES flight_entries(id),
  token_hash   text NOT NULL UNIQUE,
  signer_name  text NOT NULL,
  signer_email text NOT NULL,
  capacity     text NOT NULL,
  created_by   uuid NOT NULL REFERENCES pilots(id),
  expires_at   timestamptz NOT NULL,
  used_at      timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_signoff_requests_entry ON signoff_requests(entry_id);

-- The place the entry was signed at (an aerodrome name or freeform location)
-- and the support for a single signoff request to cover several entries (a bulk
-- sign-off): one signer countersigns a batch with one signature.
ALTER TABLE signatures ADD COLUMN IF NOT EXISTS signed_place text;
ALTER TABLE signoff_requests ALTER COLUMN entry_id DROP NOT NULL;
CREATE TABLE IF NOT EXISTS signoff_request_entries (
  request_id uuid NOT NULL REFERENCES signoff_requests(id) ON DELETE CASCADE,
  entry_id   uuid NOT NULL REFERENCES flight_entries(id),
  PRIMARY KEY (request_id, entry_id)
);
CREATE INDEX IF NOT EXISTS idx_signoff_request_entries_entry ON signoff_request_entries(entry_id);

-- The exact signerId string that was hashed into the Ed25519 payload at signing
-- time. For an account signer this is the pilot UUID as text; for an external
-- (one-time-link) signer it is 'link:' + the request id. Verifiers need this
-- value, not the (nullable) signer_id FK, otherwise external signatures cannot
-- be re-checked. Old rows are backfilled below.
ALTER TABLE signatures ADD COLUMN IF NOT EXISTS payload_signer_id text;
-- The signatures table is append-only at runtime (forbid_mutation trigger), but
-- this migration needs to fill the new column on existing rows. The whole
-- schema runs in one transaction, so disabling the trigger here cannot leak.
ALTER TABLE signatures DISABLE TRIGGER trg_signatures_immutable;
UPDATE signatures SET payload_signer_id = signer_id::text
 WHERE payload_signer_id IS NULL AND signer_id IS NOT NULL;
-- Best-effort backfill of external signatures: match the signature to the
-- signoff request that consumed it (same entry, same capacity, used). When
-- several requests qualify, the one whose used_at is closest to signed_at wins.
WITH ext_match AS (
  SELECT DISTINCT ON (sig.entry_id, sig.version_no, sig.signed_at)
    sig.entry_id, sig.version_no, sig.signed_at, r.id AS request_id
  FROM signatures sig
  JOIN signoff_requests r ON r.capacity = sig.signer_role AND r.used_at IS NOT NULL
  LEFT JOIN signoff_request_entries sre ON sre.request_id = r.id
  WHERE sig.payload_signer_id IS NULL
    AND sig.signer_id IS NULL
    AND (sre.entry_id = sig.entry_id OR r.entry_id = sig.entry_id)
  ORDER BY sig.entry_id, sig.version_no, sig.signed_at, ABS(EXTRACT(EPOCH FROM (r.used_at - sig.signed_at)))
)
UPDATE signatures sig SET payload_signer_id = 'link:' || m.request_id::text
  FROM ext_match m
 WHERE sig.entry_id = m.entry_id
   AND sig.version_no = m.version_no
   AND sig.signed_at = m.signed_at
   AND sig.signer_id IS NULL;
ALTER TABLE signatures ENABLE TRIGGER trg_signatures_immutable;

-- ---- Import API (per-pilot personal access tokens, write-only) ----------------

-- A pilot issues one or more named tokens to their flight-school system so it
-- can append flights to their logbook. The raw token is shown to the holder once,
-- at issue time, and is never persisted; we keep only its SHA-256 hash (the
-- token is 256 bits of random, so a slow KDF like Argon2id buys nothing) plus a
-- short prefix for human recognition in the token list. Scope is fixed to
-- entries:append — the token cannot sign, read, or edit anything else.
CREATE TABLE IF NOT EXISTS import_tokens (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES pilots(id) ON DELETE CASCADE,
  name         text NOT NULL,
  token_hash   text NOT NULL UNIQUE,
  token_prefix text NOT NULL,
  scope        text NOT NULL DEFAULT 'entries:append',
  last_used_at timestamptz,
  revoked_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_import_tokens_user ON import_tokens(user_id);

-- Per-token import preferences. Set at token creation, editable later without
-- rotating the secret. source/store time-zone drives how leg times in the
-- request are interpreted and stored: UTC/UTC stores ISO as-is, LOCAL/UTC
-- converts wall-clock to UTC via the aerodrome timezone (existing behavior),
-- UTC/LOCAL shifts UTC down to local time at the aerodrome and flags the entry
-- timesLocal (L suffix in the PDF), LOCAL/LOCAL keeps wall-clock as-is.
-- tmg_category resolves an aircraft.category="TMG" hint from the importer into
-- the pilot's chosen filing — TMG sits between aeroplane and sailplane and the
-- pilot picks once which column the hours land in.
ALTER TABLE import_tokens
  ADD COLUMN IF NOT EXISTS source_time_zone text NOT NULL DEFAULT 'UTC'
    CHECK (source_time_zone IN ('UTC','LOCAL'));
ALTER TABLE import_tokens
  ADD COLUMN IF NOT EXISTS store_time_zone text NOT NULL DEFAULT 'UTC'
    CHECK (store_time_zone IN ('UTC','LOCAL'));
ALTER TABLE import_tokens
  ADD COLUMN IF NOT EXISTS tmg_category text NOT NULL DEFAULT 'AEROPLANE'
    CHECK (tmg_category IN ('AEROPLANE','SAILPLANE'));

-- Idempotency + provenance for imported entries. The external system supplies a
-- stable externalId per flight; a retry with the same (token, externalId) maps
-- back to the same entry instead of creating a duplicate. The row also stamps
-- the entry as imported, so it can be surfaced and filtered in the logbook.
CREATE TABLE IF NOT EXISTS entry_imports (
  token_id    uuid NOT NULL REFERENCES import_tokens(id),
  external_id text NOT NULL,
  entry_id    uuid NOT NULL REFERENCES flight_entries(id),
  imported_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (token_id, external_id)
);
CREATE INDEX IF NOT EXISTS idx_entry_imports_entry ON entry_imports(entry_id);

-- entry_imports is append-only except for the redirect path: when the holder
-- voids a previously-imported entry and the external system re-pushes the
-- corrected flight, the (token, external_id) row's entry_id is forwarded to
-- the newly-created entry. token_id and external_id themselves are immutable
-- once written, and DELETE is always forbidden.
CREATE OR REPLACE FUNCTION forbid_entry_imports_mutation() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'entry_imports is append-only; DELETE is not permitted';
  END IF;
  IF NEW.token_id    IS DISTINCT FROM OLD.token_id
  OR NEW.external_id IS DISTINCT FROM OLD.external_id THEN
    RAISE EXCEPTION 'entry_imports.(token_id, external_id) is immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_entry_imports_immutable ON entry_imports;
CREATE TRIGGER trg_entry_imports_immutable
  BEFORE UPDATE OR DELETE ON entry_imports
  FOR EACH ROW EXECUTE FUNCTION forbid_entry_imports_mutation();

-- ===== BEGIN fix/data =====
-- Aircraft rows created as a side effect of a logbook import (capzlog files
-- carry the aircraft) are flagged so the provider can review them: the
-- registry is shared by every pilot, so an import may only ADD a missing
-- registration (never overwrite an existing row) and the row records who
-- supplied it. NULL source = provider-maintained (seed, admin, public lookup).
ALTER TABLE aircraft ADD COLUMN IF NOT EXISTS source text;
ALTER TABLE aircraft ADD COLUMN IF NOT EXISTS created_by uuid REFERENCES pilots(id) ON DELETE SET NULL;

-- Import API tokens expire (default one year, chosen at creation). Tokens
-- issued before expiry existed get the later of one year after issue or 90
-- days from this migration, so integrations are not cut off without notice.
ALTER TABLE import_tokens ADD COLUMN IF NOT EXISTS expires_at timestamptz;
UPDATE import_tokens
   SET expires_at = GREATEST(created_at + interval '365 days', now() + interval '90 days')
 WHERE expires_at IS NULL;
ALTER TABLE import_tokens ALTER COLUMN expires_at SET DEFAULT (now() + interval '365 days');
ALTER TABLE import_tokens ALTER COLUMN expires_at SET NOT NULL;
-- ===== END fix/data =====

-- ===== BEGIN fix/auth =====
-- Session revocation (A1). Every session and device token embeds the account's
-- token_version; requireUser rejects a token whose version is stale. Bumping
-- the version logs the account out everywhere. Tokens issued before this
-- column existed carry no version and are treated as version 0.
ALTER TABLE pilots ADD COLUMN IF NOT EXISTS token_version integer NOT NULL DEFAULT 0;

-- Security-relevant changes bump the version in the database itself, so no
-- code path (password reset, MFA on/off, role change, account closure) can
-- forget to revoke outstanding sessions. (A change of the wrapped MFA secret
-- alone is not included, so a re-wrap at rest does not log anyone out; MFA
-- re-enrolment bumps the version explicitly.)
CREATE OR REPLACE FUNCTION pilots_bump_token_version() RETURNS trigger AS $$
BEGIN
  IF NEW.password_hash          IS DISTINCT FROM OLD.password_hash
  OR NEW.roles                  IS DISTINCT FROM OLD.roles
  OR NEW.mfa_enabled            IS DISTINCT FROM OLD.mfa_enabled
  OR NEW.mfa_required_for_login IS DISTINCT FROM OLD.mfa_required_for_login
  OR NEW.email                  IS DISTINCT FROM OLD.email
  OR NEW.deleted_at             IS DISTINCT FROM OLD.deleted_at THEN
    -- Only bump when the statement did not already move the version itself.
    IF NEW.token_version = OLD.token_version THEN
      NEW.token_version := OLD.token_version + 1;
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_pilots_bump_token_version ON pilots;
CREATE TRIGGER trg_pilots_bump_token_version
  BEFORE UPDATE ON pilots
  FOR EACH ROW EXECUTE FUNCTION pilots_bump_token_version();

-- TOTP replay protection (A2): last accepted time-step per account. A code is
-- accepted only for a step strictly greater than this value.
ALTER TABLE pilots ADD COLUMN IF NOT EXISTS mfa_last_step bigint;

-- MFA re-enrolment (A3): the new secret waits here until confirmed with a code;
-- the active secret keeps working in the meantime.
ALTER TABLE pilots ADD COLUMN IF NOT EXISTS mfa_pending_secret_wrapped text;

-- Email verification (A5): only a SHA-256 hash of the token is stored, and it
-- expires. Existing plaintext tokens are hashed in place and given a fresh
-- 48-hour expiry so links already in inboxes keep working for a while.
ALTER TABLE pilots ADD COLUMN IF NOT EXISTS email_verification_token_hash text;
ALTER TABLE pilots ADD COLUMN IF NOT EXISTS email_verification_expires_at timestamptz;
UPDATE pilots
   SET email_verification_token_hash = encode(sha256(convert_to(email_verification_token, 'UTF8')), 'hex'),
       email_verification_expires_at = now() + interval '48 hours',
       email_verification_token = NULL
 WHERE email_verification_token IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pilots_email_verification_hash
  ON pilots(email_verification_token_hash) WHERE email_verification_token_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pilots_password_reset_hash
  ON pilots(password_reset_token_hash) WHERE password_reset_token_hash IS NOT NULL;

-- Rate limiting (A2). One row per (kind, key); key is a SHA-256 of the account
-- id / email / client IP, never the raw value. `failures` counts failed (or,
-- for request-type kinds, any) attempts since the last quiet period; once it
-- reaches the kind's limit the key is locked with exponential backoff.
CREATE TABLE IF NOT EXISTS auth_attempts (
  kind          text NOT NULL,
  key           text NOT NULL,
  failures      integer NOT NULL DEFAULT 0,
  locked_until  timestamptz,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, key)
);
CREATE INDEX IF NOT EXISTS idx_auth_attempts_updated ON auth_attempts(updated_at);

-- New security-log event types (existing values kept).
ALTER TABLE account_events DROP CONSTRAINT IF EXISTS account_events_event_type_check;
ALTER TABLE account_events ADD CONSTRAINT account_events_event_type_check CHECK (event_type IN
  ('REGISTER','LOGIN_SUCCESS','LOGIN_FAILED','MFA_SETUP','MFA_ACTIVATED','SIGN_STEP_UP','SIGN_STEP_UP_FAILED','PASSWORD_RESET_REQUEST','ACCOUNT_DELETED',
   'PASSWORD_RESET','LOGOUT_ALL','MFA_LOGIN_REQUIRED_ON','MFA_LOGIN_REQUIRED_OFF','MFA_STEP_UP_FAILED',
   'ADMIN_BOOTSTRAP','ADMIN_STEP_UP','ADMIN_STEP_UP_FAILED','RATE_LIMITED','REGISTER_DUPLICATE','EMAIL_VERIFIED'));
-- ===== END fix/auth =====

-- ===== BEGIN fix/domain =====
-- Opening balances from a previous (paper) logbook, per pilot and category
-- (review finding D11). Append-only and versioned: a correction is a new
-- version, every version stays visible on the export. totals holds the AMC1
-- FCL.050 column totals (minutes / landing counts) keyed like SUMMABLE_FIELDS.
CREATE TABLE IF NOT EXISTS opening_totals (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pilot_id   uuid NOT NULL REFERENCES pilots(id),
  category   text NOT NULL CHECK (category IN ('AEROPLANE','HELICOPTER','SAILPLANE','BALLOON','FSTD')),
  version    integer NOT NULL CHECK (version >= 1),
  totals     jsonb NOT NULL,
  source     text NOT NULL,
  created_by uuid NOT NULL REFERENCES pilots(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (pilot_id, category, version)
);
DROP TRIGGER IF EXISTS trg_opening_totals_immutable ON opening_totals;
CREATE TRIGGER trg_opening_totals_immutable
  BEFORE UPDATE OR DELETE ON opening_totals
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
DROP TRIGGER IF EXISTS trg_opening_totals_no_truncate ON opening_totals;
CREATE TRIGGER trg_opening_totals_no_truncate
  BEFORE TRUNCATE ON opening_totals
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
-- Not exposed through the Supabase data API (see S14): RLS on with no policies,
-- and no grants to the API roles where they exist.
ALTER TABLE opening_totals ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON opening_totals FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON opening_totals FROM authenticated';
  END IF;
END $$;
-- ===== END fix/domain =====

-- ===== BEGIN fix/sign =====
-- Signing, sign-off requests, voiding/amending, audit verification and
-- database-level protection of the logbook. Idempotent: safe to re-run.

-- ---- Signature payload v2 (S8) ------------------------------------------------
-- 1 = legacy payload [entryId, contentHash, signerId, signerRole, signedAt];
-- 2 = also binds signer name, email, licence, place and signature-image hash.
ALTER TABLE signatures ADD COLUMN IF NOT EXISTS payload_version smallint NOT NULL DEFAULT 1;

-- ---- Sign-off requests addressed to a registered signer account (S1, S6) -------
-- signer_id: the signer account the holder addressed (by email). Only that
-- account can use the request. in_person: created for signing on the holder's
-- device (no email). invalidated_at: closed by an amendment or void of a
-- covered entry. Per entry, version_no pins the version that existed when the
-- request was made and signed_at records when that entry was signed under it.
ALTER TABLE signoff_requests ADD COLUMN IF NOT EXISTS signer_id uuid REFERENCES pilots(id);
ALTER TABLE signoff_requests ADD COLUMN IF NOT EXISTS in_person boolean NOT NULL DEFAULT false;
ALTER TABLE signoff_requests ADD COLUMN IF NOT EXISTS invalidated_at timestamptz;
ALTER TABLE signoff_request_entries ADD COLUMN IF NOT EXISTS version_no integer;
ALTER TABLE signoff_request_entries ADD COLUMN IF NOT EXISTS signed_at timestamptz;
CREATE INDEX IF NOT EXISTS idx_signoff_requests_signer ON signoff_requests(signer_id)
  WHERE used_at IS NULL AND invalidated_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_signoff_requests_signer_email ON signoff_requests(lower(signer_email))
  WHERE used_at IS NULL AND invalidated_at IS NULL;
-- Optional in-person one-time code (SIGNOFF_INPERSON_OTP=true): 6 digits
-- emailed to the address stored on the request (HMAC at rest, 10 min expiry,
-- max 5 attempts per code, max 5 codes per request, single use).
ALTER TABLE signoff_requests ADD COLUMN IF NOT EXISTS otp_hash text;
ALTER TABLE signoff_requests ADD COLUMN IF NOT EXISTS otp_expires_at timestamptz;
ALTER TABLE signoff_requests ADD COLUMN IF NOT EXISTS otp_attempts integer NOT NULL DEFAULT 0;
ALTER TABLE signoff_requests ADD COLUMN IF NOT EXISTS otp_sends integer NOT NULL DEFAULT 0;
-- 1 = created by the pre-fix flow (the token may have been handed to the
-- holder); 2 = current flow. Open legacy requests are withdrawn.
ALTER TABLE signoff_requests ADD COLUMN IF NOT EXISTS request_version smallint NOT NULL DEFAULT 1;
UPDATE signoff_requests SET invalidated_at = now()
 WHERE request_version = 1 AND used_at IS NULL AND invalidated_at IS NULL;

-- ---- Evidence captured on each signature ---------------------------------------
-- verification_method: account_mfa (registered signer, own key, MFA),
-- email_link (account-less, emailed single-use link), in_person (account-less,
-- drawn on the holder's device via a 15-minute single-use handle) or email_otp
-- (in person with an emailed one-time code, SIGNOFF_INPERSON_OTP=true). Account-less signatures are made with the
-- platform attestation key (attestation_key_id), never a throwaway key.
-- signer_verified: the signer email belongs to an admin-verified signer for the
-- capacity. same_party_suspected: the signing IP was used by the holder to log
-- in within 30 days, or the signer email/domain matches the holder's.
ALTER TABLE signatures ADD COLUMN IF NOT EXISTS verification_method text;
ALTER TABLE signatures ADD COLUMN IF NOT EXISTS signer_verified boolean;
ALTER TABLE signatures ADD COLUMN IF NOT EXISTS same_party_suspected boolean;
ALTER TABLE signatures ADD COLUMN IF NOT EXISTS signer_ip text;
ALTER TABLE signatures ADD COLUMN IF NOT EXISTS signer_user_agent text;
ALTER TABLE signatures ADD COLUMN IF NOT EXISTS signer_geo_country text;
ALTER TABLE signatures ADD COLUMN IF NOT EXISTS signer_geo_region text;
ALTER TABLE signatures ADD COLUMN IF NOT EXISTS signer_geo_city text;
ALTER TABLE signatures ADD COLUMN IF NOT EXISTS attestation_key_id text;
ALTER TABLE signatures DROP CONSTRAINT IF EXISTS signatures_verification_method_ck;
ALTER TABLE signatures ADD CONSTRAINT signatures_verification_method_ck
  CHECK (verification_method IS NULL OR verification_method IN ('account_mfa','email_link','in_person','email_otp'));

-- The ledger actor for account-less sign-offs. SIGN events used to be
-- attributed to the holder (S11); the signer's identity is in the signed
-- payload, and this system row (no email, no password, cannot sign in) is the
-- actor. Fixed id, referenced from code (EXTERNAL_SIGNER_ACTOR_ID).
INSERT INTO pilots (id, name, roles, subscription_state)
VALUES ('00000000-0000-4000-8000-00000000e51c', 'External signer (platform-attested)', '{}', 'read_only')
ON CONFLICT (id) DO NOTHING;

-- ---- Admin-granted signer roles, audit-logged (decision 1) ---------------------
CREATE TABLE IF NOT EXISTS role_changes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES pilots(id),
  role        text NOT NULL,
  action      text NOT NULL CHECK (action IN ('GRANT','REVOKE')),
  -- The admin who made the change; NULL for an automatic revocation (e.g. the
  -- certificate number on the profile was changed).
  changed_by  uuid REFERENCES pilots(id),
  -- Snapshot of the certificate / approval reference the admin checked.
  certificate text,
  reason      text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_role_changes_user ON role_changes(user_id, created_at);
DROP TRIGGER IF EXISTS trg_role_changes_immutable ON role_changes;
CREATE TRIGGER trg_role_changes_immutable
  BEFORE UPDATE OR DELETE ON role_changes
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- ---- Signed audit checkpoints (S7: tail truncation / external anchor) ----------
-- Each row attests "the ledger head was (seq, record_hash) at signed_at", signed
-- with the deployment's audit checkpoint key. Truncating the ledger below a
-- checkpointed seq, or rewriting it, is detected by /api/audit/verify.
CREATE TABLE IF NOT EXISTS audit_checkpoints (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq         bigint NOT NULL,
  record_hash text NOT NULL,
  signed_at   timestamptz NOT NULL,
  key_id      text NOT NULL,
  public_key  text NOT NULL,
  signature   text NOT NULL,
  source      text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_audit_checkpoints_seq ON audit_checkpoints(seq);
DROP TRIGGER IF EXISTS trg_audit_checkpoints_immutable ON audit_checkpoints;
CREATE TRIGGER trg_audit_checkpoints_immutable
  BEFORE UPDATE OR DELETE ON audit_checkpoints
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- ---- Version appends (S4) -----------------------------------------------------
-- Replaces trg_no_edit_when_locked. A signed entry MAY be amended (decision 3),
-- but the new version must be the next in sequence, must be recorded in the
-- change log, and a voided entry takes no further versions.
CREATE OR REPLACE FUNCTION check_version_insert() RETURNS trigger AS $$
DECLARE head record;
BEGIN
  SELECT current_version, locked, voided INTO head FROM flight_entries WHERE id = NEW.entry_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Entry % does not exist', NEW.entry_id;
  END IF;
  IF head.voided THEN
    RAISE EXCEPTION 'Entry % is voided; no further versions permitted', NEW.entry_id;
  END IF;
  IF NOT ((NEW.version_no = 0 AND head.current_version = 0) OR NEW.version_no = head.current_version + 1) THEN
    RAISE EXCEPTION 'Version % of entry % is out of sequence (current version %)',
      NEW.version_no, NEW.entry_id, head.current_version;
  END IF;
  IF head.locked AND NOT NEW.logged THEN
    RAISE EXCEPTION 'Amending signed entry % must be recorded in the change log', NEW.entry_id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_no_edit_when_locked ON flight_entry_versions;
DROP TRIGGER IF EXISTS trg_version_insert_check ON flight_entry_versions;
CREATE TRIGGER trg_version_insert_check
  BEFORE INSERT ON flight_entry_versions
  FOR EACH ROW EXECUTE FUNCTION check_version_insert();

-- ---- Head-state transitions on flight_entries (S3, S7) -------------------------
--   * id, pilot_id, created_at never change; rows are never deleted;
--   * current_version only moves +1, to an existing version row, and the new
--     version starts unlocked;
--   * locked becomes true only when a signature for the current version exists,
--     and becomes false only together with a version increment;
--   * voided only goes false -> true, never on a locked entry; voided_at and
--     void_logged are set in that same update and are frozen afterwards;
--   * once voided, the head state is final.
CREATE OR REPLACE FUNCTION guard_flight_entry_head() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'flight_entries rows cannot be deleted; void the entry instead';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.current_version <> 0 OR NEW.locked OR NEW.locked_at IS NOT NULL
       OR NEW.voided OR NEW.voided_at IS NOT NULL OR NEW.void_logged THEN
      RAISE EXCEPTION 'A new entry must start at version 0, unlocked and not voided';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.id <> OLD.id OR NEW.pilot_id <> OLD.pilot_id OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'flight_entries.id, pilot_id and created_at are immutable';
  END IF;

  IF OLD.voided THEN
    IF NEW.voided IS DISTINCT FROM OLD.voided OR NEW.voided_at IS DISTINCT FROM OLD.voided_at
       OR NEW.void_logged IS DISTINCT FROM OLD.void_logged OR NEW.current_version <> OLD.current_version
       OR NEW.locked IS DISTINCT FROM OLD.locked OR NEW.locked_at IS DISTINCT FROM OLD.locked_at THEN
      RAISE EXCEPTION 'Entry % is voided; its state is final', OLD.id;
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.current_version <> OLD.current_version THEN
    IF NEW.current_version <> OLD.current_version + 1 THEN
      RAISE EXCEPTION 'current_version of entry % may only advance by one', OLD.id;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM flight_entry_versions WHERE entry_id = NEW.id AND version_no = NEW.current_version) THEN
      RAISE EXCEPTION 'Version % of entry % does not exist', NEW.current_version, OLD.id;
    END IF;
    IF NEW.locked THEN
      RAISE EXCEPTION 'A new version of entry % cannot start locked', OLD.id;
    END IF;
  END IF;

  IF NEW.locked AND NOT OLD.locked THEN
    IF NOT EXISTS (SELECT 1 FROM signatures WHERE entry_id = NEW.id AND version_no = NEW.current_version) THEN
      RAISE EXCEPTION 'Entry % cannot be locked without a signature on its current version', OLD.id;
    END IF;
  END IF;
  IF OLD.locked AND NOT NEW.locked AND NEW.current_version = OLD.current_version THEN
    RAISE EXCEPTION 'Signed entry % can only be reopened by a new version', OLD.id;
  END IF;
  IF NEW.locked = OLD.locked AND NEW.locked_at IS DISTINCT FROM OLD.locked_at THEN
    RAISE EXCEPTION 'locked_at of entry % cannot change without a lock transition', OLD.id;
  END IF;

  IF NEW.voided AND NOT OLD.voided THEN
    IF OLD.locked OR NEW.locked THEN
      RAISE EXCEPTION 'Signed entry % cannot be voided', OLD.id;
    END IF;
    IF NEW.current_version <> OLD.current_version THEN
      RAISE EXCEPTION 'Voiding entry % cannot also change its version', OLD.id;
    END IF;
  ELSIF NEW.voided_at IS DISTINCT FROM OLD.voided_at OR NEW.void_logged IS DISTINCT FROM OLD.void_logged THEN
    RAISE EXCEPTION 'voided_at / void_logged of entry % can only be set when voiding it', OLD.id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_flight_entries_guard ON flight_entries;
CREATE TRIGGER trg_flight_entries_guard
  BEFORE INSERT OR UPDATE OR DELETE ON flight_entries
  FOR EACH ROW EXECUTE FUNCTION guard_flight_entry_head();

-- ---- Signature inserts (S6, S12) ----------------------------------------------
-- A signature attests the entry's current version (matching content hash) of
-- an entry that is neither voided nor already signed.
CREATE OR REPLACE FUNCTION check_signature_insert() RETURNS trigger AS $$
DECLARE head record; vhash text;
BEGIN
  SELECT current_version, locked, voided INTO head FROM flight_entries WHERE id = NEW.entry_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Entry % does not exist', NEW.entry_id;
  END IF;
  IF head.voided THEN
    RAISE EXCEPTION 'Entry % is voided and cannot be signed', NEW.entry_id;
  END IF;
  IF head.locked THEN
    RAISE EXCEPTION 'Entry % is already signed', NEW.entry_id;
  END IF;
  IF NEW.version_no <> head.current_version THEN
    RAISE EXCEPTION 'A signature must attest the current version of entry %', NEW.entry_id;
  END IF;
  SELECT content_hash INTO vhash FROM flight_entry_versions WHERE entry_id = NEW.entry_id AND version_no = NEW.version_no;
  IF vhash IS DISTINCT FROM NEW.content_hash THEN
    RAISE EXCEPTION 'Signature content hash does not match version % of entry %', NEW.version_no, NEW.entry_id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_signature_insert_check ON signatures;
CREATE TRIGGER trg_signature_insert_check
  BEFORE INSERT ON signatures
  FOR EACH ROW EXECUTE FUNCTION check_signature_insert();

-- ---- Ledger appends: contiguous seq, correct prev_hash -------------------------
CREATE OR REPLACE FUNCTION check_ledger_append() RETURNS trigger AS $$
DECLARE last record;
BEGIN
  SELECT seq, record_hash INTO last FROM audit_ledger ORDER BY seq DESC LIMIT 1;
  IF NOT FOUND THEN
    IF NEW.seq <> 0 OR NEW.prev_hash <> repeat('0', 64) THEN
      RAISE EXCEPTION 'The first ledger record must have seq 0 and the genesis prev_hash';
    END IF;
  ELSIF NEW.seq <> last.seq + 1 OR NEW.prev_hash <> last.record_hash THEN
    RAISE EXCEPTION 'Ledger append out of sequence (expected seq %)', last.seq + 1;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_ledger_append_check ON audit_ledger;
CREATE TRIGGER trg_ledger_append_check
  BEFORE INSERT ON audit_ledger
  FOR EACH ROW EXECUTE FUNCTION check_ledger_append();

-- ---- TRUNCATE bypasses row triggers: forbid it on append-only tables (S13) -----
CREATE OR REPLACE FUNCTION forbid_truncate() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Table % is append-only; TRUNCATE is not permitted', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['flight_entries','flight_entry_versions','signatures','audit_ledger',
                           'audit_checkpoints','account_events','stripe_events','entry_imports',
                           'role_changes','signoff_requests','signoff_request_entries'] LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', 'trg_' || t || '_no_truncate', t);
      EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION forbid_truncate()',
                     'trg_' || t || '_no_truncate', t);
    END IF;
  END LOOP;
END
$$;

-- ---- Row-level security and API-role grants (S14) ------------------------------
-- Supabase exposes the public schema through PostgREST to the anon and
-- authenticated roles. The app never uses that path: it connects as the table
-- owner, which bypasses RLS. Enabling RLS with no policies therefore denies the
-- API roles everything without affecting the app. Covers every table in public,
-- including the unused legacy tables (flights, flight_legs, ...). Keep this
-- block LAST in schema.sql so tables created above are included on first run.
-- See docs/database-roles.sql for a least-privilege application role.
DO $$
DECLARE r record; api_role text;
BEGIN
  FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
    BEGIN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', r.tablename);
    EXCEPTION WHEN insufficient_privilege THEN
      RAISE WARNING 'Could not enable RLS on public.% (not owner)', r.tablename;
    END;
  END LOOP;
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role) THEN
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', api_role);
      EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', api_role);
      EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM %I', api_role);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', api_role);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', api_role);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM %I', api_role);
    END IF;
  END LOOP;
END
$$;
-- ===== END fix/sign =====
