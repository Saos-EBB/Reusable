-- Demo mit Prüfungen zu rabattcode-und-rechnungszeilen-ganze-cent.sql (nur Wegwerf-DB)
-- ACHTUNG: Diese Datei löscht Daten (TRUNCATE) und legt Beispieldaten an. Nie in eine echte Datenbank einspielen.
--          Sie bricht ab, wenn nicht im Schema demo_rabatt gearbeitet wird.
-- Starten:   podman run -d --rm --name stf-rabatt -e POSTGRES_PASSWORD=wegwerf docker.io/library/postgres:16-alpine
--            (warten, bis pg_isready -U postgres im Container ok meldet)
--            cat rabattcode-und-rechnungszeilen-ganze-cent.sql rabattcode-und-rechnungszeilen-ganze-cent.demo.sql \
--              | podman exec -i stf-rabatt psql -U postgres -v ON_ERROR_STOP=1 -c 'CREATE SCHEMA demo_rabatt' \
--                  -c 'SET search_path = demo_rabatt' -f - ; podman stop stf-rabatt
--            (psql führt -c und -f in Reihenfolge in einer Sitzung aus; docker statt podman geht genauso)
-- Geprüft:   ja, am 2026-12-17 mit dem Aufruf oben, Image postgres:16-alpine (PostgreSQL 16.16); ohne Schema
--            demo_rabatt bricht die Datei wie gewollt ab

DO $$ BEGIN
    IF current_schema() IS DISTINCT FROM 'demo_rabatt' THEN
        RAISE EXCEPTION 'Demo nur im Schema demo_rabatt (siehe Starten), nicht in %', current_schema();
    END IF;
END $$;

TRUNCATE rabattcodes, bestellungen;

INSERT INTO rabattcodes (code, prozent, betrag_cent, mindestwert_cent, max_nutzungen) VALUES
    ('SOMMER10', 10, NULL, 2000, 2),
    ('GUTSCHEIN5', NULL, 500, 0, NULL);

-- CHECKs: jede dieser Zeilen muss abgelehnt werden.
DO $$
DECLARE
    falsch text[] := ARRAY[
        $q$INSERT INTO rabattcodes (code, prozent, betrag_cent) VALUES ('BEIDES', 10, 500)$q$,          -- beides gesetzt
        $q$INSERT INTO rabattcodes (code) VALUES ('KEINES')$q$,                                         -- keins gesetzt
        $q$INSERT INTO rabattcodes (code, prozent) VALUES ('sommer10', 10)$q$,                          -- nicht normalisiert
        $q$INSERT INTO rabattcodes (code, prozent) VALUES ('SO MMER', 10)$q$,                           -- Leerzeichen
        $q$INSERT INTO rabattcodes (code, prozent) VALUES ('AB', 10)$q$,                                -- zu kurz
        $q$INSERT INTO rabattcodes (code, prozent) VALUES ('HUNDERT1', 101)$q$,                         -- über 100 %
        $q$INSERT INTO rabattcodes (code, betrag_cent) VALUES ('NULLER', 0)$q$,                         -- Betrag 0
        $q$INSERT INTO rabattcodes (code, prozent, max_nutzungen) VALUES ('NIE', 5, 0)$q$,              -- Limit 0
        $q$INSERT INTO bestellungen (warenwert_cent, rabatt_cent) VALUES (100, 101)$q$                  -- Rabatt > Warenwert
    ];
    s text;
BEGIN
    FOREACH s IN ARRAY falsch LOOP
        BEGIN
            EXECUTE s;
            RAISE EXCEPTION 'hätte abgelehnt werden müssen: %', s;
        EXCEPTION WHEN check_violation THEN NULL;
        END;
    END LOOP;
END $$;

-- Zählen wie in der Anwendung: 'verfallen' zählt nicht, alles andere schon.
INSERT INTO bestellungen (status, warenwert_cent, rabatt_cent, rabattcode_id, rabatt_code)
SELECT st, 3000, 300, id, code FROM rabattcodes, unnest(ARRAY['bezahlt', 'verfallen']) AS st WHERE code = 'SOMMER10';

DO $$
DECLARE
    r rabattcodes%ROWTYPE;
    genutzt bigint;
BEGIN
    SELECT * INTO r FROM rabattcodes WHERE code = 'SOMMER10' FOR UPDATE;
    SELECT count(*) INTO genutzt FROM bestellungen WHERE rabattcode_id = r.id AND status <> 'verfallen';
    IF genutzt <> 1 THEN RAISE EXCEPTION 'genutzt: erwartet 1, bekommen %', genutzt; END IF;
    -- Prozent abgerundet wie rabattCent in der .ts-Datei: ganzzahlige Division schneidet ab.
    IF (999 * r.prozent) / 100 <> 99 THEN RAISE EXCEPTION 'Abrunden'; END IF;
END $$;

SELECT 'ok' AS demo;
