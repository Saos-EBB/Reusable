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
-- Starten:   createdb ref_keyset && psql -v ON_ERROR_STOP=1 -d ref_keyset -f keyset-pagination-opaker-cursor.sql   (nur Schema, ohne Daten zu löschen)
--            Demo mit Prüfungen: keyset-pagination-opaker-cursor.demo.sql (löscht Daten, nur Wegwerf-DB, siehe dort)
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
