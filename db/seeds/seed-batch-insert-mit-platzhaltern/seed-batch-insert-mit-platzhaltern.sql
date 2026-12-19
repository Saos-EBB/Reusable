-- Seed-Skript: viele Zeilen in Blöcken einfügen (das erzeugte SQL und zwei Alternativen)
-- Wozu:      Stammdaten aus einer CSV sollen wiederholbar in eine Tabelle. Das Seed-Skript (siehe .ts
--            daneben) erzeugt pro 500 Zeilen ein INSERT mit vielen VALUES-Gruppen. Diese Datei zeigt,
--            wie dieses Statement aussieht, und zwei Wege ohne generierte Platzhalter.
-- Ablauf:    1. Tabelle mit Unique-Constraint (ohne ihn ist ON CONFLICT DO NOTHING wirkungslos).
--            2. Variante A: INSERT ... VALUES ($1..$6), ($7..$12), ... ON CONFLICT DO NOTHING.
--            3. Variante B: ein Array-Parameter pro Spalte, mit unnest() zu Zeilen entfaltet.
--            4. Variante C: \copy in eine Staging-Tabelle, dann INSERT ... SELECT ... ON CONFLICT.
-- Herkunft:  xxx (eigenes Projekt (privat)/backend): src/database/seeds/seed-cities.ts
-- Braucht:   PostgreSQL (geprüft mit 16), psql für \copy.
-- Starten:   createdb ref_demo && psql -v ON_ERROR_STOP=1 -d ref_demo -f seed-batch-insert-mit-platzhaltern.sql
-- Geprüft:   ja, am 2026-11-15 mit psql -v ON_ERROR_STOP=1 -f (PostgreSQL 16, eigene Datenbank)

CREATE TABLE cities (
    id         bigserial PRIMARY KEY,
    name       text NOT NULL,
    country    text NOT NULL,
    population int,
    lat        double precision NOT NULL,
    lng        double precision NOT NULL,
    is_capital boolean NOT NULL DEFAULT false,
    -- Daran erkennt ON CONFLICT eine Dublette. Fehlt der Constraint, verdoppelt jeder Seed-Lauf die Tabelle.
    UNIQUE (name, country)
);

-- ---------------------------------------------------------------- A: generierte Platzhalter
-- PREPARE steht hier für "Statement mit Parametern", wie es der Treiber schickt. Platzhalter zählen
-- über alle Zeilen durch: Zeile i (ab 0), Spalte n (ab 1) bekommt $(i * 6 + n).
-- Grenze: höchstens 65535 Parameter pro Statement, deshalb Blöcke (500 Zeilen * 6 Spalten = 3000).
PREPARE seed_block(text, text, int, float8, float8, boolean,
                   text, text, int, float8, float8, boolean) AS
INSERT INTO cities (name, country, population, lat, lng, is_capital)
VALUES ($1, $2, $3, $4, $5, $6),
       ($7, $8, $9, $10, $11, $12)
ON CONFLICT DO NOTHING;

EXECUTE seed_block('Capital City', 'Demoland', NULL, 48.2, 16.37, true,
                   'Town 1',       'Demoland', 1001, 47.001, 14.001, false);
-- Wiederholung: "INSERT 0 0", kein Fehler. Ohne Zielangabe gilt ON CONFLICT für jeden Unique-Constraint.
EXECUTE seed_block('Capital City', 'Demoland', NULL, 48.2, 16.37, true,
                   'Town 1',       'Demoland', 1001, 47.001, 14.001, false);

-- ---------------------------------------------------------------- B: ein Array pro Spalte
-- Immer gleich viele Parameter, egal wie viele Zeilen: kein Platzhalter-Bau, kein 65535-Limit, und das
-- Statement bleibt textgleich (gut für Prepared Statements). unnest mit mehreren Arrays läuft parallel
-- durch die Arrays. Alle Arrays müssen gleich lang sein, sonst füllt Postgres mit NULL auf.
PREPARE seed_arrays(text[], text[], int[], float8[], float8[], boolean[]) AS
INSERT INTO cities (name, country, population, lat, lng, is_capital)
SELECT * FROM unnest($1, $2, $3, $4, $5, $6)
ON CONFLICT DO NOTHING;

EXECUTE seed_arrays(ARRAY['Town 1', 'Town 2', 'Town 3'], ARRAY['Demoland', 'Demoland', 'Demoland'],
                    ARRAY[1001, 1002, NULL], ARRAY[47.001, 47.002, 47.003], ARRAY[14.001, 14.002, 14.003],
                    ARRAY[false, false, false]);

-- ---------------------------------------------------------------- C: COPY über eine Staging-Tabelle
-- Für wirklich große Dateien am schnellsten. COPY selbst kennt kein ON CONFLICT, deshalb erst in eine
-- temporäre Tabelle ohne Constraints laden und von dort mit ON CONFLICT übernehmen.
-- \copy liest die Datei auf dem Client (COPY ... FROM 'datei' läse sie auf dem Server). Hier inline über stdin.
CREATE TEMP TABLE cities_staging (LIKE cities INCLUDING DEFAULTS);
ALTER TABLE cities_staging DROP COLUMN id;
\copy cities_staging (name, country, population, lat, lng, is_capital) FROM stdin WITH (FORMAT csv)
Town 3,Demoland,,47.003,14.003,False
Town 4,Demoland,1004,47.004,14.004,False
"Town, with comma",Demoland,5,47.005,14.005,False
\.
INSERT INTO cities (name, country, population, lat, lng, is_capital)
SELECT name, country, population, lat, lng, is_capital FROM cities_staging
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------- Prüfungen
DO $$
BEGIN
    -- Capital City, Town 1..4, "Town, with comma": jede genau einmal, obwohl mehrfach geliefert.
    ASSERT (SELECT count(*) = 6 FROM cities), 'erwartet 6 Zeilen';
    ASSERT (SELECT count(*) = 1 FROM cities WHERE name = 'Town 1');
    -- DO NOTHING heißt auch: vorhandene Zeilen werden NICHT aktualisiert. Town 3 kam zuerst mit
    -- population NULL und bleibt so. Sollen Seeds Werte nachziehen: ON CONFLICT (name, country) DO UPDATE SET ...
    ASSERT (SELECT population IS NULL FROM cities WHERE name = 'Town 3');
    ASSERT (SELECT is_capital FROM cities WHERE name = 'Capital City');
    RAISE NOTICE 'seed-batch-insert: alle Pruefungen bestanden';
END $$;
