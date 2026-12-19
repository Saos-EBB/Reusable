-- Mandant anlegen per Kommando: eigene DB, eigene Rolle (die SQL-Schritte als psql-Skript)
-- Wozu:      Jeder Mandant bekommt eine eigene Datenbank und eine eigene Login-Rolle, damit eine
--            Instanz nie an die Daten einer anderen kommt. Diese Datei zeigt die nötigen
--            SQL-Befehle in der richtigen Reihenfolge und prüft die Trennung.
-- Ablauf:    1. Als Admin: CREATE ROLE ... LOGIN PASSWORD.
--            2. CREATE DATABASE ... OWNER <rolle>.
--            3. REVOKE ALL ON DATABASE ... FROM PUBLIC (sonst darf sich jede Rolle verbinden).
--            4. In die neue DB wechseln und als Admin die Extensions anlegen, die die
--               Mandanten-Rolle nicht anlegen darf.
--            5. SET ROLE <rolle> und erst dann die Tabellen anlegen: sie gehören der Rolle.
--            6. Prüfen: Besitzer, CONNECT-Recht fremder Rollen, Extension-Verbot.
--            7. (Nur Demo) zurück in die Ausgangs-DB und alles wieder entfernen.
-- Herkunft:  eigenes Projekt (privat): backend/accounts/management/commands/create_tenant.py, _tenant_db.py,
--            migrate_all_tenants.py
-- Braucht:   PostgreSQL 16 (geprüft), psql, Admin-Zugang (Superuser oder CREATEROLE + CREATEDB).
--            Im Original PostGIS; hier steht "pageinspect" für die Extension, die nur ein Admin
--            anlegen darf.
-- Starten:   createdb ref_tenant_demo
--            && psql -v ON_ERROR_STOP=1 -d ref_tenant_demo -f mandant-anlegen-eigene-db-rolle.sql
--            && dropdb ref_tenant_demo
-- Geprüft:   ja, am 2026-11-15 mit psql -v ON_ERROR_STOP=1 -d ref_12db_tenant -f mandant-anlegen-eigene-db-rolle.sql (PostgreSQL 16.15)
--
-- Fallstricke:
--   * Bezeichner und das Passwort in CREATE ROLE sind keine Bindeparameter. In psql setzt
--     :"var" einen Wert als Bezeichner ein (mit Anführungszeichen), :'var' als Literal. Im
--     Programmcode entspricht das psycopg.sql.Identifier / sql.Literal. Nie selbst verketten.
--   * CREATE DATABASE und DROP DATABASE laufen nicht in einer Transaktion. Es gibt also kein
--     Rollback über alle Schritte; im Fehlerfall muss das Werkzeug DB und Rolle selbst löschen.
--   * Der Besitzer behält trotz REVOKE ... FROM PUBLIC alle Rechte an seiner Datenbank.
--   * Extensions gelten pro Datenbank, darum erst \connect, dann CREATE EXTENSION.
--   * Das Passwort steht hier nur als Platzhalter. In echt erzeugt es das Werkzeug zufällig
--     und zeigt es genau einmal an; in einer Datei oder der Shell-History hat es nichts verloren.

\set tenant ref_tenant_demo_a
\set other  ref_tenant_demo_b
\set tenant_password 'nur-ein-platzhalter-kein-echtes-passwort'
-- Merken, wohin am Ende zurückverbunden wird.
SELECT current_database() AS home_db \gset

-- Reste eines abgebrochenen Laufs entfernen (nur für die Demo).
DROP DATABASE IF EXISTS :"tenant" WITH (FORCE);
DROP ROLE IF EXISTS :"tenant";
DROP ROLE IF EXISTS :"other";

-- 1.-3. Rolle, Datenbank, Rechte ---------------------------------------------------------------
-- Die Rolle bekommt bewusst weder CREATEDB noch CREATEROLE noch SUPERUSER.
CREATE ROLE :"tenant" LOGIN PASSWORD :'tenant_password';
CREATE DATABASE :"tenant" OWNER :"tenant";
-- Voreinstellung: PUBLIC (= jede Rolle des Servers) darf sich verbinden und temporäre
-- Tabellen anlegen. Erst dieses REVOKE macht aus "eigene DB" eine echte Trennung.
REVOKE ALL ON DATABASE :"tenant" FROM PUBLIC;

