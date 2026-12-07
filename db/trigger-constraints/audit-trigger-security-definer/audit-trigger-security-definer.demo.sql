-- Demo mit Prüfungen zu audit-trigger-security-definer.sql (nur Wegwerf-DB, als Superuser starten)
-- ACHTUNG: Der Aufruf unten legt die Rollen demo_audit_owner, demo_mod_a, demo_mod_b an und löscht sie am Ende
--          wieder (Rollen gelten für den ganzen Cluster). Nur in einem Wegwerf-Cluster ausführen. Die Datei bricht
--          ab, wenn nicht im Schema demo_audit gearbeitet wird oder das Schema nicht demo_audit_owner gehört.
-- Starten:   psql -v ON_ERROR_STOP=1 -d <wegwerf-db> \
--              -c 'CREATE ROLE demo_audit_owner; CREATE ROLE demo_mod_a; CREATE ROLE demo_mod_b' \
--              -c 'CREATE SCHEMA demo_audit AUTHORIZATION demo_audit_owner' \
--              -c 'GRANT USAGE ON SCHEMA demo_audit TO demo_mod_a, demo_mod_b' \
--              -c 'SET search_path = demo_audit' -c 'SET ROLE demo_audit_owner' -f audit-trigger-security-definer.sql \
--              -c 'RESET ROLE' -f audit-trigger-security-definer.demo.sql \
--              -c 'DROP SCHEMA demo_audit CASCADE' -c 'DROP ROLE demo_audit_owner, demo_mod_a, demo_mod_b'
-- Geprüft:   ja, am 2026-12-07 mit dem Aufruf oben (postgres:17-alpine, PostgreSQL 17.12, Wegwerf-Container ohne Ports)

DO $$ BEGIN
    IF current_schema() IS DISTINCT FROM 'demo_audit'
       OR (SELECT nspowner::regrole::text FROM pg_namespace WHERE nspname = 'demo_audit') <> 'demo_audit_owner' THEN
        RAISE EXCEPTION 'Demo nur im Schema demo_audit mit Eigentümer demo_audit_owner (siehe Starten)';
    END IF;
END $$;

SET ROLE demo_audit_owner;
SELECT grant_settings_to('demo_mod_a'), grant_settings_to('demo_mod_b');

-- Modul b legt einen eigenen Wert an
SET ROLE demo_mod_b;
INSERT INTO settings (module, key, value) VALUES ('demo_mod_b', 'limit', '10');

-- Modul a: anlegen, ändern, gleicher Wert noch einmal; updated_by wird mitgeschickt, aber überschrieben
SET ROLE demo_mod_a;
SET app.current_user_id = '7';
INSERT INTO settings (module, key, value) VALUES ('demo_mod_a', 'theme', '"dark"');
UPDATE settings SET value = '"light"', updated_by = 999 WHERE key = 'theme';
UPDATE settings SET value = '"light"' WHERE key = 'theme';

DO $$
DECLARE
    code text;
BEGIN
    ASSERT current_user = 'demo_mod_a';
    ASSERT (SELECT count(*) FROM settings) = 1, 'Zeilen von demo_mod_b sind unsichtbar';
    ASSERT (SELECT updated_by FROM settings WHERE key = 'theme') = 7, 'updated_by kommt aus der Transaktion';

    BEGIN UPDATE settings SET key = 'theme2' WHERE key = 'theme'; EXCEPTION WHEN insufficient_privilege THEN code := 'priv'; END;
    ASSERT code = 'priv', 'key umbenennen geht nicht (am Audit vorbei)';
    code := NULL;
    BEGIN UPDATE settings SET module = 'demo_mod_b'; EXCEPTION WHEN insufficient_privilege THEN code := 'priv'; END;
    ASSERT code = 'priv', 'module umhängen geht nicht';
    code := NULL;
    BEGIN INSERT INTO settings (module, key, value) VALUES ('demo_mod_b', 'x', '1');
    EXCEPTION WHEN insufficient_privilege THEN code := 'rls'; END;
    ASSERT code = 'rls', 'fremdes Modul schreiben scheitert an der Policy';
    code := NULL;
    BEGIN PERFORM count(*) FROM settings_audit; EXCEPTION WHEN insufficient_privilege THEN code := 'priv'; END;
    ASSERT code = 'priv', 'Audit lesen geht nicht';
    code := NULL;
    BEGIN INSERT INTO settings_audit (module, key, new) VALUES ('demo_mod_a', 'theme', '"fake"');
    EXCEPTION WHEN insufficient_privilege THEN code := 'priv'; END;
    ASSERT code = 'priv', 'Audit fälschen geht nicht';
    code := NULL;
    BEGIN LOCK TABLE settings IN ACCESS EXCLUSIVE MODE; EXCEPTION WHEN insufficient_privilege THEN code := 'priv'; END;
    ASSERT code = 'priv', 'ohne Tabellen-UPDATE kein LOCK TABLE ACCESS EXCLUSIVE';
    code := NULL;
    BEGIN DELETE FROM settings; EXCEPTION WHEN insufficient_privilege THEN code := 'priv'; END;
    ASSERT code = 'priv', 'kein DELETE';
    RAISE NOTICE 'Modul-Rolle: ok';
END $$;

RESET ROLE;
RESET app.current_user_id;
DO $$ BEGIN
    -- Superuser umgeht RLS und sieht das Audit
    ASSERT (SELECT count(*) FROM settings_audit WHERE module = 'demo_mod_a') = 2, 'INSERT + eine echte Änderung';
    ASSERT (SELECT old = '"dark"' AND new = '"light"' AND by = 7 FROM settings_audit
            WHERE module = 'demo_mod_a' ORDER BY id DESC LIMIT 1);
    ASSERT (SELECT by IS NULL FROM settings_audit WHERE module = 'demo_mod_b'), 'ohne app.current_user_id: NULL';
    ASSERT NOT has_function_privilege('demo_mod_a', 'settings_audit_write()', 'EXECUTE'),
           'kein EXECUTE und der Trigger feuert trotzdem (geprüft wird nur bei CREATE TRIGGER)';
    RAISE NOTICE 'Audit: ok';
END $$;

-- Fallstrick FORCE: ohne INSERT-Policy für den Eigentümer scheitert der SECURITY-DEFINER-Trigger an der RLS.
DROP POLICY audit_insert ON settings_audit;
SET ROLE demo_mod_a;
DO $$
DECLARE
    code text;
BEGIN
    BEGIN UPDATE settings SET value = '"blue"' WHERE key = 'theme';
    EXCEPTION WHEN insufficient_privilege THEN code := SQLERRM; END;
    ASSERT code LIKE '%row-level security%settings_audit%', coalesce(code, 'kein Fehler');
    ASSERT (SELECT value FROM settings WHERE key = 'theme') = '"light"', 'Änderung ohne Audit ist ganz zurückgerollt';
    RAISE NOTICE 'FORCE ohne Owner-Policy: ok';
END $$;
RESET ROLE;
SET ROLE demo_audit_owner;
CREATE POLICY audit_insert ON settings_audit FOR INSERT TO CURRENT_USER WITH CHECK (true);
RESET ROLE;
