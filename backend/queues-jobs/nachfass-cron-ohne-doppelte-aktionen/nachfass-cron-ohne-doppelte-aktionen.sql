-- Nachfass-Cron für Fristen: "nur einmal" und "nicht zu oft" direkt in SQL
--
-- Wozu:      Ein Job läuft jede Minute und sorgt dafür, dass keine Frist verpasst wird: vor Ablauf einmal
--            erinnern, nach Ablauf verfallen lassen, überfällige Fälle wiederholt melden. Weil er jede
--            Minute dieselben Zeilen sieht, muss jede Anweisung selbst dafür sorgen, dass sie nur
--            einmal (oder nur alle x Minuten) etwas auslöst. Das geht ohne Zusatzspalten und ohne
--            "erst lesen, dann schreiben".
-- Ablauf:    1. Einmal erinnern: INSERT … SELECT … WHERE NOT EXISTS … RETURNING. Die Anweisung schreibt
--               den Merker ins Protokoll und liefert zugleich die IDs, für die jetzt zu erinnern ist.
--            2. Verfallen lassen: fällige Zeilen mit LIMIT holen, je Zeile bedingtes UPDATE
--               (WHERE status = 'held'). Hat inzwischen ein Mensch entschieden, trifft es 0 Zeilen.
--            3. Fehler nur einmal protokollieren: INSERT … SELECT … WHERE NOT EXISTS.
--            4. Wiederholte Alarme drosseln: UPDATE … SET last_alert_at = now() WHERE last_alert_at
--               älter als das Intervall der Priorität … RETURNING.
-- Herkunft:  eigenes Projekt (privat): backend/src/modules/core/shop/shop-follow-up.service.ts, backend/migrations/007_shop.sql;
--            YourBrand: backend/src/modules/core/shop/shop-follow-up.service.ts
-- Braucht:   PostgreSQL 13+, geprüft mit 16
-- Starten:   createdb ref_demo && psql -v ON_ERROR_STOP=1 -d ref_demo -f nachfass-cron-ohne-doppelte-aktionen.sql
-- Geprüft:   ja, am 2026-11-15 mit psql -q -v ON_ERROR_STOP=1 -f nachfass-cron-ohne-doppelte-aktionen.sql (PostgreSQL 16)
--
-- Fallstricke:
-- - "Lesen, dann in der Anwendung entscheiden, dann schreiben" ist bei zwei gleichzeitigen Läufen ein
--   Wettlauf. Bedingung und Schreiben gehören in dieselbe Anweisung; RETURNING sagt, was passiert ist.
-- - NOT EXISTS schützt nicht gegen zwei Transaktionen, die exakt gleichzeitig einfügen. Wer das hart
--   braucht, legt zusätzlich einen partiellen Unique-Index an (unten gezeigt) und schreibt
--   ON CONFLICT DO NOTHING.
-- - Das LIMIT begrenzt die Arbeit pro Lauf. Der Rest kommt in der nächsten Minute dran.
-- - Der Job-Code dazu (Überlappschutz, externer Dienst) steht in nachfass-cron-ohne-doppelte-aktionen.ts.

CREATE TABLE orders (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    status     text NOT NULL,          -- 'held' = wartet auf die Entscheidung eines Menschen
    decide_by  timestamptz NOT NULL    -- Frist für diese Entscheidung
);
-- Partieller Index: der Cron fragt jede Minute nur nach wartenden Bestellungen, der Index bleibt klein.
CREATE INDEX idx_orders_held ON orders (decide_by) WHERE status = 'held';

-- Protokoll, nur zum Anhängen. Es ist zugleich das Gedächtnis des Crons ("schon erinnert").
CREATE TABLE order_events (
    id         bigserial PRIMARY KEY,
    order_id   uuid NOT NULL REFERENCES orders(id),
    type       text NOT NULL,
    data       jsonb NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT now()
);
-- Harte Absicherung für "eine Erinnerung je Bestellung", falls zwei Instanzen gleichzeitig laufen.
CREATE UNIQUE INDEX uq_order_reminder ON order_events (order_id) WHERE type = 'reminder';

