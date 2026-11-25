-- Demo mit Prüfungen zu lueckenlose-nummern-zaehlertabelle.sql (nur Wegwerf-DB)
-- ACHTUNG: Diese Datei löscht Daten (TRUNCATE/DELETE) und legt Beispieldaten an. Nie in eine echte
--          Datenbank einspielen. Sie bricht ab, wenn nicht im Schema demo_numbers gearbeitet wird; der
--          Aufruf unten legt dieses Schema an, spielt Schema und Demo darin ein und löscht es wieder.
-- Starten:   createdb ref_numbers && psql -v ON_ERROR_STOP=1 -d ref_numbers -c 'CREATE SCHEMA demo_numbers' -c 'SET search_path = demo_numbers' \
--              -f lueckenlose-nummern-zaehlertabelle.sql -f lueckenlose-nummern-zaehlertabelle.demo.sql -c 'DROP SCHEMA demo_numbers CASCADE'
-- Geprüft:   ja, am 2026-11-25 mit dem Aufruf oben (PostgreSQL 16.16)

DO $$ BEGIN
    IF current_schema() IS DISTINCT FROM 'demo_numbers' THEN
        RAISE EXCEPTION 'Demo nur im Schema demo_numbers (siehe Starten), nicht in %', current_schema();
    END IF;
END $$;

-- ---- Demo mit Prüfungen -------------------------------------------------------------------
TRUNCATE invoice_counters, invoices;

BEGIN;   -- Rechnung 1
INSERT INTO invoices (invoice_number, amount_cents)
VALUES (format_invoice_no('invoice', 2026, next_invoice_no(2026)), 1990);
COMMIT;

BEGIN;   -- scheitert nach der Nummernvergabe: Zähler geht mit zurück
INSERT INTO invoices (invoice_number, amount_cents)
VALUES (format_invoice_no('invoice', 2026, next_invoice_no(2026)), 500);
ROLLBACK;

BEGIN;   -- Storno bekommt die 2, nicht die 3
INSERT INTO invoices (kind, invoice_number, amount_cents)
VALUES ('credit_note', format_invoice_no('credit_note', 2026, next_invoice_no(2026)), -1990);
COMMIT;

-- Zum Vergleich: eine Sequenz verliert die Nummer beim Rollback.
CREATE SEQUENCE IF NOT EXISTS demo_seq;
ALTER SEQUENCE demo_seq RESTART;
BEGIN; SELECT nextval('demo_seq'); ROLLBACK;

DO $$
BEGIN
    ASSERT (SELECT array_agg(invoice_number ORDER BY id) FROM invoices)
           = ARRAY['RE-2026-000001', 'ST-2026-000002'];
    ASSERT (SELECT last_no FROM invoice_counters WHERE year = 2026) = 2;
    ASSERT nextval('demo_seq') = 2, 'Sequenz hat die 1 trotz Rollback verbraucht';
    ASSERT business_year('2026-12-31 23:30:00+00') = 2027, 'in Berlin ist schon Neujahr';
    RAISE NOTICE 'ok';
END $$;
DROP SEQUENCE demo_seq;
