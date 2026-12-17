-- Statusautomat in der Datenbank: erlaubte Übergänge als Tabelle, Trigger lehnt jeden anderen Wechsel ab
-- Wozu:      Der Anwendungscode prüft Statuswechsel (bedingtes UPDATE), aber ein direktes UPDATE aus psql, ein
--            Admin-Skript oder ein zweites Modul geht daran vorbei. Hier stehen die erlaubten (von, nach)-Paare
--            als Daten in einer Tabelle, und ein Trigger wirft bei jedem anderen Wechsel check_violation (23514).
--            Damit gilt der Automat für jeden Schreiber, auch für den Superuser, solange der Trigger aktiv ist.
-- Ablauf:    1. uebergaenge (automat, von, nach): alles, was dort nicht steht, ist verboten. Endzustände haben
--               einfach keine Zeile mit von = Endzustand. Neue Wechsel = neue Zeile, kein neuer Code.
--            2. BEFORE UPDATE OF status ... FOR EACH ROW EXECUTE FUNCTION pruefe_uebergang('<automat>'):
--               derselbe Funktionskörper für mehrere Tabellen, der Automat kommt als Trigger-Argument.
--            3. Die Funktion prüft nur bei NEW.status IS DISTINCT FROM OLD.status. Wichtig, weil UPDATE OF status
--               schon feuert, wenn status nur in der SET-Liste steht (z. B. ein ORM, das alle Spalten schreibt,
--               oder SET status = status). Ein UPDATE ohne Statuswechsel geht also immer durch.
--            4. Der Fehler trägt CONSTRAINT = '<tabelle>_uebergang', damit der Code ihn von CHECK-Verletzungen
--               (gleicher Code 23514) unterscheiden kann.
--            5. Im Code trotzdem bedingt schreiben: UPDATE ... SET status = 'versendet' WHERE id = $1
--               AND status = ANY('{bezahlt}'). Der Trigger prüft nur den AKTUELLEN Stand der Zeile, nicht den,
--               auf dem entschieden wurde: Admin A will erstatten (sah bezahlt), Admin B hat inzwischen versendet;
--               versendet -> erstattet ist erlaubt, As Wechsel ginge durch. Mit dem WHERE trifft A 0 Zeilen
--               (= 409 "jemand war schneller"), siehe db/sperren-nebenlaeufigkeit/sql-guarded-statusuebergang.
--            6. Regeln, die an einem Status hängen, als CHECK auf der Zeile: hier "ein Fall mit angeforderter oder
--               erfolgter Erstattung hat einen Betrag". Zusammen mit dem Automaten (erstattet führt nur noch nach
--               abgeschlossen, nie zurück nach offen) wird pro Fall höchstens einmal erstattet.
--            Grenzen: Der Startstatus beim INSERT wird nicht geprüft (dafür CHECK oder DEFAULT plus Spaltenrecht).
--            UPDATE OF status schaut auf die SET-Liste, nicht auf NEW: setzt ein ANDERER BEFORE-Trigger NEW.status,
--            ohne dass status im UPDATE steht, feuert dieser Trigger nicht (Demo zeigt das). Wer auf uebergaenge
--            schreiben darf, ändert den Automaten: Modul-Rollen nur SELECT geben.
--            Umgehbar: Tabelleneigentümer und Superuser können den Trigger mit ALTER TABLE ... DISABLE TRIGGER
--            oder SET session_replication_role = replica abschalten. Der Automat schützt vor Versehen und
--            fremden Modulen, nicht vor jemandem, der absichtlich das Schema ändert.
-- Herkunft:  Saos' eigener Code, myWebLib: module/bestellung/sql/001.sql (Tabelle uebergaenge, pruefe_uebergang,
--            Trigger bestellungen_uebergang), module/reklamation/sql/001.sql (faelle_uebergang, CHECK für die
--            Erstattung). Im Original hat jedes Modul eine eigene Tabelle uebergaenge (von, nach) in seinem Schema
--            und die Funktion liest sie schemaqualifiziert; hier mit Spalte automat und Trigger-Argument, damit
--            beide Automaten in einem Schema laufen. CONSTRAINT im RAISE ist hier neu.
--            Siehe auch architektur/entwurfsmuster/zustandsautomat-als-uebergangstabelle (dieselbe Idee im
--            Anwendungscode) und db/sperren-nebenlaeufigkeit/sql-guarded-statusuebergang (bedingtes UPDATE, Rennen).
-- Braucht:   PostgreSQL (geprüft mit 16), sonst nichts.
-- Starten:   psql -v ON_ERROR_STOP=1 -d <db> -c 'SET search_path = <schema>' -f statusautomat-uebergangstabelle-per-trigger.sql
--            (zweimal einspielbar). Demo mit Prüfungen: statusautomat-uebergangstabelle-per-trigger.demo.sql (nur
--            Wegwerf-DB, Schema demo_statusautomat, siehe dort).
-- Geprüft:   ja, am 2026-12-17 mit dem Aufruf in der .demo.sql (postgres:16-alpine, PostgreSQL 16.16, Wegwerf-Container),
--            .sql zweimal eingespielt

