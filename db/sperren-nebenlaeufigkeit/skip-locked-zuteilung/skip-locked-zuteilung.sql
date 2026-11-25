-- Freie Einträge an parallele Käufer verteilen mit FOR UPDATE SKIP LOCKED
-- Wozu:      Aus einem Vorrat gleichartiger Einträge (Lizenz-Keys, Gutscheincodes, Jobs einer
--            Warteschlange) soll jeder Abnehmer andere bekommen. Mit normalem FOR UPDATE würden zwei
--            gleichzeitige Käufer dieselben "ersten N" wählen, der zweite wartet und geht dann leer aus.
-- Ablauf:    1. Unterabfrage wählt N freie Zeilen mit FOR UPDATE SKIP LOCKED: von anderen Transaktionen
--               gerade gesperrte Zeilen werden übersprungen statt abgewartet.
--            2. UPDATE markiert genau diese Zeilen als vergeben, RETURNING liefert sie.
--            3. Kamen weniger als N zurück: Rollback der ganzen Transaktion, später erneut versuchen.
-- Herkunft:  YourBrand: backend/src/modules/core/shop/shop-fulfillment.service.ts (assignKeys)
-- Braucht:   PostgreSQL ab 9.5 (geprüft mit 16), sonst nichts.
-- Starten:   createdb ref_demo && psql -v ON_ERROR_STOP=1 -d ref_demo -f skip-locked-zuteilung.sql
-- Geprüft:   ja, am 2026-11-15 mit psql -v ON_ERROR_STOP=1 -f (PostgreSQL 16, eigene Datenbank; eine Sitzung,
--            das Überspringen gesperrter Zeilen zeigt die .ts-Datei)

CREATE TABLE license_keys (
    id            bigserial PRIMARY KEY,
    product_id    int NOT NULL,
    code          text NOT NULL UNIQUE,
    order_item_id int,                      -- NULL = frei
    assigned_at   timestamptz,
    revoked_at    timestamptz,
    created_at    timestamptz NOT NULL DEFAULT now(),
    -- "vergeben" heißt beide Felder gesetzt, nie nur eines
    CONSTRAINT chk_key_assigned CHECK ((order_item_id IS NULL) = (assigned_at IS NULL))
);
-- Partieller Index nur über freie Keys: die Auswahl bleibt schnell, auch wenn Millionen vergeben sind.
CREATE INDEX idx_license_keys_free ON license_keys (product_id, created_at, id)
    WHERE assigned_at IS NULL AND revoked_at IS NULL;

PREPARE assign_keys(int, int, int) AS          -- $1 = order_item_id, $2 = product_id, $3 = Anzahl
    UPDATE license_keys
       SET order_item_id = $1, assigned_at = now()
     WHERE id IN (
            SELECT id FROM license_keys
             WHERE product_id = $2 AND assigned_at IS NULL AND revoked_at IS NULL
             ORDER BY created_at, id               -- älteste zuerst; ohne ORDER BY wäre die Wahl beliebig
             LIMIT $3
               FOR UPDATE SKIP LOCKED)
    RETURNING id, code;

-- Kniffe:
-- - Nicht idempotent pro Position: ein Retry derselben Auslieferung vergäbe weitere Keys. Vorher
--   `SELECT code FROM license_keys WHERE order_item_id = $1 AND revoked_at IS NULL` prüfen (in der
--   TS-Fassung unter pg_advisory_xact_lock(order_item_id), damit zwei Retries sich nicht überholen).
-- - SKIP LOCKED liefert bewusst ein "unvollständiges" Bild: was ein anderer gerade in der Hand hat,
--   existiert für diese Abfrage nicht. Die Anwendung MUSS deshalb die Zahl der zurückgegebenen Zeilen
--   mit N vergleichen. Weniger als N heißt "gerade vergeben oder wirklich leer", nicht "Fehler".
-- - Bei zu wenigen Keys die ganze Transaktion zurückrollen (auch die schon markierten werden wieder frei).
--   Ein zweiter Versuch ist nur dann gefahrlos, wenn die Zahlung davor einen Idempotenz-Schlüssel trägt.
-- - Dasselbe Muster ist die klassische Job-Warteschlange in SQL: Worker holt sich mit
--   LIMIT 1 FOR UPDATE SKIP LOCKED den nächsten freien Job, ohne auf andere Worker zu warten.
-- - LIMIT mit FOR UPDATE in einer Unterabfrage ist in Ordnung; die Sperre gilt bis zum Ende der Transaktion.


-- ───────────────────────────── Demo mit Prüfungen ─────────────────────────────
INSERT INTO license_keys (product_id, code, created_at)
SELECT 1, 'KEY-' || g, now() + g * interval '1 second' FROM generate_series(1, 5) g;
UPDATE license_keys SET revoked_at = now() WHERE code = 'KEY-2';   -- gesperrter Key wird nie vergeben

EXECUTE assign_keys(501, 1, 2);   -- bekommt KEY-1 und KEY-3
EXECUTE assign_keys(502, 1, 2);   -- bekommt KEY-4 und KEY-5
EXECUTE assign_keys(503, 1, 2);   -- nichts mehr frei: 0 Zeilen, die Anwendung bricht ab

DO $$
BEGIN
    ASSERT (SELECT array_agg(code ORDER BY code) FROM license_keys WHERE order_item_id = 501) = ARRAY['KEY-1', 'KEY-3'];
    ASSERT (SELECT array_agg(code ORDER BY code) FROM license_keys WHERE order_item_id = 502) = ARRAY['KEY-4', 'KEY-5'];
    ASSERT NOT EXISTS (SELECT 1 FROM license_keys WHERE order_item_id = 503);
    ASSERT (SELECT order_item_id IS NULL FROM license_keys WHERE code = 'KEY-2'), 'gesperrter Key bleibt unvergeben';
    RAISE NOTICE 'skip-locked: alle Pruefungen bestanden';
END;
$$;
