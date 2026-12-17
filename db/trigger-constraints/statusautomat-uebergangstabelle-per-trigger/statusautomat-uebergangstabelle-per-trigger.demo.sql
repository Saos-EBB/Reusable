-- Demo mit Prüfungen zu statusautomat-uebergangstabelle-per-trigger.sql (nur Wegwerf-DB)
-- ACHTUNG: legt im Schema demo_statusautomat Zeilen an und ändert sie; bricht ab, wenn nicht in diesem Schema
--          gearbeitet wird. Am Ende wird das Schema mit DROP SCHEMA entfernt (siehe Starten).
-- Starten:   psql -v ON_ERROR_STOP=1 -d <wegwerf-db> \
--              -c 'CREATE SCHEMA demo_statusautomat' -c 'SET search_path = demo_statusautomat' \
--              -f statusautomat-uebergangstabelle-per-trigger.sql -f statusautomat-uebergangstabelle-per-trigger.sql \
--              -f statusautomat-uebergangstabelle-per-trigger.demo.sql -c 'DROP SCHEMA demo_statusautomat CASCADE'
-- Geprüft:   ja, am 2026-12-17 mit dem Aufruf oben (postgres:16-alpine, PostgreSQL 16.16, Wegwerf-Container),
--            als Superuser: der Trigger gilt auch für Admin-SQL

DO $$ BEGIN
    IF current_schema() IS DISTINCT FROM 'demo_statusautomat' THEN
        RAISE EXCEPTION 'Demo nur im Schema demo_statusautomat (siehe Starten)';
    END IF;
END $$;

INSERT INTO bestellungen (id) VALUES (1), (2), (3), (4);

-- 1. Erlaubte Wechsel gehen, auch über mehrere Stufen
DO $$ BEGIN
    UPDATE bestellungen SET status = 'bezahlt' WHERE id = 1;
    UPDATE bestellungen SET status = 'versendet', sendungsnummer = 'DEMO-1' WHERE id = 1;
    UPDATE bestellungen SET status = 'verfallen' WHERE id = 2;
    UPDATE bestellungen SET status = 'bezahlt' WHERE id = 2;           -- späte Zahlung
    ASSERT (SELECT array_agg(status ORDER BY id) FROM bestellungen WHERE id IN (1, 2)) = '{versendet,bezahlt}';
    RAISE NOTICE '1 erlaubte Wechsel: ok';
END $$;

-- 2. Verbotene Wechsel werfen 23514 mit eigenem Constraint-Namen, die Zeile bleibt unverändert
DO $$
DECLARE
    st  text;
    con text;
BEGIN
    BEGIN UPDATE bestellungen SET status = 'offen' WHERE id = 1;
    EXCEPTION WHEN check_violation THEN GET STACKED DIAGNOSTICS st = RETURNED_SQLSTATE, con = CONSTRAINT_NAME; END;
    ASSERT st = '23514', 'versendet -> offen wirft 23514';
    ASSERT con = 'bestellungen_uebergang', coalesce(con, 'kein Constraint-Name');
    ASSERT (SELECT status FROM bestellungen WHERE id = 1) = 'versendet';

    st := NULL;
    BEGIN UPDATE bestellungen SET status = 'versendet' WHERE id = 3;    -- offen -> versendet überspringt bezahlt
    EXCEPTION WHEN check_violation THEN st := SQLSTATE; END;
    ASSERT st = '23514', 'offen -> versendet wirft';

    UPDATE bestellungen SET status = 'erstattet' WHERE id = 1;
    st := NULL;
    BEGIN UPDATE bestellungen SET status = 'bezahlt' WHERE id = 1;      -- aus dem Endzustand heraus
    EXCEPTION WHEN check_violation THEN st := SQLSTATE; END;
    ASSERT st = '23514', 'erstattet ist Endzustand';

    -- Ein Statement über mehrere Zeilen: eine verbotene Zeile kippt das ganze Statement
    st := NULL;
    BEGIN UPDATE bestellungen SET status = 'verfallen' WHERE id IN (3, 2); -- 3 offen (ok), 2 bezahlt (verboten)
    EXCEPTION WHEN check_violation THEN st := SQLSTATE; END;
    ASSERT st = '23514';
    ASSERT (SELECT status FROM bestellungen WHERE id = 3) = 'offen', 'auch die erlaubte Zeile ist zurückgerollt';
    RAISE NOTICE '2 verbotene Wechsel: ok';
END $$;

-- 3. UPDATE ohne Statuswechsel geht durch, auch wenn status in der SET-Liste steht
DO $$ BEGIN
    UPDATE bestellungen SET sendungsnummer = 'DEMO-2' WHERE id = 1;                 -- Endzustand, andere Spalte
    UPDATE bestellungen SET status = status, geaendert = now() WHERE id = 1;       -- ORM schreibt alle Spalten
    UPDATE bestellungen SET status = 'erstattet' WHERE id = 1;                     -- gleicher Wert
    ASSERT (SELECT sendungsnummer FROM bestellungen WHERE id = 1) = 'DEMO-2';
    RAISE NOTICE '3 ohne Statuswechsel: ok';
END $$;

-- 4. Bedingtes UPDATE im Code: auf altem Stand entschieden -> 0 Zeilen statt eines späten, ungewollten Wechsels
DO $$
DECLARE
    n int;