CREATE TABLE IF NOT EXISTS uebergaenge (
    automat text NOT NULL,
    von     text NOT NULL,
    nach    text NOT NULL CHECK (nach <> von),
    PRIMARY KEY (automat, von, nach)
);

INSERT INTO uebergaenge (automat, von, nach) VALUES
    -- Bestellung: verfallen -> bezahlt, weil eine späte Zahlung noch eingehen kann
    ('bestellung', 'offen', 'bezahlt'), ('bestellung', 'offen', 'verfallen'), ('bestellung', 'verfallen', 'bezahlt'),
    ('bestellung', 'bezahlt', 'versendet'), ('bestellung', 'bezahlt', 'erstattet'), ('bestellung', 'versendet', 'erstattet'),
    -- Reklamationsfall
    ('fall', 'offen', 'erstattung_angefordert'), ('fall', 'offen', 'abgeschlossen'),
    ('fall', 'erstattung_angefordert', 'erstattet'), ('fall', 'erstattung_angefordert', 'abgeschlossen'),
    ('fall', 'erstattet', 'abgeschlossen')
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS bestellungen (
    id             int  PRIMARY KEY,
    status         text NOT NULL DEFAULT 'offen'
                   CHECK (status IN ('offen', 'bezahlt', 'versendet', 'verfallen', 'erstattet')),
    sendungsnummer text,
    geaendert      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS faelle (
    id              int  PRIMARY KEY,
    bestellung_id   int  NOT NULL REFERENCES bestellungen (id),
    status          text NOT NULL DEFAULT 'offen'
                    CHECK (status IN ('offen', 'erstattung_angefordert', 'erstattet', 'abgeschlossen')),
    erstattung_cent integer CHECK (erstattung_cent > 0),
    -- Regel am Status: angefordert oder erstattet geht nur mit Betrag. Gesetzt wird er im Code nur aus 'offen'
    -- (UPDATE ... WHERE status = 'offen'), danach führt kein Weg mehr zurück.
    CONSTRAINT faelle_erstattung_mit_betrag
        CHECK (status IN ('offen', 'abgeschlossen') OR erstattung_cent IS NOT NULL)
);

-- Wechsel ohne Zeile in uebergaenge werfen, auch bei direktem UPDATE.
CREATE OR REPLACE FUNCTION pruefe_uebergang() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.status IS DISTINCT FROM OLD.status
       AND NOT EXISTS (SELECT 1 FROM uebergaenge
                        WHERE automat = TG_ARGV[0] AND von = OLD.status AND nach = NEW.status) THEN
        RAISE EXCEPTION 'Statuswechsel % -> % ist nicht erlaubt', OLD.status, NEW.status
            USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_uebergang';
    END IF;
    RETURN NEW;
END $$;

-- Ein Trigger läuft mit dem search_path der aufrufenden Sitzung. Ohne festen Pfad fände die Funktion aus einer
-- Sitzung mit anderem search_path die Tabelle nicht oder eine falsche. Im Projekt mit festem Schema direkt
-- schemaqualifiziert schreiben (so im Original: FROM bestellung.uebergaenge).
DO $$ BEGIN
    EXECUTE format('ALTER FUNCTION pruefe_uebergang() SET search_path = pg_catalog, %I, pg_temp', current_schema());
END $$;

DROP TRIGGER IF EXISTS bestellungen_uebergang ON bestellungen;
CREATE TRIGGER bestellungen_uebergang BEFORE UPDATE OF status ON bestellungen
    FOR EACH ROW EXECUTE FUNCTION pruefe_uebergang('bestellung');

DROP TRIGGER IF EXISTS faelle_uebergang ON faelle;
CREATE TRIGGER faelle_uebergang BEFORE UPDATE OF status ON faelle
    FOR EACH ROW EXECUTE FUNCTION pruefe_uebergang('fall');

-- Rechte für eine Modul-Rolle (im Original: GRANT SELECT ON uebergaenge TO bestellung). Den Automaten ändert nur
-- der Eigentümer per Migration.
-- GRANT SELECT ON uebergaenge TO <modul-rolle>;
-- GRANT SELECT, INSERT, UPDATE ON bestellungen, faelle TO <modul-rolle>;
