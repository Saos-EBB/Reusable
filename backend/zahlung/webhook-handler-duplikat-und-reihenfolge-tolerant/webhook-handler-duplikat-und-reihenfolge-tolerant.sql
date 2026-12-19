/*
 * Event-Handler, die doppelte und vertauschte Zustellung aushalten (SQL-Fassung)
 *
 * Wozu:      Webhooks kommen "mindestens einmal" und ohne garantierte Reihenfolge. Jede Verarbeitung muss
 *            deshalb vom AKTUELLEN Zustand der Bestellung ausgehen, nicht von der Annahme, welches Event zuletzt
 *            kam: sperren, Status prüfen, nur beim passenden Ausgangsstatus etwas tun. Der alte Status geht an
 *            den Aufrufer zurück, damit Mail und Alarm nur beim echten Übergang ausgelöst werden.
 * Ablauf:    1. `SELECT … FOR UPDATE` auf die Bestellung (zwei gleichzeitige Zustellungen laufen nacheinander).
 *            2. Keine Zeile oder Status nicht in der erwarteten Menge -> NULL zurück, nichts ändern.
 *            3. Sonst Status setzen, Event anhängen, alten Status zurückgeben.
 *            4. Dinge mit eigener ID vom Anbieter (Dispute) zusätzlich über UNIQUE + ON CONFLICT DO NOTHING.
 * Herkunft:  eigenes Projekt (privat): backend/src/modules/core/shop/shop-payment-events.service.ts (close),
 *            shop-intake.service.ts (onAuthorized), shop-cases.service.ts (openDispute, stripe_dispute_id UNIQUE)
 * Braucht:   PostgreSQL (geprüft mit 16), keine Erweiterungen.
 * Starten:   createdb ref_demo && psql -v ON_ERROR_STOP=1 -d ref_demo -f webhook-handler-duplikat-und-reihenfolge-tolerant.sql && dropdb ref_demo
 * Geprüft:   ja, am 2026-11-15 mit psql -v ON_ERROR_STOP=1 -f … in einer eigenen Datenbank (PostgreSQL 16);
 *            echte Gleichzeitigkeit zeigt die .ts-Fassung
 */

