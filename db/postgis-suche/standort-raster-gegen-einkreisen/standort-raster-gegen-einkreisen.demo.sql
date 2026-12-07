-- Demo mit Prüfungen zu standort-raster-gegen-einkreisen.sql (nur Wegwerf-DB, als Superuser starten)
-- ACHTUNG: Diese Datei löscht Daten (TRUNCATE) und legt Beispieldaten an. Nie in eine echte Datenbank einspielen.
--          Sie bricht ab, wenn nicht im Schema demo_geo gearbeitet wird; der Aufruf unten legt dieses Schema an,
--          spielt Schema (samt Extensions cube/earthdistance im Schema demo_geo) und Demo ein und löscht alles wieder.
-- Starten:   psql -v ON_ERROR_STOP=1 -d <wegwerf-db> -c 'CREATE SCHEMA demo_geo' -c 'SET search_path = demo_geo' \
--              -f standort-raster-gegen-einkreisen.sql -f standort-raster-gegen-einkreisen.demo.sql -c 'DROP SCHEMA demo_geo CASCADE'
-- Geprüft:   ja, am 2026-12-07 mit dem Aufruf oben (postgres:17-alpine, PostgreSQL 17.12, Wegwerf-Container ohne Ports)

DO $$ BEGIN
    IF current_schema() IS DISTINCT FROM 'demo_geo' THEN
        RAISE EXCEPTION 'Demo nur im Schema demo_geo (siehe Starten), nicht in %', current_schema();
    END IF;
END $$;

TRUNCATE locations;
-- Viewer 1 in Berlin-Mitte, Ziele 2 und 3 in derselben Zelle bei Potsdam (verschieden weit innen),
-- Ziel 4 in der Zelle nördlich des Viewers, Ziel 5 in der eigenen Zelle, Ziel 6 in Hamburg.
INSERT INTO locations (user_id, lat, lon, location_changed_at) VALUES
    (1, 52.520, 13.400, '2000-01-01'),
    (2, 52.401, 13.050, NULL), (3, 52.449, 13.110, NULL),
    (4, 52.580, 13.420, NULL), (5, 52.540, 13.470, NULL),
    (6, 53.550, 10.000, NULL);
-- Viele Viewer, über ±0,3° verteilt (für die Prüfung "Ziel nie feiner als eine Zelle")
INSERT INTO locations (user_id, lat, lon)
SELECT 100 + i * 20 + j, 52.2 + i * 0.03, 12.9 + j * 0.05 FROM generate_series(0, 19) i, generate_series(0, 19) j;

DO $$
DECLARE
    code text;
    plan text := '';
    r    record;
