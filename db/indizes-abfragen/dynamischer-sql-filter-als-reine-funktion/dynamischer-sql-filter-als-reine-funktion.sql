-- Listen-Filter: das SQL, das die Filterfunktion erzeugt (WHERE, Parameter, ORDER BY, Zählung, Facetten)
-- Wozu:      Zeigt die fertigen Abfragen hinter einer gefilterten, seitenweisen Liste und die
--            Stolperstellen: LIKE-Platzhalter in Nutzereingaben, instabile Sortierung, count als bigint.
-- Ablauf:    1. Trefferseite: feste Bedingungen + je Filter eine Bedingung mit Positionsparameter,
--               ORDER BY aus fester Liste mit id als Tiebreaker, LIMIT/OFFSET als letzte Parameter.
--            2. Gesamtzahl: dieselbe WHERE-Klausel, count(*)::int.
--            3. Facetten: über alle aktiven Zeilen, ohne die Filter.
--            4. Zählung pro Gruppe in einer Abfrage (GROUP BY).
-- Herkunft:  eigenes Projekt (privat): backend/src/modules/core/shop/shop.service.ts, shop-orders-admin.service.ts
-- Braucht:   PostgreSQL (geprüft mit 16)
-- Starten:   createdb ref_filter && psql -v ON_ERROR_STOP=1 -d ref_filter -f dynamischer-sql-filter-als-reine-funktion.sql   (nur Schema, ohne Daten zu löschen)
--            Demo mit Prüfungen: dynamischer-sql-filter-als-reine-funktion.demo.sql (löscht Daten, nur Wegwerf-DB, siehe dort)
-- Geprüft:   ja, am 2026-11-15 mit psql -v ON_ERROR_STOP=1 -d ref_12_db_sql_filter -f dynamischer-sql-filter-als-reine-funktion.sql

CREATE TABLE IF NOT EXISTS products (
    id          serial PRIMARY KEY,
    title       text NOT NULL,
    category    text NOT NULL,
    price_cents integer NOT NULL,
    active      boolean NOT NULL DEFAULT true,
    created_at  timestamptz NOT NULL DEFAULT now()
);
