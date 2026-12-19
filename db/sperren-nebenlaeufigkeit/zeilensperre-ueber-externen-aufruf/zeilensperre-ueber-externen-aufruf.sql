-- FOR UPDATE über den externen Aufruf halten und Fehler außerhalb protokollieren
-- Wozu:      Zwei Admins erstatten gleichzeitig dieselbe Bestellung. Damit zusammen nie mehr zurückfließt
--            als offen ist, sperrt die Transaktion die Bestellzeile und hält die Sperre, bis der
--            Zahlungsdienst geantwortet hat und der neue Stand geschrieben ist. Scheitert der Dienst,
--            rollt alles zurück; die Fehlerzeile wird danach in einer eigenen Transaktion geschrieben.
-- Ablauf:    1. BEGIN; SELECT ... FOR UPDATE auf die Bestellung (eine zweite Sitzung wartet hier).
--            2. Offenen Betrag aus der gesperrten Zeile rechnen und prüfen.
--            3. Anwendung ruft den Zahlungsdienst auf (in dieser Datei nur als Kommentar markiert).
--            4a. Erfolg: UPDATE Stand + INSERT Protokoll, COMMIT.
--            4b. Fehler: ROLLBACK, DANACH INSERT der Fehlerzeile (eigene Transaktion).
-- Herkunft:  eigenes Projekt (privat): backend/src/modules/core/shop/shop-refund.service.ts (refund)
-- Braucht:   PostgreSQL (geprüft mit 16), sonst nichts.
-- Starten:   createdb ref_demo && psql -v ON_ERROR_STOP=1 -d ref_demo -f zeilensperre-ueber-externen-aufruf.sql
-- Geprüft:   ja, am 2026-11-15 mit psql -v ON_ERROR_STOP=1 -f (PostgreSQL 16, eigene Datenbank; eine Sitzung,
--            das Warten der zweiten Sitzung zeigt die .ts-Fassung daneben)

CREATE TABLE orders (
    id             int PRIMARY KEY,
    total_cents    int NOT NULL,
    -- Letztes Netz: selbst wenn die Anwendung die Sperre vergisst, kann nie mehr erstattet sein als bezahlt.
    refunded_cents int NOT NULL DEFAULT 0 CHECK (refunded_cents BETWEEN 0 AND total_cents),
    status         text NOT NULL DEFAULT 'paid',
    payment_ref    text NOT NULL
);
CREATE TABLE order_events (
    id         bigserial PRIMARY KEY,
    order_id   int NOT NULL REFERENCES orders,
    type       text NOT NULL,
    data       jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO orders (id, total_cents, payment_ref) VALUES (1, 5000, 'pay_demo_1');

-- ---------------------------------------------------------------- Erfolgsfall: 30 € von 50 €
BEGIN;
-- Ohne FOR UPDATE läsen zwei Sitzungen denselben Stand und beide hielten 50 € für offen.
-- Mit FOR UPDATE wartet die zweite, bis die erste fertig ist, und liest dann den neuen Stand.
SELECT total_cents - refunded_cents AS left_cents, payment_ref FROM orders WHERE id = 1 FOR UPDATE;

-- >>> Hier ruft die Anwendung den Zahlungsdienst auf, die Sperre bleibt währenddessen bestehen.
--     Idempotenz-Schlüssel aus dem Stand VORHER bilden (z. B. 'refund-1-0-3000'): eine Wiederholung
--     nach einem Absturz zwischen Aufruf und COMMIT erstattet dann beim Dienst nicht doppelt.

UPDATE orders
   SET refunded_cents = refunded_cents + 3000,
       status = CASE WHEN refunded_cents + 3000 = total_cents THEN 'refunded' ELSE 'partially_refunded' END
 WHERE id = 1;
INSERT INTO order_events (order_id, type, data)
VALUES (1, 'refunded', '{"amount_cents": 3000, "refund_id": "re_demo_1"}');
COMMIT;

-- ---------------------------------------------------------------- Fehlerfall: Dienst lehnt ab
BEGIN;
SELECT total_cents - refunded_cents AS left_cents FROM orders WHERE id = 1 FOR UPDATE;
-- Falle: Eine Fehlerzeile, die man HIER einfügt, verschwindet mit dem ROLLBACK wieder.
INSERT INTO order_events (order_id, type, data) VALUES (1, 'payment_error', '{"message": "lost on rollback"}');
-- >>> Zahlungsdienst antwortet mit Fehler.
ROLLBACK;

-- Richtig: erst nach dem ROLLBACK schreiben (in der Anwendung über eine eigene Verbindung im catch).
INSERT INTO order_events (order_id, type, data)
VALUES (1, 'payment_error', '{"action": "refund", "message": "card network down"}');

-- ---------------------------------------------------------------- Prüfungen
DO $$
BEGIN
    ASSERT (SELECT refunded_cents = 3000 AND status = 'partially_refunded' FROM orders WHERE id = 1),
        'Stand nach Erfolgsfall falsch';
    ASSERT (SELECT count(*) = 1 FROM order_events WHERE type = 'refunded');
    ASSERT (SELECT count(*) = 0 FROM order_events WHERE data->>'message' = 'lost on rollback'),
        'Zeile aus der zurückgerollten Transaktion darf nicht da sein';
    ASSERT (SELECT count(*) = 1 FROM order_events WHERE type = 'payment_error' AND data->>'message' = 'card network down');
    -- Die CHECK-Bedingung fängt eine Übererstattung auch ohne Sperre ab.
    BEGIN
        UPDATE orders SET refunded_cents = refunded_cents + 3000 WHERE id = 1;
        RAISE EXCEPTION 'CHECK hätte greifen müssen';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    RAISE NOTICE 'zeilensperre: alle Pruefungen bestanden';
END $$;
