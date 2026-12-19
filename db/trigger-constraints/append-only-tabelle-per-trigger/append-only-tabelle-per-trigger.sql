-- Append-only-Protokolltabelle per Trigger erzwingen
-- Wozu:      Ein Protokoll ("wer hat wann was entschieden") ist nur etwas wert, wenn es nachträglich
--            niemand ändern kann, auch kein Fehler im eigenen Code. Ein BEFORE UPDATE OR DELETE-Trigger
--            wirft deshalb immer; die Tabelle lässt nur INSERT zu.
-- Ablauf:    1. Protokolltabelle anlegen (Typ, jsonb-Daten, Akteur; actor_id NULL = System).
--            2. Triggerfunktion wirft bei jedem UPDATE/DELETE eine Exception.
--            3. Einzige Ausnahme: das UPDATE, das "ON DELETE SET NULL" beim Löschen eines Users auslöst
--               (nur im Trigger-Kontext des Fremdschlüssels und nur, wenn der User nicht mehr existiert).
--            4. Jeder Statuswechsel schreibt sein Event in derselben Transaktion wie das UPDATE der Bestellung.
-- Herkunft:  eigenes Projekt (privat): backend/migrations/007_shop.sql (shop_order_events),
--            YourBrand: backend/migrations/007_shop.sql
-- Braucht:   PostgreSQL (geprüft mit 16), sonst nichts.
-- Starten:   createdb ref_demo && psql -v ON_ERROR_STOP=1 -d ref_demo -f append-only-tabelle-per-trigger.sql
-- Frische DB: Nur auf frischer Wegwerf-DB einspielen (nicht idempotent): zweiter Lauf scheitert mit 'orders_pkey' (Demo-Zeilen bleiben, sind per Trigger nicht löschbar). Vor jedem Lauf dropdb/createdb.
-- Geprüft:   ja, am 2026-11-15 mit psql -v ON_ERROR_STOP=1 -f (PostgreSQL 16, eigene Datenbank)

CREATE TABLE IF NOT EXISTS users (
    id   int PRIMARY KEY,
    name text NOT NULL
);

CREATE TABLE IF NOT EXISTS orders (
    id     int PRIMARY KEY,
    status text NOT NULL DEFAULT 'held'
);

CREATE TABLE IF NOT EXISTS order_events (
    id         bigserial PRIMARY KEY,
    -- RESTRICT: eine Bestellung mit Protokoll lässt sich nicht löschen. CASCADE würde das Protokoll
    -- mitlöschen wollen und am Trigger scheitern, die Fehlermeldung wäre dann nur irreführender.
    order_id   int NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
    -- SET NULL: der User darf gelöscht werden (Datenschutz), das Event bleibt ohne Namen stehen.
    actor_id   int REFERENCES users(id) ON DELETE SET NULL,
    type       text NOT NULL,
    data       jsonb NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT now()
);
-- (order_id, id): "Verlauf einer Bestellung in Reihenfolge" ist die einzige häufige Abfrage.
CREATE INDEX IF NOT EXISTS idx_order_events_order ON order_events (order_id, id);

CREATE OR REPLACE FUNCTION order_events_append_only() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    -- Die eine Ausnahme: "ON DELETE SET NULL" ist intern ein UPDATE auf diese Tabelle. Ohne diese
    -- Lücke ließe sich kein User mehr löschen, der je etwas entschieden hat. Erlaubt ist genau
    -- "actor_id wird NULL, alles andere bleibt gleich" UND nur als Folge eines Fremdschlüssel-
    -- Vorgangs: pg_trigger_depth() > 1 (wir laufen in einem Trigger, nämlich dem des FK) und der
    -- User existiert wirklich nicht mehr. Ein direktes "UPDATE ... SET actor_id = NULL" hat Tiefe 1
    -- und wird abgelehnt; sonst könnte jeder mit UPDATE-Recht nachträglich den Akteur löschen.
    -- IS NOT DISTINCT FROM statt =, damit der Vergleich auch bei NULL-Werten wahr/falsch liefert
    -- und nicht NULL (dann würde das IF nie greifen).
    IF TG_OP = 'UPDATE'
       AND pg_trigger_depth() > 1
       AND OLD.actor_id IS NOT NULL AND NEW.actor_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM users WHERE id = OLD.actor_id)
       AND NEW.id = OLD.id
       AND NEW.order_id = OLD.order_id
       AND NEW.type = OLD.type
       AND NEW.data IS NOT DISTINCT FROM OLD.data
       AND NEW.created_at = OLD.created_at THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'order_events ist nur zum Anhaengen (% abgelehnt)', TG_OP
        USING ERRCODE = 'integrity_constraint_violation';