BEGIN
    -- Raster
    ASSERT snap(52.51, 13.40) = snap(52.54, 13.47), 'zwei Punkte derselben Zelle ergeben denselben Mittelpunkt';
    ASSERT snap(52.401, 13.05) = snap(52.449, 13.11), 'Ziele 2 und 3 liegen in einer Zelle';
    ASSERT snap(52.51, 13.40) <> snap(52.56, 13.40), 'nächste Zelle nach Norden';
    ASSERT abs(latitude(snap(52.56, 13.40)) - latitude(snap(52.51, 13.40)) - 0.05) < 1e-9, 'Zellhöhe 0,05°';
    -- Jede Zeile hat ihr eigenes Längenraster (cos der Zeilenmitte): der Nachbar im Norden liegt schräg versetzt.
    ASSERT earth_distance(snap(52.51, 13.40), snap(52.56, 13.40)) BETWEEN 5566 AND 5566 * sqrt(2);
    ASSERT earth_distance(snap(52.51, 13.40), snap(52.51, 13.50)) BETWEEN 5450 AND 5670, 'Zellbreite ~gleich (cos)';

    -- Trigger: Zeitstempel kommt nie vom Aufrufer
    ASSERT (SELECT location_changed_at FROM locations WHERE user_id = 1) > now() - interval '1 minute',
           'INSERT setzt now(), nicht 2000-01-01';

    -- Stufen und Radius
    ASSERT (SELECT distance_km FROM nearby(1, 5) WHERE user_id = 5) = 5, 'gleiche Zelle: kleinste Stufe 5';
    ASSERT NOT EXISTS (SELECT 1 FROM nearby(1, 5) WHERE user_id = 4), 'Nachbarzelle (Stufe 10) fällt bei Radius 5 raus';
    ASSERT (SELECT distance_km FROM nearby(1, 10) WHERE user_id = 4) = 10;
    ASSERT (SELECT distance_km FROM nearby(1, 50) WHERE user_id = 2) % 5 = 0;
    ASSERT EXISTS (SELECT 1 FROM nearby(1, 500) WHERE user_id = 6), 'Hamburg (~255 km) liegt im Radius 500';
    ASSERT NOT EXISTS (SELECT 1 FROM nearby(1, 200) WHERE user_id = 6);
    BEGIN PERFORM nearby(1, 1000); EXCEPTION WHEN invalid_parameter_value THEN code := 'radius'; END;
    ASSERT code = 'radius';

    -- Einkreisen: Für JEDEN der 400 Viewer-Standorte sehen Ziel 2 und 3 (gleiche Zelle) gleich aus.
    -- Wer seinen Standort verschiebt, lernt über ein Ziel also nie mehr als dessen Zelle.
    CREATE TEMP TABLE seen ON COMMIT DROP AS
        SELECT v.user_id AS viewer, n.user_id AS target, n.distance_km
        FROM locations v CROSS JOIN LATERAL nearby(v.user_id, 500) n
        WHERE v.user_id >= 100 AND n.user_id IN (2, 3);
    ASSERT (SELECT count(DISTINCT viewer) FROM seen) = 400;
    ASSERT NOT EXISTS (SELECT 1 FROM seen GROUP BY viewer HAVING count(*) <> 2 OR min(distance_km) <> max(distance_km)),
           'zwei Ziele in einer Zelle sind ununterscheidbar';
    -- Und die Stufe ändert sich beim Verschieben tatsächlich (sonst wäre der Test oben leer).
    ASSERT (SELECT count(DISTINCT distance_km) FROM seen) > 3;

    -- Index: der grobe Filter nutzt den GiST-Index auf snap()
    SET LOCAL enable_seqscan = off;
    FOR r IN EXECUTE 'EXPLAIN SELECT 1 FROM locations l WHERE l.lat IS NOT NULL
                      AND earth_box(snap(52.52, 13.4), 10000) @> snap(l.lat, l.lon)' LOOP
        plan := plan || r."QUERY PLAN" || E'\n';
    END LOOP;
    ASSERT plan LIKE '%locations_geo%', plan;
    RAISE NOTICE 'Raster und Stufen: ok';
END $$;

DO $$
DECLARE
    code text;
    t0   timestamptz;
BEGIN
    -- Sofortiger Wechsel scheitert (Zeile 1 wurde in dieser Sitzung gerade angelegt)
    BEGIN UPDATE locations SET lat = 52.60 WHERE user_id = 1; EXCEPTION WHEN SQLSTATE 'SR030' THEN code := 'limit'; END;
    ASSERT code = 'limit', 'Wechsel innerhalb von 10 Minuten';

    -- Zeitstempel lässt sich auch ohne Standortwechsel nicht zurückdrehen
    t0 := (SELECT location_changed_at FROM locations WHERE user_id = 1);
    UPDATE locations SET location_changed_at = '2000-01-01' WHERE user_id = 1;
    ASSERT (SELECT location_changed_at FROM locations WHERE user_id = 1) = t0;

    -- Leeren geht, Zeitstempel bleibt; Neusetzen scheitert weiter
    UPDATE locations SET lat = NULL, lon = NULL WHERE user_id = 1;
    ASSERT (SELECT location_changed_at FROM locations WHERE user_id = 1) = t0;
    code := NULL;
    BEGIN UPDATE locations SET lat = 52.60, lon = 13.40 WHERE user_id = 1;
    EXCEPTION WHEN SQLSTATE 'SR030' THEN code := 'limit'; END;
    ASSERT code = 'limit', 'Leeren + Neusetzen umgeht das Limit nicht';

    -- 11 Minuten "vergehen lassen": nur als Superuser mit abgeschalteten Triggern (replica)
    SET LOCAL session_replication_role = replica;
    UPDATE locations SET location_changed_at = now() - interval '11 minutes' WHERE user_id = 1;
    SET LOCAL session_replication_role = origin;
    UPDATE locations SET lat = 52.60, lon = 13.40 WHERE user_id = 1;
    ASSERT (SELECT location_changed_at FROM locations WHERE user_id = 1) = now(), 'nach 10 Minuten erlaubt';
    RAISE NOTICE 'Standort-Limit: ok';
END $$;
