-- Demo mit Prüfungen zu soft-delete-und-pseudonymisierung.sql (nur Wegwerf-DB)
-- ACHTUNG: Diese Datei löscht Daten (TRUNCATE/DELETE) und legt Beispieldaten an. Nie in eine echte
--          Datenbank einspielen. Sie bricht ab, wenn nicht im Schema demo_gdpr gearbeitet wird; der
--          Aufruf unten legt dieses Schema an, spielt Schema und Demo darin ein und löscht es wieder.
-- Starten:   createdb ref_gdpr && psql -v ON_ERROR_STOP=1 -d ref_gdpr -c 'CREATE SCHEMA demo_gdpr' -c 'SET search_path = demo_gdpr' \
--              -f soft-delete-und-pseudonymisierung.sql -f soft-delete-und-pseudonymisierung.demo.sql -c 'DROP SCHEMA demo_gdpr CASCADE'
-- Geprüft:   ja, am 2026-11-25 mit dem Aufruf oben (PostgreSQL 16.16)

DO $$ BEGIN
    IF current_schema() IS DISTINCT FROM 'demo_gdpr' THEN
        RAISE EXCEPTION 'Demo nur im Schema demo_gdpr (siehe Starten), nicht in %', current_schema();
    END IF;
END $$;

-- ---- Demo mit Prüfungen -------------------------------------------------------------------
DELETE FROM consent_logs; DELETE FROM sensitive_data; DELETE FROM refresh_tokens; DELETE FROM profiles;
DELETE FROM users WHERE id <> '00000000-0000-0000-0000-000000000000';

DO $$
DECLARE
    due    uuid := gen_random_uuid();   -- vor 40 Tagen gelöscht
    recent uuid := gen_random_uuid();   -- vor 5 Tagen gelöscht, Frist läuft
    active uuid := gen_random_uuid();
    threw  boolean := false;
BEGIN
    INSERT INTO users (id, email, password_hash, deleted_at) VALUES
        (due, 'due@example.com', 'hash', now() - interval '40 days'),
        (recent, 'recent@example.com', 'hash', now() - interval '5 days'),
        (active, 'active@example.com', 'hash', NULL);
    INSERT INTO profiles VALUES (due, 'anna', 'Bio');
    INSERT INTO refresh_tokens (user_id, token_hash) VALUES (due, encode(sha256('t1'), 'hex'));
    INSERT INTO sensitive_data VALUES (due, 'geheim');
    INSERT INTO consent_logs (user_id, document) VALUES (due, 'agb-v1');

    ASSERT (SELECT array_agg(id) FROM users_pending_pseudonymization) = ARRAY[due];

    PERFORM pseudonymize_user(due);
    ASSERT (SELECT email IS NULL AND password_hash IS NULL AND pseudonymized_at IS NOT NULL FROM users WHERE id = due);
    ASSERT (SELECT nickname FROM profiles WHERE user_id = due) = 'Gelöschter Nutzer';
    ASSERT NOT EXISTS (SELECT 1 FROM refresh_tokens WHERE user_id = due);
    ASSERT NOT EXISTS (SELECT 1 FROM sensitive_data WHERE user_id = due);
    ASSERT (SELECT user_id FROM consent_logs WHERE document = 'agb-v1') = '00000000-0000-0000-0000-000000000000',
           'Nachweis bleibt, aber ohne Personenbezug';
    ASSERT NOT EXISTS (SELECT 1 FROM users_pending_pseudonymization);

    BEGIN
        PERFORM pseudonymize_user(active);          -- aktives Konto: muss werfen
    EXCEPTION WHEN raise_exception THEN threw := true;
    END;
    ASSERT threw;
    threw := false;
    BEGIN
        PERFORM pseudonymize_user(due);             -- zweiter Lauf: muss werfen
    EXCEPTION WHEN raise_exception THEN threw := true;
    END;
    ASSERT threw;
    ASSERT (SELECT email FROM users WHERE id = active) = 'active@example.com';
    RAISE NOTICE 'ok';
END $$;
