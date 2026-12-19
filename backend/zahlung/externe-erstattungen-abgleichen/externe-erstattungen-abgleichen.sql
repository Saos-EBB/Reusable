/*
 * Extern ausgelöste Erstattungen mit dem eigenen Protokoll abgleichen (SQL-Fassung)
 *
 * Wozu:      Erstattungen entstehen auf zwei Wegen: über die eigene Anwendung und direkt im Dashboard des
 *            Zahlungsanbieters. Der Webhook meldet danach ALLE Erstattungen der Zahlung, auch die eigenen.
 *            Wer die Liste einfach verbucht, zählt eigene Erstattungen doppelt. Hier erkennt das append-only
 *            Protokoll der Bestellung an der Refund-ID, was schon bekannt ist; nur der Rest wird verbucht.
 * Ablauf:    1. Bestellung mit `FOR UPDATE` sperren (wartet auf eine gerade laufende eigene Erstattung).
 *            2. Bekannte Refund-IDs aus dem Protokoll lesen: `data->>'refund_id'` der Events vom Typ 'refunded'.
 *            3. Unbekannte der Reihe nach verbuchen, jeden Betrag auf den noch offenen Rest gekappt.
 *            4. `refunded_cents` und Status setzen, je neue Erstattung ein Event anhängen.
 *            5. Die neu verbuchten zurückgeben; der Aufrufer erzeugt NACH dem Commit je eine Stornorechnung.
 * Herkunft:  eigenes Projekt (privat): backend/src/modules/core/shop/shop-refund.service.ts (applyExternal),
 *            backend/src/modules/core/payment/payment-events.ts (charge.refunded), backend/migrations/007_shop.sql
 * Braucht:   PostgreSQL (geprüft mit 16), keine Erweiterungen.
 * Starten:   createdb ref_demo && psql -v ON_ERROR_STOP=1 -d ref_demo -f externe-erstattungen-abgleichen.sql && dropdb ref_demo
 * Geprüft:   ja, am 2026-11-15 mit psql -v ON_ERROR_STOP=1 -f externe-erstattungen-abgleichen.sql in einer
 *            eigenen Datenbank (PostgreSQL 16); das Warten an der Zeilensperre zeigt die .ts-Fassung
 *
 * Im Original steht die Logik in TypeScript (siehe .ts). Hier dieselbe Regel als eine Funktion in der Datenbank.
 */

CREATE TABLE orders (
    id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    status         text NOT NULL CHECK (status IN ('pending', 'approved', 'partially_refunded', 'refunded')),
    total_cents    integer NOT NULL CHECK (total_cents > 0),
    refunded_cents integer NOT NULL DEFAULT 0,
    -- Die Regel "nie mehr erstattet als bezahlt" zusätzlich in der DB, nicht nur im Code.
    CHECK (refunded_cents BETWEEN 0 AND total_cents)
);