CREATE TABLE orders (
    id         bigint PRIMARY KEY,
    status     text NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending', 'authorized', 'held', 'approved', 'cancelled', 'expired')),
    payment_id text
);
CREATE TABLE order_events (
    id       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id bigint NOT NULL REFERENCES orders (id),
    type     text NOT NULL,
    data     jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE cases (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id   bigint NOT NULL REFERENCES orders (id),
    -- Die ID des Anbieters als natürlicher Schlüssel: dieselbe Rückbuchung kann nur einen Fall erzeugen.
    dispute_id text UNIQUE,
    reason     text NOT NULL
);

-- "Reservierung steht": nur aus pending. Gibt true zurück, wenn DIESER Aufruf den Übergang gemacht hat.
CREATE FUNCTION order_authorized(p_order_id bigint, p_payment_id text) RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE
    s text;
BEGIN
    SELECT status INTO s FROM orders WHERE id = p_order_id FOR UPDATE;
    -- NOT FOUND: unbekannte Bestellung (anderes System, gelöschte Testdaten). Kein Fehler.
    -- <> 'pending': zweite Zustellung, oder die Bestellung wurde inzwischen geschlossen (Event kam zu spät).
    IF NOT FOUND OR s <> 'pending' THEN
        RETURN false;
    END IF;
    UPDATE orders SET status = 'authorized', payment_id = p_payment_id WHERE id = p_order_id;
    INSERT INTO order_events (order_id, type, data)
    VALUES (p_order_id, 'authorized', jsonb_build_object('payment_id', p_payment_id));
    RETURN true;
END $$;

-- Schließen aus mehreren möglichen Ausgangsstatus. Rückgabe: der ALTE Status oder NULL (nichts getan).
CREATE FUNCTION order_close(p_order_id bigint, p_from text[], p_to text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
    s      text;
    target text;
BEGIN
    SELECT status INTO s FROM orders WHERE id = p_order_id FOR UPDATE;
    IF NOT FOUND OR NOT (s = ANY (p_from)) THEN
        RETURN NULL;
    END IF;
    -- Wer nie bezahlt hat, hat abgebrochen, egal welches Event es meldet. 'expired' heißt: es war Geld
    -- reserviert und die Reservierung ist verfallen. Das unterscheidet später Statistik und Kundenmail.
    target := CASE WHEN s = 'pending' THEN 'cancelled' ELSE p_to END;
    UPDATE orders SET status = target WHERE id = p_order_id;
    INSERT INTO order_events (order_id, type, data) VALUES (p_order_id, target, '{"by": "provider"}');
    RETURN s;
END $$;

-- Rückbuchung: genau ein Fall pro Dispute-ID. Rückgabe: ID des NEUEN Falls oder NULL (gab es schon).
-- ON CONFLICT statt "erst SELECT, dann INSERT": zwischen den beiden könnte die zweite Zustellung einfügen.
CREATE FUNCTION dispute_open(p_order_id bigint, p_dispute_id text, p_reason text) RETURNS bigint LANGUAGE sql AS $$
    INSERT INTO cases (order_id, dispute_id, reason)
    SELECT p_order_id, p_dispute_id, p_reason
     WHERE EXISTS (SELECT 1 FROM orders WHERE id = p_order_id)   -- unbekannte Bestellung: nichts, kein FK-Fehler
    ON CONFLICT (dispute_id) DO NOTHING
    RETURNING id;
$$;

-- ---------------------------------------------------------------- Demo
INSERT INTO orders (id) VALUES (1), (2), (3);

DO $$
DECLARE
    n integer;
BEGIN
    -- Doppelt zugestellt: nur der erste Aufruf meldet den Übergang.
    ASSERT order_authorized(1, 'pi_1') = true;
    ASSERT order_authorized(1, 'pi_1') = false;
    ASSERT order_authorized(99, 'pi_x') = false, 'unbekannte Bestellung ist kein Fehler';

    -- canceled nach authorized: alter Status kommt zurück, beim zweiten Mal NULL.
    ASSERT order_close(1, ARRAY['pending', 'authorized', 'held'], 'expired') = 'authorized';
    ASSERT order_close(1, ARRAY['pending', 'authorized', 'held'], 'expired') IS NULL;
    ASSERT (SELECT status FROM orders WHERE id = 1) = 'expired';

    -- Vertauscht: canceled trifft vor authorized ein. pending wird immer zu cancelled …
    ASSERT order_close(2, ARRAY['pending', 'authorized', 'held'], 'expired') = 'pending';
    ASSERT (SELECT status FROM orders WHERE id = 2) = 'cancelled';
    -- … und das verspätete authorized belebt die Bestellung nicht wieder.
    ASSERT order_authorized(2, 'pi_2') = false;
    ASSERT (SELECT status FROM orders WHERE id = 2) = 'cancelled';

    -- checkout_expired darf nur pending schließen: eine schon reservierte Bestellung bleibt.
    ASSERT order_authorized(3, 'pi_3');
    ASSERT order_close(3, ARRAY['pending'], 'cancelled') IS NULL;
    ASSERT (SELECT status FROM orders WHERE id = 3) = 'authorized';

    -- Dispute: einmal pro ID.
    ASSERT dispute_open(3, 'dp_1', 'fraudulent') IS NOT NULL;
    ASSERT dispute_open(3, 'dp_1', 'fraudulent') IS NULL;
    ASSERT dispute_open(99, 'dp_2', 'fraudulent') IS NULL;
    SELECT count(*) INTO n FROM cases;
    ASSERT n = 1;

    -- Jeder echte Übergang hat genau ein Protokoll-Event.
    SELECT count(*) INTO n FROM order_events;
    ASSERT n = 4, format('4 Events erwartet, %s gefunden', n);
    RAISE NOTICE 'ok: Duplikate und vertauschte Reihenfolge ändern nichts';
END $$;
