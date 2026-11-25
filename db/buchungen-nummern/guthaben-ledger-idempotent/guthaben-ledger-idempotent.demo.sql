-- Demo mit Prüfungen zu guthaben-ledger-idempotent.sql (nur Wegwerf-DB)
-- ACHTUNG: Diese Datei löscht Daten (TRUNCATE/DELETE) und legt Beispieldaten an. Nie in eine echte
--          Datenbank einspielen. Sie bricht ab, wenn nicht im Schema demo_ledger gearbeitet wird; der
--          Aufruf unten legt dieses Schema an, spielt Schema und Demo darin ein und löscht es wieder.
-- Starten:   createdb ref_ledger && psql -v ON_ERROR_STOP=1 -d ref_ledger -c 'CREATE SCHEMA demo_ledger' -c 'SET search_path = demo_ledger' \
--              -f guthaben-ledger-idempotent.sql -f guthaben-ledger-idempotent.demo.sql -c 'DROP SCHEMA demo_ledger CASCADE'
-- Geprüft:   ja, am 2026-11-25 mit dem Aufruf oben (PostgreSQL 16.16)

DO $$ BEGIN
    IF current_schema() IS DISTINCT FROM 'demo_ledger' THEN
        RAISE EXCEPTION 'Demo nur im Schema demo_ledger (siehe Starten), nicht in %', current_schema();
    END IF;
END $$;

-- ---- Demo mit Prüfungen -------------------------------------------------------------------
TRUNCATE wallets, coin_transactions;
DO $$
DECLARE
    failed boolean := false;
BEGIN
    ASSERT book(1, 100, 'purchase', 'session_abc') = 100;
    ASSERT book(1, 100, 'purchase', 'session_abc') IS NULL, 'gleicher Schlüssel bucht nicht noch einmal';
    ASSERT book(1, -30, 'spend', NULL) = 70;
    ASSERT book(1, -30, 'spend', NULL) = 40, 'ohne Schlüssel sind gleiche Buchungen erlaubt';
    BEGIN
        PERFORM book(1, -500, 'spend', 'order_9');
    EXCEPTION WHEN SQLSTATE 'P0001' THEN
        failed := true;
    END;
    ASSERT failed, 'Überziehen muss scheitern';
    ASSERT (SELECT count(*) FROM coin_transactions WHERE idempotency_key = 'order_9') = 0,
           'gescheiterte Abbuchung hinterlässt keine Journalzeile';
    ASSERT (SELECT balance FROM wallets WHERE user_id = 1) = 40;
    ASSERT NOT EXISTS (SELECT 1 FROM wallet_mismatches);
    RAISE NOTICE 'ok';
END $$;
