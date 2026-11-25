-- Demo mit Prüfungen zu partielle-indizes-und-trigram-suche.sql (nur Wegwerf-DB)
-- ACHTUNG: Diese Datei löscht Daten (TRUNCATE/DELETE) und legt Beispieldaten an. Nie in eine echte
--          Datenbank einspielen. Sie bricht ab, wenn nicht im Schema demo_idx gearbeitet wird; der
--          Aufruf unten legt dieses Schema an, spielt Schema und Demo darin ein und löscht es wieder.
-- Starten:   createdb ref_idx && psql -v ON_ERROR_STOP=1 -d ref_idx -c 'CREATE SCHEMA demo_idx' -c 'SET search_path = demo_idx' \
--              -f partielle-indizes-und-trigram-suche.sql -f partielle-indizes-und-trigram-suche.demo.sql -c 'DROP SCHEMA demo_idx CASCADE'
-- Geprüft:   ja, am 2026-11-25 mit dem Aufruf oben (PostgreSQL 16.16)

DO $$ BEGIN
    IF current_schema() IS DISTINCT FROM 'demo_idx' THEN
        RAISE EXCEPTION 'Demo nur im Schema demo_idx (siehe Starten), nicht in %', current_schema();
    END IF;
END $$;

-- ---- Demo mit Prüfungen -------------------------------------------------------------------
TRUNCATE products, orders, invoices, bookings RESTART IDENTITY CASCADE;
INSERT INTO products (title, price_cents, active)
SELECT 'Artikel ' || md5(g::text), g, g % 50 = 0 FROM generate_series(1, 20000) g;   -- 2 % aktiv
INSERT INTO products (title, price_cents) VALUES ('Handgestrickte Wollmütze', 2500);
INSERT INTO orders (status, decide_by)
SELECT CASE WHEN g % 1000 = 0 THEN 'held' ELSE 'approved' END, now() + g * interval '1 minute'
FROM generate_series(1, 20000) g;
ANALYZE products; ANALYZE orders;

-- Hilfsfunktion nur für die Demo: nutzt der Plan dieser Abfrage den Index?
CREATE OR REPLACE FUNCTION plan_uses(p_query text, p_index text) RETURNS boolean
LANGUAGE plpgsql AS $$
DECLARE line text;
BEGIN
    FOR line IN EXECUTE 'EXPLAIN ' || p_query LOOP
        IF line LIKE '%' || p_index || '%' THEN RETURN true; END IF;
    END LOOP;
    RETURN false;
END $$;

DO $$
DECLARE failed boolean;
BEGIN
    -- Der Index wird nur genommen, wenn die Abfrage seine Bedingung enthält. PostgreSQL muss
    -- beweisen können, dass alle gesuchten Zeilen im Index stehen.
    ASSERT plan_uses('SELECT * FROM products WHERE active ORDER BY price_cents LIMIT 20', 'idx_products_price');
    ASSERT NOT plan_uses('SELECT * FROM products ORDER BY price_cents LIMIT 20', 'idx_products_price'),
           'ohne WHERE active ist der partielle Index unbrauchbar';

    ASSERT plan_uses($q$SELECT id FROM orders WHERE status = 'held' AND decide_by < now() + interval '1 day'$q$,
                     'idx_orders_held');
    -- Fallstrick: anders formulierte Bedingung, gleicher Sinn für den Menschen, nicht für den Planer.
    ASSERT NOT plan_uses($q$SELECT id FROM orders WHERE status IN ('held', 'approved') AND decide_by < now()$q$,
                         'idx_orders_held');

    -- Der partielle Index ist ein Bruchteil so groß wie ein voller.
    ASSERT pg_relation_size('idx_orders_held') < pg_relation_size('orders_pkey') / 10;

    -- Partielles UNIQUE: zweite Rechnung scheitert, Stornos gehen beliebig oft.
    INSERT INTO invoices (order_id, kind) VALUES (1, 'invoice'), (1, 'credit_note'), (1, 'credit_note');
    failed := false;
    BEGIN
        INSERT INTO invoices (order_id, kind) VALUES (1, 'invoice');
    EXCEPTION WHEN unique_violation THEN failed := true;
    END;
    ASSERT failed;

    INSERT INTO bookings (idempotency_key) VALUES (NULL), (NULL), ('k1');
    failed := false;
    BEGIN
        INSERT INTO bookings (idempotency_key) VALUES ('k1');
    EXCEPTION WHEN unique_violation THEN failed := true;
    END;
    ASSERT failed;

    -- Teilstring-Suche ohne Rücksicht auf Groß/Klein läuft über den Trigram-Index.
    ASSERT plan_uses($q$SELECT id FROM products WHERE title ILIKE '%wollmü%'$q$, 'idx_products_title_trgm');
    ASSERT (SELECT count(*) FROM products WHERE title ILIKE '%wollmü%') = 1;
    -- Nutzereingaben für ILIKE vorher escapen (%, _ und \), sonst sind sie Platzhalter.
    RAISE NOTICE 'ok';
END $$;
DROP FUNCTION plan_uses(text, text);
