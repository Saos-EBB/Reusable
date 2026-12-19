-- Durchschnitt und Anzahl per Trigger mitführen
-- Wozu:      "Sortiere Produkte nach Bewertung" soll über einen Index laufen, nicht über ein avg()/count()
--            pro Produkt bei jeder Anfrage. Darum stehen rating_avg und rating_count am Produkt, und ein
--            Trigger auf der Bewertungstabelle hält sie aktuell, egal wer die Bewertung schreibt.
-- Ablauf:    1. Produkt bekommt die Spalten rating_avg und rating_count (Standard 0).
--            2. AFTER INSERT OR UPDATE OF rating OR DELETE auf reviews ruft die Triggerfunktion.
--            3. Die Funktion rechnet avg und count für das betroffene Produkt neu und schreibt beides.
--            4. Die Anwendung speichert Bewertungen per Upsert (eine pro Käufer und Produkt).
-- Herkunft:  eigenes Projekt (privat): backend/migrations/007_shop.sql (shop_refresh_rating),
--            Upsert in backend/src/modules/core/shop/shop.service.ts
-- Braucht:   PostgreSQL (geprüft mit 16), sonst nichts.
-- Starten:   createdb ref_demo && psql -v ON_ERROR_STOP=1 -d ref_demo -f denormalisierter-aggregatwert-per-trigger.sql
-- Frische DB: Nur auf frischer Wegwerf-DB einspielen (nicht idempotent): zweiter Lauf scheitert mit 'products_pkey'. Vor jedem Lauf dropdb/createdb.
-- Geprüft:   ja, am 2026-11-15 mit psql -v ON_ERROR_STOP=1 -f (PostgreSQL 16, eigene Datenbank)

CREATE TABLE IF NOT EXISTS products (
    id           int PRIMARY KEY,
    title        text NOT NULL,
    rating_avg   numeric(2,1) NOT NULL DEFAULT 0,
    rating_count int NOT NULL DEFAULT 0
);
-- Dafür das Ganze: Sortierung/Filter nach Bewertung über einen Index.
CREATE INDEX IF NOT EXISTS idx_products_rating ON products (rating_avg DESC);

CREATE TABLE IF NOT EXISTS reviews (
    product_id int NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    user_id    int NOT NULL,
    rating     smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
    body       text,
    updated_at timestamptz NOT NULL DEFAULT now(),
    -- Zusammengesetzter Primärschlüssel = "eine Bewertung pro Käufer und Produkt" und zugleich das
    -- Konfliktziel für den Upsert weiter unten.
    PRIMARY KEY (product_id, user_id)
);

CREATE OR REPLACE FUNCTION refresh_product_rating() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    -- Neu berechnen statt hoch-/runterzählen: bleibt richtig, auch wenn einmal etwas am Trigger
    -- vorbei geändert wurde, und braucht keine Sonderfälle für "Bewertung von 3 auf 5 geändert".
    -- Bei INSERT gibt es nur NEW, bei DELETE nur OLD (das jeweils andere ist NULL).
    -- Zeilensperre des UPDATE auf das Produkt reiht parallele Bewertungen desselben Produkts ein;
    -- unter READ COMMITTED sieht die spätere Transaktion danach den Stand der früheren.
    UPDATE products p
       SET rating_avg   = COALESCE((SELECT round(avg(r.rating), 1) FROM reviews r WHERE r.product_id = p.id), 0),
           rating_count = (SELECT count(*) FROM reviews r WHERE r.product_id = p.id)
     WHERE p.id IN (NEW.product_id, OLD.product_id);
    -- Rückgabewert eines AFTER-Zeilen-Triggers wird ignoriert; NULL ist die Konvention.
    RETURN NULL;
END;
$$;
-- Hinweis zum Original: dort steht COALESCE(NEW.product_id, OLD.product_id). Das reicht, solange
-- product_id nie geändert wird. "IN (NEW..., OLD...)" deckt zusätzlich den Fall ab, dass eine
-- Bewertung auf ein anderes Produkt umgehängt wird (dann müssen beide neu gerechnet werden).

DROP TRIGGER IF EXISTS trg_reviews_rating ON reviews;
CREATE TRIGGER trg_reviews_rating
    -- "UPDATE OF rating, product_id": Textänderungen an der Bewertung lösen keine Neuberechnung aus.
    AFTER INSERT OR UPDATE OF rating, product_id OR DELETE ON reviews
    FOR EACH ROW EXECUTE FUNCTION refresh_product_rating();

-- Fallstricke:
-- - Pro geänderter Zeile ein UPDATE auf products. Für Massenimporte den Trigger abschalten und einmal
--   am Ende für alle Produkte neu rechnen, oder einen Statement-Trigger mit Transition Tables nehmen.
-- - TRUNCATE reviews feuert keine Zeilen-Trigger; danach selbst auf 0 setzen.
-- - Bestandsdaten: beim Einführen des Triggers einmal alle Produkte neu berechnen (siehe Demo-Ende).


-- ───────────────────────────── Demo mit Prüfungen ─────────────────────────────
INSERT INTO products (id, title) VALUES (1, 'Mütze'), (2, 'Schal');

-- Upsert, wie ihn die Anwendung schickt ($1..$4 = product_id, user_id, rating, body):
PREPARE save_review(int, int, smallint, text) AS
    INSERT INTO reviews (product_id, user_id, rating, body) VALUES ($1, $2, $3, $4)
    ON CONFLICT (product_id, user_id)
    DO UPDATE SET rating = EXCLUDED.rating, body = EXCLUDED.body, updated_at = now();

EXECUTE save_review(1, 100, 5, 'top');
EXECUTE save_review(1, 101, 4, NULL);
EXECUTE save_review(1, 102, 4, NULL);

DO $$
BEGIN
    ASSERT (SELECT (rating_avg, rating_count) = (4.3, 3) FROM products WHERE id = 1), 'nach drei Bewertungen: 4.3 / 3';
END;
$$;

EXECUTE save_review(1, 100, 1, 'doch nicht');          -- gleiche Person: Upsert -> UPDATE OF rating
DELETE FROM reviews WHERE product_id = 1 AND user_id = 102;
UPDATE reviews SET product_id = 2 WHERE product_id = 1 AND user_id = 101;  -- umhängen: beide Produkte neu

DO $$
BEGIN
    ASSERT (SELECT (rating_avg, rating_count) = (1.0, 1) FROM products WHERE id = 1), 'Produkt 1: nur noch die 1';
    ASSERT (SELECT (rating_avg, rating_count) = (4.0, 1) FROM products WHERE id = 2), 'Produkt 2: die umgehaengte 4';
    DELETE FROM reviews;
    ASSERT (SELECT bool_and(rating_avg = 0 AND rating_count = 0) FROM products), 'ohne Bewertungen: 0 / 0 statt NULL';
    RAISE NOTICE 'aggregat-trigger: alle Pruefungen bestanden';
END;
$$;

-- Einmaliger Abgleich für Altbestand oder nach einem Import ohne Trigger:
UPDATE products p
   SET rating_avg   = COALESCE((SELECT round(avg(r.rating), 1) FROM reviews r WHERE r.product_id = p.id), 0),
       rating_count = (SELECT count(*) FROM reviews r WHERE r.product_id = p.id);
