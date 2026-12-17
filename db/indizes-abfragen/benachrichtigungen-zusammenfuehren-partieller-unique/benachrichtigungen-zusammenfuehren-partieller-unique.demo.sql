-- Demo mit Prüfungen zu benachrichtigungen-zusammenfuehren-partieller-unique.sql (nur Wegwerf-DB)
-- ACHTUNG: Diese Datei löscht Daten (TRUNCATE/DELETE) und legt Beispieldaten an. Nie in eine echte
--          Datenbank einspielen. Sie bricht ab, wenn nicht im Schema demo_benachr gearbeitet wird; der
--          Aufruf unten legt dieses Schema an, spielt Schema und Demo darin ein und löscht es wieder.
-- Starten:   createdb ref_benachr && psql -v ON_ERROR_STOP=1 -d ref_benachr -c 'CREATE SCHEMA demo_benachr' -c 'SET search_path = demo_benachr' \
--              -f benachrichtigungen-zusammenfuehren-partieller-unique.sql -f benachrichtigungen-zusammenfuehren-partieller-unique.demo.sql -c 'DROP SCHEMA demo_benachr CASCADE'
-- Geprüft:   ja, am 2026-12-17 mit dem Aufruf oben im Wegwerf-Container postgres:17-alpine (PostgreSQL 17.12): alle
--            Prüfungen grün; außerhalb von demo_benachr bricht die Datei wie gewollt ab

DO $$ BEGIN
    IF current_schema() IS DISTINCT FROM 'demo_benachr' THEN
        RAISE EXCEPTION 'Demo nur im Schema demo_benachr (siehe Starten), nicht in %', current_schema();
    END IF;
END $$;

TRUNCATE benachrichtigungen;

-- Dieselbe Anweisung wie im Kommentar der .sql-Datei und in der .ts-Datei.
PREPARE melden(uuid, text, text, jsonb, text) AS
    INSERT INTO benachrichtigungen (person, typ, bezug, daten, ereignisse)
    VALUES ($1, $2, $3, $4, ARRAY[$5])
    ON CONFLICT (person, typ, bezug) WHERE gelesen IS NULL
    DO UPDATE SET anzahl       = benachrichtigungen.anzahl + 1,
                  daten        = EXCLUDED.daten,
                  aktualisiert = now(),
                  ereignisse   = (benachrichtigungen.ereignisse || EXCLUDED.ereignisse)[greatest(1, cardinality(benachrichtigungen.ereignisse) - 48):]
    WHERE NOT (benachrichtigungen.ereignisse @> EXCLUDED.ereignisse)
    RETURNING id, anzahl;

-- 1) Drei Nachrichten in derselben Unterhaltung → eine Zeile mit anzahl 3.
EXECUTE melden('00000000-0000-4000-8000-0000000000a1', 'chat.nachricht_gesendet', 'unterhaltung-1', '{"n":1}', 'ev-1');
EXECUTE melden('00000000-0000-4000-8000-0000000000a1', 'chat.nachricht_gesendet', 'unterhaltung-1', '{"n":2}', 'ev-2');
EXECUTE melden('00000000-0000-4000-8000-0000000000a1', 'chat.nachricht_gesendet', 'unterhaltung-1', '{"n":3}', 'ev-3');
-- 2) ev-2 kommt ein zweites Mal (Zustellung "mindestens einmal"): zählt nicht.
EXECUTE melden('00000000-0000-4000-8000-0000000000a1', 'chat.nachricht_gesendet', 'unterhaltung-1', '{"n":2}', 'ev-2');
-- Andere Unterhaltung und andere Person bleiben getrennt.
EXECUTE melden('00000000-0000-4000-8000-0000000000a1', 'chat.nachricht_gesendet', 'unterhaltung-2', '{}', 'ev-4');
EXECUTE melden('00000000-0000-4000-8000-0000000000b2', 'chat.nachricht_gesendet', 'unterhaltung-1', '{}', 'ev-5');

DO $$
DECLARE r benachrichtigungen;
BEGIN
    SELECT * INTO STRICT r FROM benachrichtigungen
     WHERE person = '00000000-0000-4000-8000-0000000000a1' AND bezug = 'unterhaltung-1';
    IF r.anzahl <> 3 THEN RAISE EXCEPTION 'erwartet anzahl 3, ist %', r.anzahl; END IF;
    IF r.daten <> '{"n":3}' THEN RAISE EXCEPTION 'daten nicht vom letzten neuen Ereignis: %', r.daten; END IF;
    IF r.ereignisse <> ARRAY['ev-1','ev-2','ev-3'] THEN RAISE EXCEPTION 'ereignisse: %', r.ereignisse; END IF;
    IF (SELECT count(*) FROM benachrichtigungen) <> 3 THEN RAISE EXCEPTION 'erwartet 3 Zeilen insgesamt'; END IF;
    -- Ungelesen-Zähler der Person a1: zwei Zeilen (zwei Unterhaltungen), nicht 4 Ereignisse.
    IF (SELECT count(*) FROM benachrichtigungen WHERE person = '00000000-0000-4000-8000-0000000000a1' AND gelesen IS NULL) <> 2 THEN
        RAISE EXCEPTION 'Ungelesen-Zähler falsch';
    END IF;
