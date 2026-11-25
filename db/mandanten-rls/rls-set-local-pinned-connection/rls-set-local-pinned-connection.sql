-- Row-Level-Security mit SET LOCAL: Policies, die den aktuellen User aus einer Einstellung lesen
-- Wozu:      Eine Tabelle mit sensiblen Daten soll in der Datenbank selbst abgesichert sein:
--            jede Abfrage sieht nur die Zeilen des eigenen Users, auch wenn im Anwendungscode
--            ein WHERE vergessen wurde. Die Anwendung meldet sich mit EINER DB-Rolle an und teilt
--            der Datenbank pro Transaktion mit, für welchen User sie gerade arbeitet.
-- Ablauf:    0. Zwei Rollen: ref_rls_owner besitzt die Tabellen und migriert; ref_rls_app (die
--               Anwendung) bekommt nur DML-Rechte, ist nicht Besitzer und hat kein BYPASSRLS.
--               Die Spalte users.role darf sie nicht schreiben.
--            1. Tabelle anlegen, ENABLE und FORCE ROW LEVEL SECURITY.
--            2. Policy "eigene Zeilen": user_id = Einstellung app.current_user_id,
--               USING (lesen/ändern/löschen) und WITH CHECK (einfügen/neuer Stand) getrennt.
--            3. Zweite Policy nur für SELECT: Admins dürfen alles lesen (Funktion prüft die Rolle).
--            Grenze: Das ist Schutz gegen VERGESSENE WHERE-Klauseln, NICHT gegen SQL-Injection.
--            Wer beliebiges SQL einschleusen kann, setzt app.current_user_id selbst (auch auf eine
--            Admin-id) und liest alles. Gegen Injection helfen nur Platzhalter im Anwendungscode.
--            4. Pro Anfrage: BEGIN; set_config('app.current_user_id', <id>, true); Abfragen; COMMIT.
--               Das "true" heißt LOCAL: der Wert verschwindet am Transaktionsende von selbst.
-- Herkunft:  YourBrand: backend/migrations/001_baseline.sql (is_admin_context, FORCE ROW LEVEL
--            SECURITY, Policies auf profile_sensitive_data), backend/src/common/database/rls.helper.ts
-- Braucht:   PostgreSQL 16 (geprüft). Das Skript legt die Rollen ref_rls_owner und ref_rls_app an und
--            entfernt sie wieder.
-- Starten:   createdb ref_rls_demo && psql -v ON_ERROR_STOP=1 -d ref_rls_demo -f rls-set-local-pinned-connection.sql
--            && dropdb ref_rls_demo
-- Frische DB: Nur auf frischer Wegwerf-DB einspielen (nicht idempotent): zweiter Lauf scheitert mit 'function app_current_user_id already exists', Demo-Rollen bleiben liegen. Vor jedem Lauf dropdb/createdb.
-- Geprüft:   ja, am 2026-11-15 mit psql -v ON_ERROR_STOP=1 -d ref_12db_rls -f rls-set-local-pinned-connection.sql (PostgreSQL 16.15).
--            Die Rollentrennung (2026-11-22) lief am 2026-11-25 mit echtem PostgreSQL 16 (Wegwerf-Container): grün.
--
-- Fallstricke:
--   * Superuser und Rollen mit BYPASSRLS umgehen jede Policy. Die Anwendung muss sich mit einer
--     gewöhnlichen Rolle anmelden, sonst ist alles hier wirkungslos (und man merkt es nicht).
--   * Der Tabellenbesitzer umgeht die Policies ebenfalls, solange FORCE ROW LEVEL SECURITY fehlt,
--     und er kann RLS jederzeit mit ALTER TABLE ... DISABLE abschalten. Darum ist die Anwendung NIE
--     Besitzer: Migrationen laufen als eigene Rolle (ref_rls_owner), die Anwendung bekommt nur
--     SELECT/INSERT/UPDATE/DELETE. FORCE trotzdem setzen (Wartungsskripte als Besitzer).
--   * RLS schützt hier nicht vor SQL-Injection: Die Einstellung app.current_user_id kann jede
--     Abfrage der Anwendungs-Rolle selbst setzen (set_config(..., <Admin-id>, true)). Der Schutz gilt
--     vergessenen WHERE-Klauseln und Codefehlern. Wer das härten will: Kontext über eine
--     SECURITY-DEFINER-Funktion mit signiertem Wert setzen oder pro User SET ROLE.
--   * is_admin_context() liest users.role. Darf die Anwendung diese Spalte schreiben, kann sich
--     jeder per Anwendungs-SQL zum Admin machen. Darum Spaltenrechte: UPDATE/INSERT nur auf die übrigen Spalten.
--     Rollen ändert nur der Besitzer (Admin-Werkzeug) oder eine SECURITY-DEFINER-Funktion mit eigener Prüfung.
--   * current_setting('x', true): das "true" liefert NULL statt eines Fehlers, wenn die
--     Einstellung fehlt. Wurde sie in der Sitzung schon einmal lokal gesetzt, kommt danach ''
--     zurück, und ''::uuid wirft. Darum NULLIF(..., '') davor.
--   * RLS ist aktiv, aber keine Policy passt -> es kommt nichts zurück (kein Fehler). Ein
--     vergessener Kontext zeigt sich also als "leere Liste", nicht als Datenleck.
--   * Mehrere Policies für denselben Befehl werden mit ODER verknüpft (PERMISSIVE).
--   * Ohne WITH CHECK gilt USING auch fürs Schreiben. Getrennt angeben, damit man später
--     Lesen und Schreiben unterschiedlich regeln kann, ohne etwas zu übersehen.
--   * SET LOCAL nimmt keine Bindeparameter ("SET LOCAL x = $1" ist ein Syntaxfehler).
--     Aus Programmcode deshalb SELECT set_config('x', $1, true) verwenden.

