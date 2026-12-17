-- Benachrichtigungen serverseitig zusammenführen: partieller Unique-Index plus ON CONFLICT … WHERE
-- Wozu:      Zehn Chat-Nachrichten aus derselben Unterhaltung sollen in der Glocke EINE ungelesene Zeile
--            ergeben ("10 neue"), nicht zehn. Die Regel steht in der Datenbank statt im Browser: ein
--            partieller Unique-Index erlaubt je (Person, Typ, Bezug) höchstens eine ungelesene Zeile,
--            gelesene dürfen sich beliebig stapeln. Der Hörer macht ein einziges INSERT … ON CONFLICT
--            und muss vorher nichts nachschauen (kein SELECT-dann-INSERT, kein Wettlauf zweier Worker).
-- Ablauf:    1. Tabelle mit gelesen (NULL = ungelesen), anzahl, aktualisiert und den letzten Ereignis-IDs.
--            2. CREATE UNIQUE INDEX … (person, typ, bezug) WHERE gelesen IS NULL.
--            3. Schreiben (Anweisung siehe unten und in der .ts-Datei):
--               INSERT … ON CONFLICT (person, typ, bezug) WHERE gelesen IS NULL DO UPDATE
--               SET anzahl = anzahl + 1, aktualisiert = now() WHERE <Ereignis noch nicht gezählt>.
--               Das WHERE hinter ON CONFLICT muss zum Prädikat des Index passen, sonst findet
--               Postgres keinen passenden Index ("no unique or exclusion constraint matching").
--            4. "Gelesen" setzt gelesen = now(): die Zeile fällt aus dem Index, das nächste Ereignis
--               zum selben Bezug legt eine NEUE Zeile an (anzahl 1), die alte bleibt als Verlauf.
--            5. Ungelesen-Zähler direkt aus der DB (count … WHERE gelesen IS NULL), nicht im Client mitzählen.
--            6. Aufräum-Job löscht über aktualisiert (eigener Index), nicht über erstellt: eine Zeile,
--               die gerade hochgezählt wurde, bleibt.
-- Herkunft:  Saos' eigener Code, myWebLib: module/benachrichtigungen/sql/001.sql (Tabelle, Index
--            benachrichtigungen_offen) und module/benachrichtigungen/src/index.ts (QUELLEN, Upsert,
--            Job alte-loeschen). Dazu hier: Spalten anzahl und ereignisse (im Original zählt nichts mit,
--            ein doppelt zugestelltes Event ändert dort nur daten und aktualisiert).
--            Browser-Variante derselben Regel: frontend/state/benachrichtigungen-zusammenfuehren;
--            partielle Indizes allgemein: db/indizes-abfragen/partielle-indizes-und-trigram-suche.
-- Braucht:   PostgreSQL 13 oder neuer (gen_random_uuid ohne Extension), geprüft mit 17
-- Starten:   createdb ref_benachr && psql -v ON_ERROR_STOP=1 -d ref_benachr -f benachrichtigungen-zusammenfuehren-partieller-unique.sql   (nur Schema)
--            Demo mit Prüfungen: benachrichtigungen-zusammenfuehren-partieller-unique.demo.sql (löscht Daten, nur Wegwerf-DB, siehe dort)
-- Geprüft:   ja, am 2026-12-17 im Wegwerf-Container postgres:17-alpine (PostgreSQL 17.12) mit dem Aufruf aus der .demo.sql

CREATE TABLE IF NOT EXISTS benachrichtigungen (
    id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    person       uuid        NOT NULL,              -- Konto-ID; im Original ohne Fremdschlüssel (Konto liegt in einem fremden Schema)
    typ          text        NOT NULL,              -- auslösendes Event, z. B. 'chat.nachricht_gesendet'
    bezug        text        NOT NULL CHECK (length(bezug) BETWEEN 1 AND 200),  -- worum es geht: Unterhaltung, Ticket, Beitrag
    daten        jsonb       NOT NULL DEFAULT '{}', -- Stand des letzten Ereignisses (für Link und Text in der Glocke)
    anzahl       integer     NOT NULL DEFAULT 1 CHECK (anzahl >= 1),
    -- IDs der zuletzt gezählten Ereignisse: ein zweimal zugestelltes Event zählt nicht doppelt.
    -- Gekappt auf die letzten 50 (siehe Upsert), damit eine lange ungelesene Zeile nicht endlos wächst.
    ereignisse   text[]      NOT NULL DEFAULT '{}',
    erstellt     timestamptz NOT NULL DEFAULT now(),
    aktualisiert timestamptz NOT NULL DEFAULT now(),
    gelesen      timestamptz                         -- NULL = ungelesen
);

-- Kern: höchstens EINE ungelesene Zeile je Person, Typ und Bezug. Gelesene sind nicht im Index und
-- dürfen sich wiederholen. Ein normales UNIQUE (person, typ, bezug) würde nach dem ersten "gelesen"
-- jede weitere Benachrichtigung zum selben Bezug verbieten.
CREATE UNIQUE INDEX IF NOT EXISTS benachrichtigungen_offen
    ON benachrichtigungen (person, typ, bezug) WHERE gelesen IS NULL;
-- Liste der Glocke: neueste zuerst.
CREATE INDEX IF NOT EXISTS benachrichtigungen_person ON benachrichtigungen (person, aktualisiert DESC);
-- Aufräum-Job: DELETE … WHERE aktualisiert < now() - Aufbewahrung.
CREATE INDEX IF NOT EXISTS benachrichtigungen_alt ON benachrichtigungen (aktualisiert);

-- Die Schreib-Anweisung (Parameter: $1 person, $2 typ, $3 bezug, $4 daten, $5 Ereignis-ID).
-- Liefert die Zeile zurück; KEINE Zeile, wenn das Ereignis schon gezählt war (dann greift das WHERE
-- hinter DO UPDATE und es wird nichts geändert).
--
--   INSERT INTO benachrichtigungen (person, typ, bezug, daten, ereignisse)
--   VALUES ($1, $2, $3, $4::jsonb, ARRAY[$5::text])
--   ON CONFLICT (person, typ, bezug) WHERE gelesen IS NULL
--   DO UPDATE SET anzahl       = benachrichtigungen.anzahl + 1,
--                 daten        = EXCLUDED.daten,
--                 aktualisiert = now(),
--                 ereignisse   = (benachrichtigungen.ereignisse || EXCLUDED.ereignisse)[greatest(1, cardinality(benachrichtigungen.ereignisse) - 48):]
--   WHERE NOT (benachrichtigungen.ereignisse @> EXCLUDED.ereignisse)
--   RETURNING id, typ, bezug, daten, anzahl, erstellt, aktualisiert, gelesen;