CREATE TABLE cases (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    status        text NOT NULL,       -- 'open' = das Team ist dran
    priority      text NOT NULL,       -- 'urgent' | 'high' | 'normal'
    due_at        timestamptz NOT NULL,
    last_alert_at timestamptz
);

-- ---------------------------------------------------------------------------------------------
-- Demo-Daten
-- ---------------------------------------------------------------------------------------------
INSERT INTO orders (id, status, decide_by) VALUES
    ('00000000-0000-0000-0000-00000000000a', 'held', now() + interval '20 minutes'),  -- Frist naht
    ('00000000-0000-0000-0000-00000000000b', 'held', now() + interval '3 hours'),     -- noch Zeit
    ('00000000-0000-0000-0000-00000000000c', 'held', now() - interval '1 minute'),    -- abgelaufen
    ('00000000-0000-0000-0000-00000000000d', 'held', now() - interval '2 minutes');   -- abgelaufen
INSERT INTO cases (id, status, priority, due_at, last_alert_at) VALUES
    ('00000000-0000-0000-0000-0000000000c1', 'open', 'urgent', now() - interval '1 hour', now() - interval '40 minutes'),
    ('00000000-0000-0000-0000-0000000000c2', 'open', 'normal', now() - interval '1 hour', now() - interval '40 minutes'),
    ('00000000-0000-0000-0000-0000000000c3', 'open', 'normal', now() - interval '1 hour', NULL),
    ('00000000-0000-0000-0000-0000000000c4', 'closed', 'urgent', now() - interval '1 hour', NULL);

-- ---------------------------------------------------------------------------------------------
-- 1. Einmal erinnern (30 Minuten vor der Frist)
-- ---------------------------------------------------------------------------------------------
-- Als Funktion, damit die Demo sie zweimal aufrufen kann. Im Job steht nur die Anweisung.
CREATE FUNCTION remind_once() RETURNS SETOF uuid LANGUAGE sql AS $$
    INSERT INTO order_events (order_id, type)
    SELECT o.id, 'reminder' FROM orders o
     WHERE o.status = 'held'
       AND o.decide_by > now() AND o.decide_by <= now() + interval '30 minutes'
       AND NOT EXISTS (SELECT 1 FROM order_events e WHERE e.order_id = o.id AND e.type = 'reminder')
    ON CONFLICT DO NOTHING
    RETURNING order_id   -- genau diese Bestellungen bekommen jetzt einen Alarm
$$;

-- ---------------------------------------------------------------------------------------------
-- 2. Verfallen lassen, aber eine menschliche Entscheidung nie überschreiben
-- ---------------------------------------------------------------------------------------------
-- Schritt a: fällige holen, älteste zuerst, gedeckelt.
--   SELECT id FROM orders WHERE status = 'held' AND decide_by <= now() ORDER BY decide_by LIMIT 20;
-- Schritt b: je Bestellung erst den externen Dienst (Reservierung aufheben), dann:
CREATE FUNCTION expire_order(p_id uuid) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
    UPDATE orders SET status = 'expired' WHERE id = p_id AND status = 'held';
    IF NOT FOUND THEN
        RETURN false;  -- jemand war schneller (angenommen/abgelehnt): seine Entscheidung bleibt
    END IF;
    INSERT INTO order_events (order_id, type) VALUES (p_id, 'expired');  -- gleiche Transaktion
    RETURN true;       -- nur dann Käufer und Team benachrichtigen