END;
$$;

-- DROP ... IF EXISTS davor macht die Migration wiederholbar (CREATE TRIGGER kennt kein IF NOT EXISTS;
-- ab PostgreSQL 14 ginge auch CREATE OR REPLACE TRIGGER).
DROP TRIGGER IF EXISTS trg_order_events_append_only ON order_events;
CREATE TRIGGER trg_order_events_append_only
    BEFORE UPDATE OR DELETE ON order_events
    FOR EACH ROW EXECUTE FUNCTION order_events_append_only();

-- Fallstrick: Zeilen-Trigger feuern nicht bei TRUNCATE. Wer das auch sperren will, braucht einen
-- eigenen Statement-Trigger. Ein Superuser kann Trigger außerdem abschalten; der Schutz gilt
-- gegen Anwendungsfehler, nicht gegen den Datenbank-Admin.
DROP TRIGGER IF EXISTS trg_order_events_no_truncate ON order_events;
CREATE TRIGGER trg_order_events_no_truncate
    BEFORE TRUNCATE ON order_events
    FOR EACH STATEMENT EXECUTE FUNCTION order_events_append_only();


-- ───────────────────────────── Demo mit Prüfungen ─────────────────────────────
INSERT INTO users VALUES (1, 'admin');
INSERT INTO orders VALUES (10, 'held');

-- So schreibt die Anwendung: Statuswechsel und Event in EINER Transaktion. Rollt sie zurück,
-- gibt es weder den neuen Status noch das Event. (Soll ein Fehler trotz Rollback im Protokoll
-- stehen, muss das Event außerhalb der Transaktion geschrieben werden.)
BEGIN;
UPDATE orders SET status = 'approved' WHERE id = 10 AND status = 'held';
INSERT INTO order_events (order_id, actor_id, type, data) VALUES (10, 1, 'approved', '{"note": "ok"}');
COMMIT;
INSERT INTO order_events (order_id, type) VALUES (10, 'payment_captured');  -- actor_id NULL = System

DO $$
DECLARE
    blocked int := 0;
BEGIN
    BEGIN
        UPDATE order_events SET type = 'rejected' WHERE order_id = 10;
    EXCEPTION WHEN integrity_constraint_violation THEN blocked := blocked + 1;
    END;
    BEGIN
        DELETE FROM order_events WHERE order_id = 10;
    EXCEPTION WHEN integrity_constraint_violation THEN blocked := blocked + 1;
    END;
    BEGIN
        TRUNCATE order_events;
    EXCEPTION WHEN integrity_constraint_violation THEN blocked := blocked + 1;
    END;
    BEGIN
        -- actor_id leeren UND dabei etwas anderes ändern: fällt nicht unter die Ausnahme
        UPDATE order_events SET actor_id = NULL, data = '{}' WHERE actor_id = 1;
    EXCEPTION WHEN integrity_constraint_violation THEN blocked := blocked + 1;
    END;
    BEGIN
        -- Gegenprobe: NUR actor_id leeren, solange der User noch existiert. Vorher durchgelassen,
        -- jetzt abgelehnt (Tiefe 1, User vorhanden).
        UPDATE order_events SET actor_id = NULL WHERE actor_id = 1;
    EXCEPTION WHEN integrity_constraint_violation THEN blocked := blocked + 1;
    END;
    BEGIN
        -- Bestellung mit Protokoll löschen: scheitert am FK (RESTRICT), nicht am Trigger
        DELETE FROM orders WHERE id = 10;
    EXCEPTION WHEN foreign_key_violation THEN blocked := blocked + 1;
    END;
    ASSERT blocked = 6, format('erwartet 6 abgelehnte Aenderungen, waren %s', blocked);

    -- Die Ausnahme: User löschen geht, das Event bleibt mit actor_id NULL stehen.
    DELETE FROM users WHERE id = 1;
    ASSERT (SELECT count(*) FROM order_events) = 2, 'Events muessen erhalten bleiben';
    ASSERT (SELECT actor_id IS NULL AND data = '{"note": "ok"}' FROM order_events WHERE type = 'approved'),
           'actor_id geleert, Rest unveraendert';
    RAISE NOTICE 'append-only: alle Pruefungen bestanden';
END;
$$;
