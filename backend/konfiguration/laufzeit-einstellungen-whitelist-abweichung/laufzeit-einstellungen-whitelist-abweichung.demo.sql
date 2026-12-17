-- Demo mit Prüfungen zu laufzeit-einstellungen-whitelist-abweichung.sql (nur Wegwerf-DB)
-- ACHTUNG: Diese Datei löscht Daten (TRUNCATE) und legt Beispieldaten an. Nie in eine echte Datenbank einspielen.
--          Sie bricht ab, wenn nicht im Schema demo_einstellungen gearbeitet wird; der Aufruf unten legt dieses
--          Schema an, spielt Schema und Demo darin ein und löscht es wieder.
-- Starten:   psql -v ON_ERROR_STOP=1 -d <wegwerf-db> -c 'CREATE SCHEMA demo_einstellungen' -c 'SET search_path = demo_einstellungen' \
--              -f laufzeit-einstellungen-whitelist-abweichung.sql -f laufzeit-einstellungen-whitelist-abweichung.demo.sql \
--              -c 'DROP SCHEMA demo_einstellungen CASCADE'
-- Geprüft:   ja, am 2026-12-17 mit dem Aufruf oben (postgres:17-alpine, PostgreSQL 17.12, Wegwerf-Container)
--
-- Die Statements sind dieselben wie in PG_SQL der .ts-Datei. Geprüft wird: Upsert überschreibt statt doppelt,
-- DELETE setzt ein Feld zurück, Akteur kommt aus set_config, ein Fehler im Audit nimmt auch die Einstellung zurück.

DO $$ BEGIN
    IF current_schema() IS DISTINCT FROM 'demo_einstellungen' THEN
        RAISE EXCEPTION 'Demo nur im Schema demo_einstellungen (siehe Starten), nicht in %', current_schema();
    END IF;
END $$;

TRUNCATE einstellungen, audit RESTART IDENTITY;

-- 1. Zwei Felder setzen, in einer Transaktion mit Audit-Zeile
BEGIN;
SELECT set_config('app.user_id', '00000000-0000-4000-8000-000000000001', true);
INSERT INTO einstellungen (modul, feld, wert, geaendert_von) VALUES ('shop', 'titel', '"Neuer Laden"', '00000000-0000-4000-8000-000000000001')
    ON CONFLICT (modul, feld) DO UPDATE SET wert = excluded.wert, geaendert = now(), geaendert_von = excluded.geaendert_von;
INSERT INTO einstellungen (modul, feld, wert, geaendert_von) VALUES ('shop', 'proSeite', '50', '00000000-0000-4000-8000-000000000001')
    ON CONFLICT (modul, feld) DO UPDATE SET wert = excluded.wert, geaendert = now(), geaendert_von = excluded.geaendert_von;
SELECT audit_log('einstellung_geaendert', 'shop', 'Weihnachten', '{"titel":{"alt":null,"neu":"Neuer Laden"},"proSeite":{"alt":null,"neu":50}}');
COMMIT;

-- 2. Dasselbe Feld nochmal: eine Zeile, neuer Wert
INSERT INTO einstellungen (modul, feld, wert) VALUES ('shop', 'proSeite', '30')
    ON CONFLICT (modul, feld) DO UPDATE SET wert = excluded.wert, geaendert = now(), geaendert_von = excluded.geaendert_von;

DO $$ BEGIN
    ASSERT (SELECT count(*) FROM einstellungen) = 2, 'Upsert legt keine zweite Zeile an';
    ASSERT (SELECT wert FROM einstellungen WHERE modul = 'shop' AND feld = 'proSeite') = '30'::jsonb, 'Upsert überschreibt';
    ASSERT (SELECT jsonb_typeof(wert) FROM einstellungen WHERE feld = 'titel') = 'string', 'jsonb hält den Typ';
    ASSERT (SELECT akteur FROM audit WHERE id = 1) = '00000000-0000-4000-8000-000000000001', 'Akteur aus set_config';
    ASSERT nullif(current_setting('app.user_id', true), '') IS NULL, 'set_config(..., true) gilt nur in der Transaktion';
END $$;

-- 3. Zurücksetzen = Zeile löschen (die Basis aus der Datei gilt wieder)
DELETE FROM einstellungen WHERE modul = 'shop' AND feld = 'proSeite';

-- 4. Audit scheitert (grund zu lang) → auch die Einstellung ist nicht gespeichert
DO $$ BEGIN
    BEGIN
        INSERT INTO einstellungen (modul, feld, wert) VALUES ('shop', 'proSeite', '99');
        PERFORM audit_log('einstellung_geaendert', 'shop', repeat('x', 501), '{}');
        RAISE EXCEPTION 'audit_log hätte scheitern müssen';
    EXCEPTION WHEN check_violation THEN
        NULL; -- Unterblock zurückgerollt, wie ROLLBACK in der App
    END;
END $$;

DO $$ BEGIN
    ASSERT NOT EXISTS (SELECT 1 FROM einstellungen WHERE feld = 'proSeite'), 'DELETE setzt zurück, gescheiterter Block hinterlässt nichts';
    ASSERT (SELECT count(*) FROM audit) = 1, 'keine Audit-Zeile aus dem gescheiterten Block';
    RAISE NOTICE 'ok: Upsert je (modul, feld), DELETE setzt zurück, Audit und Einstellung nur gemeinsam';
END $$;
