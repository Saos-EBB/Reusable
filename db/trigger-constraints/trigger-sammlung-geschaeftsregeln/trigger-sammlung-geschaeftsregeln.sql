-- Trigger für Regeln, die nie umgangen werden dürfen
-- Wozu:      Sammlung kleiner Trigger-Muster für Regeln, die auch dann gelten müssen, wenn jemand am
--            Anwendungscode vorbei in die Datenbank schreibt: updated_at pflegen, "nur eine aktuelle
--            Version pro Typ", Daten nur mit gültiger Einwilligung, Widerruf löscht die Daten,
--            Audit-Zeile bei Flag-Änderung, Paar sortieren.
-- Ablauf:    1. BEFORE-Trigger ändern NEW oder lehnen die Zeile ab (RAISE EXCEPTION).
--            2. AFTER-Trigger stoßen Folgeaktionen in anderen Tabellen an.
--            3. Jede Regel steht an genau EINER Stelle: entweder im Trigger oder im Code, nie in beiden.
-- Herkunft:  YourBrand: backend/migrations/001_baseline.sql (trigger_* Funktionen),
--            backend/migrations/004_drop_redundant_ban_expiry_trigger.sql (Grund für Punkt 3)
-- Braucht:   PostgreSQL (geprüft mit 16), sonst nichts.
-- Starten:   createdb ref_demo && psql -v ON_ERROR_STOP=1 -d ref_demo -f trigger-sammlung-geschaeftsregeln.sql
-- Frische DB: Nur auf frischer Wegwerf-DB einspielen (nicht idempotent): zweiter Lauf scheitert mit 'relation "users" already exists'. Vor jedem Lauf dropdb/createdb.
-- Geprüft:   ja, am 2026-11-15 mit psql -v ON_ERROR_STOP=1 -f (PostgreSQL 16, eigene Datenbank);
--            Race-Test (2 Sitzungen, Dateiende) am 2026-11-25 mit PostgreSQL 16 gelaufen.

-- Faustregel BEFORE/AFTER:
--   BEFORE ... FOR EACH ROW  -> darf NEW verändern; RETURN NEW übernimmt die Zeile, RETURN NULL verwirft sie still.
--   AFTER  ... FOR EACH ROW  -> Zeile ist geschrieben (FKs auf sie funktionieren); Rückgabewert egal.
-- Alles läuft in der Transaktion des auslösenden Statements: wirft der Trigger, ist alles zurückgerollt.

CREATE TABLE users (
    id              int PRIMARY KEY,
    vulnerable_flag boolean,              -- NULL = noch nicht beurteilt
    updated_at      timestamptz NOT NULL DEFAULT now()
);

-- ── 1. updated_at pflegen: eine Funktion, beliebig viele Tabellen ───────────────────────────────
CREATE FUNCTION trigger_set_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    -- clock_timestamp() wäre die echte Uhrzeit; now() ist der Beginn der Transaktion. now() ist hier
    -- gewollt: alle Zeilen einer Transaktion bekommen denselben Stempel.
    NEW.updated_at = now();
    RETURN NEW;
END;
$$;
CREATE TRIGGER trg_users_updated_at BEFORE UPDATE ON users
    FOR EACH ROW EXECUTE FUNCTION trigger_set_updated_at();

