-- Guthaben-Ledger mit Buchungsjournal und Idempotency-Key (Schema + Buchungs-SQL)
-- Wozu:      Ein Guthaben (Coins, Punkte) darf nie doppelt gutgeschrieben und nie überzogen werden,
--            auch wenn zwei Anfragen gleichzeitig kommen oder ein Zahlungsanbieter dieselbe Meldung zweimal schickt.
-- Ablauf:    1. Tabelle `wallets` hält den aktuellen Saldo, `coin_transactions` ist das Journal (nur anhängen).
--            2. Jede Buchung läuft in EINER Transaktion: Journalzeile einfügen, Saldo ändern.
--            3. Der Idempotency-Key ist eindeutig; eine zweite Buchung mit demselben Schlüssel fügt nichts ein.
--            4. Abbuchung als bedingtes UPDATE (`balance + amount >= 0`); trifft es keine Zeile -> ROLLBACK.
--            5. Prüfabfrage: Saldo muss gleich der Summe der Journalzeilen sein.
-- Herkunft:  monorepo/backend/xxx: migrations/027_coin_idempotency_key.sql, src/modules/(intern)/coin.service.ts
--            YourBrand: backend/migrations/001_baseline.sql; YourBrand.0.1: backend/coins/models.py, services.py
-- Braucht:   PostgreSQL (geprüft mit 16)
-- Starten:   createdb ref_ledger && psql -v ON_ERROR_STOP=1 -d ref_ledger -f guthaben-ledger-idempotent.sql
-- Geprüft:   ja, am 2026-11-15 mit psql -v ON_ERROR_STOP=1 -d ref_12_db_guthaben_ledger -f guthaben-ledger-idempotent.sql

CREATE TABLE IF NOT EXISTS wallets (
    user_id bigint PRIMARY KEY,
    -- Letzte Sicherung: selbst fehlerhafter Anwendungscode kann nicht überziehen.
    balance bigint NOT NULL DEFAULT 0 CHECK (balance >= 0)
);

CREATE TABLE IF NOT EXISTS coin_transactions (
    id              bigserial PRIMARY KEY,
    user_id         bigint NOT NULL,
    amount          bigint NOT NULL CHECK (amount <> 0),   -- positiv = Gutschrift, negativ = Abbuchung
    kind            text   NOT NULL,                       -- 'purchase', 'spend', ...
    idempotency_key text,                                  -- NULL erlaubt: interne Buchungen ohne Schlüssel
    created_at      timestamptz NOT NULL DEFAULT now()
);

-- Partieller Unique-Index: eindeutig nur dort, wo ein Schlüssel gesetzt ist. Ein normaler UNIQUE-Index
-- würde zwar mehrere NULLs auch erlauben, der partielle bleibt aber klein und sagt die Absicht klar.
CREATE UNIQUE INDEX IF NOT EXISTS uq_coin_transactions_idempotency_key
    ON coin_transactions (idempotency_key)
    WHERE idempotency_key IS NOT NULL;

-- Eine Buchungsfunktion als einziger Weg, den Saldo zu ändern. Rückgabe: neuer Saldo, oder NULL,
-- wenn der Schlüssel schon gebucht war (dann ist nichts passiert).
CREATE OR REPLACE FUNCTION book(p_user bigint, p_amount bigint, p_kind text, p_key text)
RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE
    v_inserted bigint;
    v_balance  bigint;
BEGIN
    -- Bei einem partiellen Index muss ON CONFLICT dessen WHERE-Bedingung wiederholen,
    -- sonst findet PostgreSQL den Index nicht ("no unique or exclusion constraint matching").
    INSERT INTO coin_transactions (user_id, amount, kind, idempotency_key)
    VALUES (p_user, p_amount, p_kind, p_key)
    ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
    RETURNING id INTO v_inserted;
    IF v_inserted IS NULL THEN
        RETURN NULL;                       -- Duplikat: erste Buchung gilt
    END IF;

    IF p_amount > 0 THEN
        -- Gutschrift als Upsert: legt das Konto bei Bedarf an. Immer relativ rechnen
        -- (balance + x), nie einen vorher gelesenen Wert zurückschreiben.
        INSERT INTO wallets (user_id, balance) VALUES (p_user, p_amount)
        ON CONFLICT (user_id) DO UPDATE SET balance = wallets.balance + EXCLUDED.balance
        RETURNING balance INTO v_balance;
    ELSE
        -- Das UPDATE nimmt die Zeilensperre. Eine parallele Abbuchung wartet und prüft die
        -- Bedingung danach gegen den NEUEN Saldo; unter 0 kann es so nie fallen.
        UPDATE wallets SET balance = balance + p_amount
        WHERE user_id = p_user AND balance + p_amount >= 0
        RETURNING balance INTO v_balance;
        IF v_balance IS NULL THEN
            -- Die Exception rollt auch die Journalzeile von oben zurück.
            RAISE EXCEPTION 'insufficient_coins' USING ERRCODE = 'P0001';
        END IF;
    END IF;
    RETURN v_balance;
END $$;

-- Invariante: liefert alle Konten, deren Saldo nicht zur Journalsumme passt (soll leer sein).
CREATE OR REPLACE VIEW wallet_mismatches AS
SELECT w.user_id, w.balance, COALESCE(sum(t.amount), 0) AS journal_sum
FROM wallets w LEFT JOIN coin_transactions t USING (user_id)
GROUP BY w.user_id, w.balance
HAVING w.balance <> COALESCE(sum(t.amount), 0);

-- ---- Demo mit Prüfungen -------------------------------------------------------------------
TRUNCATE wallets, coin_transactions;
DO $$
DECLARE
    failed boolean := false;
BEGIN
    ASSERT book(1, 100, 'purchase', 'session_abc') = 100;
    ASSERT book(1, 100, 'purchase', 'session_abc') IS NULL, 'gleicher Schlüssel bucht nicht noch einmal';
    ASSERT book(1, -30, 'spend', NULL) = 70;
    ASSERT book(1, -30, 'spend', NULL) = 40, 'ohne Schlüssel sind gleiche Buchungen erlaubt';
    BEGIN
        PERFORM book(1, -500, 'spend', 'order_9');
    EXCEPTION WHEN SQLSTATE 'P0001' THEN
        failed := true;
    END;
    ASSERT failed, 'Überziehen muss scheitern';
    ASSERT (SELECT count(*) FROM coin_transactions WHERE idempotency_key = 'order_9') = 0,
           'gescheiterte Abbuchung hinterlässt keine Journalzeile';
    ASSERT (SELECT balance FROM wallets WHERE user_id = 1) = 40;
    ASSERT NOT EXISTS (SELECT 1 FROM wallet_mismatches);
    RAISE NOTICE 'ok';
END $$;
