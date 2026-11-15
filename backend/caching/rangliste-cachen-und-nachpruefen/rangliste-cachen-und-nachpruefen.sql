-- Teure Rangliste einmal rechnen, cachen und pro Aufruf nur nachprüfen (SQL-Teil)
--
-- Wozu:      Die zwei Queries hinter dem Muster: die teure Rangliste (selten) und die billige Nachprüfung
--            (bei jedem Aufruf) der gecachten IDs. Die Anwendung hält die Rangliste dazwischen im Cache,
--            siehe rangliste-cachen-und-nachpruefen.ts.
-- Ablauf:    1. Rangliste: alle Kandidaten bewerten, sortieren, die besten N zurückgeben.
--            2. Nachprüfung: die gecachten IDs als EIN uuid[]-Parameter übergeben, nur Zulässigkeit prüfen.
--            3. Reihenfolge der Rangliste erhalten: entweder in der Anwendung filtern oder, wie hier gezeigt,
--               mit unnest(...) WITH ORDINALITY in SQL.
-- Herkunft:  YourBrand: backend/src/modules/core/matching/matching.service.ts (rankCandidates, stillEligible)
-- Braucht:   PostgreSQL 16 (läuft ab 9.4, WITH ORDINALITY), keine Erweiterung.
-- Starten:   createdb ref_demo && psql -v ON_ERROR_STOP=1 -d ref_demo -f rangliste-cachen-und-nachpruefen.sql
-- Geprüft:   ja, am 2026-11-15 mit psql -v ON_ERROR_STOP=1 -f rangliste-cachen-und-nachpruefen.sql (PostgreSQL 16, eigene Test-DB)

CREATE TABLE profiles (
    user_id      uuid PRIMARY KEY,
    score        int NOT NULL,              -- steht für die teure Bewertung (im Original: Umkreis + Interessen)
    is_published boolean NOT NULL DEFAULT true,
    is_banned    boolean NOT NULL DEFAULT false
);

-- Primärschlüssel (swiper, swiped): macht das NOT EXISTS unten zu einem Index-Zugriff.
CREATE TABLE swipes (
    swiper_id uuid NOT NULL,
    swiped_id uuid NOT NULL,
    PRIMARY KEY (swiper_id, swiped_id)
);

INSERT INTO profiles (user_id, score)
SELECT ('00000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid, n FROM generate_series(0, 9) AS n;

-- 1) Die teure Rangliste. In der Anwendung: $1 = Betrachter, $2 = Länge der Rangliste (z. B. 60).
--    Das Ergebnis wird als JSON gecacht.
PREPARE rank_candidates(uuid, int) AS
SELECT p.user_id, p.score
  FROM profiles p
 WHERE p.user_id <> $1 AND p.is_published AND NOT p.is_banned
   AND NOT EXISTS (SELECT 1 FROM swipes s WHERE s.swiper_id = $1 AND s.swiped_id = p.user_id)
 ORDER BY p.score DESC, p.user_id          -- zweites Kriterium, damit die Reihenfolge bei Gleichstand stabil ist
 LIMIT $2;

-- 2) Die billige Nachprüfung. $2 = die gecachten IDs in Ranglisten-Reihenfolge.
--    "WHERE user_id = ANY($2)" allein würde die Reihenfolge verlieren (das Ergebnis kommt in Index- oder
--    Tabellenreihenfolge). WITH ORDINALITY gibt jedem Array-Element seine Position mit; danach sortieren.
--    Die Bedingungen müssen dieselben sein wie in der Rangliste, sonst unterscheiden sich frische und
--    gecachte Ergebnisse.
PREPARE still_eligible(uuid, uuid[]) AS
SELECT p.user_id
  FROM unnest($2) WITH ORDINALITY AS c(user_id, pos)
  JOIN profiles p ON p.user_id = c.user_id
 WHERE p.is_published AND NOT p.is_banned
   AND NOT EXISTS (SELECT 1 FROM swipes s WHERE s.swiper_id = $1 AND s.swiped_id = p.user_id)
 ORDER BY c.pos;

-- ---------- Demo ----------
CREATE TEMP TABLE cached AS
SELECT array_agg(user_id ORDER BY score DESC) AS ids FROM (
    SELECT * FROM profiles WHERE score > 0 ORDER BY score DESC LIMIT 6
) top;   -- steht für den Cache-Eintrag: die IDs mit score 9..4

-- Seit dem Cachen: 9 wurde geswiped, 7 gesperrt, 5 hat sein Profil zurückgezogen.
INSERT INTO swipes VALUES ('00000000-0000-0000-0000-000000000000', '00000000-0000-0000-0000-000000000009');
UPDATE profiles SET is_banned = true     WHERE score = 7;
UPDATE profiles SET is_published = false WHERE score = 5;

EXECUTE rank_candidates('00000000-0000-0000-0000-000000000000', 3);   -- erwartet score 8, 6, 4

DO $$
DECLARE
    viewer uuid := '00000000-0000-0000-0000-000000000000';
    got    int[];
BEGIN
    -- Dieselbe Query wie still_eligible, hier inline, weil EXECUTE eines PREPARE in PL/pgSQL nicht geht.
    SELECT array_agg(p.score ORDER BY c.pos) INTO got
      FROM cached, unnest(cached.ids) WITH ORDINALITY AS c(user_id, pos)
      JOIN profiles p ON p.user_id = c.user_id
     WHERE p.is_published AND NOT p.is_banned
       AND NOT EXISTS (SELECT 1 FROM swipes s WHERE s.swiper_id = viewer AND s.swiped_id = p.user_id);
    ASSERT got = ARRAY[8, 6, 4], format('erwartet {8,6,4}, bekommen %s', got);
    RAISE NOTICE 'ok';
END $$;
