-- Geschäftsregeln als CHECK-, partielle Unique- und EXCLUDE-Constraints
-- Wozu:      Regeln, die nie verletzt sein dürfen, stehen in der Tabelle statt nur im Anwendungscode.
--            Dann gelten sie auch für Skripte, Migrationen, zweite Dienste und vergessene Code-Pfade.
-- Ablauf:    1. Wertelisten und Summen als CHECK.
--            2. "Wenn A, dann B" als  CHECK (NOT A OR B),  "A genau dann, wenn B" als  CHECK ((A) = (B)).
--            3. "Höchstens eine Zeile mit Eigenschaft X" als partieller Unique-Index.
--            4. "Höchstens eine offene Anfrage pro Paar" als EXCLUDE-Constraint mit WHERE.
--            5. Sortiertes Paar (a < b), damit (1,2) und (2,1) dieselbe Zeile sind.
-- Herkunft:  eigenes Projekt (privat): backend/migrations/007_shop.sql, 012_requests.sql,
--            YourBrand: backend/migrations/001_baseline.sql, 007_shop.sql
-- Braucht:   PostgreSQL (geprüft mit 16). Keine Erweiterung: EXCLUDE mit reinem "=" läuft über btree.
-- Starten:   createdb ref_demo && psql -v ON_ERROR_STOP=1 -d ref_demo -f check-constraints-als-geschaeftsregeln.sql
-- Frische DB: Nur auf frischer Wegwerf-DB einspielen (nicht idempotent): zweiter Lauf scheitert mit 'relation "users" already exists'. Vor jedem Lauf dropdb/createdb.
-- Geprüft:   ja, am 2026-11-15 mit psql -v ON_ERROR_STOP=1 -f (PostgreSQL 16, eigene Datenbank)

-- Constraints immer benennen: der Name steht in der Fehlermeldung (und in err.constraint des Treibers),
-- die Anwendung kann daraus eine verständliche Meldung machen.

CREATE TABLE users (
    id   int PRIMARY KEY,
    role text NOT NULL DEFAULT 'user',
    -- varchar/text + CHECK statt Enum-Typ: eine neue Rolle ist ein "DROP CONSTRAINT / ADD CONSTRAINT"
    -- in einer Transaktion. Bei einem Enum lassen sich Werte nur hinzufügen, nie entfernen.
    CONSTRAINT chk_user_role CHECK (role IN ('user', 'admin', 'owner'))
);
-- Höchstens EIN Owner: Unique-Index nur über die Zeilen mit role = 'owner'. Alle Owner-Zeilen
-- haben denselben Indexwert, also passt nur eine hinein. Andere Rollen sind nicht im Index.
CREATE UNIQUE INDEX uq_users_one_owner ON users (role) WHERE role = 'owner';

CREATE TABLE orders (
    id             int PRIMARY KEY,
    status         text NOT NULL DEFAULT 'pending',
    items_cents    int NOT NULL,
    shipping_cents int NOT NULL DEFAULT 0,
    total_cents    int NOT NULL,
    refunded_cents int NOT NULL DEFAULT 0,
    decided_by     int REFERENCES users(id),
    decision_note  text,
    created_at     timestamptz NOT NULL DEFAULT now(),
    shipped_at     timestamptz,
    idempotency_key text,
    CONSTRAINT chk_order_status CHECK (status IN ('pending', 'held', 'approved', 'rejected', 'refunded')),
    -- Abgeleiteter Wert wird gespeichert (für Index/Abfragen), der CHECK hält ihn ehrlich.
    CONSTRAINT chk_order_total  CHECK (total_cents = items_cents + shipping_cents AND total_cents > 0),
    CONSTRAINT chk_order_refund CHECK (refunded_cents BETWEEN 0 AND total_cents),
    -- Wenn-dann: "abgelehnt => Entscheider und Begründung vorhanden". A => B ist (NOT A) OR B.
    CONSTRAINT chk_order_reject_reason CHECK (status <> 'rejected' OR (decided_by IS NOT NULL AND decision_note IS NOT NULL)),
    -- Reihenfolge von Zeitstempeln; "IS NULL OR" lässt den noch nicht eingetretenen Fall zu.
    CONSTRAINT chk_order_ship_after_create CHECK (shipped_at IS NULL OR shipped_at >= created_at)
);
-- Fallstrick: ein CHECK gilt als erfüllt, wenn der Ausdruck NULL ergibt (nicht nur bei TRUE).
-- Spalten, die im CHECK stehen, deshalb NOT NULL machen oder NULL ausdrücklich behandeln.