END $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Fehler des externen Dienstes nur einmal protokollieren
-- ---------------------------------------------------------------------------------------------
-- Die Bestellung bleibt 'held' und wird jede Minute neu versucht. Ohne die Bedingung stünde
-- derselbe Fehler nach einer Stunde 60-mal im Protokoll.
CREATE FUNCTION log_error_once(p_id uuid, p_message text) RETURNS void LANGUAGE sql AS $$
    INSERT INTO order_events (order_id, type, data)
    SELECT p_id, 'provider_error', jsonb_build_object('action', 'expire', 'message', p_message)
     WHERE NOT EXISTS (SELECT 1 FROM order_events
                        WHERE order_id = p_id AND type = 'provider_error' AND data->>'action' = 'expire')
$$;

-- ---------------------------------------------------------------------------------------------
-- 4. Überfällige Fälle melden, je nach Priorität unterschiedlich oft
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION alert_overdue() RETURNS SETOF uuid LANGUAGE sql AS $$
    UPDATE cases SET last_alert_at = now()
     WHERE status = 'open' AND due_at < now()
       AND (last_alert_at IS NULL OR last_alert_at < now() -
            CASE priority WHEN 'urgent' THEN interval '30 minutes'
                          WHEN 'high'   THEN interval '2 hours'
                          ELSE               interval '4 hours' END)
    RETURNING id   -- das UPDATE ist zugleich die Drossel: wer hier zurückkommt, wird gemeldet
$$;

-- ---------------------------------------------------------------------------------------------
-- Prüfungen: jeder Schritt zweimal, wie zwei Cron-Läufe hintereinander
-- ---------------------------------------------------------------------------------------------
DO $$
BEGIN
    ASSERT (SELECT array_agg(r) FROM remind_once() r) = ARRAY['00000000-0000-0000-0000-00000000000a'::uuid],
           'erster Lauf erinnert genau die Bestellung kurz vor der Frist';
    ASSERT (SELECT count(*) FROM remind_once()) = 0, 'zweiter Lauf erinnert nicht noch einmal';

    ASSERT (SELECT array_agg(id ORDER BY decide_by) FROM
              (SELECT id, decide_by FROM orders WHERE status = 'held' AND decide_by <= now() ORDER BY decide_by LIMIT 1) x)
           = ARRAY['00000000-0000-0000-0000-00000000000d'::uuid], 'Batch-Limit: älteste zuerst';

    ASSERT expire_order('00000000-0000-0000-0000-00000000000d'), 'wartende Bestellung verfällt';
    ASSERT NOT expire_order('00000000-0000-0000-0000-00000000000d'), 'zweiter Versuch ändert nichts';
    UPDATE orders SET status = 'approved' WHERE id = '00000000-0000-0000-0000-00000000000c';  -- ein Mensch entscheidet
    ASSERT NOT expire_order('00000000-0000-0000-0000-00000000000c'), 'menschliche Entscheidung bleibt';
    ASSERT (SELECT status FROM orders WHERE id = '00000000-0000-0000-0000-00000000000c') = 'approved';
    ASSERT (SELECT count(*) FROM order_events WHERE type = 'expired') = 1;

    PERFORM log_error_once('00000000-0000-0000-0000-00000000000b', 'timeout');
    PERFORM log_error_once('00000000-0000-0000-0000-00000000000b', 'timeout');
    ASSERT (SELECT count(*) FROM order_events WHERE type = 'provider_error') = 1, 'Fehler steht nur einmal im Protokoll';

    -- c1: dringend, letzter Alarm vor 40 min → wieder dran. c2: normal, 40 min → noch nicht.
    -- c3: nie gemeldet → dran. c4: geschlossen → nie.
    ASSERT (SELECT array_agg(a ORDER BY a) FROM alert_overdue() a) =
           ARRAY['00000000-0000-0000-0000-0000000000c1'::uuid, '00000000-0000-0000-0000-0000000000c3'::uuid];
    ASSERT (SELECT count(*) FROM alert_overdue()) = 0, 'direkt danach ist Ruhe';

    RAISE NOTICE 'ok: alle Pruefungen bestanden';
END $$;
