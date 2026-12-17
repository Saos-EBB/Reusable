-- Eingehender Idempotency-Key mit Inhalts-Hash (Schema)
-- Wozu:      Der Schlüssel aus dem Header `Idempotency-Key` wird mit der Bestellung gespeichert. UNIQUE sorgt dafür,
--            dass zu einem Schlüssel höchstens eine Bestellung existiert, auch bei zwei gleichzeitigen Anfragen;
--            der Hash daneben hält fest, mit WELCHEM Inhalt der Schlüssel zum ersten Mal kam.
-- Ablauf:    1. idem_schluessel NOT NULL UNIQUE: kein Checkout ohne Schlüssel, nie zwei Zeilen pro Schlüssel.
--            2. idem_hash: SHA-256 (hex) über den kanonischen Inhalt, berechnet in der Anwendung (siehe .ts).
--            3. status 'offen' + zahlung_id/zahlung_url leer: angelegt, Zahlung noch nicht gestartet. Eine
--               Wiederholung mit demselben Schlüssel startet dann nur die Zahlung, legt aber nichts neu an.
-- Herkunft:  Saos' eigener Code, myWebLib: module/bestellung/sql/001.sql (bestellungen.idem_schluessel,
--            idem_hash, zahlung_id, zahlung_url). Hier auf die Spalten gekürzt, die das Muster braucht.
-- Braucht:   PostgreSQL 13+ (gen_random_uuid ohne Extension), geprüft mit 16
-- Starten:   psql -v ON_ERROR_STOP=1 -d <db> -f idempotency-key-header-mit-inhalts-hash.sql   (nur Schema, löscht nichts)
--            Demo mit Prüfungen: idempotency-key-header-mit-inhalts-hash.ts (SNIPPET_DEMO=1, Schema demo_idem)
-- Geprüft:   ja, am 2026-12-17 (PostgreSQL 16.16, Wegwerf-Container postgres:16-alpine): per psql zweimal in ein
--            Wegwerf-Schema eingespielt ohne Fehler; die Demo der .ts-Datei spielt diese Datei in demo_idem ein, grün

CREATE TABLE IF NOT EXISTS bestellungen (
    id              uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
    nutzer_id       text,                                   -- NULL = Gast
    status          text         NOT NULL DEFAULT 'offen' CHECK (status IN ('offen', 'bezahlt', 'storniert')),
    gesamt_cent     integer      NOT NULL CHECK (gesamt_cent > 0),
    waehrung        char(3)      NOT NULL,
    rabatt_code     text,
    zahlung_id      text,
    zahlung_url     text,
    -- Länge wie die Regex in der Anwendung (8 bis 100). UNIQUE erzeugt den Index, über den finde() liest.
    idem_schluessel varchar(100) NOT NULL UNIQUE,
    idem_hash       char(64)     NOT NULL,
    erstellt        timestamptz  NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS positionen (
    bestellung_id    uuid    NOT NULL REFERENCES bestellungen (id) ON DELETE CASCADE,
    position         integer NOT NULL,
    produkt_id       text    NOT NULL,
    menge            integer NOT NULL CHECK (menge BETWEEN 1 AND 99),
    einzelpreis_cent integer NOT NULL CHECK (einzelpreis_cent >= 0),
    PRIMARY KEY (bestellung_id, position)
);

-- Aufbewahrung: Im Original bleibt der Schlüssel so lange wie die Bestellung. Wer Schlüssel nach einer Frist
-- vergessen will (Stripe: mindestens 24 Stunden), braucht eine eigene Tabelle; diese Frist legt der Betrieb fest.