END $$;

-- 3) Gelesen setzen, dann kommt wieder eine Nachricht: neue Zeile, die alte bleibt als gelesen stehen.
UPDATE benachrichtigungen SET gelesen = now()
 WHERE person = '00000000-0000-4000-8000-0000000000a1' AND bezug = 'unterhaltung-1' AND gelesen IS NULL;
EXECUTE melden('00000000-0000-4000-8000-0000000000a1', 'chat.nachricht_gesendet', 'unterhaltung-1', '{"n":6}', 'ev-6');

DO $$ BEGIN
    IF (SELECT count(*) FROM benachrichtigungen
         WHERE person = '00000000-0000-4000-8000-0000000000a1' AND bezug = 'unterhaltung-1') <> 2 THEN
        RAISE EXCEPTION 'nach gelesen sollte eine neue Zeile entstehen';
    END IF;
    IF (SELECT anzahl FROM benachrichtigungen
         WHERE person = '00000000-0000-4000-8000-0000000000a1' AND bezug = 'unterhaltung-1' AND gelesen IS NULL) <> 1 THEN
        RAISE EXCEPTION 'neue Zeile muss bei anzahl 1 beginnen';
    END IF;
END $$;

-- 4) Der Index lässt keine zweite ungelesene Zeile zu (auch nicht per normalem INSERT).
DO $$ BEGIN
    INSERT INTO benachrichtigungen (person, typ, bezug)
    VALUES ('00000000-0000-4000-8000-0000000000a1', 'chat.nachricht_gesendet', 'unterhaltung-1');
    RAISE EXCEPTION 'zweite ungelesene Zeile wurde angenommen';
EXCEPTION WHEN unique_violation THEN NULL;
END $$;

-- 5) ON CONFLICT ohne das passende WHERE findet den partiellen Index nicht.
DO $$ BEGIN
    INSERT INTO benachrichtigungen (person, typ, bezug)
    VALUES ('00000000-0000-4000-8000-0000000000a1', 'chat.nachricht_gesendet', 'unterhaltung-1')
    ON CONFLICT (person, typ, bezug) DO NOTHING;
    RAISE EXCEPTION 'ON CONFLICT ohne WHERE hätte scheitern sollen';
EXCEPTION WHEN invalid_column_reference THEN NULL;   -- 42P10: kein passender Unique-Index
END $$;

-- 6) Ereignis-Liste bleibt gekappt: 60 neue Ereignisse → höchstens 50 IDs, anzahl zählt alle.
DO $$
DECLARE g int;
BEGIN
    FOR g IN 1..60 LOOP
        INSERT INTO benachrichtigungen (person, typ, bezug, ereignisse)
        VALUES ('00000000-0000-4000-8000-0000000000c3', 'board.antwort', 'beitrag-1', ARRAY['x-' || g])
        ON CONFLICT (person, typ, bezug) WHERE gelesen IS NULL
        DO UPDATE SET anzahl = benachrichtigungen.anzahl + 1, aktualisiert = now(),
                      ereignisse = (benachrichtigungen.ereignisse || EXCLUDED.ereignisse)[greatest(1, cardinality(benachrichtigungen.ereignisse) - 48):]
        WHERE NOT (benachrichtigungen.ereignisse @> EXCLUDED.ereignisse);
    END LOOP;
    IF (SELECT anzahl FROM benachrichtigungen WHERE person = '00000000-0000-4000-8000-0000000000c3') <> 60 THEN
        RAISE EXCEPTION 'anzahl nach 60 Ereignissen falsch';
    END IF;
    IF (SELECT cardinality(ereignisse) FROM benachrichtigungen WHERE person = '00000000-0000-4000-8000-0000000000c3') <> 50 THEN
        RAISE EXCEPTION 'ereignisse nicht auf 50 gekappt';
    END IF;
    IF (SELECT ereignisse[50] FROM benachrichtigungen WHERE person = '00000000-0000-4000-8000-0000000000c3') <> 'x-60' THEN
        RAISE EXCEPTION 'die neueste ID fehlt';
    END IF;
END $$;

-- 7) Aufräumen über aktualisiert: alt gelesen → weg; alt erstellt, aber frisch hochgezählt → bleibt.
UPDATE benachrichtigungen SET erstellt = now() - interval '200 days', aktualisiert = now() - interval '200 days'
 WHERE person = '00000000-0000-4000-8000-0000000000a1' AND gelesen IS NOT NULL;
UPDATE benachrichtigungen SET erstellt = now() - interval '200 days'
 WHERE person = '00000000-0000-4000-8000-0000000000b2';
DELETE FROM benachrichtigungen WHERE aktualisiert < now() - make_interval(days => 90);
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM benachrichtigungen WHERE gelesen IS NOT NULL) THEN RAISE EXCEPTION 'alte Zeile nicht gelöscht'; END IF;
    IF NOT EXISTS (SELECT 1 FROM benachrichtigungen WHERE person = '00000000-0000-4000-8000-0000000000b2') THEN
        RAISE EXCEPTION 'frisch aktualisierte Zeile gelöscht';
    END IF;
END $$;

DEALLOCATE melden;
SELECT 'ok' AS demo;
