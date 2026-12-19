-- Kaufdaten kopieren statt referenzieren (Aufbewahrungspflicht)
--
-- Wozu:      Bestellungen und Rechnungen müssen unverändert bleiben, auch wenn sich der Artikel ändert oder
--            der Käufer sein Konto löscht. Deshalb werden die Kaufdaten in die Bestellung kopiert und die
--            Fremdschlüssel bekommen bewusst gewählte Löschregeln.
-- Ablauf:    1. Schema: Position trägt sku/title/unit_price_cents/vat_rate als Kopie, Bestellung die
--               Käuferdaten, Rechnung die Verkäuferdaten.
--            2. Löschregeln: CASCADE für Kinder, SET NULL für Akteure und Katalog, RESTRICT für Belege.
--            3. Kauf: Bestellung und Positionen in einer Transaktion, Positionen per INSERT … SELECT aus dem Katalog.
--            4. Demo: Preis ändern, Artikel und Konto löschen, Bestellung prüfen.
-- Herkunft:  eigenes Projekt (privat): backend/migrations/007_shop.sql,
--            backend/src/modules/core/shop/shop-checkout.service.ts
-- Braucht:   PostgreSQL (geprüft mit 16), keine Erweiterungen
-- Starten:   createdb ref_demo && psql -v ON_ERROR_STOP=1 -d ref_demo -f snapshot-statt-fremdschluessel.sql
-- Geprüft:   ja, am 2026-11-15 mit psql -v ON_ERROR_STOP=1 -f snapshot-statt-fremdschluessel.sql
--            in einer eigenen Datenbank (PostgreSQL 16), danach dropdb

CREATE TABLE users (
    id    bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    email text NOT NULL UNIQUE,
    name  text NOT NULL
);

CREATE TABLE products (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    sku         text NOT NULL UNIQUE,
    title       text NOT NULL,
    price_cents integer NOT NULL,          -- Bruttopreis in Cent
    vat_rate    numeric(4,2) NOT NULL
);

CREATE TABLE product_variants (
    id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    -- Kind des Artikels: ohne Artikel keine Variante.
    product_id        bigint NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    label             text NOT NULL,
    price_delta_cents integer NOT NULL DEFAULT 0
);

CREATE TABLE orders (
    id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    -- Akteur: das Konto darf gelöscht werden, die Bestellung bleibt. Daher SET NULL und die Spalte nullable.
    user_id          bigint REFERENCES users(id) ON DELETE SET NULL,
    -- Käuferdaten zum Kaufzeitpunkt. Nicht "users.name nachschlagen": das Konto kann weg oder geändert sein.
    buyer_name       text NOT NULL,
    buyer_email      text NOT NULL,
    delivery_address text NOT NULL,
    total_cents      integer NOT NULL,
    created_at       timestamptz NOT NULL DEFAULT now()
);

-- Titel, Preis und MwSt-Satz zum Kaufzeitpunkt: spätere Änderungen am Artikel ändern keine Bestellung.
CREATE TABLE order_items (
    id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    -- Kind der Bestellung: CASCADE ist hier richtig.
    order_id         bigint NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    -- Katalog: nur loser Verweis (Auswertung, "nochmal kaufen"). Der Artikel darf verschwinden.
    product_id       bigint REFERENCES products(id) ON DELETE SET NULL,
    variant_id       bigint REFERENCES product_variants(id) ON DELETE SET NULL,
    sku              text NOT NULL,
    title            text NOT NULL,        -- bei Varianten "Titel – Option"
    quantity         integer NOT NULL CHECK (quantity BETWEEN 1 AND 99),
    unit_price_cents integer NOT NULL,
    vat_rate         numeric(4,2) NOT NULL
);
-- FK-Spalten bekommen in PostgreSQL keinen Index von selbst; ohne ihn wird jedes Löschen im Katalog ein Seq Scan.
CREATE INDEX idx_order_items_order ON order_items (order_id);
CREATE INDEX idx_order_items_product ON order_items (product_id);

