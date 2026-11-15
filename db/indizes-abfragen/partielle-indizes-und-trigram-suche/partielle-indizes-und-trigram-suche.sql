-- Partielle Indizes, partielle Unique-Indizes und Trigram-Suche
-- Wozu:      Ein Index über alle Zeilen ist oft Verschwendung: die Abfrage will nur aktive Artikel,
--            nur angehaltene Bestellungen, nur offene Fälle. Ein partieller Index (CREATE INDEX ... WHERE)
--            enthält nur diese Zeilen: kleiner, schneller, billiger beim Schreiben. Als UNIQUE drückt
--            er Regeln aus wie "höchstens eine Rechnung pro Bestellung, aber beliebig viele Stornos".
--            Für ILIKE '%text%' hilft kein B-Tree, dafür gibt es den Trigram-Index.
-- Ablauf:    1. Partieller Index auf die Zeilen, die eine häufige Abfrage wirklich trifft.
--            2. Partieller Unique-Index für Eindeutigkeit, die nur für einen Teil der Zeilen gilt.
--            3. Extension pg_trgm + GIN-Index mit gin_trgm_ops für Teilstring-Suche.
--            4. Mit EXPLAIN prüfen, dass die Abfrage den Index nimmt.
-- Herkunft:  shop00: backend/migrations/007_shop.sql (idx_shop_products_*, idx_shop_orders_held,
--            idx_shop_cases_open, uq_shop_invoices_order, idx_shop_products_title_trgm);
--            monorepo/backend/xxx: migrations/027_coin_idempotency_key.sql
-- Braucht:   PostgreSQL mit Extension pg_trgm (contrib), geprüft mit 16
-- Starten:   createdb ref_idx && psql -v ON_ERROR_STOP=1 -d ref_idx -f partielle-indizes-und-trigram-suche.sql
-- Geprüft:   ja, am 2026-11-15 mit psql -v ON_ERROR_STOP=1 -d ref_12_db_partielle_indizes -f partielle-indizes-und-trigram-suche.sql

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE IF NOT EXISTS products (
    id          serial PRIMARY KEY,
    title       text NOT NULL,
    price_cents integer NOT NULL,
    active      boolean NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS orders (
    id        serial PRIMARY KEY,
    status    text NOT NULL,           -- 'held' (wartet auf Entscheidung), 'approved', 'cancelled', ...
    decide_by timestamptz
);
CREATE TABLE IF NOT EXISTS invoices (
    id       serial PRIMARY KEY,
    order_id integer NOT NULL REFERENCES orders(id),
    kind     text NOT NULL CHECK (kind IN ('invoice', 'credit_note'))
);
CREATE TABLE IF NOT EXISTS bookings (
    id              serial PRIMARY KEY,
    idempotency_key text                -- NULL = Buchung ohne Schlüssel
);

-- 1) Nur aktive Artikel sind je in der Liste zu sehen. Der Index enthält die inaktiven gar nicht.
CREATE INDEX IF NOT EXISTS idx_products_price ON products (price_cents) WHERE active;

-- 2) Der Fristen-Job fragt jede Minute nach angehaltenen Bestellungen. Das sind immer wenige,
--    egal wie viele Bestellungen es insgesamt gibt: der Index bleibt winzig.
CREATE INDEX IF NOT EXISTS idx_orders_held ON orders (decide_by) WHERE status = 'held';

-- 3) Eindeutigkeit nur für einen Teil: eine Rechnung pro Bestellung, Stornos unbegrenzt.
--    Ein normales UNIQUE (order_id, kind) würde auch den zweiten Storno verbieten.
CREATE UNIQUE INDEX IF NOT EXISTS uq_invoices_order ON invoices (order_id) WHERE kind = 'invoice';

-- 4) Eindeutig nur, wo ein Wert gesetzt ist.
CREATE UNIQUE INDEX IF NOT EXISTS uq_bookings_key ON bookings (idempotency_key) WHERE idempotency_key IS NOT NULL;

-- 5) Trigram-Index: zerlegt Text in 3-Zeichen-Stücke. Macht LIKE/ILIKE mit führendem % indexfähig.
--    Hilft erst ab 3 Zeichen Suchtext; kürzere Suchen laufen als Seq Scan.
CREATE INDEX IF NOT EXISTS idx_products_title_trgm ON products USING gin (title gin_trgm_ops);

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