-- Eindeutig nur dort, wo ein Wert gesetzt ist (optionale Idempotenz-Schlüssel).
CREATE UNIQUE INDEX uq_orders_idempotency ON orders (idempotency_key) WHERE idempotency_key IS NOT NULL;

CREATE TABLE invoices (
    id                  int PRIMARY KEY,
    order_id            int NOT NULL REFERENCES orders(id),
    kind                text NOT NULL,
    corrects_invoice_id int REFERENCES invoices(id),
    CONSTRAINT chk_invoice_kind CHECK (kind IN ('invoice', 'credit_note')),
    -- Genau-dann-wenn: zwei boolesche Ausdrücke mit "=" vergleichen. Eine Gutschrift MUSS auf eine
    -- Rechnung zeigen, eine Rechnung DARF es nicht.
    CONSTRAINT chk_credit_note_ref CHECK ((kind = 'credit_note') = (corrects_invoice_id IS NOT NULL))
);
-- Pro Bestellung eine Rechnung, aber beliebig viele Gutschriften.
CREATE UNIQUE INDEX uq_invoices_order ON invoices (order_id) WHERE kind = 'invoice';

CREATE TABLE contact_requests (
    id          int PRIMARY KEY,
    sender_id   int NOT NULL REFERENCES users(id),
    receiver_id int NOT NULL REFERENCES users(id),
    status      text NOT NULL DEFAULT 'pending',
    CONSTRAINT chk_contact_status  CHECK (status IN ('pending', 'accepted', 'declined')),
    CONSTRAINT chk_contact_no_self CHECK (sender_id <> receiver_id),
    -- Pro (Sender, Empfänger) höchstens eine offene oder angenommene Anfrage; abgelehnte dürfen sich
    -- stapeln. Mit lauter "="-Operatoren ist das gleichwertig zu einem partiellen Unique-Index. EXCLUDE
    -- lohnt sich, sobald ein anderer Operator dazukommt (z. B. Zeiträume mit && und btree_gist).
    CONSTRAINT uq_contact_request_active
        EXCLUDE USING btree (sender_id WITH =, receiver_id WITH =) WHERE (status IN ('pending', 'accepted'))
);

CREATE TABLE conversations (
    id        int PRIMARY KEY,
    user_a_id int NOT NULL REFERENCES users(id),
    user_b_id int NOT NULL REFERENCES users(id),
    -- "<" deckt "kein Selbstgespräch" mit ab. Die Anwendung (oder ein BEFORE-INSERT-Trigger) sortiert
    -- das Paar vor dem Einfügen; so findet das UNIQUE dieselbe Unterhaltung aus beiden Richtungen.
    CONSTRAINT chk_conversation_user_order CHECK (user_a_id < user_b_id),
    CONSTRAINT uq_conversation_pair UNIQUE (user_a_id, user_b_id)
);

-- Nachträglich auf eine volle Tabelle: erst NOT VALID (prüft nur neue Zeilen, kurze Sperre), dann
-- VALIDATE (prüft Altbestand ohne Schreibsperre). Doppelte Constraints mit gleichem Inhalt entstehen
-- leicht durch ORM-Sync neben Migrationen; sie kosten nur Zeit und gehören per Migration entfernt.
ALTER TABLE orders ADD CONSTRAINT chk_order_shipping_nonneg CHECK (shipping_cents >= 0) NOT VALID;
ALTER TABLE orders VALIDATE CONSTRAINT chk_order_shipping_nonneg;


