-- Prompt-Version nur befördern, wenn sie auf einem festen Prüfset strikt besser ist (Schema)
-- Wozu:      Ein neuer Prompt (Anweisung vor dem Text beim Einstufen) soll nur live gehen, wenn er
--            gemessen besser ist als der aktive. Dafür braucht es Labels, die von Menschen stammen,
--            und ein Prüfset, das nie als Beispiel in einen neuen Prompt wandert. Sonst misst man
--            den Kandidaten auf Fällen, die er auswendig kennt.
-- Ablauf:    1. labels entstehen nur aus menschlichen Korrekturen; satz (beispiel/pruefung) wird beim
--               Einfügen aus der ID berechnet (Anwendung, satzFuerId) und ist danach fest (Trigger).
--            2. Zweite Korrektur desselben Falls (fall_ref) ändert nur die Kategorie, nie den satz.
--            3. prompt_versionen: partielle UNIQUE-Indizes erlauben höchstens eine aktive Version und
--               höchstens einen offenen Kandidaten. Umschalten heißt: erst alt ablösen, dann neu aktiv.
-- Herkunft:  Saos' eigener Code, myWebLib: module/automation/sql/001.sql (prompt_versionen, labels,
--            satz_fest, prompt_versionen_eine_aktiv/_ein_kandidat), verkleinert: ohne Tabelle laeufe
--            (hier reicht fall_ref als Verweis auf den korrigierten Fall), ohne Regeln und GRANTs
-- Braucht:   PostgreSQL 13+ (gen_random_uuid ohne Extension); geprüft mit 17
-- Starten:   psql -v ON_ERROR_STOP=1 -d <db> -f prompt-kandidat-gegen-pruefset-befoerdern.sql   (nur Schema)
--            Demo mit Prüfungen: prompt-kandidat-gegen-pruefset-befoerdern.demo.sql (nur Wegwerf-DB, siehe dort)
-- Geprüft:   ja, am 2026-12-17 mit psql -v ON_ERROR_STOP=1 gegen postgres:17-alpine (PostgreSQL 17.12,
--            Wegwerf-Container), zweimal eingespielt (idempotent), dazu die .demo.sql im Schema demo_prompt

-- Anweisung vor dem Text beim Einstufen. treffer/geprueft halten das letzte Bench-Ergebnis fest.
CREATE TABLE IF NOT EXISTS prompt_versionen (
    id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    kontext     text        NOT NULL CHECK (length(kontext) BETWEEN 1 AND 4000),
    status      text        NOT NULL CHECK (status IN ('kandidat', 'aktiv', 'abgeloest', 'abgelehnt')),
    treffer     integer     CHECK (treffer >= 0),
    geprueft    integer     CHECK (geprueft >= 0),
    geprueft_am timestamptz,
    erstellt    timestamptz NOT NULL DEFAULT now()
);
-- Index auf den konstanten Ausdruck (true), eingeschränkt auf den Status: jede zweite Zeile mit
-- status = 'aktiv' kollidiert. Ein CHECK oder Trigger könnte das unter Nebenläufigkeit nicht garantieren.
CREATE UNIQUE INDEX IF NOT EXISTS prompt_versionen_eine_aktiv    ON prompt_versionen ((true)) WHERE status = 'aktiv';
CREATE UNIQUE INDEX IF NOT EXISTS prompt_versionen_ein_kandidat  ON prompt_versionen ((true)) WHERE status = 'kandidat';

-- Entsteht nur aus einer menschlichen Korrektur oder Bestätigung. Enthält den Text des Falls.
CREATE TABLE IF NOT EXISTS labels (
    id        uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    fall_ref  text        CHECK (length(fall_ref) BETWEEN 1 AND 200),
    text      text        NOT NULL CHECK (length(text) BETWEEN 1 AND 20000),
    kategorie text        NOT NULL CHECK (kategorie ~ '^[a-z][a-z0-9_]*$'),
    -- Fest nach ID: das Prüfset wird nie Beispiel und umgekehrt.
    satz      text        NOT NULL CHECK (satz IN ('beispiel', 'pruefung')),
    erstellt  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS labels_ein_label_je_fall ON labels (fall_ref) WHERE fall_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS labels_satz ON labels (satz, erstellt DESC);

CREATE OR REPLACE FUNCTION satz_fest() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.satz IS DISTINCT FROM OLD.satz THEN
        RAISE EXCEPTION 'labels.satz ist nach dem Einfügen fest';
    END IF;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS labels_satz_fest ON labels;
CREATE TRIGGER labels_satz_fest BEFORE UPDATE ON labels FOR EACH ROW EXECUTE FUNCTION satz_fest();
