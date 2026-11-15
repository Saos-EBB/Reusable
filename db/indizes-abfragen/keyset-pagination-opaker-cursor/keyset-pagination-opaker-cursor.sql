-- Seitenweise Listen mit Keyset-Cursor statt OFFSET: Abfrage und passender Index
-- Wozu:      OFFSET 100000 liest und verwirft 100000 Zeilen, und neue Einträge verschieben die Seiten
--            (Zeilen erscheinen doppelt oder fehlen). Keyset-Pagination fragt stattdessen
--            "alles nach dem letzten Eintrag, den ich gesehen habe" und springt per Index direkt dorthin.
-- Ablauf:    1. Eindeutige Sortierung festlegen: (created_at DESC, id DESC). Die id bricht Gleichstände.
--            2. Erste Seite: ORDER BY ... LIMIT n+1 (eine Zeile mehr zeigt, ob es weitergeht).
--            3. Folgeseite: WHERE (created_at, id) < (letzter_zeitstempel, letzte_id), gleiche Sortierung.
--            4. Index über Filterspalte + Sortierspalten in derselben Reihenfolge und Richtung.
-- Herkunft:  YourBrand: backend/migrations/015_notifications_feed_index.sql,
--            backend/migrations/013_media_uploads_pending_queue_index.sql, backend/docs/architecture.md
-- Braucht:   PostgreSQL (geprüft mit 16)
-- Starten:   createdb ref_keyset && psql -v ON_ERROR_STOP=1 -d ref_keyset -f keyset-pagination-opaker-cursor.sql
-- Geprüft:   ja, am 2026-11-15 mit psql -v ON_ERROR_STOP=1 -d ref_12_db_keyset -f keyset-pagination-opaker-cursor.sql

CREATE TABLE IF NOT EXISTS messages (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    room_id    integer NOT NULL,
    body       text NOT NULL,
    hidden     boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now()
);

-- Der Index muss alle drei Dinge abdecken: Filter (room_id), Sortierung und Cursor (created_at, id),
-- in der Richtung der Abfrage. Dann ist jede Seite ein kurzer Index-Scan, egal wie tief man ist.
CREATE INDEX IF NOT EXISTS idx_messages_room_feed ON messages (room_id, created_at DESC, id DESC);

-- Variante als Teilindex für eine Warteschlange: nur die Zeilen, die die Liste je zeigt.
-- Die Abfrage muss die Bedingung dann wörtlich enthalten (WHERE NOT hidden).
CREATE INDEX IF NOT EXISTS idx_messages_visible_queue ON messages (created_at, id) WHERE NOT hidden;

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
