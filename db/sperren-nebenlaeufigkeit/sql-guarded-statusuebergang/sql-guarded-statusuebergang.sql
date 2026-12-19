-- Statusübergang im SQL absichern: UPDATE ... WHERE status = erwartet
-- Wozu:      "Status lesen, prüfen, schreiben" ist ein Rennen: Admin A nimmt an, Admin B lehnt im selben
--            Moment ab, der Cron lässt gleichzeitig verfallen. Steht der erwartete Ausgangsstatus im
--            WHERE des UPDATE, gewinnt genau einer; alle anderen treffen keine Zeile.
-- Ablauf:    1. UPDATE t SET status = neu WHERE id = $1 AND status = erwartet RETURNING ...
--            2. Zeile zurück: gewonnen, Folgeaktionen (Event, Mail) in derselben Transaktion ausführen.
--            3. Keine Zeile: jemand war schneller. Mensch bekommt 409, Cron tut einfach nichts.
--            4. Gleiches Muster für Fristen: SET deadline = NULL WHERE deadline <= now() löst sie genau einmal ein.
-- Herkunft:  eigenes Projekt (privat): backend/src/modules/core/shop/shop-orders-admin.service.ts (decide), shop-follow-up.service.ts,
--            YourBrand: backend/src/modules/(intern)/(intern) (claimExpiredMoveDeadline)
-- Braucht:   PostgreSQL (geprüft mit 16), sonst nichts.
-- Starten:   createdb ref_demo && psql -v ON_ERROR_STOP=1 -d ref_demo -f sql-guarded-statusuebergang.sql
-- Geprüft:   ja, am 2026-11-15 mit psql -v ON_ERROR_STOP=1 -f (PostgreSQL 16, eigene Datenbank; eine Sitzung,
--            gleichzeitige Entscheidungen zeigt die .ts-Datei)

CREATE TABLE orders (
    id            int PRIMARY KEY,
    status        text NOT NULL DEFAULT 'held'
                  CHECK (status IN ('held', 'approved', 'rejected', 'expired')),
    decided_by    int,
    decided_at    timestamptz,
    decision_note text,
    held_until    timestamptz
);
CREATE TABLE order_events (
    id bigserial PRIMARY KEY, order_id int NOT NULL REFERENCES orders(id), actor_id int, type text NOT NULL
);

-- Warum das ohne explizite Sperre reicht: ein UPDATE sperrt die Zeile, die es ändert. Ein zweites
-- UPDATE auf dieselbe Zeile wartet auf das Commit des ersten und prüft sein WHERE dann gegen die
-- NEUE Zeilenversion (READ COMMITTED, der Standard). Dort steht nicht mehr 'held', also 0 Zeilen.
-- Unter REPEATABLE READ/SERIALIZABLE bekäme der Verlierer stattdessen einen Serialisierungsfehler.

-- Entscheidung eines Menschen: $1 id, $2 neuer Status, $3 Admin, $4 Notiz, $5 erwarteter Ausgangsstatus
PREPARE decide(int, text, int, text, text) AS
    WITH updated AS (
        UPDATE orders
           SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4
         WHERE id = $1 AND status = $5
        RETURNING id, status)
    -- Event nur, wenn das UPDATE getroffen hat; beides in einem Statement und damit atomar.
    INSERT INTO order_events (order_id, actor_id, type)
    SELECT id, $3, status FROM updated
    RETURNING order_id;                 -- 0 Zeilen = jemand anderes hat schon entschieden

-- Cron: abgelaufene Reservierungen verfallen lassen. Hat ein Admin inzwischen entschieden, trifft
-- das UPDATE nichts mehr und seine Entscheidung bleibt. Kein vorheriges SELECT nötig.
PREPARE expire_held AS
    WITH updated AS (
        UPDATE orders SET status = 'expired'
         WHERE status = 'held' AND held_until <= now()
        RETURNING id)
    INSERT INTO order_events (order_id, type) SELECT id, 'expired' FROM updated
    RETURNING order_id;

-- Frist genau einmal einlösen (Timer auf mehreren Instanzen + Minuten-Cron als Auffangnetz):
-- wer die Zeile trifft, führt die Folgeaktion aus; ein veralteter Timer trifft nichts.
CREATE TABLE games (
    id               int PRIMARY KEY,
    move_deadline_at timestamptz
);
PREPARE claim_deadline(int) AS
    UPDATE games SET move_deadline_at = NULL
     WHERE id = $1 AND move_deadline_at IS NOT NULL AND move_deadline_at <= now()
    RETURNING id;


-- ───────────────────────────── Demo mit Prüfungen ─────────────────────────────
INSERT INTO orders (id, held_until) VALUES
    (1, now() + interval '1 day'), (2, now() - interval '1 hour'), (3, now() - interval '1 hour');
INSERT INTO games VALUES (1, now() - interval '1 second'), (2, now() + interval '1 hour');

EXECUTE decide(1, 'approved', 7, NULL, 'held');            -- 1 Zeile: gewonnen
EXECUTE decide(1, 'rejected', 8, 'zu spät', 'held');       -- 0 Zeilen: schon entschieden
EXECUTE decide(2, 'approved', 7, NULL, 'held');            -- Admin entscheidet Nr. 2 kurz vor dem Cron
EXECUTE expire_held;                                       -- trifft nur noch Nr. 3
EXECUTE claim_deadline(1);                                 -- 1 Zeile
EXECUTE claim_deadline(1);                                 -- 0 Zeilen: schon eingelöst
EXECUTE claim_deadline(2);                                 -- 0 Zeilen: noch nicht fällig

DO $$
BEGIN
    ASSERT (SELECT (status, decided_by) = ('approved', 7) FROM orders WHERE id = 1), 'erste Entscheidung bleibt';
    ASSERT (SELECT status FROM orders WHERE id = 2) = 'approved', 'Cron ueberschreibt den Admin nicht';
    ASSERT (SELECT status FROM orders WHERE id = 3) = 'expired';
    ASSERT (SELECT array_agg(order_id || ':' || type ORDER BY id) FROM order_events)
           = ARRAY['1:approved', '2:approved', '3:expired'], 'ein Event pro wirksamem Wechsel';
    ASSERT (SELECT move_deadline_at IS NULL FROM games WHERE id = 1);
    ASSERT (SELECT move_deadline_at IS NOT NULL FROM games WHERE id = 2);
    RAISE NOTICE 'statusuebergang: alle Pruefungen bestanden';
END;
$$;