-- ───────────────────────────── Demo mit Prüfungen ─────────────────────────────
INSERT INTO users VALUES (1, 'owner'), (2, 'admin'), (3, 'user');
INSERT INTO orders (id, items_cents, shipping_cents, total_cents) VALUES (1, 1000, 500, 1500);
INSERT INTO invoices VALUES (1, 1, 'invoice', NULL), (2, 1, 'credit_note', 1), (3, 1, 'credit_note', 1);
INSERT INTO contact_requests VALUES (1, 2, 3, 'declined'), (2, 2, 3, 'declined'), (3, 2, 3, 'pending');
INSERT INTO conversations VALUES (1, 2, 3);

-- Hilfsfunktion nur für die Demo: führt ein Statement aus und liefert den Namen des verletzten Constraints.
CREATE FUNCTION violated(stmt text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
    name text;
BEGIN
    EXECUTE stmt;
    RETURN NULL;
EXCEPTION WHEN check_violation OR unique_violation OR exclusion_violation THEN
    GET STACKED DIAGNOSTICS name = CONSTRAINT_NAME;
    RETURN name;
END;
$$;

DO $$
BEGIN
    ASSERT violated($q$INSERT INTO users VALUES (9, 'root')$q$)  = 'chk_user_role';
    ASSERT violated($q$INSERT INTO users VALUES (9, 'owner')$q$) = 'uq_users_one_owner';
    ASSERT violated($q$INSERT INTO users VALUES (9, 'admin')$q$) IS NULL;  -- mehrere Admins sind erlaubt
    ASSERT violated($q$INSERT INTO orders (id, items_cents, shipping_cents, total_cents) VALUES (2, 1000, 500, 1400)$q$) = 'chk_order_total';
    ASSERT violated($q$UPDATE orders SET refunded_cents = 1501 WHERE id = 1$q$) = 'chk_order_refund';
    ASSERT violated($q$UPDATE orders SET status = 'rejected' WHERE id = 1$q$)   = 'chk_order_reject_reason';
    ASSERT violated($q$UPDATE orders SET status = 'rejected', decided_by = 2, decision_note = 'Adresse unklar' WHERE id = 1$q$) IS NULL;
    ASSERT violated($q$UPDATE orders SET shipped_at = created_at - interval '1 day' WHERE id = 1$q$) = 'chk_order_ship_after_create';
    ASSERT violated($q$INSERT INTO invoices VALUES (4, 1, 'credit_note', NULL)$q$) = 'chk_credit_note_ref';
    ASSERT violated($q$INSERT INTO invoices VALUES (4, 1, 'invoice', 1)$q$)        = 'chk_credit_note_ref';
    ASSERT violated($q$INSERT INTO invoices VALUES (4, 1, 'invoice', NULL)$q$)     = 'uq_invoices_order';
    ASSERT violated($q$INSERT INTO contact_requests VALUES (4, 2, 3, 'accepted')$q$) = 'uq_contact_request_active';
    ASSERT violated($q$INSERT INTO contact_requests VALUES (4, 3, 2, 'pending')$q$) IS NULL;  -- Gegenrichtung ist ein anderes Paar
    ASSERT violated($q$INSERT INTO contact_requests VALUES (5, 3, 3, 'pending')$q$) = 'chk_contact_no_self';
    ASSERT violated($q$INSERT INTO conversations VALUES (2, 3, 2)$q$) = 'chk_conversation_user_order';
    ASSERT violated($q$INSERT INTO conversations VALUES (2, 2, 3)$q$) = 'uq_conversation_pair';
    ASSERT violated($q$UPDATE orders SET idempotency_key = 'k1'$q$) IS NULL;
    ASSERT violated($q$INSERT INTO orders (id, items_cents, total_cents, idempotency_key) VALUES (3, 100, 100, 'k1')$q$) = 'uq_orders_idempotency';
    ASSERT violated($q$INSERT INTO orders (id, items_cents, total_cents) VALUES (3, 100, 100), (4, 100, 100)$q$) IS NULL;  -- NULL-Schlüssel kollidieren nicht
    RAISE NOTICE 'constraints: alle Pruefungen bestanden';
END;
$$;
