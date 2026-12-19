-- Bestand atomar abziehen (CTE, FOR UPDATE, nie unter 0)
-- Wozu:      Beim Annehmen einer Bestellung wird der Lagerbestand verringert. Zwei Annahmen gleichzeitig
--            dürfen sich nicht überschreiben ("beide lesen 1, beide schreiben 0" wäre noch gut,
--            "beide lesen 5, beide schreiben 4" nicht), und der Bestand darf nie negativ werden.
-- Ablauf:    1. Vorab (noch bevor Geld fließt): reicht der Bestand? Sonst ablehnen.
--            2. In der Transaktion der Annahme EIN Statement:
--               wanted  = bestellte Mengen pro Artikel aufsummiert,
--               before  = betroffene Bestandszeilen sperren (FOR UPDATE) und alten Stand merken,
--               UPDATE  = stock = GREATEST(stock - qty, 0),
--               RETURNING = Fehlmenge pro Artikel.
--            3. Fehlmenge > 0 (jemand war zwischen 1 und 2 schneller) wird protokolliert, nicht geworfen.
--            Besser (siehe .ts): Schritt 1 in DIESELBE Transaktion wie Capture und Abzug legen und vorher
--            sortiert sperren (lock_rows unten). Dann kommt der Engpass gar nicht erst zustande.
-- Herkunft:  eigenes Projekt (privat): backend/src/modules/core/shop/shop-fulfillment.service.ts (checkAvailability, takeStock);
--            myWebLib: skeletons/s3-shop/backend/src/modules/core/shop/shop-fulfillment.service.ts (Sperre vor der Prüfung)
-- Braucht:   PostgreSQL (geprüft mit 16), sonst nichts.
-- Starten:   createdb ref_demo && psql -v ON_ERROR_STOP=1 -d ref_demo -f bestand-abziehen-mit-cte-und-sperre.sql
-- Geprüft:   ja, am 2026-11-15 mit psql -v ON_ERROR_STOP=1 -f (PostgreSQL 16, eigene Datenbank; eine Sitzung,
--            zwei gleichzeitige Annahmen zeigt die .ts-Datei). lock_rows (2026-12-02) nur gelesen.

CREATE TABLE products (
    id    int PRIMARY KEY,
    title text NOT NULL,
    stock int CHECK (stock IS NULL OR stock >= 0)   -- NULL = unbegrenzt (auf Bestellung gefertigt)
);
CREATE TABLE orders (id int PRIMARY KEY, status text NOT NULL DEFAULT 'held');
CREATE TABLE order_items (
    order_id   int NOT NULL,
    product_id int NOT NULL REFERENCES products(id),
    quantity   int NOT NULL CHECK (quantity > 0)
);
CREATE TABLE order_events (
    id bigserial PRIMARY KEY, order_id int NOT NULL, type text NOT NULL, data jsonb NOT NULL DEFAULT '{}'
);

-- ── Schritt 1: Vorab-Prüfung ────────────────────────────────────────────────────────────────────
-- Liefert die Artikel, bei denen mehr bestellt als vorhanden ist. Kommt etwas zurück, lehnt die
-- Anwendung ab, bevor die Zahlung abgebucht wird. Ohne Sperre ist das nur der freundliche Normalfall,
-- die Garantie ("nie unter 0") liefert Schritt 2.
-- Mit lock_rows direkt davor (in derselben Transaktion wie Capture und Abzug) wird es eine echte
-- Garantie: die zweite Annahme wartet an der Sperre und wird danach abgelehnt, bevor sie bezahlt.
PREPARE lock_rows(int) AS
    SELECT 1 FROM products
     WHERE id IN (SELECT product_id FROM order_items WHERE order_id = $1)
     ORDER BY id FOR UPDATE;                                -- sortiert: keine Deadlocks über Kreuz
PREPARE check_availability(int) AS
    SELECT p.title, p.stock, sum(i.quantity)::int AS wanted
      FROM order_items i JOIN products p ON p.id = i.product_id
     WHERE i.order_id = $1 AND p.stock IS NOT NULL          -- unbegrenzte Artikel nie prüfen
     GROUP BY p.id, p.title, p.stock                        -- derselbe Artikel in mehreren Positionen zählt zusammen
    HAVING sum(i.quantity) > p.stock;

-- ── Schritt 2: Abziehen in einem Statement ──────────────────────────────────────────────────────
PREPARE take_stock(int) AS
    WITH wanted AS (
        SELECT i.product_id, sum(i.quantity)::int AS qty
          FROM order_items i
         WHERE i.order_id = $1
         GROUP BY i.product_id),
    before AS (
        -- FOR UPDATE sperrt die Zeilen bis zum Ende der Transaktion; eine parallele Annahme wartet hier
        -- und liest danach den schon verringerten Stand. "OF p" sperrt nur products, nicht die CTE.
        -- Diese CTE ist außerdem der einzige Weg, im RETURNING an den ALTEN Bestand zu kommen
        -- (RETURNING sieht nur die neue Zeile; "RETURNING old.*" gibt es erst ab PostgreSQL 18).
        SELECT p.id, p.title, p.stock
          FROM products p JOIN wanted w ON w.product_id = p.id
         WHERE p.stock IS NOT NULL
           FOR UPDATE OF p)
    UPDATE products p
       SET stock = GREATEST(b.stock - w.qty, 0)             -- nie unter 0, auch wenn es knapp wird
      FROM wanted w, before b
     WHERE p.id = w.product_id AND b.id = p.id
    RETURNING b.title, GREATEST(w.qty - b.stock, 0) AS short;  -- short > 0 = so viele Stück fehlen