-- Protokoll: eine Zeile pro Zustandsänderung, Einzelheiten als jsonb.
CREATE TABLE order_events (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id   bigint NOT NULL REFERENCES orders (id),
    type       text NOT NULL,
    data       jsonb NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX order_events_order ON order_events (order_id, id);

-- Nur anhängen: das Protokoll ist die Quelle für den Abgleich, also darf niemand es umschreiben.
CREATE FUNCTION order_events_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'order_events ist nur zum Anhaengen';
END $$;
CREATE TRIGGER trg_order_events_append_only BEFORE UPDATE OR DELETE ON order_events
    FOR EACH ROW EXECUTE FUNCTION order_events_append_only();

-- Netz unter dem Seil (im Original nicht vorhanden): dieselbe Refund-ID kann pro Bestellung nur einmal
-- verbucht werden, auch wenn irgendein Codepfad die Sperre vergisst. Ausdrucks-Index auf das jsonb-Feld,
-- nur für Erstattungs-Events.
CREATE UNIQUE INDEX order_events_refund_once
    ON order_events (order_id, (data->>'refund_id')) WHERE type = 'refunded';

-- refunds: jsonb-Array [{"id": "re_…", "amount_cents": 500}, …], so wie der Webhook es liefert.
CREATE FUNCTION apply_external_refunds(p_order_id bigint, p_refunds jsonb)
    RETURNS TABLE (refund_id text, amount_cents integer) LANGUAGE plpgsql AS $$
DECLARE
    o        orders%ROWTYPE;
    r        record;
    booked   integer;
    amount   integer;
BEGIN
    -- 1. Sperre. Eine eigene Erstattung hält dieselbe Sperre über den Aufruf beim Zahlungsanbieter hinweg
    --    und schreibt ihr Event erst am Ende. Der Webhook kommt oft VOR diesem Commit an. Ohne Sperre sähe er
    --    das Event noch nicht, hielte die eigene Erstattung für fremd und zählte sie ein zweites Mal.
    SELECT * INTO o FROM orders WHERE id = p_order_id FOR UPDATE;
    -- Unbekannte Bestellung oder nie abgebucht: nichts zu tun, kein Fehler (sonst stellt der Anbieter
    -- den Webhook tagelang neu zu).
    IF NOT FOUND OR o.status NOT IN ('approved', 'partially_refunded', 'refunded') THEN
        RETURN;
    END IF;

    booked := o.refunded_cents;
    FOR r IN
        SELECT x.id, x.amount_cents
          FROM jsonb_to_recordset(p_refunds) AS x(id text, amount_cents integer)
         -- 2. Bekannte aussortieren. Nach der Sperre gelesen, deshalb vollständig.
         WHERE NOT EXISTS (SELECT 1 FROM order_events e
                            WHERE e.order_id = p_order_id AND e.type = 'refunded' AND e.data->>'refund_id' = x.id)
    LOOP
        -- 3. Kappen: Protokoll und Anbieter können auseinanderlaufen (alte Daten, Rundung, Handarbeit).
        --    Lieber weniger verbuchen als den CHECK reißen und den ganzen Webhook scheitern lassen.
        amount := LEAST(r.amount_cents, o.total_cents - booked);
        CONTINUE WHEN amount <= 0;
        booked := booked + amount;
        INSERT INTO order_events (order_id, type, data)
        VALUES (p_order_id, 'refunded',
                jsonb_build_object('refund_id', r.id, 'amount_cents', amount, 'external', true));
        refund_id := r.id;
        amount_cents := amount;
        RETURN NEXT;
    END LOOP;

    -- 4. Nur schreiben, wenn sich etwas geändert hat (zweite Zustellung desselben Webhooks: nichts).
    IF booked <> o.refunded_cents THEN
        UPDATE orders
           SET refunded_cents = booked,
               status = CASE WHEN booked >= o.total_cents THEN 'refunded' ELSE 'partially_refunded' END
         WHERE id = p_order_id;
    END IF;
END $$;

-- ---------------------------------------------------------------- Demo
INSERT INTO orders (status, total_cents) VALUES ('approved', 5000), ('pending', 3000);

-- Eigene Erstattung über 1000 (so schreibt sie die Anwendung: Betrag + Event in einer Transaktion).
BEGIN;
UPDATE orders SET refunded_cents = 1000, status = 'partially_refunded' WHERE id = 1;
INSERT INTO order_events (order_id, type, data)
VALUES (1, 'refunded', '{"refund_id": "re_own_1", "amount_cents": 1000}');
COMMIT;

DO $$
DECLARE
    n integer;
    o orders%ROWTYPE;
BEGIN
    -- Webhook nach einer Dashboard-Erstattung: Liste enthält die eigene UND die fremde.
    SELECT count(*) INTO n FROM apply_external_refunds(1,
        '[{"id":"re_own_1","amount_cents":1000},{"id":"re_dash_1","amount_cents":1500}]');
    ASSERT n = 1, 'nur die unbekannte Erstattung wird verbucht';
    SELECT * INTO o FROM orders WHERE id = 1;
    ASSERT o.refunded_cents = 2500 AND o.status = 'partially_refunded', 'eigene nicht doppelt gezählt';

    -- Derselbe Webhook noch einmal: nichts.
    SELECT count(*) INTO n FROM apply_external_refunds(1,
        '[{"id":"re_own_1","amount_cents":1000},{"id":"re_dash_1","amount_cents":1500}]');
    ASSERT n = 0, 'doppelte Zustellung ändert nichts';

    -- Zu hoher Betrag wird auf den Rest (2500) gekappt, die Bestellung ist danach ganz erstattet.
    SELECT r.amount_cents INTO n FROM apply_external_refunds(1, '[{"id":"re_dash_2","amount_cents":9999}]') r;
    ASSERT n = 2500, 'gekappt auf den offenen Rest';
    SELECT * INTO o FROM orders WHERE id = 1;
    ASSERT o.refunded_cents = 5000 AND o.status = 'refunded';

    -- Nichts mehr offen: weitere Erstattungen werden nicht verbucht.
    SELECT count(*) INTO n FROM apply_external_refunds(1, '[{"id":"re_dash_3","amount_cents":100}]');
    ASSERT n = 0;

    -- Nicht abgebuchte und unbekannte Bestellungen: still nichts.
    SELECT count(*) INTO n FROM apply_external_refunds(2, '[{"id":"re_x","amount_cents":100}]');
    ASSERT n = 0;
    SELECT count(*) INTO n FROM apply_external_refunds(999, '[{"id":"re_x","amount_cents":100}]');
    ASSERT n = 0;

    SELECT count(*) INTO n FROM order_events WHERE order_id = 1 AND type = 'refunded';
    ASSERT n = 3, 'eine eigene + zwei externe';

    -- Der eindeutige Index fängt eine doppelte Refund-ID ab …
    BEGIN
        INSERT INTO order_events (order_id, type, data) VALUES (1, 'refunded', '{"refund_id": "re_dash_1"}');
        RAISE EXCEPTION 'doppelte Refund-ID wurde angenommen';
    EXCEPTION WHEN unique_violation THEN NULL;
    END;
    -- … und das Protokoll lässt sich nicht ändern.
    BEGIN
        DELETE FROM order_events WHERE order_id = 1;
        RAISE EXCEPTION 'Protokoll wurde gelöscht';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM NOT LIKE '%nur zum Anhaengen%' THEN RAISE; END IF;
    END;
    RAISE NOTICE 'ok: nur unbekannte Erstattungen verbucht, gekappt, idempotent';
END $$;
