-- BM25 direkt in Postgres: Index-Tabellen (Einträge, Terme) mit Trigramm-Rückfall
-- Wozu:      Schema zu bm25-in-postgres-mit-rechtefilter.ts (Abfrage, Indexieren, Neuaufbau stehen dort).
--            Eine Zeile je durchsuchbarem Ding aus einem anderen Modul (Seite, Aushang, Produkt) mit
--            Sichtbarkeit und Besitzer; daneben die Wortstämme mit Häufigkeit für BM25.
-- Herkunft:  myWebLib (Saos' eigener Code) @ba2e9a5: module/suche/sql/001.sql, 002.sql
-- Braucht:   PostgreSQL mit Extension pg_trgm (contrib, „trusted“: der Eigentümer der Datenbank darf sie
--            anlegen, kein Superuser nötig), geprüft mit 16
-- Starten:   psql -v ON_ERROR_STOP=1 -d <db> -c 'SET search_path = <schema>' -f bm25-in-postgres-mit-rechtefilter.sql
--            (legt nur an, löscht nichts; zweimal einspielbar). Prüfung: siehe .test.ts
-- Geprüft:   ja, am 2026-12-17 über die .test.ts im Schema demo_bm25 (PostgreSQL 16.16, siehe dort), zweimal eingespielt

-- pg_trgm ins eigene Schema, nicht nach public: gin_trgm_ops, <% und word_similarity liegen dann dort, wo
-- auch die Tabellen liegen. Im Projekt steht der Name fest (CREATE EXTENSION pg_trgm WITH SCHEMA suche);
-- hier per DO-Block, weil das Schema erst beim Einspielen feststeht.
-- Fallstrick: eine Extension gibt es nur einmal je Datenbank. Liegt pg_trgm schon in einem anderen Schema,
-- passiert hier nichts (IF NOT EXISTS) und die Abfragen finden <% nur, wenn jenes Schema im search_path ist.
DO $$ BEGIN
    EXECUTE format('CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA %I', current_schema());
END $$;

CREATE TABLE IF NOT EXISTS eintraege (
    -- Quelle: Modul und dessen ID (Text, weil jedes Modul andere IDs hat)
    modul        text        NOT NULL CHECK (modul ~ '^[a-z][a-z0-9-]{1,30}$'),
    ref_id       text        NOT NULL CHECK (length(ref_id) BETWEEN 1 AND 200),
    titel        text        NOT NULL,
    text         text        NOT NULL DEFAULT '',
    -- nur relative Pfade: ein Eintrag kann nie auf eine fremde Seite verlinken (auch nicht //host)
    pfad         text        NOT NULL CHECK (pfad ~ '^/[^/]'),
    -- 'oeffentlich' oder ein Recht '<modul>.<aktion>', das der Nutzer haben muss
    sichtbarkeit text        NOT NULL CHECK (sichtbarkeit = 'oeffentlich' OR sichtbarkeit ~ '^[a-z][a-z0-9-]*\.[a-z][a-z0-9_]*$'),
    -- gesetzt = privat: nur der Besitzer findet den Eintrag (außer er ist öffentlich); auch für Export/Löschen
    besitzer     uuid,
    -- Zeitpunkt des letzten Schreibens (Uhr der Datenbank); der Neuaufbau löscht anhand dieser Spalte
    aktualisiert timestamptz NOT NULL DEFAULT now(),
    -- gewichtete Zahl der Wörter (Titel doppelt) für die Längennormierung von BM25
    laenge       int         NOT NULL DEFAULT 0 CHECK (laenge >= 0),
    -- für ILIKE und Tippfehler (Trigramme); generiert, damit es nie vom Titel/Text abweicht
    such_text    text        GENERATED ALWAYS AS (lower(titel || ' ' || text)) STORED,
    PRIMARY KEY (modul, ref_id)
);
CREATE INDEX IF NOT EXISTS eintraege_trgm ON eintraege USING gin (such_text gin_trgm_ops);
CREATE INDEX IF NOT EXISTS eintraege_besitzer ON eintraege (besitzer) WHERE besitzer IS NOT NULL;
-- Neuaufbau: "alles von Modul X, das älter ist als der Start"
CREATE INDEX IF NOT EXISTS eintraege_modul_aktualisiert ON eintraege (modul, aktualisiert);

-- Wortstämme je Eintrag. Kein tsvector: die Wörter bildet die Anwendung (Umlaute falten, camelCase, Stemming
-- für gemischt deutsch/englische Texte), Index und Anfrage nutzen dieselbe Funktion.
CREATE TABLE IF NOT EXISTS terme (
    modul   text NOT NULL,
    ref_id  text NOT NULL,
    term    text NOT NULL CHECK (length(term) BETWEEN 2 AND 100),
    anzahl  int  NOT NULL CHECK (anzahl > 0),
    PRIMARY KEY (modul, ref_id, term),
    -- Eintrag weg → Terme weg (auch beim Löschen nach DSGVO über besitzer)
    FOREIGN KEY (modul, ref_id) REFERENCES eintraege (modul, ref_id) ON DELETE CASCADE
);
-- df (in wie vielen Einträgen kommt der Term vor) und der Join laufen über term
CREATE INDEX IF NOT EXISTS terme_term ON terme (term);
