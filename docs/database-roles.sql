-- Least-privilege database role for the Airdeck Log application (fix/sign, S14).
--
-- NOT run by `npm run migrate`. Apply by hand as the schema owner (e.g. the
-- Supabase `postgres` role) after the migration, then point DATABASE_URL at
-- the new role. Migrations keep running as the owner (MIGRATION_DATABASE_URL /
-- the deploy pipeline), never as the app role.
--
-- Why: today the app connects as the table owner, which bypasses row-level
-- security and could ALTER/DISABLE the append-only triggers or TRUNCATE. With
-- this role the app can only do what the code needs: INSERT into the
-- append-only tables, and UPDATE the few mutable columns. The triggers in
-- schema.sql still enforce the head-state rules on top of these grants.
--
-- RLS: schema.sql enables RLS on every public table with NO policies, which
-- denies the Supabase API roles (anon, authenticated) everything. A non-owner
-- app role is subject to RLS too, so this script adds one permissive policy
-- per table scoped to airdesk_app only.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'airdesk_app') THEN
    -- Set the password out of band: ALTER ROLE airdesk_app PASSWORD '...';
    CREATE ROLE airdesk_app LOGIN NOINHERIT NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END
$$;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM airdesk_app;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM airdesk_app;
GRANT USAGE ON SCHEMA public TO airdesk_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO airdesk_app;

-- Append-only tables: read + insert only (UPDATE/DELETE/TRUNCATE also refused by triggers).
GRANT SELECT, INSERT ON flight_entry_versions, signatures, audit_ledger, audit_checkpoints,
                        account_events, role_changes TO airdesk_app;
-- stripe_events: insert, then processed_at/result are filled in.
GRANT SELECT, INSERT ON stripe_events TO airdesk_app;
GRANT UPDATE (processed_at, result, user_id) ON stripe_events TO airdesk_app;
-- entry_imports: insert; entry_id is forwarded when a voided import is re-pushed.
GRANT SELECT, INSERT ON entry_imports TO airdesk_app;
GRANT UPDATE (entry_id) ON entry_imports TO airdesk_app;

-- flight_entries: insert, and only the head-state columns may change (the
-- guard trigger restricts the transitions). No DELETE.
GRANT SELECT, INSERT ON flight_entries TO airdesk_app;
GRANT UPDATE (current_version, locked, locked_at, voided, voided_at, void_logged) ON flight_entries TO airdesk_app;

-- Sign-off requests are mutable workflow state (consumed, invalidated, OTP).
GRANT SELECT, INSERT, UPDATE ON signoff_requests, signoff_request_entries TO airdesk_app;

-- Accounts, tokens and reference data. No DELETE on pilots (accounts are
-- anonymised in place); import tokens are revoked, not deleted.
GRANT SELECT, INSERT, UPDATE ON pilots, import_tokens TO airdesk_app;
GRANT SELECT, INSERT, UPDATE ON airports, aircraft, icao_types, fstd_devices, simulators TO airdesk_app;
-- The admin reseed of ICAO types / simulators replaces the whole list.
GRANT DELETE ON icao_types, simulators TO airdesk_app;

-- Legacy tables (flights, flight_legs, flight_revisions, flight_signatures) are
-- unused: no grants at all.

-- One permissive RLS policy per granted table, for the app role only.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['flight_entries','flight_entry_versions','signatures','audit_ledger','audit_checkpoints',
                           'account_events','role_changes','stripe_events','entry_imports','signoff_requests',
                           'signoff_request_entries','pilots','import_tokens','airports','aircraft','icao_types',
                           'fstd_devices','simulators'] LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('DROP POLICY IF EXISTS airdesk_app_all ON public.%I', t);
      EXECUTE format('CREATE POLICY airdesk_app_all ON public.%I TO airdesk_app USING (true) WITH CHECK (true)', t);
    END IF;
  END LOOP;
END
$$;

-- Tables added by later migrations need explicit grants (and a policy) here;
-- nothing is granted by default.
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM airdesk_app;
