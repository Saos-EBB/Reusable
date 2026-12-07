-- Demo mit Prüfungen zu neues-geraet-per-mail-bestaetigen.sql (nur Wegwerf-DB)
-- ACHTUNG: Diese Datei löscht Daten (TRUNCATE) und legt Beispieldaten an. Nie in eine echte Datenbank einspielen.
--          Sie bricht ab, wenn nicht im Schema demo_device gearbeitet wird.
-- Starten:   docker run -d --rm --name stur-device -e POSTGRES_PASSWORD=x postgres:17-alpine   (keine Ports nach außen)
--            (warten, bis pg_isready -U postgres im Container ok meldet)
--            cat neues-geraet-per-mail-bestaetigen.sql neues-geraet-per-mail-bestaetigen.demo.sql \
--              | docker exec -i stur-device psql -U postgres -v ON_ERROR_STOP=1 -c 'CREATE SCHEMA demo_device' \
--                  -c 'SET search_path = demo_device' -f - ; docker stop stur-device
-- Geprüft:   ja, am 2026-12-07 mit dem Aufruf oben (PostgreSQL 17.x, siehe Build-Log)

DO $$ BEGIN
    IF current_schema() IS DISTINCT FROM 'demo_device' THEN
        RAISE EXCEPTION 'Demo nur im Schema demo_device (siehe Starten), nicht in %', current_schema();
    END IF;
END $$;

TRUNCATE users, devices, sessions, device_tokens CASCADE;

