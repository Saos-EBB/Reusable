-- Umkreissuche mit PostGIS, Variante: mit Entfernungs- und Interessen-Score in einer Query
-- Wozu:      Ein Kartenstapel "Wer passt zu mir?": Kandidaten im Suchradius, sortiert nach einem Score aus
--            Nähe und gemeinsamen Interessen, ohne die schon Bewerteten. Alles in einer Abfrage, damit
--            Filter, Score und LIMIT zusammenpassen (im Code nachfiltern hieße: mal 20 Karten, mal 3).
-- Ablauf:    1. CTE my_interests: Interessen des Betrachters (mag ich / mag ich nicht).
--            2. CTE candidates: veröffentlichte Profile im Radius (ST_DWithin), Entfernung per ST_Distance,
--               NOT EXISTS gegen bereits Bewertete (Likes für immer, Skips 30 Tage).
--            3. CTE interest_scores: +2 pro gleich bewertetem Interesse, -1 pro Gegensatz.
--            4. Score = Interessen + Nähe-Bonus (10 Punkte bei 0 km, 0 ab 100 km), ORDER BY, LIMIT.
--            5. Hat der Betrachter keinen Standort: zweite Abfrage ohne Distanzteil.
-- Herkunft:  YourBrand: backend/src/modules/core/matching/matching.service.ts (rankCandidates),
--            backend/migrations/001_baseline.sql (GiST-Index), ADR backend/docs/adr/0001-matching-engine-isolated-module.md
--            (der Algorithmus lebt nur in einem Service, damit er austauschbar bleibt)
-- Braucht:   PostgreSQL mit PostGIS 3 (z. B. Image postgis/postgis:16-3.4).
-- Starten:   createdb ref_demo && psql -v ON_ERROR_STOP=1 -d ref_demo -f postgis-umkreissuche.score.sql
-- Geprüft:   nein, kein PostGIS in der Prüfumgebung. Ersatzweise am 2026-11-15 auf PostgreSQL 16 ausgeführt mit
--            Platzhalter-Funktionen gleichen Namens (ST_MakePoint, ST_DWithin, ST_Distance über earthdistance):
--            Syntax und alle Prüfungen unten liefen damit durch. Gegen echtes PostGIS noch einmal laufen lassen.

CREATE EXTENSION IF NOT EXISTS postgis;

CREATE TABLE profiles (
    user_id          int PRIMARY KEY,
    nickname         text NOT NULL,
    is_published     boolean NOT NULL DEFAULT true,
    search_radius_km int NOT NULL DEFAULT 50,
    location         geography(Point, 4326)      -- geography = Meter; Begründung siehe .umkreis.sql
);
CREATE INDEX profiles_location_gist ON profiles USING GIST (location);

CREATE TABLE user_interests (
    user_id     int NOT NULL REFERENCES profiles,
    interest_id int NOT NULL,
    is_green    boolean NOT NULL,                -- true = mag ich, false = mag ich gar nicht
    PRIMARY KEY (user_id, interest_id)
);
CREATE TABLE swipes (
    swiper_id int NOT NULL REFERENCES profiles,
    swiped_id int NOT NULL REFERENCES profiles,
    action    text NOT NULL CHECK (action IN ('like', 'skip')),
    swiped_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (swiper_id, swiped_id)
);

-- ST_MakePoint(lng, lat): Länge zuerst.
INSERT INTO profiles (user_id, nickname, search_radius_km, location) VALUES
    (1, 'viewer',   120, ST_SetSRID(ST_MakePoint(14.2858, 48.3069), 4326)::geography),   -- Linz
    (2, 'near',      50, ST_SetSRID(ST_MakePoint(14.0289, 48.1575), 4326)::geography),   -- Wels, ~25 km
    (3, 'soulmate',  50, ST_SetSRID(ST_MakePoint(13.0550, 47.8095), 4326)::geography),   -- Salzburg, ~107 km
    (4, 'far',       50, ST_SetSRID(ST_MakePoint(16.3738, 48.2082), 4326)::geography),   -- Wien, ~155 km: außerhalb
    (5, 'nowhere',   50, NULL),                                                          -- kein Standort
    (6, 'liked',     50, ST_SetSRID(ST_MakePoint(14.0289, 48.1575), 4326)::geography),
    (7, 'old_skip',  50, ST_SetSRID(ST_MakePoint(14.2858, 48.3069), 4326)::geography),
    (8, 'new_skip',  50, ST_SetSRID(ST_MakePoint(14.2858, 48.3069), 4326)::geography),
    (9, 'no_place',  50, NULL);
INSERT INTO user_interests VALUES
    (1, 10, true), (1, 11, true), (1, 12, false),
    (2, 10, true),                                   -- 1 Übereinstimmung            → +2
    (3, 10, true), (3, 11, true), (3, 12, false),    -- 3, auch das gemeinsame "nein" → +6
    (5, 10, false),                                  -- Gegensatz                    → -1
    (9, 10, true);
INSERT INTO swipes VALUES
    (1, 6, 'like', now() - interval '90 days'),      -- Likes gelten für immer
    (1, 7, 'skip', now() - interval '40 days'),      -- Skip abgelaufen: darf wieder erscheinen
    (1, 8, 'skip', now() - interval '5 days');       -- Skip noch gültig