BEGIN
    -- Admin A hat Bestellung 2 als 'bezahlt' gesehen und will versenden; Admin B hat sie inzwischen erstattet.
    UPDATE bestellungen SET status = 'erstattet' WHERE id = 2 AND status = ANY('{bezahlt,versendet}');
    GET DIAGNOSTICS n = ROW_COUNT;
    ASSERT n = 1, 'B gewinnt';
    UPDATE bestellungen SET status = 'versendet' WHERE id = 2 AND status = ANY('{bezahlt}');
    GET DIAGNOSTICS n = ROW_COUNT;
    ASSERT n = 0, 'A trifft keine Zeile (409), der Trigger kommt gar nicht zum Zug';
    -- Bestellung 4: A will erstatten (sah bezahlt), B hat inzwischen versendet. versendet -> erstattet ist
    -- erlaubt, der Trigger würde As Entscheidung auf altem Stand also durchlassen.
    UPDATE bestellungen SET status = 'bezahlt' WHERE id = 4;
    UPDATE bestellungen SET status = 'versendet' WHERE id = 4;                       -- B
    UPDATE bestellungen SET status = 'erstattet' WHERE id = 4 AND status = ANY('{bezahlt}');   -- A, bedingt
    GET DIAGNOSTICS n = ROW_COUNT;
    ASSERT n = 0, 'bedingt: A merkt, dass sich der Stand geändert hat';
    UPDATE bestellungen SET status = 'erstattet' WHERE id = 4;                       -- A, unbedingt
    GET DIAGNOSTICS n = ROW_COUNT;
    ASSERT n = 1, 'unbedingt: versendet -> erstattet ist erlaubt, der Trigger hält das nicht auf';
    RAISE NOTICE '4 bedingtes UPDATE: ok';
END $$;

-- 5. CHECK am Status: Erstattung nur mit Betrag, und pro Fall nur einmal
INSERT INTO faelle (id, bestellung_id) VALUES (10, 3), (11, 3);
DO $$
DECLARE
    con text;
    n   int;
BEGIN
    BEGIN UPDATE faelle SET status = 'erstattung_angefordert' WHERE id = 10;
    EXCEPTION WHEN check_violation THEN GET STACKED DIAGNOSTICS con = CONSTRAINT_NAME; END;
    ASSERT con = 'faelle_erstattung_mit_betrag', 'Übergang erlaubt, aber ohne Betrag hält der CHECK';

    UPDATE faelle SET status = 'erstattung_angefordert', erstattung_cent = 1500 WHERE id = 10 AND status = 'offen';
    UPDATE faelle SET status = 'erstattet' WHERE id = 10;
    -- zweite Erstattung: der Betrag wird nur aus 'offen' gesetzt -> 0 Zeilen; zurück nach offen verbietet der Trigger
    UPDATE faelle SET status = 'erstattung_angefordert', erstattung_cent = 1500 WHERE id = 10 AND status = 'offen';
    GET DIAGNOSTICS n = ROW_COUNT;
    ASSERT n = 0;
    con := NULL;
    BEGIN UPDATE faelle SET status = 'offen' WHERE id = 10;
    EXCEPTION WHEN check_violation THEN GET STACKED DIAGNOSTICS con = CONSTRAINT_NAME; END;
    ASSERT con = 'faelle_uebergang';
    con := NULL;
    BEGIN UPDATE faelle SET erstattung_cent = NULL WHERE id = 10;              -- Betrag nachträglich löschen
    EXCEPTION WHEN check_violation THEN GET STACKED DIAGNOSTICS con = CONSTRAINT_NAME; END;
    ASSERT con = 'faelle_erstattung_mit_betrag';
    UPDATE faelle SET status = 'abgeschlossen' WHERE id = 10;
    UPDATE faelle SET status = 'abgeschlossen' WHERE id = 11;                    -- ohne Erstattung ok

    RAISE NOTICE '5 CHECK am Status: ok';
END $$;

-- 6. Grenzen, damit sie sichtbar bleiben
DO $$ BEGIN
    -- INSERT prüft den Startstatus nicht
    INSERT INTO bestellungen (id, status) VALUES (5, 'versendet');
    ASSERT (SELECT status FROM bestellungen WHERE id = 5) = 'versendet', 'Grenze: INSERT direkt im Folgestatus';
END $$;

-- Ein anderer BEFORE-Trigger, der NEW.status setzt, ohne dass status im UPDATE steht: UPDATE OF status feuert nicht.
CREATE FUNCTION demo_setzt_status() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.sendungsnummer = 'ZURUECK' THEN NEW.status := 'offen'; END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER demo_setzt_status BEFORE UPDATE OF sendungsnummer ON bestellungen
    FOR EACH ROW EXECUTE FUNCTION demo_setzt_status();
DO $$ BEGIN
    UPDATE bestellungen SET sendungsnummer = 'ZURUECK' WHERE id = 5;
    ASSERT (SELECT status FROM bestellungen WHERE id = 5) = 'offen', 'Grenze: versendet -> offen am Trigger vorbei';
    RAISE NOTICE '6 Grenzen (INSERT, fremder BEFORE-Trigger): wie beschrieben';
END $$;
DROP TRIGGER demo_setzt_status ON bestellungen;
DROP FUNCTION demo_setzt_status();

-- 7. Andere Sitzung mit anderem search_path: der feste Pfad der Funktion findet uebergaenge trotzdem
SET search_path = public;
DO $$
DECLARE
    st text;
BEGIN
    BEGIN UPDATE demo_statusautomat.bestellungen SET status = 'offen' WHERE id = 1;
    EXCEPTION WHEN check_violation THEN st := SQLSTATE; END;
    ASSERT st = '23514', coalesce(st, 'kein Fehler');
    RAISE NOTICE '7 fremder search_path: ok';
END $$;
SET search_path = demo_statusautomat;

DO $$ BEGIN RAISE NOTICE 'Demo: alle Prüfungen ok'; END $$;
