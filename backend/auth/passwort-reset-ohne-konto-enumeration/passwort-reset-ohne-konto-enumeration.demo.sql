-- Demo mit Prüfungen zu passwort-reset-ohne-konto-enumeration.sql (nur Wegwerf-DB)
-- ACHTUNG: Diese Datei löscht Daten (TRUNCATE) und legt Beispieldaten an. Nie in eine echte Datenbank einspielen.
--          Sie bricht ab, wenn nicht im Schema demo_reset gearbeitet wird.
-- Starten:   docker run -d --rm --name stur-reset -e POSTGRES_PASSWORD=x postgres:17-alpine   (keine Ports nach außen)
--            (warten, bis pg_isready -U postgres im Container ok meldet)
--            cat passwort-reset-ohne-konto-enumeration.sql passwort-reset-ohne-konto-enumeration.demo.sql \
--              | docker exec -i stur-reset psql -U postgres -v ON_ERROR_STOP=1 -c 'CREATE SCHEMA demo_reset' \
--                  -c 'SET search_path = demo_reset' -f - ; docker stop stur-reset
--            (psql führt -c und -f in Reihenfolge in einer Sitzung aus)
-- Geprüft:   ja, am 2026-12-07 mit dem Aufruf oben (PostgreSQL 17.x, siehe Build-Log)

DO $$ BEGIN
    IF current_schema() IS DISTINCT FROM 'demo_reset' THEN
        RAISE EXCEPTION 'Demo nur im Schema demo_reset (siehe Starten), nicht in %', current_schema();
    END IF;
END $$;

TRUNCATE users, credentials, devices, sessions, tokens CASCADE;

-- Anna: unbestätigt (der Reset-Link bestätigt die Adresse mit), zwei Geräte, zwei Sessions, offene Tokens jeder Art.
-- Bert: unbeteiligt. Carl: hat die Löschung angefragt.
INSERT INTO users (id, email_hash, verified_at, delete_requested_at) VALUES
    ('00000000-0000-0000-0000-00000000000a', 'anna', NULL, NULL),
    ('00000000-0000-0000-0000-00000000000b', 'bert', now(), NULL),
    ('00000000-0000-0000-0000-00000000000c', 'carl', now(), now());
INSERT INTO credentials VALUES
    ('00000000-0000-0000-0000-00000000000a', 'alt-a'),
    ('00000000-0000-0000-0000-00000000000b', 'alt-b'),
    ('00000000-0000-0000-0000-00000000000c', 'alt-c');
INSERT INTO devices (id, user_id, token_hash, confirmed_at) VALUES
    ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-00000000000a', sha256('dev-a1'), now()),
    ('00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-00000000000a', sha256('dev-a2'), now()),
    ('00000000-0000-0000-0000-0000000000d3', '00000000-0000-0000-0000-00000000000b', sha256('dev-b1'), now());
INSERT INTO sessions VALUES
    (sha256('s-a1'), '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000d1'),
    (sha256('s-a2'), '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000d2'),
    (sha256('s-b1'), '00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000d3');
INSERT INTO tokens (token_hash, user_id, purpose, expires_at, used_at) VALUES
    (sha256('reset-a'),   '00000000-0000-0000-0000-00000000000a', 'reset',  now() + interval '30 minutes', NULL),
    (sha256('reset-a2'),  '00000000-0000-0000-0000-00000000000a', 'reset',  now() + interval '30 minutes', NULL),
    (sha256('alt-a'),     '00000000-0000-0000-0000-00000000000a', 'reset',  now() - interval '1 minute',   NULL),
    (sha256('benutzt-a'), '00000000-0000-0000-0000-00000000000a', 'reset',  now() + interval '30 minutes', now()),
    (sha256('verify-a'),  '00000000-0000-0000-0000-00000000000a', 'verify', now() + interval '24 hours',   NULL),
    (sha256('device-a'),  '00000000-0000-0000-0000-00000000000a', 'device', now() + interval '30 minutes', NULL),
    (sha256('reset-b'),   '00000000-0000-0000-0000-00000000000b', 'reset',  now() + interval '30 minutes', NULL),
    (sha256('reset-c'),   '00000000-0000-0000-0000-00000000000c', 'reset',  now() + interval '30 minutes', NULL);

