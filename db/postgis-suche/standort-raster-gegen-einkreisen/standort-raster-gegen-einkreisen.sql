-- Standort auf ein Raster legen, Entfernung in Stufen, Wechsel-Limit per Trigger (gegen Einkreisen, ohne PostGIS)
-- Wozu:      "Wer ist in meiner Nähe?" darf den Wohnort anderer nicht verraten. Gestufte Entfernungen allein reichen
--            nicht: Wer seinen EIGENEN Standort in kleinen Schritten verschiebt, sieht, wo die Stufe kippt, und kreist
--            den anderen ein (Trilateration). Hier rechnen beide Seiten nur mit Rasterzellen, und der eigene Standort
--            lässt sich nur alle 10 Minuten ändern.
-- Ablauf:    1. snap(lat, lon) legt einen Punkt auf den Mittelpunkt seiner Zelle: 0,05° Breite (rund 5,5 km) mal
--               0,05°/cos(Breite) Länge, damit die Zellen auch im Norden etwa quadratisch bleiben.
--            2. nearby rastert Viewer UND Ziel. Verschiebt der Viewer sich innerhalb seiner Zelle, ändert sich nichts;
--               ein Ziel lässt sich nie feiner als auf eine Zelle bestimmen.
--            3. Entfernung nach außen nur als Stufe greatest(5, ceil(m / 5000) * 5) km. Der Radius filtert auf
--               der Stufe, nicht auf Metern (sonst wäre die Grenze im Radius wieder ein feines Orakel).
--            4. GiST-Index auf snap(lat, lon); earth_box(...) @> snap(...) nutzt ihn, die Stufe filtert danach exakt.
--            5. Trigger guard_location: Wechsel höchstens alle 10 Minuten (SQLSTATE SR030, in der API 429).
--               location_changed_at setzt nur der Trigger, ein mitgeschickter Wert wird überschrieben. Leeren ist
--               immer erlaubt und behält den Zeitstempel: Leeren + Neusetzen umgeht das Limit nicht.
--            Grenzen: Die Zelle selbst bleibt sichtbar: Wer die Zellgrenzen kennt (der Code ist kein Geheimnis),
--            weiß "liegt irgendwo in diesen ~30 km²". In dünn besiedelten Gegenden ist das trotzdem fast ein Ort.
--            Viele Konten (Sybil) umgehen das 10-Minuten-Limit; dagegen hilft nur Kontoschutz. An Zellgrenzen springt
--            die Stufe für Nachbarn um bis zu eine Zelle. Gesperrte/unveröffentlichte Profile filtert hier niemand;
--            die Freigabe-Regeln stehen in db/postgis-suche/suche-ohne-privatsphaere-orakel.
--            Abweichung vom Original: Der Trigger hält location_changed_at auch bei UPDATEs ohne Standortwechsel
--            fest (dort schützt nur das Spaltenrecht). Das Spaltenrecht gehört trotzdem dazu, siehe Ende der Datei.
--            snap und distance_step sind plpgsql statt SQL (schneller, siehe Kommentar an snap).
-- Herkunft:  YourBrand.Java: mod-profile/src/main/resources/db/profile/001.sql (snap, guard_location, nearby),
--            002.sql (distance_between), docs/decisions.md (2026-12-06 profile: Standort-Limit im Trigger)
--            Siehe auch db/postgis-suche/suche-ohne-privatsphaere-orakel (nennt das Einkreisen an Stufengrenzen als
--            Grenze, dies ist die Antwort darauf) und db/postgis-suche/postgis-umkreissuche (mit PostGIS).
-- Braucht:   PostgreSQL mit den contrib-Extensions cube und earthdistance (im offiziellen Docker-Image enthalten,
--            kein PostGIS). Geprüft mit 17.
-- Starten:   psql -v ON_ERROR_STOP=1 -d <db> -f standort-raster-gegen-einkreisen.sql   (nur Schema, löscht nichts)
--            Demo mit Prüfungen: standort-raster-gegen-einkreisen.demo.sql (löscht Daten, nur Wegwerf-DB, siehe dort)
-- Geprüft:   ja, am 2026-12-07 mit dem Aufruf in der .demo.sql (postgres:17-alpine, PostgreSQL 17.12, Wegwerf-Container)

CREATE EXTENSION IF NOT EXISTS cube;
CREATE EXTENSION IF NOT EXISTS earthdistance;

CREATE TABLE IF NOT EXISTS locations (
    user_id             bigint PRIMARY KEY,
    lat                 double precision CHECK (lat BETWEEN -90 AND 90),
    lon                 double precision CHECK (lon BETWEEN -180 AND 180),
    location_changed_at timestamptz,
    CHECK ((lat IS NULL) = (lon IS NULL))
);