-- Hilfsfunktion nur für die Demo: führt sql aus und liefert den SQLSTATE (NULL = kein Fehler).
CREATE OR REPLACE FUNCTION demo_state(p_sql text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
    EXECUTE p_sql;
    RETURN NULL;
EXCEPTION WHEN OTHERS THEN
    RETURN SQLSTATE;
END $$;

INSERT INTO users (id, verified_at) VALUES
    ('00000000-0000-0000-0000-00000000000a', now()),   -- Anna
    ('00000000-0000-0000-0000-00000000000b', now());   -- Bert

DO $$
DECLARE
    anna constant uuid := '00000000-0000-0000-0000-00000000000a';
    bert constant uuid := '00000000-0000-0000-0000-00000000000b';
    r record;
    d1 uuid; d2 uuid; d3 uuid; db uuid;
    removed uuid;
    exp_before timestamptz;
BEGIN
    -- Login ohne Cookie: neues, unbestätigtes Gerät, Mail-Token.
    SELECT * INTO r FROM device_for_login(anna, NULL, sha256('cookie-a1'), 'Firefox');
    ASSERT r.is_new AND NOT r.confirmed;
    d1 := r.device_id;
    PERFORM issue_device_token(d1, sha256('tok-alt'));
    PERFORM issue_device_token(d1, sha256('tok-a1'));
    ASSERT NOT EXISTS (SELECT 1 FROM device_tokens WHERE token_hash = sha256('tok-alt')), 'nur das neueste Token gilt';

    -- Link im fremden Browser (anderes oder kein Cookie): DV002, Token bleibt unbenutzt.
    ASSERT demo_state(format('SELECT confirm_device(%L, %L)', sha256('tok-a1'), sha256('cookie-fremd'))) = 'DV002';
    ASSERT demo_state(format('SELECT confirm_device(%L, NULL)', sha256('tok-a1'))) = 'DV002';
    ASSERT (SELECT used_at IS NULL FROM device_tokens WHERE token_hash = sha256('tok-a1'));
    ASSERT demo_state(format('SELECT start_session(%L, %L, %L, interval ''30 days'')', anna, d1, sha256('s0'))) = 'P0001',
           'unbestätigtes Gerät bekommt keine Session';

    -- Im selben Browser: bestätigt, Session startet. Zweites Einlösen: DV001.
    ASSERT confirm_device(sha256('tok-a1'), sha256('cookie-a1')) = d1;
    ASSERT demo_state(format('SELECT confirm_device(%L, %L)', sha256('tok-a1'), sha256('cookie-a1'))) = 'DV001';
    ASSERT start_session(anna, d1, sha256('s-a1'), interval '30 days') IS NULL;

    -- Abgelaufenes Token: DV001.
    SELECT device_id INTO d2 FROM device_for_login(anna, NULL, sha256('cookie-a2'), 'Handy');
    PERFORM issue_device_token(d2, sha256('tok-a2'));
    UPDATE device_tokens SET expires_at = now() - interval '1 second' WHERE token_hash = sha256('tok-a2');
    ASSERT demo_state(format('SELECT confirm_device(%L, %L)', sha256('tok-a2'), sha256('cookie-a2'))) = 'DV001';

    -- Zweites Gerät bestätigen und einloggen: zwei Geräte, nichts fliegt raus.
    PERFORM issue_device_token(d2, sha256('tok-a2b'));
    PERFORM confirm_device(sha256('tok-a2b'), sha256('cookie-a2'));
    ASSERT start_session(anna, d2, sha256('s-a2'), interval '30 days') IS NULL;

    -- Erneuter Login auf d2: weiterhin genau eine Session pro Gerät.
    ASSERT start_session(anna, d2, sha256('s-a2-neu'), interval '30 days') IS NULL;
    ASSERT (SELECT count(*) FROM sessions WHERE device_id = d2) = 1;
    ASSERT NOT EXISTS (SELECT 1 FROM sessions WHERE token_hash = sha256('s-a2')), 'alte Session des Geräts weg';

    -- Bestätigtes Cookie wird wiedererkannt.
    SELECT * INTO r FROM device_for_login(anna, sha256('cookie-a2'), sha256('unbenutzt'), 'Handy');
    ASSERT r.device_id = d2 AND r.confirmed AND NOT r.is_new;

    -- Bert schickt Annas Cookie mit: wird nie übernommen, Bert bekommt ein eigenes neues Gerät.
    SELECT * INTO r FROM device_for_login(bert, sha256('cookie-a1'), sha256('cookie-b1'), 'Chrome');
    ASSERT r.is_new AND r.device_id <> d1;
    db := r.device_id;
    ASSERT (SELECT user_id FROM devices WHERE id = d1) = anna, 'Annas Gerät bleibt Annas';
    -- Berts Token mit Annas Cookie bestätigen geht nicht.
    PERFORM issue_device_token(db, sha256('tok-b1'));
    ASSERT demo_state(format('SELECT confirm_device(%L, %L)', sha256('tok-b1'), sha256('cookie-a1'))) = 'DV002';

    -- Drittes Gerät: das mit dem ältesten last_seen_at (d1) fliegt raus, nie das aktuelle.
    UPDATE sessions SET last_seen_at = now() - interval '2 days' WHERE device_id = d1;
    UPDATE sessions SET last_seen_at = now() - interval '1 day'  WHERE device_id = d2;
    SELECT device_id INTO d3 FROM device_for_login(anna, NULL, sha256('cookie-a3'), 'Tablet');
    PERFORM issue_device_token(d3, sha256('tok-a3'));
    PERFORM confirm_device(sha256('tok-a3'), sha256('cookie-a3'));
    removed := start_session(anna, d3, sha256('s-a3'), interval '30 days');
    ASSERT removed = d1, 'ältestes Gerät abgemeldet';
    ASSERT NOT EXISTS (SELECT 1 FROM sessions WHERE device_id = d1);
    ASSERT (SELECT count(DISTINCT device_id) FROM sessions WHERE user_id = anna) = 2;
    ASSERT EXISTS (SELECT 1 FROM devices WHERE id = d1 AND confirmed_at IS NOT NULL), 'Gerät bleibt bekannt';

    -- Gleitende Session mit Obergrenze.
    ASSERT touch_session(sha256('s-a3')) = anna;
    SELECT expires_at INTO exp_before FROM sessions WHERE token_hash = sha256('s-a3');
    ASSERT touch_session(sha256('s-a3')) = anna;
    ASSERT (SELECT expires_at FROM sessions WHERE token_hash = sha256('s-a3')) = exp_before, 'frisch: kein Schreiben';
    UPDATE sessions SET created_at = now() - interval '89 days', last_seen_at = now() - interval '10 minutes'
    WHERE token_hash = sha256('s-a3');
    ASSERT touch_session(sha256('s-a3')) = anna;
    ASSERT (SELECT expires_at = created_at + interval '90 days' AND last_seen_at = now()
            FROM sessions WHERE token_hash = sha256('s-a3')), 'Verlängerung gedeckelt auf created_at + 90 Tage';
    UPDATE sessions SET created_at = now() - interval '91 days', expires_at = now() + interval '1 day'
    WHERE token_hash = sha256('s-a3');
    ASSERT touch_session(sha256('s-a3')) IS NULL, 'älter als 90 Tage gilt nicht, egal was expires_at sagt';
    ASSERT touch_session(sha256('erfunden')) IS NULL;

    -- Sperre, unbestätigt, Löschanfrage: eigene SQLSTATEs in start_session, touch_session sieht sie sofort.
    UPDATE users SET banned_until = now() + interval '1 day' WHERE id = anna;
    ASSERT touch_session(sha256('s-a2-neu')) IS NULL, 'Sperre wirkt beim nächsten Request';
    ASSERT demo_state(format('SELECT start_session(%L, %L, %L, interval ''30 days'')', anna, d2, sha256('x1'))) = 'YB001';
    PERFORM issue_device_token(d1, sha256('tok-a1b'));
    ASSERT demo_state(format('SELECT confirm_device(%L, %L)', sha256('tok-a1b'), sha256('cookie-a1'))) = 'YB001';
    UPDATE users SET banned_until = now() - interval '1 second' WHERE id = anna;   -- Sperre abgelaufen
    ASSERT touch_session(sha256('s-a2-neu')) = anna;
    UPDATE users SET verified_at = NULL WHERE id = anna;
    ASSERT demo_state(format('SELECT start_session(%L, %L, %L, interval ''30 days'')', anna, d2, sha256('x2'))) = 'YB002';
    UPDATE users SET verified_at = now(), delete_requested_at = now() WHERE id = anna;
    ASSERT demo_state(format('SELECT start_session(%L, %L, %L, interval ''30 days'')', anna, d2, sha256('x3'))) = 'YB003';
    ASSERT touch_session(sha256('s-a2-neu')) IS NULL;
    -- Fremdes Gerät in start_session: abgelehnt.
    ASSERT demo_state(format('SELECT start_session(%L, %L, %L, interval ''30 days'')', bert, d2, sha256('x4'))) = 'P0001';
    RAISE NOTICE 'ok';
END $$;