DO $$
DECLARE
    failed boolean;
BEGIN
    -- Vorprüfung (Schritt 2): nur offene, nicht abgelaufene Reset-Tokens lebender Konten.
    ASSERT reset_token_open(sha256('reset-a'));
    ASSERT NOT reset_token_open(sha256('alt-a')),     'abgelaufen';
    ASSERT NOT reset_token_open(sha256('benutzt-a')), 'schon benutzt';
    ASSERT NOT reset_token_open(sha256('verify-a')),  'falsche Art';
    ASSERT NOT reset_token_open(sha256('erfunden')),  'unbekannt';
    ASSERT NOT reset_token_open(sha256('reset-c')),   'Löschung angefragt';

    -- Schritt 3 schlägt fehl (Passwort zu kurz): confirm_reset wird nie aufgerufen, der Link gilt weiter.
    ASSERT reset_token_open(sha256('reset-a')), 'ungültiges Passwort verbraucht das Token nicht';

    -- Abgelaufenes Token: RT001, nichts ändert sich.
    failed := false;
    BEGIN
        PERFORM confirm_reset(sha256('alt-a'), 'neu');
    EXCEPTION WHEN SQLSTATE 'RT001' THEN failed := true;
    END;
    ASSERT failed;
    ASSERT (SELECT count(*) FROM sessions WHERE user_id = '00000000-0000-0000-0000-00000000000a') = 2;

    -- Löschung angefragt: RT001 und auch das schon gesetzte used_at rollt zurück.
    failed := false;
    BEGIN
        PERFORM confirm_reset(sha256('reset-c'), 'neu');
    EXCEPTION WHEN SQLSTATE 'RT001' THEN failed := true;
    END;
    ASSERT failed;
    ASSERT (SELECT used_at IS NULL FROM tokens WHERE token_hash = sha256('reset-c')), 'Rollback auch für used_at';

    -- Erfolg (Schritt 4).
    ASSERT confirm_reset(sha256('reset-a'), 'neu-a') = '00000000-0000-0000-0000-00000000000a';
    ASSERT (SELECT secret FROM credentials WHERE user_id = '00000000-0000-0000-0000-00000000000a') = 'neu-a';
    ASSERT (SELECT verified_at IS NOT NULL FROM users WHERE id = '00000000-0000-0000-0000-00000000000a'),
           'der Link bestätigt die Adresse';
    ASSERT NOT EXISTS (SELECT 1 FROM sessions WHERE user_id = '00000000-0000-0000-0000-00000000000a'), 'alle Sessions weg';
    ASSERT NOT EXISTS (SELECT 1 FROM devices WHERE user_id = '00000000-0000-0000-0000-00000000000a'), 'alle Geräte weg';
    ASSERT NOT EXISTS (SELECT 1 FROM tokens WHERE user_id = '00000000-0000-0000-0000-00000000000a' AND used_at IS NULL),
           'offene Tokens jeder Art verbraucht';

    -- Zweites Einlösen desselben Links und eines anderen alten Reset-Links: RT001.
    failed := false;
    BEGIN
        PERFORM confirm_reset(sha256('reset-a'), 'nochmal');
    EXCEPTION WHEN SQLSTATE 'RT001' THEN failed := true;
    END;
    ASSERT failed, 'Token ist einmalig';
    ASSERT NOT reset_token_open(sha256('reset-a2')), 'zweiter offener Reset-Link ist mit verbraucht';

    -- Bert ist unberührt.
    ASSERT (SELECT secret FROM credentials WHERE user_id = '00000000-0000-0000-0000-00000000000b') = 'alt-b';
    ASSERT (SELECT count(*) FROM sessions WHERE user_id = '00000000-0000-0000-0000-00000000000b') = 1;
    ASSERT reset_token_open(sha256('reset-b'));
    RAISE NOTICE 'ok';
END $$;