-- IMMUTABLE, weil der Index sie nutzt. search_path fest (FROM CURRENT = Schema beim Einspielen), damit
-- ll_to_earth auch bei Index-Neubau oder Autovacuum gefunden wird. plpgsql statt SQL: eine SQL-Funktion mit
-- Unterabfragen bzw. STRICT wird nicht eingebettet und war hier rund 10-mal langsamer (gemessen, ~100 µs pro Aufruf).
CREATE OR REPLACE FUNCTION snap(p_lat double precision, p_lon double precision) RETURNS earth
LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE SET search_path FROM CURRENT AS $$
DECLARE
    v_lat  double precision := (floor(p_lat / 0.05) + 0.5) * 0.05;                -- Mitte der Zeile
    v_step double precision := 0.05 / cos(radians(least(abs(v_lat), 89.9)));     -- Zellbreite dieser Zeile
BEGIN
    RETURN ll_to_earth(v_lat, (floor(p_lon / v_step) + 0.5) * v_step);
END $$;

CREATE INDEX IF NOT EXISTS locations_geo ON locations USING gist (snap(lat, lon)) WHERE lat IS NOT NULL;

-- Stufe in km aus zwei gerasterten Punkten (round vor ceil: Gleitkomma-Rauschen kippt sonst eine Stufe).
CREATE OR REPLACE FUNCTION distance_step(p_a earth, p_b earth) RETURNS int
LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE SET search_path FROM CURRENT AS $$
BEGIN
    RETURN greatest(5, ceil(round(earth_distance(p_a, p_b)::numeric) / 5000.0)::int * 5);
END $$;

CREATE OR REPLACE FUNCTION guard_location() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        NEW.location_changed_at := CASE WHEN NEW.lat IS NOT NULL THEN now() END;
    ELSIF NEW.lat IS DISTINCT FROM OLD.lat OR NEW.lon IS DISTINCT FROM OLD.lon THEN
        IF NEW.lat IS NULL THEN
            NEW.location_changed_at := OLD.location_changed_at;       -- Leeren: Zeitstempel bleibt
        ELSE
            IF OLD.location_changed_at > now() - interval '10 minutes' THEN
                RAISE EXCEPTION 'Standort höchstens alle 10 Minuten ändern' USING ERRCODE = 'SR030';
            END IF;
            NEW.location_changed_at := now();
        END IF;
    ELSE
        NEW.location_changed_at := OLD.location_changed_at;           -- nie vom Aufrufer
    END IF;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS locations_guard ON locations;
CREATE TRIGGER locations_guard BEFORE INSERT OR UPDATE ON locations
    FOR EACH ROW EXECUTE FUNCTION guard_location();

-- Wer ist in der Nähe des Viewers? Nie Koordinaten, nur Stufen. Radius 5..500 km.
CREATE OR REPLACE FUNCTION nearby(p_viewer bigint, p_radius_km int)
RETURNS TABLE (user_id bigint, distance_km int)
LANGUAGE plpgsql STABLE SET search_path FROM CURRENT AS $$
DECLARE
    v_here earth;
BEGIN
    IF p_radius_km IS NULL OR p_radius_km NOT BETWEEN 5 AND 500 THEN
        RAISE EXCEPTION 'Radius muss zwischen 5 und 500 km liegen' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    SELECT snap(l.lat, l.lon) INTO v_here FROM locations l WHERE l.user_id = p_viewer AND l.lat IS NOT NULL;
    IF v_here IS NULL THEN
        RETURN;                                    -- ohne eigenen Standort keine Suche
    END IF;
    RETURN QUERY
    SELECT q.uid, q.step FROM (
        SELECT l.user_id AS uid, distance_step(v_here, snap(l.lat, l.lon)) AS step
        FROM locations l
        WHERE l.lat IS NOT NULL AND l.user_id <> p_viewer
          AND earth_box(v_here, p_radius_km * 1000.0) @> snap(l.lat, l.lon)   -- grob, mit Index
    ) q
    WHERE q.step <= p_radius_km                                              -- fein, auf der Stufe
    ORDER BY q.step, q.uid
    LIMIT 500;
END $$;

-- Im Projekt (Rolle der Anwendung, hier "app"): location_changed_at nicht schreibbar, kein DELETE
-- (Löschen + Neuanlegen würde das Limit umgehen; die DSGVO-Löschung leert per UPDATE).
--   GRANT SELECT ON locations TO app;
--   GRANT INSERT (user_id, lat, lon) ON locations TO app;
--   GRANT UPDATE (lat, lon) ON locations TO app;
-- nearby als SECURITY DEFINER mit p_viewer = current_user_id(), sobald die App-Rolle locations nicht selbst lesen soll.
