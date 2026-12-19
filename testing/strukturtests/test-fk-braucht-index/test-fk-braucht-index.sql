-- Fremdschlüssel ohne Index finden und die fehlenden Indizes anlegen (Gegenstück zum Strukturtest)
--
-- Wozu:      PostgreSQL legt für die Kind-Spalte eines Fremdschlüssels keinen Index an. Beim Löschen
--            (oder Ändern des Schlüssels) einer Elternzeile wird die Kindtabelle dann für jede
--            betroffene Zeile ganz durchsucht. Im Original fiel das im Lasttest auf: Löschen aus einer
--            Tabelle mit 150.000 Zeilen und vier FK ohne Index dauerte über zwei Minuten statt Sekunden.
--            Diese Datei enthält die Suchabfrage und die Migration, die die Lücken schließt.
-- Ablauf:    1. View `fk_without_index`: Fremdschlüssel, deren Spalten nicht VORN in einem gültigen,
--               vollständigen Index stehen.
--            2. Migration: je Treffer `CREATE INDEX IF NOT EXISTS idx_<tabelle>_<spalten>` (idempotent,
--               darf beliebig oft laufen; die Demo selbst legt ihr Schema `fk_demo` neu an und räumt es am Ende auf,
--               sodass auch die ganze Datei beliebig oft läuft).
--            3. Prüfung: die View ist danach leer.
-- Herkunft:  YourBrand: backend/migrations/014_fk_missing_indexes.sql; eigenes Projekt (privat): backend/tests/test_fk_indexes.py
-- Braucht:   PostgreSQL (geprüft mit 16), keine Erweiterungen
-- Starten:   createdb ref_28_testing_fk_sql && psql -v ON_ERROR_STOP=1 -d ref_28_testing_fk_sql -f test-fk-braucht-index.sql; dropdb ref_28_testing_fk_sql
-- Geprüft:   ja, am 2026-11-16 mit dem Befehl oben; am 2026-11-25 die Datei zweimal hintereinander (Postgres 16)
--
-- Fallstricke:
-- - Auf großen Tabellen im laufenden Betrieb sperrt CREATE INDEX Schreibzugriffe. Dann
--   `CREATE INDEX CONCURRENTLY` verwenden; das geht NICHT in einer Transaktion und nicht in einem
--   DO-Block. In dem Fall die Befehle aus Schritt 2 nur erzeugen lassen und einzeln ausführen.
-- - Die im Original von Hand geschriebene Liste (39 Zeilen `CREATE INDEX IF NOT EXISTS ...`) ist als
--   Migration besser lesbar und im Review prüfbar. Der DO-Block hier zeigt, wie man die Liste erzeugt.
-- - Nicht jeder Treffer braucht einen Index: wird die Elterntabelle nie gelöscht, ist er nur Schreiblast.

-- ── Demo-Schema ─────────────────────────────────────────────────────────────
-- Eigenes Schema: die Suche (current_schema()) sieht nur die Demo-Tabellen, ein Neustart räumt Reste auf,
-- und am Ende der Datei verschwindet alles wieder. In einer echten DB nur die Abschnitte 1 bis 3 verwenden.
DROP SCHEMA IF EXISTS fk_demo CASCADE;
CREATE SCHEMA fk_demo;
SET search_path = fk_demo;

CREATE TABLE users (id int PRIMARY KEY);
CREATE TABLE posts (id int PRIMARY KEY, author_id int REFERENCES users);
CREATE TABLE comments (
    id        int PRIMARY KEY,
    post_id   int REFERENCES posts ON DELETE CASCADE,
    author_id int REFERENCES users ON DELETE SET NULL
);
CREATE TABLE order_items (order_id int, line_no int, PRIMARY KEY (order_id, line_no));
CREATE TABLE shipments (
    id int PRIMARY KEY, order_id int, line_no int, carrier text,
    FOREIGN KEY (order_id, line_no) REFERENCES order_items
);
CREATE INDEX idx_posts_author_id ON posts (author_id);                     -- schon vorhanden: kein Treffer
CREATE INDEX idx_shipments_carrier ON shipments (carrier, order_id, line_no); -- FK-Spalten nicht vorn: zählt nicht

-- ── 1. Suchabfrage ──────────────────────────────────────────────────────────
-- conkey: Spaltennummern des FK in der Kindtabelle (Array ab 1).
-- indkey: Spaltennummern des Index (int2vector, als int2[] ab 0).
CREATE VIEW fk_without_index AS
SELECT c.conrelid::regclass  AS child_table,
       c.conname             AS constraint_name,
       c.confrelid::regclass AS parent_table,
       (SELECT array_agg(a.attname ORDER BY k.pos)
          FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, pos)
          JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum) AS fk_columns
FROM pg_constraint c
WHERE c.contype = 'f'
  AND c.connamespace = current_schema()::regnamespace
  AND NOT EXISTS (
    SELECT 1
    FROM pg_index i
    WHERE i.indrelid = c.conrelid
      AND i.indisvalid                  -- abgebrochenes CONCURRENTLY hinterlässt ungültige Indizes
      AND i.indpred IS NULL             -- Teilindex deckt nicht alle Kindzeilen ab
      AND (i.indkey::int2[])[0:cardinality(c.conkey) - 1] @> c.conkey   -- FK-Spalten als Präfix
  );

-- ── 2. Migration: fehlende Indizes anlegen ──────────────────────────────────
DO $$
DECLARE
    fk record;
    statement text;
BEGIN
    FOR fk IN SELECT * FROM fk_without_index ORDER BY child_table::text, constraint_name LOOP
        -- format('%I') setzt Bezeichner sicher in Anführungszeichen, wo nötig.
        statement := format(
            'CREATE INDEX IF NOT EXISTS %I ON %s (%s)',
            'idx_' || fk.child_table::text || '_' || array_to_string(fk.fk_columns, '_'),
            fk.child_table,
            (SELECT string_agg(format('%I', col), ', ') FROM unnest(fk.fk_columns) AS col)
        );
        RAISE NOTICE '%', statement;
        EXECUTE statement;
    END LOOP;
END $$;

-- ── 3. Prüfung ──────────────────────────────────────────────────────────────
DO $$
DECLARE
    created text[];
BEGIN
    ASSERT (SELECT count(*) FROM fk_without_index) = 0, 'es gibt noch Fremdschlüssel ohne Index';

    SELECT array_agg(indexname::text ORDER BY indexname) INTO created
    FROM pg_indexes
    WHERE schemaname = current_schema() AND indexname LIKE 'idx_%' AND indexname NOT IN ('idx_posts_author_id', 'idx_shipments_carrier');
    ASSERT created = ARRAY['idx_comments_author_id', 'idx_comments_post_id', 'idx_shipments_order_id_line_no'],
        format('unerwartete Indexliste: %s', created);
    RAISE NOTICE 'OK: alle Fremdschlüssel haben einen Index';
END $$;

-- ── Aufräumen ───────────────────────────────────────────────────────────────
RESET search_path;
DROP SCHEMA fk_demo CASCADE;
