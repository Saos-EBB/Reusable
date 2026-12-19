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
-- Herkunft:  eigenes Projekt (privat): backend/migrations/007_shop.sql (idx_shop_products_*, idx_shop_orders_held,
--            idx_shop_cases_open, uq_shop_invoices_order, idx_shop_products_title_trgm);
--            eigenes Projekt (privat)/backend/xxx: migrations/027_coin_idempotency_key.sql
-- Braucht:   PostgreSQL mit Extension pg_trgm (contrib), geprüft mit 16
-- Starten:   createdb ref_idx && psql -v ON_ERROR_STOP=1 -d ref_idx -f partielle-indizes-und-trigram-suche.sql   (nur Schema, ohne Daten zu löschen)
--            Demo mit Prüfungen: partielle-indizes-und-trigram-suche.demo.sql (löscht Daten, nur Wegwerf-DB, siehe dort)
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
