/*
 * CSV-Import, Datenbankseite: Probelauf zählen, alles oder nichts, Upsert nur der Spalten aus der Datei
 * Wozu:      Die geprüften Zeilen eines CSV-Imports (siehe csv-import-eigener-parser.ts) sollen in die Tabelle:
 *            neue Artikel anlegen, vorhandene aktualisieren, aber nur in den Spalten, die in der Datei standen.
 *            Ein Probelauf soll vorher sagen, wie viele neu und wie viele geändert würden.
 * Ablauf:    1. Zeilen in eine temporäre Tabelle laden (im echten Code: Parameter der Anwendung).
 *            2. Probelauf: per LEFT JOIN zählen, was es schon gibt. Geschrieben wird nichts.
 *            3. Echter Lauf in EINER Transaktion: INSERT ... ON CONFLICT (sku) DO UPDATE.
 *            4. Welche Spalten überschrieben werden, steuert ein Array-Parameter mit den Spaltennamen der Datei.
 *            5. Einzelnes Anlegen (Formular): Unique-Verletzung 23505 abfangen und als "gibt es schon" melden.
 * Herkunft:  eigenes Projekt (privat): backend/src/modules/core/shop/shop-admin.service.ts (importCsv)
 * Braucht:   PostgreSQL 9.5 oder neuer (ON CONFLICT); geprüft mit PostgreSQL 16
 * Starten:   createdb csv_demo && psql -v ON_ERROR_STOP=1 -d csv_demo -f csv-import-eigener-parser.sql; dropdb csv_demo
 * Geprüft:   ja, am 2026-11-15 mit psql -v ON_ERROR_STOP=1 -f csv-import-eigener-parser.sql in einer eigenen Datenbank
 */

CREATE TABLE products (
    sku         text PRIMARY KEY,          -- der fachliche Schlüssel aus der Datei; ON CONFLICT braucht diesen Unique-Index
    title       text NOT NULL,
    price_cents integer NOT NULL CHECK (price_cents > 0),
    stock       integer CHECK (stock >= 0), -- NULL = unbegrenzt
    active      boolean NOT NULL DEFAULT true,
    updated_at  timestamptz NOT NULL DEFAULT now()
);

INSERT INTO products (sku, title, price_cents, stock, active) VALUES ('A-1', 'Alt', 1000, 7, false);

-- 1. Die geprüften Zeilen der Datei "sku;title;price" (ohne stock und active).
CREATE TEMP TABLE import_rows (
    line        integer,  -- Zeilennummer aus der Datei, für Meldungen
    sku         text,
    title       text,
    price_cents integer,
    stock       integer,
    active      boolean
);
INSERT INTO import_rows (line, sku, title, price_cents) VALUES
    (2, 'A-1', 'Mütze; rot', 1250),
    (3, 'B-2', 'Schal', 123450);

-- Doppelte Schlüssel müssen VOR dem Upsert draußen sein. Sonst bricht Postgres mit
-- "ON CONFLICT DO UPDATE command cannot affect row a second time" ab, ohne zu sagen, welche Zeile es war.
DO $$
BEGIN
    ASSERT NOT EXISTS (SELECT 1 FROM import_rows GROUP BY sku HAVING count(*) > 1), 'doppelte SKU in der Datei';
END $$;

-- 2. Probelauf: nur zählen.
DO $$
DECLARE
    created integer;
    updated integer;
BEGIN
    SELECT count(*) FILTER (WHERE p.sku IS NULL), count(p.sku)
      INTO created, updated
      FROM import_rows r LEFT JOIN products p USING (sku);
    ASSERT created = 1 AND updated = 1;
    ASSERT (SELECT count(*) FROM products) = 1;  -- nichts geschrieben
END $$;

-- 3./4. Der Upsert. $1 sind die Spaltennamen aus der Kopfzeile der Datei.
-- EXCLUDED ist die Zeile, die eingefügt werden sollte; products.<spalte> ist der bestehende Wert.
-- Die CASE-Form hält die Anweisung fest: kein SQL wird aus Spaltennamen zusammengebaut. Wer die SET-Liste
-- stattdessen als Text baut (wie das Original), darf nur Namen aus einer festen Liste im Code einsetzen,
-- nie den Text aus der Datei, sonst ist das eine SQL-Injection.
PREPARE upsert_products (text[]) AS
INSERT INTO products (sku, title, price_cents, stock, active)
SELECT sku, title, price_cents, stock, COALESCE(active, true)  -- Vorgaben gelten nur für NEUE Artikel
  FROM import_rows
ON CONFLICT (sku) DO UPDATE SET
    title       = CASE WHEN 'title'  = ANY ($1) THEN EXCLUDED.title       ELSE products.title       END,
    price_cents = CASE WHEN 'price'  = ANY ($1) THEN EXCLUDED.price_cents ELSE products.price_cents END,
    stock       = CASE WHEN 'stock'  = ANY ($1) THEN EXCLUDED.stock       ELSE products.stock       END,
    active      = CASE WHEN 'active' = ANY ($1) THEN EXCLUDED.active      ELSE products.active      END,
    updated_at  = now();

-- Eine Anweisung ist von sich aus alles oder nichts. Die Transaktion braucht es, sobald mehrere Anweisungen
-- zusammengehören (das Original schickt je Artikel ein INSERT).
BEGIN;
EXECUTE upsert_products ('{sku,title,price}');
COMMIT;

DO $$
DECLARE
    a products;
    b products;
BEGIN
    SELECT * INTO a FROM products WHERE sku = 'A-1';
    SELECT * INTO b FROM products WHERE sku = 'B-2';
    -- Vorhanden: Titel und Preis aus der Datei; Bestand und active unangetastet, sie standen nicht in der Datei.
    ASSERT a.title = 'Mütze; rot' AND a.price_cents = 1250 AND a.stock = 7 AND a.active = false;
    -- Neu: fehlende Spalten bekommen die Vorgaben.
    ASSERT b.price_cents = 123450 AND b.stock IS NULL AND b.active = true;
END $$;

-- Alles oder nichts: die zweite Zeile verletzt den CHECK, also bleibt auch die erste draußen.
DO $$
BEGIN
    INSERT INTO products (sku, title, price_cents) VALUES ('C-3', 'in Ordnung', 100), ('D-4', 'Preis 0', 0);
    ASSERT false, 'hätte scheitern müssen';
EXCEPTION WHEN check_violation THEN
    ASSERT NOT EXISTS (SELECT 1 FROM products WHERE sku = 'C-3');
END $$;

-- 5. Einzelnes Anlegen über das Formular: hier ist eine vorhandene SKU ein Fehler, kein Update.
-- Nicht vorher mit SELECT nachsehen (zwischen Nachsehen und Einfügen kann ein anderer einfügen), sondern
-- einfügen und den Fehlercode 23505 (unique_violation) abfangen. Die Anwendung macht daraus HTTP 409.
DO $$
BEGIN
    INSERT INTO products (sku, title, price_cents) VALUES ('A-1', 'noch einmal', 500);
    ASSERT false, 'hätte scheitern müssen';
EXCEPTION WHEN unique_violation THEN
    ASSERT SQLSTATE = '23505';
END $$;

DEALLOCATE upsert_products;
DROP TABLE import_rows;
DROP TABLE products;
SELECT 'ok' AS ergebnis;
