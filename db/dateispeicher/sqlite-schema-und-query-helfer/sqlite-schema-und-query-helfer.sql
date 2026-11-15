-- SQLite: idempotentes Schema, Upsert, INSERT OR IGNORE und NULL-sicherer Vergleich (reines SQL)
-- Wozu:      Kleine Werkzeuge mit SQLite brauchen kein Migrationswerkzeug: das Schema wird bei jedem
--            Start angelegt, falls es fehlt. Dazu die drei Schreibmuster, die fast alles abdecken.
-- Ablauf:    1. CREATE TABLE IF NOT EXISTS mit CHECK (erlaubte Werte) und UNIQUE (natürliche Schlüssel).
--            2. Fortschritt schreiben: INSERT ... ON CONFLICT (...) DO UPDATE SET x = excluded.x (Upsert).
--            3. Verweise merken: INSERT OR IGNORE (Duplikat wird still verworfen).
--            4. Suche mit möglichem NULL: `season IS ?` statt `season = ?`.
-- Herkunft:  ReleaseWatcher: src/core/migrations.ts, src/core/ops.ts
-- Braucht:   SQLite ab 3.24 (Upsert); geprüft mit 3.53
-- Starten:   sqlite3 :memory: < sqlite-schema-und-query-helfer.sql
-- Geprüft:   ja, am 2026-11-15 mit python3 -c "import sqlite3,sys; sqlite3.connect(':memory:').executescript(open(sys.argv[1]).read())" sqlite-schema-und-query-helfer.sql
--            (zweimal hintereinander auf derselben Verbindung; kein sqlite3-Kommando in der Prüfumgebung)

-- Fremdschlüssel prüft SQLite nur, wenn das pro Verbindung eingeschaltet wird. Das Original
-- ließ das weg; dann sind die REFERENCES unten reine Dekoration.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS title (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    name     TEXT NOT NULL,
    -- SQLite kennt keine Enum-Typen; CHECK übernimmt das.
    status   TEXT NOT NULL CHECK (status IN ('watching', 'plan', 'done', 'dropped')),
    added_at TEXT NOT NULL                    -- ISO-8601-Text, SQLite hat keinen Datumstyp
);

CREATE TABLE IF NOT EXISTS source_ref (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    title_id    INTEGER NOT NULL REFERENCES title(id),
    source      TEXT NOT NULL,
    external_id TEXT NOT NULL,
    UNIQUE (source, external_id)
);

-- "release" ist in SQLite ein reserviertes Wort (RELEASE SAVEPOINT) und muss in Anführungszeichen.
CREATE TABLE IF NOT EXISTS "release" (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    title_id INTEGER NOT NULL REFERENCES title(id),
    season   INTEGER,                         -- NULL = Film oder Manga ohne Staffeln
    number   INTEGER NOT NULL,
    -- Achtung: in einem UNIQUE gelten zwei NULLs als verschieden. Zwei Zeilen (1, NULL, 5) sind
    -- also erlaubt. Deshalb unten zusätzlich ein Index über den ersetzten Wert.
    UNIQUE (title_id, season, number)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_release_null_safe
    ON "release" (title_id, COALESCE(season, -1), number);

CREATE TABLE IF NOT EXISTS progress (
    title_id    INTEGER PRIMARY KEY REFERENCES title(id),
    last_number INTEGER NOT NULL,
    updated_at  TEXT NOT NULL
);

-- Grenze des Musters: IF NOT EXISTS legt nur fehlende Tabellen an. Eine neue Spalte in einer
-- bestehenden Tabelle kommt so nie an; dafür braucht es ALTER TABLE plus eine Versionsnummer
-- (PRAGMA user_version).

-- ---- Demo mit Prüfungen -------------------------------------------------------------------
-- SQLite hat kein ASSERT. Ersatz: eine Tabelle, deren CHECK nur 1 zulässt; jede Prüfung ist ein INSERT.
CREATE TEMP TABLE IF NOT EXISTS expect (ok INTEGER NOT NULL CHECK (ok = 1));
DELETE FROM progress; DELETE FROM "release"; DELETE FROM source_ref; DELETE FROM title;

INSERT INTO title (id, name, status, added_at) VALUES (1, 'Beispielserie', 'watching', '2026-11-15T09:00:00Z');

-- Upsert: `excluded` ist die Zeile, die eingefügt werden sollte.
INSERT INTO progress (title_id, last_number, updated_at) VALUES (1, 3, '2026-11-15T09:00:00Z')
ON CONFLICT (title_id) DO UPDATE SET last_number = excluded.last_number, updated_at = excluded.updated_at;
INSERT INTO progress (title_id, last_number, updated_at) VALUES (1, 4, '2026-11-16T09:00:00Z')
ON CONFLICT (title_id) DO UPDATE SET last_number = excluded.last_number, updated_at = excluded.updated_at;
INSERT INTO expect SELECT count(*) = 1 AND max(last_number) = 4 FROM progress;

-- INSERT OR IGNORE: zweiter Versuch mit gleichem (source, external_id) ändert nichts.
INSERT OR IGNORE INTO source_ref (title_id, source, external_id) VALUES (1, 'tmdb', '42');
INSERT OR IGNORE INTO source_ref (title_id, source, external_id) VALUES (1, 'tmdb', '42');
INSERT INTO expect SELECT count(*) = 1 FROM source_ref;

-- NULL-Vergleich: `=` trifft NULL nie, `IS` schon. Mit Parameter: WHERE season IS $season.
INSERT INTO "release" (title_id, season, number) VALUES (1, NULL, 5), (1, 2, 5);
INSERT INTO expect SELECT count(*) = 0 FROM "release" WHERE season = NULL;
INSERT INTO expect SELECT count(*) = 1 FROM "release" WHERE season IS NULL AND number = 5;
INSERT INTO expect SELECT count(*) = 1 FROM "release" WHERE season IS 2 AND number = 5;

-- Der COALESCE-Index verhindert das Duplikat mit season NULL.
INSERT OR IGNORE INTO "release" (title_id, season, number) VALUES (1, NULL, 5);
INSERT INTO expect SELECT count(*) = 2 FROM "release";

SELECT 'ok';
