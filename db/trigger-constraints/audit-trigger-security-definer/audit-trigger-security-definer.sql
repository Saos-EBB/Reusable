-- Audit, das ein Modul weder fälschen noch auslassen kann: Spaltenrechte, RLS und SECURITY-DEFINER-Trigger
-- Wozu:      Mehrere Module (je eine DB-Rolle) schreiben ihre Einstellungen in eine gemeinsame Tabelle. Jede
--            Änderung soll im Audit landen, auch wenn ein Modul am Anwendungscode vorbei direkt UPDATE schickt.
--            Das Modul darf das Audit aber weder lesen noch selbst schreiben.
-- Ablauf:    1. settings (module, key) mit RLS: jede Rolle sieht und schreibt nur Zeilen mit module = current_user.
--            2. Die Modul-Rolle bekommt SELECT, INSERT und UPDATE NUR auf (value, updated_at, updated_by)
--               (grant_settings_to). module und key sind nicht änderbar: ein Umbenennen ginge sonst am Audit
--               vorbei. Ohne Tabellen-UPDATE gibt es auch kein LOCK TABLE ... ACCESS EXCLUSIVE, mit dem ein Modul
--               die Settings aller anderen blockieren könnte.
--            3. BEFORE-Trigger stempelt updated_at und updated_by (aus app.current_user_id der Transaktion) selbst;
--               mitgeschickte Werte werden überschrieben.
--            4. settings_audit hat KEINE Grants. Hinein schreibt ein AFTER-Trigger, dessen Funktion SECURITY DEFINER
--               ist (läuft mit den Rechten des Eigentümers), mit festem search_path = pg_catalog, <schema>, pg_temp.
--            5. REVOKE EXECUTE ... FROM PUBLIC auf die Triggerfunktionen. Fallstrick: Postgres prüft EXECUTE auf
--               eine Triggerfunktion nur bei CREATE TRIGGER, nicht beim Feuern. Der Trigger läuft also weiter,
--               direkt aufrufen kann sie niemand.
--            6. FORCE ROW LEVEL SECURITY auf beiden Tabellen: RLS gilt dann auch für den Eigentümer. Darum braucht
--               der Eigentümer eine eigene INSERT-Policy auf settings_audit, sonst scheitert der Trigger.
--            Grenzen: updated_by ist eine Angabe des Moduls (es kann app.current_user_id in seiner Verbindung selbst
--            setzen). Fest steht DASS und WIE sich ein Wert geändert hat, nicht sicher WER. Ein UPDATE ohne neuen
--            Wert erzeugt keinen Eintrag. Superuser umgehen RLS immer; der Eigentümer darf darum kein Superuser
--            sein. Lesen kann das Audit hier nur ein Superuser (ein Lesezugang käme mit einer Admin-Rolle).
-- Herkunft:  YourBrand.Java: kernel/src/main/resources/db/kernel/003.sql, docs/decisions.md (2026-12-05 Settings: Audit per
--            Trigger mit SECURITY DEFINER). Siehe auch db/mandanten-rls/rls-set-local-pinned-connection (app.current_user_id)
--            und db/trigger-constraints/append-only-tabelle-per-trigger (Audit zusätzlich unveränderbar machen).
-- Braucht:   PostgreSQL (geprüft mit 17); einspielen als NICHT-Superuser-Rolle, die danach Eigentümer ist.
-- Starten:   als Eigentümer-Rolle: psql -v ON_ERROR_STOP=1 -d <db> -c 'SET ROLE <eigentümer>' -f audit-trigger-security-definer.sql
--            dann pro Modul: SELECT grant_settings_to('<modul-rolle>');
--            Demo mit Prüfungen: audit-trigger-security-definer.demo.sql (legt Rollen an, nur Wegwerf-DB, siehe dort)
-- Geprüft:   ja, am 2026-12-07 mit dem Aufruf in der .demo.sql (postgres:17-alpine, PostgreSQL 17.12, Wegwerf-Container)

