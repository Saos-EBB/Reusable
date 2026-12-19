-- Umkreissuche mit PostGIS (ST_DWithin auf geography), Variante: reine Umkreissuche
-- Wozu:      "Zeig mir Profile im Umkreis von 50 km." Profile tragen eine Punkt-Spalte, die Suche filtert
--            mit ST_DWithin in Metern und nutzt dabei einen GiST-Index. Dazu eine Städtetabelle mit
--            Koordinaten: für das Autocomplete im Formular und um alte Profile nachträglich zu verorten.
-- Ablauf:    1. Spalte location vom Typ geography(Point, 4326) + GiST-Index.
--            2. Beim Speichern: ST_SetSRID(ST_MakePoint(lng, lat), 4326)::geography.
--            3. Suche: WHERE ST_DWithin(location, <Suchpunkt>, radius_m), optional ORDER BY ST_Distance.
--            4. Autocomplete: Städte per ILIKE, größte zuerst.
--            5. Backfill: Profile ohne Punkt, aber mit Stadtnamen, in EINEM UPDATE aus der Städtetabelle füllen.
-- Herkunft:  xxx (eigenes Projekt (privat)/backend): src/modules/core/profile/profile.service.ts (update, search),
--            src/modules/core/cities/city.service.ts, src/database/seeds/backfill-profile-locations.ts,
--            docker-compose.yml (Image postgis/postgis:16-3.4)
-- Braucht:   PostgreSQL mit PostGIS 3 (z. B. Image postgis/postgis:16-3.4).
-- Starten:   createdb ref_demo && psql -v ON_ERROR_STOP=1 -d ref_demo -f postgis-umkreissuche.umkreis.sql
-- Geprüft:   ja, am 2026-11-25 gegen echtes PostGIS 3.4 (Image postgis/postgis:16-3.4-alpine, PostgreSQL 16):
--            psql -v ON_ERROR_STOP=1 -f postgis-umkreissuche.umkreis.sql, alle Prüfungen bestanden.
--            (Der frühere Lauf vom 2026-11-15 mit Platzhalter-Funktionen über earthdistance ist damit ersetzt.)

CREATE EXTENSION IF NOT EXISTS postgis;

CREATE TABLE cities (
    id         serial PRIMARY KEY,
    name       text NOT NULL,
    country    text NOT NULL,
    population int,
    lat        double precision NOT NULL,
    lng        double precision NOT NULL
);

CREATE TABLE profiles (
    user_id  int PRIMARY KEY,
    nickname text NOT NULL,
    city     text,
    -- geography, nicht geometry: Entfernungen und Radien gelten dann in METERN auf der Erdkugel.
    -- Mit geometry(Point, 4326) rechnet PostGIS in Grad; "50000" wäre dann die ganze Welt.
    -- Das Original hat eine geometry-Spalte und castet in jeder Abfrage (location::geography). Das rechnet
    -- richtig, aber ein normaler GiST-Index auf der geometry-Spalte wird für den Cast NICHT benutzt.
    -- Dann bräuchte es einen Ausdrucksindex: CREATE INDEX ... USING GIST ((location::geography)).
    location geography(Point, 4326)
);
-- Ohne diesen Index rechnet jede Suche die Entfernung zu jedem Profil aus.
CREATE INDEX profiles_location_gist ON profiles USING GIST (location);

INSERT INTO cities (name, country, population, lat, lng) VALUES
    ('Linz',     'Österreich', 210000, 48.3069, 14.2858),
    ('Wels',     'Österreich',  63000, 48.1575, 14.0289),
    ('Salzburg', 'Österreich', 157000, 47.8095, 13.0550),
    ('Wien',     'Österreich', 1980000, 48.2082, 16.3738),
    ('Linz',     'Deutschland',   6000, 50.5667,  7.2833);   -- Linz am Rhein: gleicher Name, anderer Ort

INSERT INTO profiles (user_id, nickname, city) VALUES
    (1, 'anna', 'Linz'), (2, 'ben', 'wels'), (3, 'cora', 'Salzburg'), (4, 'dave', 'Wien'), (5, 'eve', NULL), (6, 'finn', 'Atlantis');

-- ---------------------------------------------------------------- 2. Speichern
-- ST_MakePoint(x, y) heißt (LÄNGE, BREITE), also lng zuerst. Fast jede API und jedes Formular liefert
-- "lat, lng". Vertauscht gibt es keinen Fehler, der Punkt liegt nur woanders auf der Welt.
-- 4326 = WGS84, das Koordinatensystem von GPS. Die Spalte nie roh über die API ausgeben (Binärformat,
-- und der genaue Wohnort geht niemanden etwas an): nur Entfernungen oder gerundete Werte zurückgeben.
PREPARE save_location(int, float8, float8) AS   -- (user_id, lat, lng) wie es vom Client kommt
UPDATE profiles SET location = ST_SetSRID(ST_MakePoint($3, $2), 4326)::geography WHERE user_id = $1;

