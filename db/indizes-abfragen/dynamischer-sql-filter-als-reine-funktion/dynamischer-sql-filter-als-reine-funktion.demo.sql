-- Demo mit Prüfungen zu dynamischer-sql-filter-als-reine-funktion.sql (nur Wegwerf-DB)
-- ACHTUNG: Diese Datei löscht Daten (TRUNCATE/DELETE) und legt Beispieldaten an. Nie in eine echte
--          Datenbank einspielen. Sie bricht ab, wenn nicht im Schema demo_filter gearbeitet wird; der
--          Aufruf unten legt dieses Schema an, spielt Schema und Demo darin ein und löscht es wieder.
-- Starten:   createdb ref_filter && psql -v ON_ERROR_STOP=1 -d ref_filter -c 'CREATE SCHEMA demo_filter' -c 'SET search_path = demo_filter' \
--              -f dynamischer-sql-filter-als-reine-funktion.sql -f dynamischer-sql-filter-als-reine-funktion.demo.sql -c 'DROP SCHEMA demo_filter CASCADE'
-- Geprüft:   ja, am 2026-11-25 mit dem Aufruf oben (PostgreSQL 16.16)

DO $$ BEGIN
    IF current_schema() IS DISTINCT FROM 'demo_filter' THEN
        RAISE EXCEPTION 'Demo nur im Schema demo_filter (siehe Starten), nicht in %', current_schema();
    END IF;
END $$;

TRUNCATE products RESTART IDENTITY;
INSERT INTO products (title, category, price_cents, active) VALUES
    ('Wollmütze rot', 'hats', 2500, true), ('Wollmütze blau', 'hats', 2500, true),
    ('Schal 100% Wolle', 'scarves', 4000, true), ('Schal 100 Prozent', 'scarves', 3000, true),
    ('Altes Modell', 'hats', 1000, false);

-- So sieht die Abfrage für { q, category, sort: price_asc } aus. PREPARE steht hier für das, was
-- der Treiber mit Positionsparametern macht: Werte reisen getrennt vom SQL-Text.
DEALLOCATE ALL;
PREPARE list_page(text, text, int, int) AS
    SELECT p.id, p.title, p.price_cents
    FROM products p
    WHERE p.active AND p.title ILIKE $1 AND p.category = $2
    -- p.id als Tiebreaker: zwei Artikel mit gleichem Preis hätten sonst keine feste Reihenfolge,
    -- und OFFSET-Seiten könnten eine Zeile doppelt zeigen oder auslassen.
    ORDER BY p.price_cents ASC, p.id
    LIMIT $3 OFFSET $4;

PREPARE list_count(text, text) AS
    -- count(*) ist bigint. Viele Treiber (node-postgres) geben bigint als String zurück; ::int vermeidet das.
    SELECT count(*)::int AS total FROM products p
    WHERE p.active AND p.title ILIKE $1 AND p.category = $2;

DO $$
DECLARE
    t text;
    n int;
    price int;
BEGIN
    -- Seite 2 bei Seitengröße 1: dank Tiebreaker eindeutig die zweite Mütze.
    EXECUTE 'EXECUTE list_page(''%'', ''hats'', 1, 1)' INTO n, t, price;
    ASSERT t = 'Wollmütze blau';
    EXECUTE 'EXECUTE list_count(''%'', ''hats'')' INTO n;
    ASSERT n = 2;

    -- LIKE-Platzhalter: der Nutzer tippt "100%". Unescaped heißt das "100 gefolgt von irgendwas".
    ASSERT (SELECT count(*) FROM products WHERE title ILIKE '%' || '100%' || '%') = 2;
    -- Escaped (\% in der Anwendung per replace(/[\\%_]/g, '\\$&')): nur der Titel mit Prozentzeichen.
    ASSERT (SELECT count(*) FROM products WHERE title ILIKE '%100\%%') = 1;
    -- Auch der Unterstrich ist ein Platzhalter (genau ein Zeichen).
    ASSERT 'abc' LIKE 'a_c' AND NOT 'abc' LIKE 'a\_c';

    -- Facetten über alle aktiven Artikel, unabhängig vom gewählten Filter: sonst verschwände
    -- "scarves" aus der Auswahl, sobald "hats" gewählt ist.
    ASSERT (SELECT jsonb_object_agg(category, count) FROM (
                SELECT category, count(*)::int AS count FROM products WHERE active GROUP BY category
            ) f) = '{"hats": 2, "scarves": 2}'::jsonb;

    -- Zählung pro Gruppe in einer Abfrage (in der Anwendung: Object.fromEntries(rows.map(...))).
    ASSERT (SELECT jsonb_object_agg(active::text, cnt) FROM (
                SELECT active, count(*)::int AS cnt FROM products GROUP BY active
            ) c) = '{"true": 4, "false": 1}'::jsonb;
    RAISE NOTICE 'ok';
END $$;
DEALLOCATE ALL;

-- Nicht parametrisierbar ist ORDER BY: `ORDER BY $1` sortiert nach einer Konstanten, also gar nicht.
-- Die Spalte muss als Text ins SQL, und deshalb nur aus einer festen Liste der Anwendung stammen.
