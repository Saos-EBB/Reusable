-- Queue-Job so bauen, dass ein Retry nichts doppelt macht (Datenbank-Seite)
--
-- Wozu:      Eine Queue (BullMQ o. ä.) wiederholt einen fehlgeschlagenen Job komplett von vorn, und Jobs
--            können in beliebiger Reihenfolge laufen. Der Code prüft deshalb vor jedem Schreibschritt,
--            ob er schon passiert ist. Diese Datei zeigt die zweite Sicherung: Constraints, die ein
--            Doppel auch dann verhindern, wenn die Prüfung im Code eine Lücke hat.
-- Ablauf:    1. Eine Rechnung pro Bestellung: partieller Unique-Index.
--            2. Eine Stornorechnung pro Erstattung: UNIQUE auf der ID des Zahlungsanbieters.
--            3. Fortlaufende Nummer ohne Lücken: Zähler-Zeile, hochgezählt in derselben Transaktion
--               wie der Beleg (ein Rollback gibt die Nummer zurück; eine SEQUENCE täte das nicht).
--            4. Versand getrennt vom Erzeugen: Spalte sent_at, verschickt wird, was sent_at IS NULL hat.
--            5. "Vom System ausgeführt": fester System-Benutzer, der wirklich in der Tabelle steht.
-- Herkunft:  eigenes Projekt (privat): backend/migrations/007_shop.sql (shop_invoices, shop_invoice_counters);
--            YourBrand: backend/migrations/002_seed_system_user.sql
-- Braucht:   PostgreSQL 13+ (gen_random_uuid ohne Erweiterung), geprüft mit 16
-- Starten:   createdb ref_demo && psql -v ON_ERROR_STOP=1 -d ref_demo -f idempotenter-queue-job.sql
-- Geprüft:   ja, am 2026-11-15 mit psql -v ON_ERROR_STOP=1 -f idempotenter-queue-job.sql (PostgreSQL 16)
--
-- Der passende Job-Code steht in idempotenter-queue-job.ts.

CREATE TABLE orders (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    status      text NOT NULL,
    total_cents integer NOT NULL
);

-- Zähler pro Jahr. Die Zeile bleibt bis zum Commit gesperrt: zwei Jobs bekommen nie dieselbe Nummer,
-- und scheitert der Job, ist die Nummer nicht verbraucht.
CREATE TABLE invoice_counters (
    year    integer PRIMARY KEY,
    last_no integer NOT NULL DEFAULT 0
);

CREATE TABLE invoices (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id            uuid NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
    kind                text NOT NULL DEFAULT 'invoice',
    corrects_invoice_id uuid REFERENCES invoices(id) ON DELETE RESTRICT,
    invoice_number      text NOT NULL UNIQUE,
    amount_cents        integer NOT NULL,
    issued_at           timestamptz NOT NULL DEFAULT now(),
    -- Verkäuferdaten zum Rechnungszeitpunkt als Schnappschuss: ändert sich später die Adresse,
    -- bleibt der alte Beleg trotzdem richtig.
    seller              jsonb NOT NULL,
    -- PDF in der Datenbank statt im Object-Storage, weil Belege nicht öffentlich abrufbar sein dürfen.
    pdf                 bytea NOT NULL,
    -- ID der Erstattung beim Zahlungsanbieter. UNIQUE macht "eine Stornorechnung je Erstattung" hart.
    refund_id           text UNIQUE,
    -- NULL = noch nicht verschickt. Der Versand ist ein eigener, wiederholbarer Schritt.
    sent_at             timestamptz,
    CONSTRAINT chk_invoice_kind CHECK (kind IN ('invoice', 'credit_note')),
    -- Eine Stornorechnung verweist immer auf ihre Rechnung, eine Rechnung nie.
    CONSTRAINT chk_credit_note_ref CHECK ((kind = 'credit_note') = (corrects_invoice_id IS NOT NULL))
);

-- Partieller Unique-Index: höchstens EINE Rechnung pro Bestellung, aber beliebig viele Stornorechnungen.
CREATE UNIQUE INDEX uq_invoices_order ON invoices (order_id) WHERE kind = 'invoice';

-- System-Benutzer mit fester ID. Fallstrick aus dem Original: der Code trug diese ID überall als
-- "issued_by" ein, aber die Zeile wurde nie angelegt. Der Fremdschlüssel schlug fehl, der Aufrufer
-- schluckte den Fehler ins Log, und die automatische Sperre lief monatelang ins Leere.
CREATE TABLE users (
    id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name   text NOT NULL,
    banned boolean NOT NULL DEFAULT false
);
INSERT INTO users (id, name) VALUES ('00000000-0000-0000-0000-000000000000', 'system')
ON CONFLICT (id) DO NOTHING; -- Migration darf mehrfach laufen

CREATE TABLE strikes (
    id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id   uuid NOT NULL REFERENCES users(id),
    report_id uuid NOT NULL,
    issued_by uuid NOT NULL REFERENCES users(id),
    -- Eng gefasst: ein Strike je Meldung UND Aussteller. Ein Admin-Strike zur selben Meldung
    -- darf den automatischen nicht verdrängen.
    CONSTRAINT uq_strike_per_report_issuer UNIQUE (report_id, issued_by)
);

-- ---------------------------------------------------------------------------------------------
-- Demo mit Prüfungen
-- ---------------------------------------------------------------------------------------------

