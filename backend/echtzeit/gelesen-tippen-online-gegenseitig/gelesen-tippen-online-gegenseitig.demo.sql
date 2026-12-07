-- Demo mit Prüfungen zu gelesen-tippen-online-gegenseitig.sql (nur Wegwerf-DB)
-- ACHTUNG: Diese Datei legt Beispieldaten an und löscht Daten (TRUNCATE). Nie in eine echte Datenbank einspielen.
--          Sie bricht ab, wenn nicht im Schema demo_chat gearbeitet wird; der Aufruf unten legt dieses Schema an,
--          spielt Schema und Demo darin ein und löscht es wieder.
-- Starten:   psql -v ON_ERROR_STOP=1 -d <wegwerf-db> -c 'CREATE SCHEMA demo_chat' -c 'SET search_path = demo_chat' \
--              -f gelesen-tippen-online-gegenseitig.sql -f gelesen-tippen-online-gegenseitig.demo.sql \
--              -c 'DROP SCHEMA demo_chat CASCADE'
-- Geprüft:   ja, am 2026-12-07 mit denselben Schritten per stdin an docker exec … psql -v ON_ERROR_STOP=1
--            (PostgreSQL 17.12 im Wegwerf-Container postgres:17); Sperre mit search_path = public bricht ab

DO $$ BEGIN
    IF current_schema() IS DISTINCT FROM 'demo_chat' THEN
        RAISE EXCEPTION 'Demo nur im Schema demo_chat (siehe Starten), nicht in %', current_schema();
    END IF;
END $$;

TRUNCATE conversations, messages, settings;
DO $$
DECLARE
    a  uuid := '00000000-0000-7000-8000-00000000000a';
    b  uuid := '00000000-0000-7000-8000-00000000000b';
    m1 uuid := '01900000-0000-7000-8000-000000000001';
    m2 uuid := '01900000-0005-7000-8000-000000000002';
    hi uuid := 'ffffffff-0000-7000-8000-000000000003';   -- Höchstbit gesetzt: in Java compareTo < 0, hier größer
BEGIN
    INSERT INTO conversations (a_id, b_id) VALUES (a, b);
    INSERT INTO messages VALUES (m1, a, b), (m2, a, b);

    ASSERT mark_read(b, a, m2);
    ASSERT (SELECT b_read_upto FROM conversations) = m2;
    ASSERT mark_read(b, a, m1), 'getroffen, obwohl nichts vorrückt';
    ASSERT (SELECT b_read_upto FROM conversations) = m2, 'Marke geht nie zurück';
    ASSERT NOT mark_read(b, a, gen_random_uuid()), 'fremde Nachricht: nicht getroffen';
    ASSERT NOT mark_read(a, a, m1), 'mit sich selbst gibt es keine Unterhaltung';
    ASSERT (SELECT a_read_upto IS NULL FROM conversations), 'die Marke der anderen Seite bleibt unberührt';

    INSERT INTO messages VALUES (hi, a, b);
    ASSERT mark_read(b, a, hi);   -- eigenes ASSERT: im selben Ausdruck sähe die Unterabfrage noch den alten Stand
    ASSERT (SELECT b_read_upto FROM conversations) = hi, 'uuid vorzeichenlos verglichen';

    ASSERT (SELECT read_receipts AND typing AND online FROM peer_flags(a)), 'ohne Zeile alles an';
    INSERT INTO settings (user_id, online) VALUES (a, false);
    ASSERT (SELECT NOT online AND typing FROM peer_flags(a));
    RAISE NOTICE 'gelesen-tippen-online-gegenseitig: alle Prüfungen bestanden';
END $$;