-- Warum nicht einfach  UPDATE ... SET stock = stock - qty WHERE stock >= qty ?
-- Das ist für EINEN Artikel das einfachere Muster und völlig in Ordnung. Hier soll die Annahme aber
-- nicht mehr scheitern (das Geld ist schon abgebucht): der Engpass wird festgehalten und ein Mensch
-- klärt ihn. Deshalb GREATEST(..., 0) plus gemeldete Fehlmenge statt "0 Zeilen getroffen -> Abbruch".
-- Bei mehreren Artikeln pro Bestellung sperrt PostgreSQL in der Reihenfolge, in der es die Zeilen
-- findet. Zwei Bestellungen mit denselben Artikeln könnten sich dabei gegenseitig blockieren
-- (Deadlock, eine wird abgebrochen); wer das ausschließen will, sperrt vorher sortiert:
--   SELECT 1 FROM products WHERE id = ANY($ids) ORDER BY id FOR UPDATE;


-- ───────────────────────────── Demo mit Prüfungen ─────────────────────────────
INSERT INTO products VALUES (1, 'Mütze', 5), (2, 'Schal', 1), (3, 'Decke auf Bestellung', NULL);
-- Bestellung 100: Mütze steht zweimal im Warenkorb (2 + 1), dazu Schal und Decke.
INSERT INTO orders VALUES (100), (101);
INSERT INTO order_items VALUES (100, 1, 2), (100, 1, 1), (100, 2, 1), (100, 3, 4);
-- Bestellung 101 will den Schal ebenfalls, kommt aber zu spät.
INSERT INTO order_items VALUES (101, 2, 1), (101, 1, 1);

EXECUTE check_availability(100);                                  -- leer: alles da, Zahlung darf abgebucht werden

-- Für die Prüfung dasselbe Statement wie take_stock als Funktion, die zusätzlich das Engpass-Event
-- schreibt (so wie es die Anwendung in der Transaktion der Annahme tut).
CREATE FUNCTION approve(p_order int) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
    shortages jsonb;
BEGIN
    -- Statusübergang nur aus 'held': ein zweiter Aufruf (Doppelklick, erneuter Webhook) darf nicht
    -- noch einmal abziehen. 0 Zeilen -> abbrechen, bevor der Bestand angefasst wird.
    UPDATE orders SET status = 'approved' WHERE id = p_order AND status = 'held';
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Bestellung % ist nicht (mehr) in Wartestellung', p_order;
    END IF;
    WITH wanted AS (
        SELECT i.product_id, sum(i.quantity)::int AS qty FROM order_items i WHERE i.order_id = p_order GROUP BY i.product_id),
    before AS (
        SELECT p.id, p.title, p.stock FROM products p JOIN wanted w ON w.product_id = p.id
         WHERE p.stock IS NOT NULL FOR UPDATE OF p),
    taken AS (
        UPDATE products p SET stock = GREATEST(b.stock - w.qty, 0)
          FROM wanted w, before b
         WHERE p.id = w.product_id AND b.id = p.id
        RETURNING b.title, GREATEST(w.qty - b.stock, 0) AS short)
    SELECT jsonb_agg(jsonb_build_object('title', title, 'missing', short)) FILTER (WHERE short > 0)
      INTO shortages FROM taken;
    -- Engpass protokollieren statt die Annahme zu kippen.
    IF shortages IS NOT NULL THEN
        INSERT INTO order_events (order_id, type, data) VALUES (p_order, 'stock_short', jsonb_build_object('items', shortages));
    END IF;
END;
$$;

SELECT approve(100);
SELECT approve(101);
-- Gegenprobe: derselbe Aufruf ein zweites Mal wird abgelehnt und zieht nichts ab.
DO $$
BEGIN
    PERFORM approve(100);
    RAISE EXCEPTION 'zweites approve haette abgelehnt werden muessen';
EXCEPTION WHEN raise_exception THEN
    IF SQLERRM LIKE 'zweites%' THEN RAISE; END IF;
END;
$$;

DO $$
BEGIN
    ASSERT (SELECT stock FROM products WHERE id = 1) = 1, 'Muetze: 5 - (2+1) - 1 = 1';
    ASSERT (SELECT stock FROM products WHERE id = 2) = 0, 'Schal: nie unter 0';
    ASSERT (SELECT stock FROM products WHERE id = 3) IS NULL, 'unbegrenzt bleibt unbegrenzt';
    ASSERT (SELECT count(*) FROM order_events) = 1, 'genau ein Engpass';
    ASSERT (SELECT order_id = 101 AND data = '{"items": [{"title": "Schal", "missing": 1}]}' FROM order_events),
           'Engpass nennt Artikel und Fehlmenge';
    RAISE NOTICE 'bestand: alle Pruefungen bestanden';
END;
$$;

-- Die Vorab-Prüfung hätte Bestellung 101 jetzt abgelehnt:
EXECUTE check_availability(101);