-- Besitzer/Migration und Anwendung getrennt. Die Anwendung: kein Superuser, kein BYPASSRLS,
-- nicht Besitzer. (NOLOGIN nur für die Demo; echt LOGIN mit Passwort.)
DO $$ BEGIN
    CREATE ROLE ref_rls_owner NOLOGIN;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
    CREATE ROLE ref_rls_app NOLOGIN NOSUPERUSER NOBYPASSRLS;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE users (
    id         uuid PRIMARY KEY,
    role       text NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
    deleted_at timestamptz
);

CREATE TABLE sensitive_data (
    user_id uuid PRIMARY KEY REFERENCES users(id),
    secret  text NOT NULL
);

-- Wie nach einer Migration durch die Migrations-Rolle: sie ist Besitzer der Tabellen.
ALTER TABLE users OWNER TO ref_rls_owner;
ALTER TABLE sensitive_data OWNER TO ref_rls_owner;

-- Die Anwendung: nur DML. Auf users Spaltenrechte, damit `role` für sie nicht schreibbar ist.
GRANT SELECT, INSERT, UPDATE, DELETE ON sensitive_data TO ref_rls_app;
GRANT SELECT, DELETE ON users TO ref_rls_app;
GRANT INSERT (id, deleted_at), UPDATE (deleted_at) ON users TO ref_rls_app;

INSERT INTO users (id, role) VALUES
    ('aaaaaaaa-0000-0000-0000-000000000001', 'user'),
    ('bbbbbbbb-0000-0000-0000-000000000002', 'user'),
    ('cccccccc-0000-0000-0000-000000000003', 'admin');
INSERT INTO sensitive_data (user_id, secret) VALUES
    ('aaaaaaaa-0000-0000-0000-000000000001', 'Geheimnis von A'),
    ('bbbbbbbb-0000-0000-0000-000000000002', 'Geheimnis von B');

-- Der aktuelle User als uuid oder NULL. Eine Funktion, damit die Policies kurz bleiben
-- und die NULLIF-Regel nur an einer Stelle steht. STABLE: gleicher Wert innerhalb einer Abfrage.
CREATE FUNCTION app_current_user_id() RETURNS uuid
    LANGUAGE sql STABLE
AS $$
    SELECT NULLIF(current_setting('app.current_user_id', true), '')::uuid
$$;

-- Admin ist, wer in users als admin steht und nicht gelöscht ist. Die Rolle steht in der
-- Datenbank, nicht in einer zweiten Einstellung: die Anwendung kann sich so nicht versehentlich
-- selbst zum Admin erklären. Die Tabelle users hat hier bewusst kein RLS (sonst müsste die
-- Funktion SECURITY DEFINER sein, damit die Prüfung nicht selbst gefiltert wird).
CREATE FUNCTION is_admin_context() RETURNS boolean
    LANGUAGE sql STABLE
AS $$
    SELECT EXISTS (
        SELECT 1 FROM users
        WHERE id = app_current_user_id() AND role = 'admin' AND deleted_at IS NULL
    )
$$;

ALTER TABLE sensitive_data ENABLE ROW LEVEL SECURITY;

-- Zwischenstand zeigen: nur ENABLE, noch kein FORCE -> der Besitzer sieht trotzdem alles.
SET ROLE ref_rls_owner;
DO $$ BEGIN
    ASSERT (SELECT count(*) FROM sensitive_data) = 2, 'Besitzer sollte ohne FORCE alles sehen';
END $$;
RESET ROLE;