CREATE TABLE IF NOT EXISTS settings (
    module     text        NOT NULL,                       -- = Name der Modul-Rolle
    key        text        NOT NULL,
    value      jsonb       NOT NULL CHECK (octet_length(value::text) <= 65536),
    updated_at timestamptz NOT NULL DEFAULT now(),
    updated_by bigint,
    PRIMARY KEY (module, key)
);

CREATE TABLE IF NOT EXISTS settings_audit (
    id     bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    module text        NOT NULL,
    key    text        NOT NULL,
    old    jsonb,
    new    jsonb       NOT NULL,
    by     bigint,
    at     timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE settings FORCE ROW LEVEL SECURITY;
ALTER TABLE settings_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE settings_audit FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS module_select ON settings;
DROP POLICY IF EXISTS module_insert ON settings;
DROP POLICY IF EXISTS module_update ON settings;
DROP POLICY IF EXISTS audit_insert ON settings_audit;
CREATE POLICY module_select ON settings FOR SELECT TO PUBLIC USING (module = current_user);
CREATE POLICY module_insert ON settings FOR INSERT TO PUBLIC WITH CHECK (module = current_user);
CREATE POLICY module_update ON settings FOR UPDATE TO PUBLIC
    USING (module = current_user) WITH CHECK (module = current_user);
-- Wegen FORCE: der Eigentümer (= wer dieses Skript ausführt) darf ins Audit nur einfügen, nicht lesen/ändern.
CREATE POLICY audit_insert ON settings_audit FOR INSERT TO CURRENT_USER WITH CHECK (true);

CREATE OR REPLACE FUNCTION current_user_id() RETURNS bigint LANGUAGE sql STABLE AS $$
    SELECT nullif(current_setting('app.current_user_id', true), '')::bigint
$$;

-- Kein SECURITY DEFINER nötig: ändert nur NEW.
CREATE OR REPLACE FUNCTION settings_stamp() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.updated_at := now();
    NEW.updated_by := current_user_id();
    RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION settings_audit_write() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND NEW.value IS NOT DISTINCT FROM OLD.value THEN
        RETURN NULL;                                   -- keine Änderung, kein Eintrag
    END IF;
    INSERT INTO settings_audit (module, key, old, new, by)
    VALUES (NEW.module, NEW.key, CASE WHEN TG_OP = 'UPDATE' THEN OLD.value END, NEW.value, NEW.updated_by);
    RETURN NULL;
END $$;

-- Fester search_path mit pg_temp am Ende: sonst könnte ein Aufrufer eine temporäre Tabelle "settings_audit"
-- unterschieben, in die der Definer dann schreibt. Im Projekt mit festem Schema direkt in CREATE FUNCTION:
-- SET search_path = pg_catalog, pg_temp und INSERT INTO kernel.settings_audit (so im Original).
DO $$ BEGIN
    EXECUTE format('ALTER FUNCTION settings_audit_write() SET search_path = pg_catalog, %I, pg_temp', current_schema());
END $$;
REVOKE EXECUTE ON FUNCTION settings_audit_write() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION settings_stamp() FROM PUBLIC;

DROP TRIGGER IF EXISTS settings_stamp ON settings;
CREATE TRIGGER settings_stamp BEFORE INSERT OR UPDATE ON settings
    FOR EACH ROW EXECUTE FUNCTION settings_stamp();
DROP TRIGGER IF EXISTS settings_audit ON settings;
CREATE TRIGGER settings_audit AFTER INSERT OR UPDATE ON settings
    FOR EACH ROW EXECUTE FUNCTION settings_audit_write();

-- Rechte für eine Modul-Rolle. Kein DELETE, kein TRUNCATE, nichts auf settings_audit.
-- (Rolle braucht zusätzlich USAGE auf dem Schema.)
CREATE OR REPLACE FUNCTION grant_settings_to(p_role regrole) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    EXECUTE format('GRANT SELECT, INSERT ON settings TO %s', p_role);
    EXECUTE format('GRANT UPDATE (value, updated_at, updated_by) ON settings TO %s', p_role);
END $$;
REVOKE EXECUTE ON FUNCTION grant_settings_to(regrole) FROM PUBLIC;
