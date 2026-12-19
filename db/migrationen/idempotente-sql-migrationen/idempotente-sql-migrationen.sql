-- Migrationen als wiederholbares, reines SQL schreiben
-- Wozu:      Jede Migrationsdatei darf beliebig oft eingespielt werden und endet immer im selben
--            Zustand. Dann ist es egal, ob ein Lauf mittendrin abbrach oder ob das Deploy-Skript
--            eine Datei versehentlich zweimal ausführt. Kein ORM-Sync, kein Migrations-Framework.
-- Ablauf:    1. Extensions, Tabellen, Indizes: IF NOT EXISTS.
--            2. Enum-Typen: CREATE TYPE im DO-Block, duplicate_object schlucken.
--            3. Neue Spalten: ADD COLUMN IF NOT EXISTS; neue Enum-Werte: ADD VALUE IF NOT EXISTS.
--            4. Constraints nachträglich: DROP CONSTRAINT IF EXISTS, dann ADD CONSTRAINT.
--            5. Funktionen: CREATE OR REPLACE. Trigger: DROP TRIGGER IF EXISTS, dann CREATE TRIGGER.
--            6. Stammdaten: INSERT ... ON CONFLICT DO NOTHING.
--            7. Ein Runner spielt die Dateien in Namensreihenfolge ein (000_, 001_, ...) und merkt
--               sich erledigte in einer Tabelle; die Idempotenz ist die zweite Sicherung dahinter.
-- Herkunft:  eigenes Projekt (privat): backend/migrations/000_base.sql, 007_shop.sql, 011_product_variants.sql,
--            Konvention in CLAUDE.md (Abschnitt Layout)
-- Braucht:   PostgreSQL 16 (geprüft), Extension pgcrypto
-- Starten:   createdb ref_migrations && psql -v ON_ERROR_STOP=1 -d ref_migrations -f idempotente-sql-migrationen.sql
--            && psql -v ON_ERROR_STOP=1 -d ref_migrations -f idempotente-sql-migrationen.sql   (zweimal!)
--            && dropdb ref_migrations
-- ACHTUNG:   Der Block "Beispieldaten und Demo-Prüfung" am Dateiende ist NUR Demo (Beispielprodukt,
--            Demo-Bestellung, ASSERT auf genau 1 Produkt). In eine echte Migration NICHT kopieren:
--            mit echten Produkten bricht der ASSERT ab, die Demo-Bestellung lässt sich wegen des
--            Löschtriggers nie wieder entfernen. Nur Wegwerf-DB.
-- Geprüft:   ja, am 2026-11-15 mit psql -v ON_ERROR_STOP=1 -f (dreimal hintereinander in derselben DB, PostgreSQL 16)
--
-- Grenzen des Musters:
--   * "IF NOT EXISTS" prüft nur den NAMEN. Existiert die Tabelle schon mit anderen Spalten, passiert
--     nichts und niemand merkt es. Eine bereits ausgelieferte Migration deshalb nie nachträglich
--     ändern, sondern eine neue Datei mit ALTER anlegen. (Im Original wurden Dateien für einen Fork
--     in-place geändert; das geht nur, solange alle Datenbanken frisch aufgesetzt werden.)
--   * Dateien mit $$-Funktionen müssen am Stück an den Server gehen. Ein Runner, der naiv an ";"
--     trennt, zerreißt den Funktionskörper.
--   * Die ganze Datei in EINER Transaktion einspielen (psql --single-transaction oder BEGIN/COMMIT
--     im Runner), dann gibt es keinen halben Stand. Ausnahmen, die das nicht erlauben:
--     CREATE INDEX CONCURRENTLY, und ein neuer Enum-Wert darf erst nach dem Commit benutzt werden.