ALTER TABLE sensitive_data FORCE ROW LEVEL SECURITY;

-- Ohne "FOR ..." gilt die Policy für alle Befehle. USING filtert vorhandene Zeilen
-- (SELECT, UPDATE, DELETE), WITH CHECK prüft neue bzw. geänderte Zeilen (INSERT, UPDATE).
CREATE POLICY own_data ON sensitive_data
    USING (user_id = app_current_user_id())
    WITH CHECK (user_id = app_current_user_id());

-- Admins dürfen lesen, aber nicht über diese Policy schreiben.
CREATE POLICY admin_read ON sensitive_data FOR SELECT
    USING (is_admin_context());

-- ---------------------------------------------------------------------------------------------
-- Demo: ab hier als Anwendungs-Rolle. Jeder DO-Block ist eine eigene Transaktion, der dritte
-- Parameter "true" von set_config entspricht SET LOCAL.
-- ---------------------------------------------------------------------------------------------
SET ROLE ref_rls_app;

-- Die Anwendung kann RLS nicht abschalten und sich nicht zum Admin machen.
DO $$ BEGIN
    BEGIN
        ALTER TABLE sensitive_data DISABLE ROW LEVEL SECURITY;
        RAISE EXCEPTION 'Anwendung konnte RLS abschalten';
    EXCEPTION WHEN insufficient_privilege THEN NULL; -- "must be owner of table"
    END;
    BEGIN
        UPDATE users SET role = 'admin' WHERE id = 'aaaaaaaa-0000-0000-0000-000000000001';
        RAISE EXCEPTION 'Anwendung konnte users.role ändern';
    EXCEPTION WHEN insufficient_privilege THEN NULL; -- "permission denied for table users"
    END;
END $$;

-- Kein Kontext gesetzt: nichts sichtbar, kein Fehler.
DO $$ BEGIN
    ASSERT (SELECT count(*) FROM sensitive_data) = 0, 'ohne Kontext darf nichts sichtbar sein';
END $$;

-- User A sieht genau seine Zeile.
DO $$ BEGIN
    PERFORM set_config('app.current_user_id', 'aaaaaaaa-0000-0000-0000-000000000001', true);
    ASSERT (SELECT array_agg(secret) FROM sensitive_data) = ARRAY['Geheimnis von A'];

    -- UPDATE ohne WHERE trifft nur die eigene Zeile, fremde sind für USING unsichtbar.
    UPDATE sensitive_data SET secret = 'neu von A';

    -- WITH CHECK: eine Zeile für einen anderen User anlegen geht nicht.
    BEGIN
        INSERT INTO sensitive_data (user_id, secret)
        VALUES ('cccccccc-0000-0000-0000-000000000003', 'untergeschoben');
        RAISE EXCEPTION 'fremde Zeile wurde angelegt';
    EXCEPTION WHEN insufficient_privilege THEN
        NULL; -- erwartet: "new row violates row-level security policy"
    END;
END $$;

-- Die Transaktion ist vorbei, der lokale Wert auch. Die Einstellung ist jetzt '' (nicht NULL):
-- ohne NULLIF würde die Policy hier mit "invalid input syntax for type uuid" abbrechen.
DO $$ BEGIN
    ASSERT current_setting('app.current_user_id', true) = '', 'lokaler Wert hat die Transaktion überlebt';
    ASSERT (SELECT count(*) FROM sensitive_data) = 0;
END $$;

-- User B sieht seine unveränderte Zeile (das UPDATE von A hat sie nicht getroffen).
DO $$ BEGIN
    PERFORM set_config('app.current_user_id', 'bbbbbbbb-0000-0000-0000-000000000002', true);
    ASSERT (SELECT array_agg(secret) FROM sensitive_data) = ARRAY['Geheimnis von B'];
END $$;

-- Admin liest alles, darf aber fremde Zeilen nicht ändern (admin_read gilt nur für SELECT).
DO $$
DECLARE changed int;
BEGIN
    PERFORM set_config('app.current_user_id', 'cccccccc-0000-0000-0000-000000000003', true);
    ASSERT (SELECT count(*) FROM sensitive_data) = 2;
    UPDATE sensitive_data SET secret = 'vom Admin überschrieben';
    GET DIAGNOSTICS changed = ROW_COUNT;
    ASSERT changed = 0, 'Admin konnte fremde Zeilen ändern';
    RAISE NOTICE 'ok: RLS filtert nach app.current_user_id';
END $$;

-- Aufräumen (nur Demo): Rollen gelten serverweit und würden das dropdb überleben.
RESET ROLE;
DROP OWNED BY ref_rls_app, ref_rls_owner;
DROP ROLE ref_rls_app;
DROP ROLE ref_rls_owner;
