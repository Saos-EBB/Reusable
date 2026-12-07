-- Demo mit Prüfungen zu upload-budget-und-tageslimit.sql (nur Wegwerf-DB)
-- ACHTUNG: Diese Datei löscht Daten (TRUNCATE) und legt Beispieldaten an. Nie in eine echte Datenbank
--          einspielen. Sie bricht ab, wenn nicht im Schema demo_upload gearbeitet wird; der Aufruf unten legt
--          dieses Schema an, spielt Schema und Demo darin ein und löscht es wieder.
-- Starten:   createdb ref_upload && psql -v ON_ERROR_STOP=1 -d ref_upload -c 'CREATE SCHEMA demo_upload' -c 'SET search_path = demo_upload' \
--              -f upload-budget-und-tageslimit.sql -f upload-budget-und-tageslimit.demo.sql -c 'DROP SCHEMA demo_upload CASCADE'
-- Geprüft:   ja, am 2026-12-07 mit dem Aufruf oben (PostgreSQL 17.12, Wegwerf-Container postgres:17-alpine)

DO $$ BEGIN
    IF current_schema() IS DISTINCT FROM 'demo_upload' THEN
        RAISE EXCEPTION 'Demo nur im Schema demo_upload (siehe Starten), nicht in %', current_schema();
    END IF;
END $$;

-- ---- Demo mit Prüfungen -------------------------------------------------------------------
TRUNCATE uploads, upload_daily;
DO $$
BEGIN
    -- Profil-Budget 1000 Bytes für Nutzer 1.
    ASSERT reserve(1, 1, 'profile', 600, 'tmp/1', 1000, 3) = 'ok';
    ASSERT reserve(2, 1, 'profile', 400, 'tmp/2', 1000, 3) = 'ok', 'genau das Budget ist erlaubt';
    ASSERT reserve(3, 1, 'profile', 1, 'tmp/3', 1000, 3) = 'budget', 'Budget voll';
    ASSERT NOT EXISTS (SELECT 1 FROM uploads WHERE id = 3), 'abgelehnt heißt: keine Zeile';
    ASSERT reserve(4, 2, 'profile', 900, 'tmp/4', 1000, 3) = 'ok', 'anderer Nutzer hat eigenes Budget';

    -- Abgelehnte und gelöschte Profil-Dateien geben Budget frei.
    UPDATE uploads SET status = 'rejected' WHERE id = 2;
    ASSERT reserve(5, 1, 'profile', 300, 'tmp/5', 1000, 3) = 'ok';
    DELETE FROM uploads WHERE id = 1;
    ASSERT reserve(6, 1, 'profile', 700, 'tmp/6', 1000, 3) = 'ok';
    ASSERT reserve(7, 1, 'profile', 1, 'tmp/7', 1000, 3) = 'budget';

    -- Chat: Tageslimit 3 für Nutzer 1.
    ASSERT reserve(10, 1, 'chat', 50, 'tmp/10', 1000, 3) = 'ok';
    ASSERT reserve(11, 1, 'chat', 50, 'tmp/11', 1000, 3) = 'ok';
    ASSERT reserve(12, 1, 'chat', 50, 'tmp/12', 1000, 3) = 'ok';
    ASSERT reserve(13, 1, 'chat', 50, 'tmp/13', 1000, 3) = 'daily', 'Tageslimit erreicht';
    ASSERT reserve(14, 2, 'chat', 50, 'tmp/14', 1000, 3) = 'ok', 'anderer Nutzer hat eigenes Limit';
    ASSERT reserve(15, 1, 'chat', 5000, 'tmp/15', 1000, 3) = 'daily', 'Chat zählt Stück, nicht Bytes';

    -- Löschen und neu hochladen bleibt gesperrt: der Zähler sinkt nicht.
    DELETE FROM uploads WHERE owner_id = 1 AND purpose = 'chat';
    ASSERT reserve(16, 1, 'chat', 50, 'tmp/16', 1000, 3) = 'daily', 'Löschen gibt kein Kontingent zurück';
    ASSERT (SELECT n FROM upload_daily WHERE owner_id = 1) = 3;

    -- Ein voller Zähler von gestern sperrt heute nicht.
    INSERT INTO upload_daily VALUES (3, (now() AT TIME ZONE 'UTC')::date - 1, 99);
    ASSERT reserve(17, 3, 'chat', 50, 'tmp/17', 1000, 3) = 'ok', 'neuer UTC-Tag, neues Limit';

    -- Chat-Uploads belasten das Profil-Budget nicht.
    ASSERT reserve(18, 3, 'profile', 1000, 'tmp/18', 1000, 3) = 'ok';
    RAISE NOTICE 'ok';
END $$;