EXECUTE save_location(1, 48.3069, 14.2858);

-- ---------------------------------------------------------------- 5. Backfill für die übrigen
-- Ein UPDATE ... FROM statt einer Schleife mit zwei Abfragen pro Profil. DISTINCT ON wählt bei
-- gleichnamigen Städten die größte; sonst wäre zufällig, in welchem Linz jemand landet.
-- Nur Zeilen ohne Punkt: der Backfill darf beliebig oft laufen und überschreibt nichts Gesetztes.
UPDATE profiles p
   SET location = ST_SetSRID(ST_MakePoint(c.lng, c.lat), 4326)::geography
  FROM (SELECT DISTINCT ON (lower(name)) lower(name) AS key, lat, lng
          FROM cities ORDER BY lower(name), population DESC NULLS LAST) c
 WHERE p.location IS NULL AND p.city IS NOT NULL AND lower(p.city) = c.key;

-- ---------------------------------------------------------------- 3. Suche
-- ST_DWithin(a, b, meter) ist die indexfähige Form. Gleichwertig, aber OHNE Index: ST_Distance(a, b) < meter.
-- ST_Distance erst danach zum Sortieren und Anzeigen benutzen, nur noch auf den wenigen Treffern.
PREPARE nearby(float8, float8, float8, int) AS   -- (lat, lng, radius_km, eigene user_id)
SELECT p.user_id, p.nickname,
       round(ST_Distance(p.location, ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography) / 1000)::int AS distance_km
  FROM profiles p
 WHERE p.user_id <> $4
   AND ST_DWithin(p.location, ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography, $3 * 1000)
 ORDER BY distance_km, p.user_id;

EXECUTE nearby(48.3069, 14.2858, 50, 1);    -- von Linz aus, 50 km: nur ben (Wels)

-- ---------------------------------------------------------------- 4. Autocomplete
-- Größte Stadt zuerst: wer "Li" tippt, meint eher die Großstadt als das Dorf. NULLS LAST, sonst stehen
-- Orte ohne Einwohnerzahl bei DESC ganz oben. % und _ in der Eingabe vor dem ILIKE escapen (siehe .ts).
PREPARE city_search(text) AS
SELECT name, country, lat, lng FROM cities WHERE name ILIKE '%' || $1 || '%' ORDER BY population DESC NULLS LAST LIMIT 10;

EXECUTE city_search('li');

-- ---------------------------------------------------------------- Prüfungen
CREATE TEMP TABLE hits AS
SELECT p.nickname, r.km,
       ST_DWithin(p.location, ST_SetSRID(ST_MakePoint(14.2858, 48.3069), 4326)::geography, r.km * 1000) AS hit
  FROM profiles p CROSS JOIN (VALUES (50), (120), (200)) r(km)
 WHERE p.user_id <> 1;

DO $$
DECLARE d float8;
BEGIN
    ASSERT (SELECT array_agg(nickname ORDER BY nickname) FROM hits WHERE km = 50 AND hit) = ARRAY['ben'];
    ASSERT (SELECT array_agg(nickname ORDER BY nickname) FROM hits WHERE km = 120 AND hit) = ARRAY['ben', 'cora'];
    ASSERT (SELECT array_agg(nickname ORDER BY nickname) FROM hits WHERE km = 200 AND hit) = ARRAY['ben', 'cora', 'dave'];
    -- Profile ohne Punkt (eve: keine Stadt, finn: unbekannte Stadt) sind nie Treffer: NULL ist nicht "nah".
    ASSERT (SELECT count(*) FROM profiles WHERE location IS NULL) = 2;
    -- Backfill hat für "Linz" die große Stadt genommen und ist wiederholbar.
    SELECT ST_Distance(location, ST_SetSRID(ST_MakePoint(14.0289, 48.1575), 4326)::geography) INTO d FROM profiles WHERE user_id = 1;
    ASSERT d BETWEEN 20000 AND 30000, format('Linz-Wels sollte rund 25 km sein, ist %s m', d);
    -- Vertauschte Reihenfolge (lat, lng) ergibt einen gültigen Punkt weit weg von Linz, keinen Fehler.
    ASSERT NOT ST_DWithin(ST_SetSRID(ST_MakePoint(48.3069, 14.2858), 4326)::geography,
                          ST_SetSRID(ST_MakePoint(14.2858, 48.3069), 4326)::geography, 1000000);
    ASSERT (SELECT name || '/' || country FROM cities WHERE name ILIKE '%li%' ORDER BY population DESC NULLS LAST LIMIT 1) = 'Linz/Österreich';
    RAISE NOTICE 'postgis-umkreissuche (umkreis): alle Pruefungen bestanden';
END $$;