-- ── 2. Audit-Zeile, wenn sich ein heikles Flag ändert ───────────────────────────────────────────
CREATE TABLE vulnerable_flag_audit (
    id         bigserial PRIMARY KEY,
    user_id    int NOT NULL,
    old_value  boolean,
    new_value  boolean,
    changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION trigger_log_vulnerable_flag() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    -- IS DISTINCT FROM statt <>: "NULL <> true" ergibt NULL, das IF würde den Wechsel von
    -- "unbekannt" auf "ja" also verschlucken.
    IF OLD.vulnerable_flag IS DISTINCT FROM NEW.vulnerable_flag THEN
        INSERT INTO vulnerable_flag_audit (user_id, old_value, new_value)
        VALUES (NEW.id, OLD.vulnerable_flag, NEW.vulnerable_flag);
    END IF;
    RETURN NULL;
END;
$$;
-- "UPDATE OF spalte" spart den Funktionsaufruf bei allen anderen Updates. Es feuert, sobald die Spalte
-- im SET steht, auch bei gleichem Wert; die IS-DISTINCT-Prüfung bleibt deshalb nötig.
CREATE TRIGGER trg_users_vulnerable_flag_audit AFTER UPDATE OF vulnerable_flag ON users
    FOR EACH ROW EXECUTE FUNCTION trigger_log_vulnerable_flag();

-- ── 3. Nur eine aktuelle Version pro Typ ────────────────────────────────────────────────────────
CREATE TABLE terms_versions (
    id         int PRIMARY KEY,
    type       text NOT NULL,             -- 'terms', 'privacy', 'sensitive_data'
    version    text NOT NULL,
    is_current boolean NOT NULL DEFAULT false
);
CREATE FUNCTION trigger_terms_single_current() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    -- Wer eine neue Version als aktuell einträgt, muss die alte nicht selbst abwählen.
    IF NEW.is_current THEN
        UPDATE terms_versions SET is_current = false
         WHERE type = NEW.type AND id <> NEW.id AND is_current;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER trg_terms_single_current BEFORE INSERT OR UPDATE OF is_current ON terms_versions
    FOR EACH ROW EXECUTE FUNCTION trigger_terms_single_current();
-- Der Trigger ist Komfort ("umschalten"), die Garantie ist der Index: zwei gleichzeitige Transaktionen
-- sehen die Zeile der jeweils anderen nicht und würden sonst beide "aktuell" hinterlassen.
CREATE UNIQUE INDEX uq_terms_one_current ON terms_versions (type) WHERE is_current;

-- ── 4. Daten nur mit gültiger Einwilligung, Widerruf löscht sie ─────────────────────────────────
CREATE TABLE consents (
    id           int PRIMARY KEY,
    user_id      int NOT NULL REFERENCES users(id),
    terms_id     int NOT NULL REFERENCES terms_versions(id),
    accepted     boolean NOT NULL,
    withdrawn_at timestamptz
);
CREATE TABLE sensitive_data (
    user_id    int PRIMARY KEY REFERENCES users(id),
    consent_id int NOT NULL REFERENCES consents(id),
    payload    text NOT NULL
);
CREATE FUNCTION trigger_check_consent() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    consent_valid boolean;
BEGIN
    -- Der FK allein prüft nur "es gibt die Einwilligung". Hier zusätzlich: gehört demselben User,
    -- ist für den richtigen Zweck, wurde angenommen und nicht widerrufen.
    SELECT c.accepted AND c.withdrawn_at IS NULL AND t.type = 'sensitive_data'
      INTO consent_valid
      FROM consents c JOIN terms_versions t ON t.id = c.terms_id
     WHERE c.id = NEW.consent_id AND c.user_id = NEW.user_id
       FOR SHARE OF c;
    -- FOR SHARE (nicht FOR KEY SHARE: das stört ein UPDATE von withdrawn_at nicht): ein gleichzeitiger
    -- Widerruf wartet, bis dieser INSERT committet ist, und sein DELETE sieht die neue Zeile dann.
    -- Ohne die Sperre bleibt die Zeile trotz Widerruf stehen (Race, siehe Test am Dateiende).
    -- Kein Treffer lässt die Variable NULL: "IS NOT TRUE" fängt NULL und false zusammen.
    IF consent_valid IS NOT TRUE THEN
        RAISE EXCEPTION 'keine gueltige Einwilligung (consent_id %)', NEW.consent_id
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER trg_sensitive_data_consent_check BEFORE INSERT OR UPDATE ON sensitive_data
    FOR EACH ROW EXECUTE FUNCTION trigger_check_consent();

CREATE FUNCTION trigger_consent_withdrawal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    -- Nur beim Übergang "nicht widerrufen -> widerrufen", nicht bei jedem späteren UPDATE.
    IF OLD.withdrawn_at IS NULL AND NEW.withdrawn_at IS NOT NULL THEN
        DELETE FROM sensitive_data WHERE user_id = NEW.user_id AND consent_id = NEW.id;
    END IF;
    RETURN NULL;
END;
$$;
CREATE TRIGGER trg_consent_withdrawal AFTER UPDATE OF withdrawn_at ON consents
    FOR EACH ROW EXECUTE FUNCTION trigger_consent_withdrawal();

-- ── 5. Paar sortieren, damit (2,1) und (1,2) dieselbe Zeile sind ────────────────────────────────
CREATE TABLE conversations (
    id        serial PRIMARY KEY,
    user_a_id int NOT NULL REFERENCES users(id),
    user_b_id int NOT NULL REFERENCES users(id),
    CONSTRAINT chk_conversation_user_order CHECK (user_a_id < user_b_id),
    CONSTRAINT uq_conversation_pair UNIQUE (user_a_id, user_b_id)
);
CREATE FUNCTION trigger_sort_conversation_users() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    swap int;
BEGIN
    IF NEW.user_a_id > NEW.user_b_id THEN
        swap := NEW.user_a_id; NEW.user_a_id := NEW.user_b_id; NEW.user_b_id := swap;
    END IF;
    RETURN NEW;
END;
$$;
-- BEFORE-Trigger laufen vor der CHECK-Prüfung: der Trigger repariert, der CHECK garantiert.
-- Auch bei UPDATE feuern lassen, sonst wirft ein späteres Umsetzen der Spalten nur den CHECK-Fehler.
CREATE TRIGGER trg_conversations_sort_users BEFORE INSERT OR UPDATE OF user_a_id, user_b_id ON conversations
    FOR EACH ROW EXECUTE FUNCTION trigger_sort_conversation_users();

-- ── Der Preis von Triggern (Lehre aus dem Original, Migration 004) ──────────────────────────────
-- Dort gab es einen BEFORE-UPDATE-Trigger "abgelaufene Sperre automatisch aufheben", während der
-- Anwendungscode dieselbe Regel nochmal umsetzte. Der Trigger feuerte nur bei einem UPDATE der Zeile
-- (ein Trigger ist kein Zeitplaner) und markierte dabei auch manuelle Aufhebungen eines Admins als
-- "automatisch aufgehoben". Er wurde entfernt, der Code ist dort die alleinige Wahrheit.
-- Daraus: Trigger nur für Regeln, die an einer Datenänderung hängen; nichts Zeitgesteuertes; und
-- dieselbe Regel nie doppelt führen. Trigger im Code-Review sichtbar halten (eigene Migration, Kommentar).


-- ───────────────────────────── Demo mit Prüfungen ─────────────────────────────
INSERT INTO users (id, updated_at) VALUES (1, now() - interval '1 day'), (2, now() - interval '1 day');
INSERT INTO terms_versions VALUES (1, 'sensitive_data', '1.0', true), (2, 'terms', '1.0', true);
INSERT INTO consents VALUES (1, 1, 1, true, NULL), (2, 2, 2, true, NULL);

DO $$
DECLARE
    rejected int := 0;
BEGIN
    -- 1 + 2: updated_at und Audit
    UPDATE users SET vulnerable_flag = true WHERE id = 1;    -- NULL -> true wird protokolliert
    UPDATE users SET vulnerable_flag = true WHERE id = 1;    -- gleicher Wert: kein Eintrag
    UPDATE users SET vulnerable_flag = false WHERE id = 1;
    ASSERT (SELECT count(*) FROM vulnerable_flag_audit WHERE user_id = 1) = 2, 'zwei echte Wechsel';
    ASSERT (SELECT old_value IS NULL AND new_value FROM vulnerable_flag_audit ORDER BY id LIMIT 1), 'NULL -> true erfasst';
    ASSERT (SELECT updated_at = now() FROM users WHERE id = 1), 'updated_at gesetzt';
    ASSERT (SELECT updated_at < now() FROM users WHERE id = 2), 'unberuehrte Zeile bleibt';

    -- 3: neue aktuelle Version schaltet die alte ab, andere Typen bleiben
    INSERT INTO terms_versions VALUES (3, 'sensitive_data', '1.1', true);
    ASSERT (SELECT array_agg(id ORDER BY id) FROM terms_versions WHERE is_current) = ARRAY[2, 3], 'eine aktuelle pro Typ';

    -- 4: Einwilligung
    INSERT INTO sensitive_data VALUES (1, 1, 'geheim');
    BEGIN
        INSERT INTO sensitive_data VALUES (2, 1, 'x');        -- Einwilligung eines anderen Users
    EXCEPTION WHEN check_violation THEN rejected := rejected + 1;
    END;
    BEGIN
        INSERT INTO sensitive_data VALUES (2, 2, 'x');        -- Einwilligung für den falschen Zweck
    EXCEPTION WHEN check_violation THEN rejected := rejected + 1;
    END;
    ASSERT rejected = 2, 'ungueltige Einwilligungen abgelehnt';
    UPDATE consents SET withdrawn_at = now() WHERE id = 1;
    ASSERT NOT EXISTS (SELECT 1 FROM sensitive_data WHERE user_id = 1), 'Widerruf loescht die Daten';
    BEGIN
        INSERT INTO sensitive_data VALUES (1, 1, 'nochmal');  -- widerrufen: nicht mehr gültig
    EXCEPTION WHEN check_violation THEN rejected := rejected + 1;
    END;
    ASSERT rejected = 3, 'widerrufene Einwilligung abgelehnt';

    -- 5: Paar wird sortiert, Gegenrichtung trifft das UNIQUE
    INSERT INTO conversations (user_a_id, user_b_id) VALUES (2, 1);
    ASSERT (SELECT (user_a_id, user_b_id) = (1, 2) FROM conversations), 'Paar sortiert';
    BEGIN
        INSERT INTO conversations (user_a_id, user_b_id) VALUES (1, 2);
    EXCEPTION WHEN unique_violation THEN rejected := rejected + 1;
    END;
    ASSERT rejected = 4, 'gleiches Paar in Gegenrichtung abgelehnt';
    RAISE NOTICE 'trigger-sammlung: alle Pruefungen bestanden';
END;
$$;

-- ───────────────────────────── Race-Test (von Hand, zwei Sitzungen) ─────────────────────────────
-- Nach der Demo oben, in einer Datenbank mit diesem Schema. Vorbereitung (eine Sitzung):
--   INSERT INTO users (id, updated_at) VALUES (3, now());
--   INSERT INTO consents VALUES (3, 3, 1, true, NULL);
-- Sitzung A (wartet vor dem COMMIT):
--   BEGIN; INSERT INTO sensitive_data VALUES (3, 3, 'geheim'); SELECT pg_sleep(3); COMMIT;
-- Sitzung B, eine Sekunde nach dem Start von A (Autocommit):
--   UPDATE consents SET withdrawn_at = now() WHERE id = 3;
-- Danach: SELECT count(*) FROM sensitive_data WHERE user_id = 3;
--   mit FOR SHARE:  0  (B wartete auf A, der Widerruf löschte die Zeile)
--   ohne FOR SHARE: 1  (Daten stehen trotz Widerruf; der Befund S-db-6)
