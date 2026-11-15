-- Fortlaufende Nummern ohne Lücken (Zählertabelle statt Sequenz)
-- Wozu:      Rechnungsnummern müssen pro Jahr lückenlos sein. Eine SEQUENCE kann das nicht: nextval()
--            läuft außerhalb der Transaktion, bei ROLLBACK ist die Nummer verbraucht.
-- Ablauf:    1. Zählertabelle (year, last_no), eine Zeile pro Jahr.
--            2. Nummer holen per INSERT ... ON CONFLICT DO UPDATE SET last_no = last_no + 1 RETURNING.
--            3. Im selben BEGIN ... COMMIT die Rechnung mit dieser Nummer speichern.
--            4. Scheitert die Transaktion, rollt auch der Zähler zurück: keine Lücke.
-- Herkunft:  shop00: backend/migrations/007_shop.sql (shop_invoice_counters, shop_invoices), docs/rechnungen.md
--            YourBrand: backend/migrations/007_shop.sql
-- Braucht:   PostgreSQL (geprüft mit 16)
-- Starten:   createdb ref_numbers && psql -v ON_ERROR_STOP=1 -d ref_numbers -f lueckenlose-nummern-zaehlertabelle.sql
-- Geprüft:   ja, am 2026-11-15 mit psql -v ON_ERROR_STOP=1 -d ref_12_db_lueckenlose_nummern -f lueckenlose-nummern-zaehlertabelle.sql

CREATE TABLE IF NOT EXISTS invoice_counters (
    year    integer PRIMARY KEY,
    last_no integer NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS invoices (
    id             bigserial PRIMARY KEY,
    kind           text NOT NULL DEFAULT 'invoice' CHECK (kind IN ('invoice', 'credit_note')),
    -- Zweite Sicherung: selbst wenn jemand am Zähler vorbei schreibt, gibt es keine doppelte Nummer.
    invoice_number text NOT NULL UNIQUE,
    amount_cents   integer NOT NULL,
    issued_at      timestamptz NOT NULL DEFAULT now()
);

-- Nächste Nummer des Jahres. Der Upsert legt die Jahreszeile beim ersten Aufruf an (kein
-- Neujahrs-Job nötig) und sperrt sie bis zum COMMIT der aufrufenden Transaktion. Parallele
-- Aussteller warten also kurz aufeinander. Das ist gewollt: nur so ist die Reihenfolge lückenlos.
-- Deshalb die Transaktion kurz halten (PDF vorher rendern, keine Netzaufrufe darin).
CREATE OR REPLACE FUNCTION next_invoice_no(p_year integer) RETURNS integer
LANGUAGE sql AS $$
    INSERT INTO invoice_counters (year, last_no) VALUES (p_year, 1)
    ON CONFLICT (year) DO UPDATE SET last_no = invoice_counters.last_no + 1
    RETURNING last_no;
$$;

-- Rechnungen (RE-) und Stornos (ST-) teilen sich den Zähler; nur das Präfix unterscheidet sie.
CREATE OR REPLACE FUNCTION format_invoice_no(p_kind text, p_year integer, p_no integer) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE p_kind WHEN 'invoice' THEN 'RE' ELSE 'ST' END || '-' || p_year || '-' || lpad(p_no::text, 6, '0');
$$;

-- Das Jahr in der Zeitzone des Verkäufers bestimmen, nicht in UTC: eine Rechnung vom
-- 1. Januar 00:30 Berliner Zeit ist in UTC noch der 31. Dezember.
CREATE OR REPLACE FUNCTION business_year(p_at timestamptz) RETURNS integer
LANGUAGE sql IMMUTABLE AS $$
    SELECT extract(year FROM p_at AT TIME ZONE 'Europe/Berlin')::integer;
$$;

-- ---- Demo mit Prüfungen -------------------------------------------------------------------
TRUNCATE invoice_counters, invoices;

BEGIN;   -- Rechnung 1
INSERT INTO invoices (invoice_number, amount_cents)
VALUES (format_invoice_no('invoice', 2026, next_invoice_no(2026)), 1990);
COMMIT;

BEGIN;   -- scheitert nach der Nummernvergabe: Zähler geht mit zurück
INSERT INTO invoices (invoice_number, amount_cents)
VALUES (format_invoice_no('invoice', 2026, next_invoice_no(2026)), 500);
ROLLBACK;

BEGIN;   -- Storno bekommt die 2, nicht die 3
INSERT INTO invoices (kind, invoice_number, amount_cents)
VALUES ('credit_note', format_invoice_no('credit_note', 2026, next_invoice_no(2026)), -1990);
COMMIT;

-- Zum Vergleich: eine Sequenz verliert die Nummer beim Rollback.
CREATE SEQUENCE IF NOT EXISTS demo_seq;
ALTER SEQUENCE demo_seq RESTART;
BEGIN; SELECT nextval('demo_seq'); ROLLBACK;

DO $$
BEGIN
    ASSERT (SELECT array_agg(invoice_number ORDER BY id) FROM invoices)
           = ARRAY['RE-2026-000001', 'ST-2026-000002'];
    ASSERT (SELECT last_no FROM invoice_counters WHERE year = 2026) = 2;
    ASSERT nextval('demo_seq') = 2, 'Sequenz hat die 1 trotz Rollback verbraucht';
    ASSERT business_year('2026-12-31 23:30:00+00') = 2027, 'in Berlin ist schon Neujahr';
    RAISE NOTICE 'ok';
END $$;
DROP SEQUENCE demo_seq;
