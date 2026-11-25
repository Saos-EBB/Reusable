-- Demo mit Prüfungen zu keyset-pagination-opaker-cursor.sql (nur Wegwerf-DB)
-- ACHTUNG: Diese Datei löscht Daten (TRUNCATE/DELETE) und legt Beispieldaten an. Nie in eine echte
--          Datenbank einspielen. Sie bricht ab, wenn nicht im Schema demo_keyset gearbeitet wird; der
--          Aufruf unten legt dieses Schema an, spielt Schema und Demo darin ein und löscht es wieder.
-- Starten:   createdb ref_keyset && psql -v ON_ERROR_STOP=1 -d ref_keyset -c 'CREATE SCHEMA demo_keyset' -c 'SET search_path = demo_keyset' \
--              -f keyset-pagination-opaker-cursor.sql -f keyset-pagination-opaker-cursor.demo.sql -c 'DROP SCHEMA demo_keyset CASCADE'
-- Geprüft:   ja, am 2026-11-25 mit dem Aufruf oben (PostgreSQL 16.16)

DO $$ BEGIN
    IF current_schema() IS DISTINCT FROM 'demo_keyset' THEN
        RAISE EXCEPTION 'Demo nur im Schema demo_keyset (siehe Starten), nicht in %', current_schema();
    END IF;
END $$;

TRUNCATE messages;
-- 5000 Nachrichten in Raum 1; je 10 teilen sich denselben Zeitstempel (kommt bei Massen-Inserts
-- und now() in einer Transaktion ständig vor).
INSERT INTO messages (room_id, body, created_at)
SELECT 1, 'msg ' || g, timestamptz '2026-01-01' + (g / 10) * interval '1 second'
FROM generate_series(1, 5000) g;
INSERT INTO messages (room_id, body) SELECT 2, 'other room' FROM generate_series(1, 100);
ANALYZE messages;

DO $$
DECLARE
    page_size constant int := 7;
    cur_t  timestamptz;          -- Cursor: Sortierwert ...
    cur_id uuid;                 -- ... und id der letzten gelieferten Zeile
    seen   int := 0;
    pages  int := 0;
    got    int;
    r      record;
    plan   text;
    uses_index boolean := false;
BEGIN
    LOOP
        got := 0;
        FOR r IN
            SELECT id, created_at FROM messages
            WHERE room_id = 1
              -- Zeilenvergleich: (a, b) < (x, y) heißt a < x ODER (a = x UND b < y). Genau die
              -- Fortsetzung der Sortierung, und PostgreSQL kann sie direkt im Index ansteuern.
              -- Nur created_at < cur_t würde die restlichen Zeilen mit gleichem Zeitstempel verlieren.
              AND (cur_t IS NULL OR (created_at, id) < (cur_t, cur_id))
            ORDER BY created_at DESC, id DESC
            LIMIT page_size
        LOOP
            got := got + 1;
            cur_t := r.created_at;
            cur_id := r.id;
        END LOOP;
        EXIT WHEN got = 0;
        seen := seen + got;
        pages := pages + 1;
    END LOOP;
    ASSERT seen = 5000, 'jede Zeile genau einmal, trotz gleicher Zeitstempel: ' || seen;
    ASSERT pages = 715;

    -- Zum Vergleich der fehlerhafte Cursor ohne id: nach der ersten Seite fehlen Zeilen.
    SELECT count(*) INTO got FROM (
        SELECT 1 FROM messages WHERE room_id = 1
          AND created_at < (SELECT created_at FROM messages WHERE room_id = 1
                            ORDER BY created_at DESC, id DESC OFFSET 6 LIMIT 1)
    ) rest;
    ASSERT got < 5000 - 7, 'ohne Tiebreaker gehen Zeilen verloren';

    -- Der Plan einer tiefen Seite nutzt den Index (kein Sort, kein Seq Scan).
    FOR plan IN EXECUTE format(
        'EXPLAIN SELECT id FROM messages WHERE room_id = 1 AND (created_at, id) < (%L::timestamptz, %L::uuid)
         ORDER BY created_at DESC, id DESC LIMIT 7', timestamptz '2026-01-01 00:02:00', gen_random_uuid())
    LOOP
        uses_index := uses_index OR plan LIKE '%idx_messages_room_feed%';
        ASSERT plan NOT LIKE '%Sort%', plan;
    END LOOP;
    ASSERT uses_index;
    RAISE NOTICE 'ok';
END $$;
