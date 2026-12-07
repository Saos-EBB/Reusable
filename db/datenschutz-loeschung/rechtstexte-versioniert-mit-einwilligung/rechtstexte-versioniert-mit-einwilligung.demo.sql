-- Demo mit Prüfungen zu rechtstexte-versioniert-mit-einwilligung.sql (nur Wegwerf-DB)
-- ACHTUNG: Diese Datei legt Beispieldaten an. Nie in eine echte Datenbank einspielen. Sie bricht ab, wenn nicht im
--          Schema demo_legal gearbeitet wird; der Aufruf unten legt dieses Schema an, spielt Schema und Demo darin
--          ein und löscht es wieder (consents lässt sich per Trigger nicht leeren, nur mit dem Schema verwerfen).
-- Starten:   psql -v ON_ERROR_STOP=1 -d <wegwerf-db> -c 'CREATE SCHEMA demo_legal' -c 'SET search_path = demo_legal' \
--              -f rechtstexte-versioniert-mit-einwilligung.sql -f rechtstexte-versioniert-mit-einwilligung.demo.sql \
--              -c 'DROP SCHEMA demo_legal CASCADE'
-- Geprüft:   ja, am 2026-12-07 mit dem Aufruf oben (postgres:17-alpine, PostgreSQL 17.12, Wegwerf-Container ohne Ports)

DO $$ BEGIN
    IF current_schema() IS DISTINCT FROM 'demo_legal' THEN
        RAISE EXCEPTION 'Demo nur im Schema demo_legal (siehe Starten), nicht in %', current_schema();
    END IF;
    IF EXISTS (SELECT 1 FROM documents) THEN
        RAISE EXCEPTION 'Demo braucht ein frisches Schema (consents ist nicht löschbar)';
    END IF;
END $$;

DO $$
DECLARE
    code text;
BEGIN
    PERFORM set_default_lang('de');
    PERFORM set_default_lang('de');
    ASSERT (SELECT count(*) FROM state) = 1;
    BEGIN INSERT INTO state VALUES (false, 'en'); EXCEPTION WHEN check_violation THEN code := 'check'; END;
    ASSERT code = 'check', 'zweite Zeile in state ist unmöglich';

    -- Versionen: gleicher Text (auch mit CRLF, Leerraum außen) gibt keine neue Version
    ASSERT import_document('terms', 'de', 'AGB Fassung A') = 1;
    ASSERT import_document('terms', 'de', E'\r\n  AGB Fassung A \r\n\r\n') = 1, 'nur Zeilenenden/Rand anders';
    ASSERT import_document('privacy', 'de', 'Datenschutz A') = 1;
    ASSERT import_document('art9_health', 'de', 'Einwilligung Gesundheit') = 1;
    ASSERT import_document('terms', 'en', 'Terms A') = 1, 'Version zählt pro Sprache';
    ASSERT (SELECT body FROM documents WHERE kind = 'terms' AND lang = 'de') = E'AGB Fassung A\n';
    ASSERT (SELECT sha256 FROM documents WHERE kind = 'terms' AND lang = 'de')
         = sha256(convert_to(E'AGB Fassung A\n', 'UTF8'));

    -- Zustimmung zeigt auf die damals neueste Fassung
    PERFORM record_consent(1, ARRAY['terms', 'privacy', 'terms']);
    ASSERT (SELECT count(*) FROM consents WHERE user_id = 1) = 2, 'doppelte Art zählt einmal';

    ASSERT import_document('terms', 'de', 'AGB Fassung B') = 2;
    PERFORM record_consent(2, ARRAY['terms']);
    ASSERT (SELECT d.body FROM consents c JOIN documents d ON d.id = c.document_id
            WHERE c.user_id = 1 AND c.kind = 'terms') = E'AGB Fassung A\n', 'User 1 bleibt bei Fassung A';
    ASSERT (SELECT version FROM consents WHERE user_id = 2) = 2;
    ASSERT import_document('terms', 'de', 'AGB Fassung A') = 3, 'zurück zu A ist trotzdem eine neue Version';

    -- Alles oder nichts: eine unbekannte Art schreibt auch die gültigen nicht
    code := NULL;
    BEGIN PERFORM record_consent(3, ARRAY['terms', 'imprint']); EXCEPTION WHEN no_data_found THEN code := 'nd'; END;
    ASSERT code = 'nd';
    ASSERT NOT EXISTS (SELECT 1 FROM consents WHERE user_id = 3);

    -- Schmaler Port: User aus der Transaktion, nur art9_*
    code := NULL;
    BEGIN PERFORM record_own_consent(ARRAY['art9_health']); EXCEPTION WHEN raise_exception THEN code := 'nouser'; END;
    ASSERT code = 'nouser', 'ohne app.current_user_id kein Schreiben';
    PERFORM set_config('app.current_user_id', '7', true);
    PERFORM record_own_consent(ARRAY['art9_health']);
    ASSERT (SELECT kind FROM consents WHERE user_id = 7) = 'art9_health';
    code := NULL;
    BEGIN PERFORM record_own_consent(ARRAY['art9_health', 'terms']); EXCEPTION WHEN insufficient_privilege THEN code := 'priv'; END;
    ASSERT code = 'priv', 'AGB-Zustimmung geht nicht über den schmalen Port';

    -- Nur anhängen
    code := NULL;
    BEGIN UPDATE consents SET version = 99; EXCEPTION WHEN integrity_constraint_violation THEN code := 'ro'; END;
    ASSERT code = 'ro';
    code := NULL;
    BEGIN DELETE FROM consents; EXCEPTION WHEN integrity_constraint_violation THEN code := 'ro'; END;
    ASSERT code = 'ro';
    RAISE NOTICE 'ok';
END $$;
