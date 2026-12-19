-- Eigener Migrations-Runner für nummerierte SQL-Dateien: die SQL-Seite
-- Wozu:      Der Runner selbst ist ein kleines Skript (siehe .cli-lock.ts, .mandant-init.ts, .sh daneben).
--            Diese Datei zeigt die Statements, die er an die Datenbank schickt, und die drei Stellen,
--            an denen Postgres sich anders verhält als erwartet: Advisory-Lock pro Sitzung,
--            Mehrfach-Query als implizite Transaktion, CREATE INDEX CONCURRENTLY.
-- Ablauf:    1. pg_advisory_lock(<feste Zahl>): nur ein Runner gleichzeitig.
--            2. Merktabelle anlegen (IF NOT EXISTS).
--            3. Fremdes Schema erkennen: Kerntabelle da, Merktabelle nicht → nichts anfassen.
--            4. Pro Datei: ausführen, dann Dateinamen eintragen.
--            5. Lock freigeben (im Skript: Verbindung schließen).
-- Herkunft:  eigenes Projekt (privat): backend/src/cli/migrate.ts; YourBrand: backend/src/database/tenant-init.ts,
--            backend/migrations/003_track_b_missing_indexes.sql
-- Braucht:   PostgreSQL (geprüft mit 16), sonst nichts.
-- Starten:   createdb ref_demo && psql -v ON_ERROR_STOP=1 -d ref_demo -f migrations-runner-sql-dateien.sql
-- Frische DB: Nur auf frischer Wegwerf-DB einspielen (nicht idempotent): zweiter Lauf scheitert mit 'duplicate key ... schema_migrations_pkey'. Vor jedem Lauf dropdb/createdb.
-- Geprüft:   ja, am 2026-11-15 mit psql -v ON_ERROR_STOP=1 -f (PostgreSQL 16, eigene Datenbank)

-- 1. Sperre. Session-Lock: hält über Transaktionen hinweg, bis pg_advisory_unlock oder Verbindungsende.
--    Die Zahl ist frei gewählt, muss aber bei allen Runnern dieser Datenbank dieselbe sein.
SELECT pg_advisory_lock(7001);

-- 2. Merktabelle. Der Dateiname ist der Schlüssel: eine Datei nachträglich umzubenennen heißt,
--    dass sie noch einmal läuft. Eingespielte Dateien also nie umbenennen und nie ändern.
CREATE TABLE IF NOT EXISTS schema_migrations (
    file       text PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
);

-- 3. Wächter gegen fremde Datenbanken. to_regclass liefert NULL statt eines Fehlers, wenn es die
--    Tabelle nicht gibt. "users da, schema_migrations nicht" hieße: nicht von diesem Runner angelegt.
--    (Hier ist beides anders herum, weil Schritt 2 schon lief; der Runner fragt VOR Schritt 2.)
SELECT to_regclass('public.users') IS NOT NULL AND to_regclass('public.schema_migrations') IS NULL AS foreign_schema;

-- 4. So sieht eine Datei aus (001_users.sql), danach der Merkeintrag.
CREATE TABLE IF NOT EXISTS users (id int PRIMARY KEY, email text NOT NULL);
INSERT INTO schema_migrations (file) VALUES ('001_users.sql');

--    002_email_index.sql: Index ohne Schreibsperre auf einer großen Tabelle.
--    CONCURRENTLY darf nicht in einer Transaktion laufen. Hier in psql geht es, weil psql jedes
--    Statement einzeln schickt. Ein Runner, der die ganze Datei als EINEN Query-String schickt, bekommt
--    "cannot run inside a transaction block", denn Postgres behandelt einen Mehrfach-Query als
--    implizite Transaktion. Solche Dateien müssen Statement für Statement geschickt werden.
--    Bricht CONCURRENTLY ab, bleibt ein ungültiger Index stehen (\d zeigt INVALID): löschen, neu bauen.
CREATE INDEX CONCURRENTLY IF NOT EXISTS users_email_idx ON users (email);
INSERT INTO schema_migrations (file) VALUES ('002_email_index.sql');

-- Welche Dateien fehlen noch? Der Runner vergleicht die Ordnerliste mit dieser Menge.
SELECT file FROM schema_migrations ORDER BY file;

-- ---------------------------------------------------------------- Prüfungen
DO $$
BEGIN
    -- Derselbe Schlüssel ist in DIESER Sitzung nochmal zu haben (Advisory-Locks sind wiedereintrittsfähig
    -- und zählen mit): ein zweiter Runner in einer anderen Sitzung bekäme hier false bzw. würde warten.
    ASSERT pg_try_advisory_lock(7001);
    ASSERT pg_advisory_unlock(7001);   -- den Zähler wieder um eins herunter

    ASSERT (SELECT count(*) = 2 FROM schema_migrations);
    ASSERT (SELECT indisvalid FROM pg_index WHERE indexrelid = 'users_email_idx'::regclass);

    -- Doppelt eintragen geht nicht: der Primärschlüssel ist die letzte Sicherung gegen zwei Runner ohne Lock.
    BEGIN
        INSERT INTO schema_migrations (file) VALUES ('001_users.sql');
        RAISE EXCEPTION 'Primärschlüssel hätte greifen müssen';
    EXCEPTION WHEN unique_violation THEN NULL;
    END;

    -- CONCURRENTLY innerhalb einer Transaktion (hier: im DO-Block) wird abgelehnt.
    BEGIN
        EXECUTE 'CREATE INDEX CONCURRENTLY users_id_idx ON users (id)';
        RAISE EXCEPTION 'CONCURRENTLY hätte scheitern müssen';
    EXCEPTION WHEN feature_not_supported OR active_sql_transaction THEN NULL;
    END;
    RAISE NOTICE 'migrations-runner (sql): alle Pruefungen bestanden';
END $$;

-- 5. Freigeben. Das Skript schließt stattdessen einfach die Verbindung.
SELECT pg_advisory_unlock(7001);