-- ---------------------------------------------------------------------------------------------
-- 0. Buchführung des Runners: welche Datei lief schon. Der Runner macht pro Datei:
--      BEGIN; <Datei>; INSERT INTO schema_migrations (name) VALUES ('007_shop.sql'); COMMIT;
--    Mehrere Instanzen starten gleichzeitig? Dann vorher pg_advisory_lock(<feste Zahl>) nehmen.
-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS schema_migrations (
    name       text PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------------------------
-- 1. Extensions, Tabellen, Indizes
-- ---------------------------------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 2. CREATE TYPE kennt kein IF NOT EXISTS. Der DO-Block fängt genau den einen Fehler
--    "gibt es schon" (duplicate_object); alles andere (Tippfehler, fehlende Rechte) schlägt
--    weiter durch. Nicht "WHEN OTHERS" schreiben, das würde echte Fehler verstecken.
DO $$ BEGIN
    CREATE TYPE order_status AS ENUM ('pending', 'paid', 'shipped');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS products (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    title       text NOT NULL,
    price_cents integer NOT NULL,
    -- NULL = auf Bestellung gefertigt (unbegrenzt), 1 = Einzelstück.
    -- Solche Bedeutungen gehören als Kommentar an die Spalte, in Jahren weiß das keiner mehr.
    stock       integer,
    created_at  timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT chk_products_price CHECK (price_cents >= 0)
);

CREATE TABLE IF NOT EXISTS orders (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    product_id uuid NOT NULL REFERENCES products(id),
    status     order_status NOT NULL DEFAULT 'pending',
    created_at timestamptz NOT NULL DEFAULT now()
);

-- Indexnamen selbst vergeben; ohne Namen kann IF NOT EXISTS nichts wiedererkennen.
CREATE INDEX IF NOT EXISTS idx_orders_product ON orders (product_id, created_at);

-- ---------------------------------------------------------------------------------------------
-- 3. Spätere Änderungen (stünden im echten Projekt in einer neuen Datei, z. B. 011_...sql)
-- ---------------------------------------------------------------------------------------------
ALTER TABLE products ADD COLUMN IF NOT EXISTS active boolean NOT NULL DEFAULT true;
ALTER TABLE orders   ADD COLUMN IF NOT EXISTS note text;

-- Enum erweitern geht idempotent. Werte entfernen oder umsortieren geht gar nicht;
-- dafür braucht es einen neuen Typ und eine Umstellung der Spalte.
ALTER TYPE order_status ADD VALUE IF NOT EXISTS 'cancelled';

-- 4. ADD CONSTRAINT kennt ebenfalls kein IF NOT EXISTS. Erst weg, dann neu: so greift auch eine
--    geänderte Bedingung. (Bei sehr großen Tabellen kostet das erneute Prüfen Zeit; dann lieber
--    den DO-Block wie beim Enum und die Bedingung nie wieder anfassen.)
ALTER TABLE products DROP CONSTRAINT IF EXISTS chk_products_stock;
ALTER TABLE products ADD  CONSTRAINT chk_products_stock CHECK (stock IS NULL OR stock >= 0);

-- ---------------------------------------------------------------------------------------------
-- 5. Funktion und Trigger
-- ---------------------------------------------------------------------------------------------
-- CREATE OR REPLACE tauscht den Körper aus. Ändert sich der Rückgabetyp oder die Parameterliste,
-- reicht das nicht: dann vorher DROP FUNCTION IF EXISTS name(argumenttypen).
CREATE OR REPLACE FUNCTION orders_block_delete() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'orders are never deleted (retention period), set status instead';
END;
$$;

-- CREATE TRIGGER kennt kein IF NOT EXISTS, darum vorher weg damit. Ab PostgreSQL 14 ginge auch
-- CREATE OR REPLACE TRIGGER; die Zwei-Zeilen-Form läuft auf jeder Version.
-- Ohne Transaktion um die Datei gibt es zwischen den beiden Zeilen einen Moment ohne Trigger.
DROP TRIGGER IF EXISTS trg_orders_block_delete ON orders;
CREATE TRIGGER trg_orders_block_delete
    BEFORE DELETE ON orders
    FOR EACH ROW EXECUTE FUNCTION orders_block_delete();

-- ---------------------------------------------------------------------------------------------
-- 6. Stammdaten: feste Schlüssel + ON CONFLICT DO NOTHING. Mit zufälliger ID entstünde bei
--    jedem Lauf eine weitere Zeile. DO NOTHING lässt von Hand geänderte Werte in Ruhe;
--    wer sie bei jedem Lauf zurücksetzen will, nimmt DO UPDATE SET ...
-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS settings (
    key   text PRIMARY KEY,
    value text NOT NULL
);
INSERT INTO settings (key, value) VALUES
    ('shipping_cents', '490'),
    ('currency', 'EUR')
ON CONFLICT (key) DO NOTHING;

-- ---------------------------------------------------------------------------------------------
-- AB HIER NUR DEMO (Wegwerf-DB): Beispielprodukt, Demo-Bestellung und Prüfung. Nicht in echte
-- Migrationen übernehmen (siehe ACHTUNG im Kopf).
-- ---------------------------------------------------------------------------------------------
INSERT INTO products (id, title, price_cents, stock) VALUES
    ('00000000-0000-0000-0000-000000000001', 'Sample product', 1900, 1)
ON CONFLICT (id) DO NOTHING;

-- ---------------------------------------------------------------------------------------------
-- Demo/Prüfung: Diese Datei mehrmals einspielen. Die Zählungen müssen jedes Mal gleich sein.
-- ---------------------------------------------------------------------------------------------
DO $$
DECLARE
    n integer;
BEGIN
    SELECT count(*) INTO n FROM settings;
    ASSERT n = 2, 'Stammdaten doppelt eingefügt: ' || n;

    SELECT count(*) INTO n FROM products;
    ASSERT n = 1, 'Produkt doppelt eingefügt: ' || n;

    SELECT count(*) INTO n FROM pg_trigger WHERE tgname = 'trg_orders_block_delete';
    ASSERT n = 1, 'Trigger fehlt oder doppelt: ' || n;

    SELECT count(*) INTO n FROM pg_constraint WHERE conname = 'chk_products_stock';
    ASSERT n = 1, 'Constraint fehlt oder doppelt: ' || n;

    SELECT count(*) INTO n FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = 'order_status';
    ASSERT n = 4, 'Enum hat nicht 4 Werte: ' || n;

    SELECT count(*) INTO n FROM information_schema.columns
     WHERE table_name = 'products' AND column_name = 'active';
    ASSERT n = 1, 'Spalte active fehlt';

    -- Der Trigger arbeitet wirklich (Bestellung anlegen, Löschen muss scheitern).
    INSERT INTO orders (id, product_id) VALUES
        ('00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-000000000001')
    ON CONFLICT (id) DO NOTHING;
    BEGIN
        DELETE FROM orders;
        RAISE EXCEPTION 'DELETE hätte scheitern müssen' USING ERRCODE = 'XX000';
    EXCEPTION WHEN raise_exception THEN
        NULL; -- erwartet: der Trigger hat geblockt
    END;

    RAISE NOTICE 'ok: Migration ist wiederholbar';
END $$;