INSERT INTO orders (id, status, total_cents) VALUES ('11111111-1111-1111-1111-111111111111', 'paid', 2500);

-- Nummer vergeben und Rechnung schreiben, dann Rollback: die Nummer ist NICHT verbraucht.
BEGIN;
INSERT INTO invoice_counters (year, last_no) VALUES (2026, 1)
ON CONFLICT (year) DO UPDATE SET last_no = invoice_counters.last_no + 1
RETURNING last_no;
ROLLBACK;

-- Zweiter Anlauf, diesmal mit Commit. Nummer und Beleg in EINER Anweisung bzw. Transaktion.
WITH next AS (
    INSERT INTO invoice_counters (year, last_no) VALUES (2026, 1)
    ON CONFLICT (year) DO UPDATE SET last_no = invoice_counters.last_no + 1
    RETURNING last_no
)
INSERT INTO invoices (order_id, kind, invoice_number, amount_cents, seller, pdf)
SELECT '11111111-1111-1111-1111-111111111111', 'invoice', 'RE-2026-' || lpad(last_no::text, 4, '0'),
       2500, '{"name": "Beispiel-Shop"}', '\x255044462d'
FROM next;

DO $$
DECLARE
    inv_id uuid;
BEGIN
    ASSERT (SELECT invoice_number FROM invoices) = 'RE-2026-0001', 'Rollback darf keine Nummer verbrauchen';
    SELECT id INTO inv_id FROM invoices WHERE kind = 'invoice';

    -- Zweite Rechnung zur selben Bestellung: der Index verhindert sie.
    BEGIN
        INSERT INTO invoices (order_id, kind, invoice_number, amount_cents, seller, pdf)
        VALUES ('11111111-1111-1111-1111-111111111111', 'invoice', 'RE-2026-0002', 2500, '{}', '\x00');
        ASSERT false, 'zweite Rechnung haette scheitern muessen';
    EXCEPTION WHEN unique_violation THEN NULL;
    END;

    -- Stornorechnung zu einer Erstattung: einmal ja, zweimal nein.
    INSERT INTO invoices (order_id, kind, corrects_invoice_id, invoice_number, amount_cents, seller, pdf, refund_id)
    VALUES ('11111111-1111-1111-1111-111111111111', 'credit_note', inv_id, 'ST-2026-0002', 500, '{}', '\x00', 're_demo_1');
    BEGIN
        INSERT INTO invoices (order_id, kind, corrects_invoice_id, invoice_number, amount_cents, seller, pdf, refund_id)
        VALUES ('11111111-1111-1111-1111-111111111111', 'credit_note', inv_id, 'ST-2026-0003', 500, '{}', '\x00', 're_demo_1');
        ASSERT false, 'doppelte Stornorechnung haette scheitern muessen';
    EXCEPTION WHEN unique_violation THEN NULL;
    END;

    -- Stornorechnung ohne Verweis: der CHECK verhindert sie.
    BEGIN
        INSERT INTO invoices (order_id, kind, invoice_number, amount_cents, seller, pdf, refund_id)
        VALUES ('11111111-1111-1111-1111-111111111111', 'credit_note', 'ST-2026-0004', 500, '{}', '\x00', 're_demo_2');
        ASSERT false, 'Stornorechnung ohne Rechnung haette scheitern muessen';
    EXCEPTION WHEN check_violation THEN NULL;
    END;

    -- Versand: alles Unversendete holen, nach dem Senden markieren. Ein Retry findet nur den Rest.
    ASSERT (SELECT count(*) FROM invoices WHERE sent_at IS NULL) = 2;
    UPDATE invoices SET sent_at = now() WHERE id = inv_id;
    ASSERT (SELECT count(*) FROM invoices WHERE sent_at IS NULL) = 1;
END $$;

-- Automatischer Strike durch den System-Benutzer. Zweimal ausgeführt (Retry), nur eine Zeile.
INSERT INTO users (id, name) VALUES ('22222222-2222-2222-2222-222222222222', 'reported user');
INSERT INTO strikes (user_id, report_id, issued_by)
VALUES ('22222222-2222-2222-2222-222222222222', '33333333-3333-3333-3333-333333333333', '00000000-0000-0000-0000-000000000000')
ON CONFLICT (report_id, issued_by) DO NOTHING;
INSERT INTO strikes (user_id, report_id, issued_by)
VALUES ('22222222-2222-2222-2222-222222222222', '33333333-3333-3333-3333-333333333333', '00000000-0000-0000-0000-000000000000')
ON CONFLICT (report_id, issued_by) DO NOTHING;

-- Sperre nur setzen, wenn sie noch nicht gesetzt ist. RETURNING sagt dem Job, ob ER es war
-- (nur dann das "gesperrt"-Ereignis auslösen).
UPDATE users SET banned = true WHERE id = '22222222-2222-2222-2222-222222222222' AND NOT banned RETURNING id;
UPDATE users SET banned = true WHERE id = '22222222-2222-2222-2222-222222222222' AND NOT banned RETURNING id;

DO $$
BEGIN
    ASSERT (SELECT count(*) FROM strikes) = 1, 'Retry darf keinen zweiten Strike anlegen';
    ASSERT (SELECT banned FROM users WHERE id = '22222222-2222-2222-2222-222222222222');
    RAISE NOTICE 'ok: alle Pruefungen bestanden';
END $$;
