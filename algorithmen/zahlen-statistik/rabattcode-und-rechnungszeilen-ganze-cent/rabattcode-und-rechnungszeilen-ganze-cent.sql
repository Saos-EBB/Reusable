-- Rabattcode prüfen und anrechnen: Tabelle und Abfrage zum Nachschlagen unter Sperre (nur Schema)
--
-- Wozu:      Die Tabelle zur .ts-Datei. Die Datenbank stellt sicher, was die Rechenfunktionen voraussetzen:
--            Codes nur in normalisierter Form, GENAU EINS von prozent / betrag_cent, keine negativen Werte.
-- Ablauf:    1. Code in der Anwendung normalisieren (normalisiereCode) und mit FOR UPDATE nachschlagen.
--            2. In derselben Transaktion zählen, wie oft er schon in Bestellungen steckt, die noch zählen
--               (hier alle außer 'verfallen'), dann pruefeRabatt / rabattCent in der Anwendung.
--            3. Bestellung mit rabattcode_id und dem Code als Text (Schnappschuss) anlegen, COMMIT.
--            Die Sperre auf der Code-Zeile sorgt dafür, dass zwei gleichzeitige Bestellungen nicht beide die
--            letzte freie Nutzung bekommen.
-- Herkunft:  Saos' eigener Code: myWebLib module/bestellung/sql/001.sql (Tabelle rabattcodes) und
--            module/bestellung/src/index.ts (Nachschlagen mit FOR UPDATE, Zählen ohne 'verfallen').
--            Die Tabelle bestellungen ist hier auf die Spalten gekürzt, die für den Rabatt zählen.
-- Braucht:   PostgreSQL 13+ (gen_random_uuid ohne Erweiterung), geprüft mit 16.16
-- Starten:   siehe rabattcode-und-rechnungszeilen-ganze-cent.demo.sql (spielt diese Datei in ein Schema demo_rabatt)
-- Geprüft:   ja, am 2026-12-17 mit der Demo gegen PostgreSQL 16.16 (Wegwerf-Container); dazu von Hand mit zwei
--            Sitzungen: hält die erste FOR UPDATE, scheitert die zweite mit FOR UPDATE NOWAIT (lock_not_available)

CREATE TABLE rabattcodes (
    id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    -- Nur die normalisierte Form: so findet „ sommer10 “ denselben Code wie „SOMMER10“.
    code             text        NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]{2,39}$'),
    prozent          integer     CHECK (prozent BETWEEN 1 AND 100),
    betrag_cent      integer     CHECK (betrag_cent > 0),
    mindestwert_cent integer     NOT NULL DEFAULT 0 CHECK (mindestwert_cent >= 0),
    max_nutzungen    integer     CHECK (max_nutzungen > 0),          -- NULL = unbegrenzt
    gueltig_bis      timestamptz,                                    -- NULL = ohne Ablauf
    aktiv            boolean     NOT NULL DEFAULT true,
    erstellt         timestamptz NOT NULL DEFAULT now(),
    -- Genau eins von beiden: weder „kein Rabatt“ noch „Prozent und Betrag zugleich“.
    CHECK ((prozent IS NULL) <> (betrag_cent IS NULL))
);

CREATE TABLE bestellungen (
    id             uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
    status         text    NOT NULL DEFAULT 'offen' CHECK (status IN ('offen', 'bezahlt', 'versendet', 'verfallen', 'erstattet')),
    warenwert_cent integer NOT NULL CHECK (warenwert_cent >= 0),
    rabatt_cent    integer NOT NULL DEFAULT 0 CHECK (rabatt_cent >= 0 AND rabatt_cent <= warenwert_cent),
    rabattcode_id  uuid    REFERENCES rabattcodes (id),
    rabatt_code    text    -- Schnappschuss des Codes, falls er später geändert wird
);
-- Das Zählen fragt immer nach einem Code.
CREATE INDEX bestellungen_rabattcode_idx ON bestellungen (rabattcode_id) WHERE rabattcode_id IS NOT NULL;

-- Schritt 1 und 2 in der Anwendung (innerhalb von BEGIN … COMMIT), $1 = normalisierter Code:
--   SELECT id, prozent, betrag_cent, mindestwert_cent, max_nutzungen, gueltig_bis, aktiv
--     FROM rabattcodes WHERE code = $1 FOR UPDATE;
--   SELECT count(*) FROM bestellungen WHERE rabattcode_id = $2 AND status <> 'verfallen';