-- Eine zweite Mandanten-Rolle, um die Trennung zu prüfen.
CREATE ROLE :"other" LOGIN PASSWORD :'tenant_password';

-- 4. Extensions als Admin in der neuen Datenbank ------------------------------------------------
\connect :"tenant"
CREATE EXTENSION IF NOT EXISTS pageinspect;

-- 5. Migrieren als Mandanten-Rolle ---------------------------------------------------------------
-- Ohne SET ROLE gehörten die Tabellen dem Admin, und die Anwendung (als Mandanten-Rolle
-- angemeldet) bekäme "permission denied". Alternative: gleich als Mandanten-Rolle anmelden.
SET ROLE :"tenant";
CREATE TABLE notes (
    id   bigserial PRIMARY KEY,
    body text NOT NULL
);
INSERT INTO notes (body) VALUES ('erste Zeile des Mandanten');

-- 6. Prüfen ------------------------------------------------------------------------------------
-- Eine "trusted" Extension darf der DB-Besitzer selbst anlegen ...
CREATE EXTENSION IF NOT EXISTS pg_trgm;
-- ... eine andere nicht (Prüfung unten). psql ersetzt :'var' nicht innerhalb von $$ ... $$,
-- darum reichen zwei Sitzungs-Einstellungen die Namen in den DO-Block hinein.
RESET ROLE;
SELECT set_config('demo.tenant', :'tenant', false) AS tenant, set_config('demo.other', :'other', false) AS other;
SET ROLE :"tenant";

DO $$
DECLARE
    tenant text := current_setting('demo.tenant');
    other  text := current_setting('demo.other');
BEGIN
    ASSERT current_user = tenant, 'SET ROLE hat nicht gegriffen';
    ASSERT (SELECT tableowner FROM pg_tables WHERE tablename = 'notes') = tenant,
        'Tabelle gehört nicht der Mandanten-Rolle';

    -- Fremde Rolle darf sich nicht verbinden, die eigene schon.
    ASSERT NOT has_database_privilege(other, current_database(), 'CONNECT'),
        'fremde Rolle darf sich verbinden: REVOKE fehlt';
    ASSERT has_database_privilege(tenant, current_database(), 'CONNECT');

    -- Die Mandanten-Rolle darf keine nicht-trusted Extension anlegen.
    BEGIN
        CREATE EXTENSION pg_buffercache;
        RAISE EXCEPTION 'Mandanten-Rolle konnte eine Admin-Extension anlegen';
    EXCEPTION WHEN insufficient_privilege THEN
        NULL; -- erwartet
    END;

    -- Und keine weitere Datenbank oder Rolle.
    ASSERT NOT (SELECT rolcreatedb OR rolcreaterole OR rolsuper FROM pg_roles WHERE rolname = tenant);

    RAISE NOTICE 'ok: Mandant % ist angelegt und abgeschottet', tenant;
END $$;

-- Womit ist die Anwendung verbunden? session_user = Rolle der Anmeldung, current_user = Rolle
-- nach SET ROLE. Für die laufende Anwendung sollen beide gleich der Mandanten-Rolle sein;
-- hier unterscheiden sie sich, weil das Skript als Admin angemeldet ist.
SELECT current_user, session_user,
       (SELECT rolsuper FROM pg_roles WHERE rolname = session_user) AS login_is_superuser;

-- 7. Aufräumen (nur Demo) ------------------------------------------------------------------------
-- Die eigene Datenbank kann man nicht löschen, solange man mit ihr verbunden ist.
RESET ROLE;
\connect :"home_db"
DROP DATABASE :"tenant" WITH (FORCE);
DROP ROLE :"tenant";
DROP ROLE :"other";
