-- Zeile beim ersten Zugriff anlegen, ohne dass parallele Requests kollidieren
-- Wozu:      "Gibt es das Konto schon? Wenn nein, anlegen und Startguthaben buchen." Als Lesen-dann-
--            Anlegen ist das ein Rennen: zwei erste Requests (zwei Tabs) sehen beide "fehlt", einer
--            scheitert am Primärschlüssel oder das Startguthaben wird doppelt gebucht.
-- Ablauf:    1. INSERT ... ON CONFLICT (schluessel) DO NOTHING RETURNING schluessel.
--            2. Kommt eine Zeile zurück, hat DIESER Aufruf angelegt und bucht die Folgeaktion.
--            3. Kommt keine zurück, war jemand schneller: nichts weiter tun.
-- Herkunft:  YourBrand: backend/src/modules/(intern)/coin.service.ts (ensureBalance)
-- Braucht:   PostgreSQL (geprüft mit 16), sonst nichts.
-- Starten:   createdb ref_demo && psql -v ON_ERROR_STOP=1 -d ref_demo -f erstanlage-parallel-on-conflict.sql
-- Geprüft:   ja, am 2026-11-15 mit psql -v ON_ERROR_STOP=1 -f (PostgreSQL 16, eigene Datenbank; eine Sitzung,
--            parallele Erstzugriffe zeigt die .ts-Datei)

CREATE TABLE coin_balances (
    user_id int PRIMARY KEY,          -- das Konfliktziel braucht einen Unique-Index
    balance int NOT NULL CHECK (balance >= 0)
);
CREATE TABLE coin_transactions (
    id      bigserial PRIMARY KEY,
    user_id int NOT NULL REFERENCES coin_balances(user_id),
    amount  int NOT NULL,
    type    text NOT NULL
);

-- Beides in einem Statement: die CTE legt an, der äußere INSERT bucht nur, wenn die CTE eine Zeile
-- geliefert hat. Bei einem Konflikt liefert RETURNING NICHTS (auch nicht die vorhandene Zeile),
-- genau daran erkennt man, wer angelegt hat.
PREPARE ensure_balance(int, int) AS
    WITH created AS (
        INSERT INTO coin_balances (user_id, balance)
        VALUES ($1, $2)
        ON CONFLICT (user_id) DO NOTHING
        RETURNING user_id, balance)
    INSERT INTO coin_transactions (user_id, amount, type)
    SELECT user_id, balance, 'starting_bonus' FROM created;

-- Kniffe:
-- - Zwei gleichzeitige INSERTs auf denselben Schlüssel: der zweite wartet, bis der erste committet
--   (dann Konflikt -> DO NOTHING) oder zurückrollt (dann legt er selbst an). Kein Fehler, kein Retry.
-- - Braucht man die Zeile in jedem Fall zurück, nicht "DO UPDATE SET x = x" als Trick nehmen (schreibt
--   jedes Mal eine neue Zeilenversion), sondern danach normal lesen.
-- - Zweck des Musters ist "wer hat angelegt". Geht es nur ums Vorhandensein, reicht ON CONFLICT DO NOTHING.


-- ───────────────────────────── Demo mit Prüfungen ─────────────────────────────
EXECUTE ensure_balance(1, 100);
EXECUTE ensure_balance(1, 100);   -- zweiter "erster" Zugriff: legt nichts an, bucht nichts
EXECUTE ensure_balance(2, 100);

DO $$
BEGIN
    ASSERT (SELECT count(*) FROM coin_balances) = 2;
    ASSERT (SELECT count(*) FROM coin_transactions WHERE user_id = 1) = 1, 'Startguthaben genau einmal';
    ASSERT (SELECT sum(amount) FROM coin_transactions) = (SELECT sum(balance) FROM coin_balances), 'Buchungen = Kontostaende';
    RAISE NOTICE 'erstanlage: alle Pruefungen bestanden';
END;
$$;