CREATE TABLE invoices (
    id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    -- Beleg: solange eine Rechnung existiert, lässt sich die Bestellung nicht löschen.
    order_id       bigint NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
    invoice_number text NOT NULL UNIQUE,
    amount_cents   integer NOT NULL,
    -- Verkäufer zum Rechnungszeitpunkt (Name, Anschrift, Steuernummer): ändert sich bei Umzug.
    seller         jsonb NOT NULL,
    issued_at      timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------------------------------
-- Demo
-- ---------------------------------------------------------------------------------------------------
INSERT INTO users (email, name) VALUES ('buyer@example.com', 'Bea Beispiel');
INSERT INTO products (sku, title, price_cents, vat_rate) VALUES ('CAP-1', 'Mütze', 2500, 19), ('MUG-1', 'Tasse', 1200, 19);
INSERT INTO product_variants (product_id, label, price_delta_cents)
SELECT id, 'Schwarz · M', 300 FROM products WHERE sku = 'CAP-1';

-- Kauf: Bestellung und Positionen in EINER Transaktion. Die Positionen werden aus dem Katalog kopiert,
-- der Gesamtbetrag aus genau diesen kopierten Werten gerechnet (nicht ein zweites Mal aus dem Katalog).
BEGIN;
WITH cart(sku, variant_label, quantity) AS (
    VALUES ('CAP-1', 'Schwarz · M', 1), ('MUG-1', NULL, 2)
), new_order AS (
    INSERT INTO orders (user_id, buyer_name, buyer_email, delivery_address, total_cents)
    SELECT u.id, u.name, u.email, 'Musterweg 1, 12345 Beispielstadt', 0
      FROM users u WHERE u.email = 'buyer@example.com'
    RETURNING id
)
INSERT INTO order_items (order_id, product_id, variant_id, sku, title, quantity, unit_price_cents, vat_rate)
SELECT o.id, p.id, v.id, p.sku,
       -- Der Name der Option wandert in den Titel. variant_id allein würde nach dem Löschen nichts mehr sagen.
       p.title || coalesce(' – ' || v.label, ''),
       c.quantity,
       p.price_cents + coalesce(v.price_delta_cents, 0),
       p.vat_rate
  FROM cart c
  JOIN products p ON p.sku = c.sku
  LEFT JOIN product_variants v ON v.product_id = p.id AND v.label = c.variant_label
 CROSS JOIN new_order o;

UPDATE orders o SET total_cents = (SELECT sum(quantity * unit_price_cents) FROM order_items i WHERE i.order_id = o.id);

INSERT INTO invoices (order_id, invoice_number, amount_cents, seller)
SELECT id, 'RE-2026-0001', total_cents, '{"name": "Beispiel-Shop", "address": "Ladenstraße 2, 12345 Beispielstadt"}'
  FROM orders;
COMMIT;

-- Jetzt ändert sich alles drumherum: Preis steigt, Artikel wird umbenannt bzw. gelöscht, Käufer löscht sein Konto.
UPDATE products SET price_cents = 9900, title = 'Tasse XL' WHERE sku = 'MUG-1';
DELETE FROM products WHERE sku = 'CAP-1';      -- nimmt per CASCADE auch die Variante mit
DELETE FROM users WHERE email = 'buyer@example.com';

DO $$
DECLARE
    o orders%ROWTYPE;
    restricted boolean := false;
BEGIN
    SELECT * INTO STRICT o FROM orders;

    -- Bestellung steht noch, Käuferdaten sind erhalten, nur der Verweis aufs Konto ist leer.
    ASSERT o.user_id IS NULL, 'user_id muss nach dem Löschen des Kontos NULL sein';
    ASSERT o.buyer_name = 'Bea Beispiel' AND o.buyer_email = 'buyer@example.com', 'Käuferdaten müssen erhalten bleiben';
    ASSERT o.total_cents = 2800 + 2 * 1200, 'Gesamtbetrag darf sich nicht ändern';

    -- Positionen zeigen den Stand beim Kauf.
    ASSERT (SELECT count(*) FROM order_items WHERE order_id = o.id) = 2, 'beide Positionen müssen noch da sein';
    ASSERT EXISTS (SELECT 1 FROM order_items WHERE title = 'Mütze – Schwarz · M' AND unit_price_cents = 2800
                      AND product_id IS NULL AND variant_id IS NULL), 'gelöschter Artikel: Kopie bleibt, Verweise NULL';
    ASSERT EXISTS (SELECT 1 FROM order_items WHERE title = 'Tasse' AND unit_price_cents = 1200
                      AND product_id IS NOT NULL), 'geänderter Artikel: alte Werte bleiben';

    -- Beleg hält die Bestellung fest.
    BEGIN
        DELETE FROM orders WHERE id = o.id;
    EXCEPTION WHEN foreign_key_violation THEN
        restricted := true;
    END;
    ASSERT restricted, 'Bestellung mit Rechnung darf sich nicht löschen lassen';

    -- Ohne Beleg geht das Löschen, und die Positionen gehen als Kinder mit.
    DELETE FROM invoices WHERE order_id = o.id;
    DELETE FROM orders WHERE id = o.id;
    ASSERT (SELECT count(*) FROM order_items) = 0, 'Positionen müssen mit der Bestellung verschwinden';

    RAISE NOTICE 'ok: Snapshot bleibt, SET NULL / RESTRICT / CASCADE greifen wie gedacht';
END $$;
