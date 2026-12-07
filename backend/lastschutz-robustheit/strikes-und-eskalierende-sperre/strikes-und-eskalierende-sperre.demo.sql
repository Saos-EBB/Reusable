-- Demo mit Prüfungen zu strikes-und-eskalierende-sperre.sql (nur Wegwerf-DB)
-- ACHTUNG: Diese Datei löscht Daten (TRUNCATE) und legt Beispieldaten an. Nie in eine echte Datenbank einspielen.
--          Sie bricht ab, wenn nicht im Schema demo_strikes gearbeitet wird; der Aufruf unten legt dieses Schema an,
--          spielt Schema und Demo darin ein und löscht es wieder.
-- Starten:   psql -v ON_ERROR_STOP=1 -d <wegwerf-db> -c 'CREATE SCHEMA demo_strikes' -c 'SET search_path = demo_strikes' \
--              -f strikes-und-eskalierende-sperre.sql -f strikes-und-eskalierende-sperre.demo.sql -c 'DROP SCHEMA demo_strikes CASCADE'
-- Geprüft:   ja, am 2026-12-07 mit dem Aufruf oben (postgres:17-alpine, PostgreSQL 17.12, Wegwerf-Container ohne Ports)

DO $$ BEGIN
    IF current_schema() IS DISTINCT FROM 'demo_strikes' THEN
        RAISE EXCEPTION 'Demo nur im Schema demo_strikes (siehe Starten), nicht in %', current_schema();
    END IF;
END $$;

TRUNCATE users, cases, strikes, bans RESTART IDENTITY CASCADE;
INSERT INTO users (id, role) VALUES (1, 'user'), (2, 'user'), (3, 'owner'), (4, 'user');
INSERT INTO cases (subject_id, category) VALUES
    (1, 'spam'), (1, 'spam'), (1, 'spam'), (1, 'spam'),   -- Fälle 1-4 gegen User 1
    (2, 'threat'),                                         -- Fall 5 gegen User 2 (Perma-Kategorie)
    (3, 'spam'),                                           -- Fall 6 gegen den Owner
    (4, 'spam'), (4, 'spam');                              -- Fälle 7-8 gegen User 4

DO $$
DECLARE
    u timestamptz;
    v timestamptz;
    code text;
BEGIN
    -- Schwelle 3 Strikes in 90 Tagen -> 7 Tage
    ASSERT add_strike(1, 1, false, 3, 90, 7) IS NULL;
    ASSERT add_strike(1, 1, false, 3, 90, 7) IS NULL, 'derselbe Fall zählt nur einmal';
    ASSERT (SELECT count(*) FROM strikes WHERE user_id = 1) = 1;
    ASSERT add_strike(1, 2, false, 3, 90, 7) IS NULL;
    u := add_strike(1, 3, false, 3, 90, 7);
    ASSERT u = now() + interval '7 days', 'dritter Strike im Fenster sperrt 7 Tage';
    ASSERT (SELECT until FROM bans WHERE user_id = 1) = u;

    -- Ein kürzeres ban ersetzt nie ein längeres; ein längeres verlängert.
    ASSERT ban(1, 1, now() + interval '1 day') = u, 'kürzere Sperre verkürzt nicht';
    ASSERT (SELECT case_id FROM bans WHERE user_id = 1) = 3, 'case_id bleibt beim Fall der geltenden Frist';
    v := add_strike(1, 4, false, 3, 30, 14);
    ASSERT v = now() + interval '14 days', 'weiterer Strike über der Schwelle verlängert';
    ASSERT (SELECT case_id FROM bans WHERE user_id = 1) = 4;

    -- Dauerhaft gewinnt immer, auch gegen eine spätere Frist danach.
    ASSERT add_strike(2, 5, true, 3, 90, 7) = 'infinity', 'Perma-Kategorie sperrt sofort dauerhaft';
    ASSERT (SELECT until FROM bans WHERE user_id = 2) IS NULL;
    ASSERT ban(2, 5, now() + interval '100 years') = 'infinity', 'NULL bleibt NULL';

    -- Owner geschützt (auch vor Strikes), fremder Fall, unbekannter User, until in der Vergangenheit
    BEGIN PERFORM add_strike(3, 6, false, 3, 90, 7); EXCEPTION WHEN OTHERS THEN code := SQLSTATE; END;
    ASSERT code = 'SK010', 'Owner: ' || coalesce(code, 'kein Fehler');
    ASSERT NOT EXISTS (SELECT 1 FROM strikes WHERE user_id = 3), 'kein Strike auf den Owner';
    code := NULL;
    BEGIN PERFORM add_strike(4, 1, false, 3, 90, 7); EXCEPTION WHEN OTHERS THEN code := SQLSTATE; END;
    ASSERT code = 'SK012', 'Fall 1 gehört User 1, nicht User 4';
    code := NULL;
    BEGIN PERFORM ban(4, 5, NULL); EXCEPTION WHEN OTHERS THEN code := SQLSTATE; END;
    ASSERT code = 'SK012', 'auch ban prüft den Fall';
    code := NULL;
    BEGIN PERFORM add_strike(99, 1, false, 3, 90, 7); EXCEPTION WHEN OTHERS THEN code := SQLSTATE; END;
    ASSERT code = 'SK011';
    code := NULL;
    BEGIN PERFORM ban(4, 7, now() - interval '1 hour'); EXCEPTION WHEN OTHERS THEN code := SQLSTATE; END;
    ASSERT code = 'SK013';
    code := NULL;
    BEGIN PERFORM add_strike(4, 7, false, 0, 90, 7); EXCEPTION WHEN OTHERS THEN code := SQLSTATE; END;
    ASSERT code = 'SK015';

    -- Gleitendes Fenster: ein alter Strike (100 Tage her) zählt bei D = 90 nicht mehr mit.
    INSERT INTO strikes (user_id, case_id, at) VALUES (4, 7, now() - interval '100 days');
    ASSERT add_strike(4, 8, false, 2, 90, 7) IS NULL, 'alter Strike liegt außerhalb des Fensters';
    ASSERT NOT EXISTS (SELECT 1 FROM bans WHERE user_id = 4);
    ASSERT add_strike(4, 7, false, 2, 90, 7) IS NULL, 'Fall 7 hat schon einen (alten) Strike, kein neuer';
    RAISE NOTICE 'ok';
END $$;

-- Race-Test (von Hand, zwei Sitzungen, nach dem Lauf oben ohne DROP SCHEMA; search_path = demo_strikes):
--   Vorbereitung: TRUNCATE strikes, bans; INSERT INTO users VALUES (5, 'user');
--                 INSERT INTO cases (subject_id, category) VALUES (5, 'spam'), (5, 'spam');   -- ids 9 und 10
--   Sitzung A:    BEGIN; SELECT add_strike(5, 9, false, 2, 90, 7); SELECT pg_sleep(3); COMMIT;
--   Sitzung B:    (während A schläft) SELECT add_strike(5, 10, false, 2, 90, 7);
--   Erwartet:     B wartet auf den Lock von A, zählt danach 2 und liefert eine Frist (Sperre). Ohne user_lock
--                 zählte B nur seinen eigenen Strike (A noch nicht committet) und es gäbe keine Sperre.