-- ---------------------------------------------------------------- Die Abfrage
PREPARE ranked_deck(int, int) AS   -- (Betrachter, LIMIT)
WITH viewer AS (
    SELECT location, search_radius_km * 1000 AS radius_m FROM profiles WHERE user_id = $1
),
my_interests AS (
    SELECT interest_id, is_green FROM user_interests WHERE user_id = $1
),
candidates AS (
    SELECT p.user_id, p.nickname,
           -- ST_Distance nur zum Anzeigen und Bewerten. Gefiltert wird unten mit ST_DWithin, denn
           -- "ST_Distance(...) < x" im WHERE kann den GiST-Index nicht benutzen.
           round(ST_Distance(v.location, p.location) / 1000)::int AS distance_km
      FROM profiles p CROSS JOIN viewer v
     WHERE p.user_id <> $1
       AND p.is_published
       -- Profile ohne Standort bleiben drin (bewusst, sonst sieht niemand neue Mitglieder, die ihn
       -- noch nicht gesetzt haben); sie bekommen nur keinen Nähe-Bonus.
       AND (p.location IS NULL OR ST_DWithin(v.location, p.location, v.radius_m))
       -- NOT EXISTS statt NOT IN: bleibt richtig bei NULL und nutzt den Primärschlüssel von swipes.
       AND NOT EXISTS (
           SELECT 1 FROM swipes s
            WHERE s.swiper_id = $1 AND s.swiped_id = p.user_id
              AND (s.action = 'like' OR s.swiped_at > now() - interval '30 days'))
),
interest_scores AS (
    -- Gezählt wird nur, wozu BEIDE eine Meinung haben. Gleiche Meinung (auch gemeinsames "mag ich nicht")
    -- verbindet, gegensätzliche trennt.
    SELECT ui.user_id, sum(CASE WHEN ui.is_green = mi.is_green THEN 2 ELSE -1 END)::int AS interest_score
      FROM user_interests ui JOIN my_interests mi USING (interest_id)
     GROUP BY ui.user_id
)
SELECT c.user_id, c.nickname, c.distance_km,
       -- LEFT JOIN + COALESCE: Kandidaten ohne gemeinsame Interessen sollen mit 0 erscheinen, nicht verschwinden.
       COALESCE(s.interest_score, 0)
         + COALESCE(GREATEST(0, 10 - c.distance_km / 10.0), 0) AS match_score
  FROM candidates c LEFT JOIN interest_scores s USING (user_id)
 ORDER BY match_score DESC, c.user_id      -- zweites Kriterium, damit Gleichstand stabil sortiert ist
 LIMIT $2;

-- Betrachter ohne Standort: ST_DWithin(NULL, ...) ergäbe NULL und alle verorteten Profile fielen weg.
-- Deshalb vorher nachsehen und diese Abfrage ohne Distanzteil nehmen (im Code: zwei Methoden).
PREPARE unranked_deck(int, int) AS
SELECT p.user_id, p.nickname, NULL::int AS distance_km,
       COALESCE((SELECT sum(CASE WHEN ui.is_green = mi.is_green THEN 2 ELSE -1 END)
                   FROM user_interests ui JOIN user_interests mi USING (interest_id)
                  WHERE ui.user_id = p.user_id AND mi.user_id = $1), 0)::numeric AS match_score
  FROM profiles p
 WHERE p.user_id <> $1 AND p.is_published
   AND NOT EXISTS (SELECT 1 FROM swipes s WHERE s.swiper_id = $1 AND s.swiped_id = p.user_id
                      AND (s.action = 'like' OR s.swiped_at > now() - interval '30 days'))
 ORDER BY match_score DESC, p.user_id
 LIMIT $2;

-- ---------------------------------------------------------------- Prüfungen
CREATE TEMP TABLE deck AS EXECUTE ranked_deck(1, 20);
CREATE TEMP TABLE deck_no_place AS EXECUTE unranked_deck(9, 3);
TABLE deck;

DO $$
BEGIN
    -- old_skip: 0 km → 10. near: +2 und ~25 km → ~9,5. soulmate: +6, zu weit für Bonus.
    -- no_place: +2, ohne Standort kein Bonus. nowhere: -1.
    -- Nicht dabei: far (außerhalb 120 km), liked (Like), new_skip (Skip vor 5 Tagen), viewer selbst.
    ASSERT (SELECT array_agg(nickname ORDER BY match_score DESC, user_id) FROM deck)
           = ARRAY['old_skip', 'near', 'soulmate', 'no_place', 'nowhere'], 'Reihenfolge falsch';
    ASSERT (SELECT match_score FROM deck WHERE nickname = 'old_skip') = 10;
    ASSERT (SELECT match_score BETWEEN 9 AND 10 FROM deck WHERE nickname = 'near');
    ASSERT (SELECT match_score FROM deck WHERE nickname = 'soulmate') = 6;
    ASSERT (SELECT distance_km IS NULL AND match_score = -1 FROM deck WHERE nickname = 'nowhere');
    -- Ohne Standort: nur Interessen zählen, LIMIT 3 greift, niemand fällt wegen der Entfernung weg.
    ASSERT (SELECT array_agg(nickname ORDER BY match_score DESC, user_id) FROM deck_no_place)
           = ARRAY['viewer', 'near', 'soulmate'];
    RAISE NOTICE 'postgis-umkreissuche (score): alle Pruefungen bestanden';
END $$;
