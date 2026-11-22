-- DSGVO-Löschung in zwei Stufen: Soft-Delete, dann Pseudonymisierung per DB-Funktion
-- Wozu:      "Konto löschen" soll 30 Tage lang rückgängig zu machen sein, danach müssen die
--            Personendaten wirklich weg, ohne Fremdschlüssel und Nachweispflichten zu zerreißen.
-- Ablauf:    1. Löschen setzt nur users.deleted_at (Stufe 1). Ein Login in der Frist setzt es zurück.
--            2. Die View users_pending_pseudonymization listet Konten, deren Löschung älter als
--               30 Tage ist und die noch nicht pseudonymisiert sind.
--            3. Ein nächtlicher Job ruft für jedes pseudonymize_user(id) auf (Stufe 2): Tokens löschen,
--               Identitätsfelder leeren, sensible Daten löschen, Einwilligungs-Logs auf einen
--               System-User umhängen.
-- Herkunft:  monorepo/backend/xxx: schema_v4.sql (pseudonymize_user, users_pending_pseudonymization);
--            YourBrand: backend/migrations/001_baseline.sql
-- Braucht:   PostgreSQL 13+ (gen_random_uuid), geprüft mit 16
-- Starten:   createdb ref_gdpr && psql -v ON_ERROR_STOP=1 -d ref_gdpr -f soft-delete-und-pseudonymisierung.sql
-- Geprüft:   ja, am 2026-11-15 mit psql -v ON_ERROR_STOP=1 -d ref_12_db_soft_delete -f soft-delete-und-pseudonymisierung.sql;
--            die Spalte token_hash (2026-11-22) ohne erneuten Lauf, kein PostgreSQL in der Prüfumgebung

CREATE TABLE IF NOT EXISTS users (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email            text UNIQUE,              -- NULL nach der Pseudonymisierung
    password_hash    text,
    deleted_at       timestamptz,              -- Stufe 1: Löschung beantragt
    pseudonymized_at timestamptz               -- Stufe 2: erledigt
);
CREATE TABLE IF NOT EXISTS profiles (
    user_id  uuid PRIMARY KEY REFERENCES users(id),
    nickname text NOT NULL,
    bio      text
);
-- Nur der SHA-256 des Tokens (hex), nie das Token selbst: wer einen DB-Dump hat, soll sich damit nicht
-- anmelden können (siehe backend/auth/refresh-token-rotation-cookie).
CREATE TABLE IF NOT EXISTS refresh_tokens (
    id         bigserial PRIMARY KEY,
    user_id    uuid NOT NULL REFERENCES users(id),
    token_hash char(64) NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS sensitive_data (
    user_id uuid PRIMARY KEY REFERENCES users(id),
    payload text NOT NULL
);
-- Einwilligungen müssen nachweisbar bleiben, auch wenn das Konto weg ist.
CREATE TABLE IF NOT EXISTS consent_logs (
    id       bigserial PRIMARY KEY,
    user_id  uuid NOT NULL REFERENCES users(id),
    document text NOT NULL,
    given_at timestamptz NOT NULL DEFAULT now()
);
-- Rechnungen hängen bewusst NICHT per ON DELETE CASCADE am User (Aufbewahrungspflicht). Die
-- Käuferdaten werden beim Kauf in die Rechnung kopiert, nicht per Join geholt.

-- Fester System-User mit Null-UUID: Auffangziel für Daten, die bleiben müssen, aber keinen
-- Personenbezug mehr haben dürfen.
INSERT INTO users (id, email) VALUES ('00000000-0000-0000-0000-000000000000', NULL)
ON CONFLICT (id) DO NOTHING;

CREATE OR REPLACE FUNCTION pseudonymize_user(target_user_id uuid) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
    system_user_id constant uuid := '00000000-0000-0000-0000-000000000000';
BEGIN
    -- Die Funktion prüft selbst, statt dem Aufrufer zu vertrauen: ein falscher Aufruf (aktives
    -- Konto, zweiter Lauf) wirft, statt Daten zu zerstören. FOR UPDATE sperrt die Zeile, damit
    -- zwei gleichzeitige Läufe nicht beide durchkommen.
    PERFORM 1 FROM users
    WHERE id = target_user_id AND deleted_at IS NOT NULL AND pseudonymized_at IS NULL
      AND id <> system_user_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'User % kann nicht pseudonymisiert werden: nicht gelöscht oder bereits pseudonymisiert',
            target_user_id;
    END IF;

    DELETE FROM refresh_tokens WHERE user_id = target_user_id;       -- kein Login mehr möglich

    UPDATE users
    SET email = NULL, password_hash = NULL, pseudonymized_at = now()
    WHERE id = target_user_id;

    -- Die Profilzeile bleibt, damit alte Beiträge einen Verfasser anzeigen können.
    UPDATE profiles SET nickname = 'Gelöschter Nutzer', bio = NULL WHERE user_id = target_user_id;

    DELETE FROM sensitive_data WHERE user_id = target_user_id;       -- Art.-9-Daten ganz weg

    UPDATE consent_logs SET user_id = system_user_id WHERE user_id = target_user_id;
END $$;
-- Eine Funktion läuft immer in der Transaktion des Aufrufers: scheitert ein Schritt, ist nichts passiert.

-- CREATE OR REPLACE VIEW statt DROP + CREATE: hält die Datei wiederholbar.
CREATE OR REPLACE VIEW users_pending_pseudonymization AS
SELECT id, deleted_at
FROM users
WHERE deleted_at IS NOT NULL
  AND pseudonymized_at IS NULL
  AND deleted_at < now() - interval '30 days'
  AND id <> '00000000-0000-0000-0000-000000000000';      -- System-User nie anfassen

-- ---- Demo mit Prüfungen -------------------------------------------------------------------
DELETE FROM consent_logs; DELETE FROM sensitive_data; DELETE FROM refresh_tokens; DELETE FROM profiles;
DELETE FROM users WHERE id <> '00000000-0000-0000-0000-000000000000';

DO $$
DECLARE
    due    uuid := gen_random_uuid();   -- vor 40 Tagen gelöscht
    recent uuid := gen_random_uuid();   -- vor 5 Tagen gelöscht, Frist läuft
    active uuid := gen_random_uuid();
    threw  boolean := false;
BEGIN
    INSERT INTO users (id, email, password_hash, deleted_at) VALUES
        (due, 'due@example.com', 'hash', now() - interval '40 days'),
        (recent, 'recent@example.com', 'hash', now() - interval '5 days'),
        (active, 'active@example.com', 'hash', NULL);
    INSERT INTO profiles VALUES (due, 'anna', 'Bio');
    INSERT INTO refresh_tokens (user_id, token_hash) VALUES (due, encode(sha256('t1'), 'hex'));
    INSERT INTO sensitive_data VALUES (due, 'geheim');
    INSERT INTO consent_logs (user_id, document) VALUES (due, 'agb-v1');

    ASSERT (SELECT array_agg(id) FROM users_pending_pseudonymization) = ARRAY[due];

    PERFORM pseudonymize_user(due);
    ASSERT (SELECT email IS NULL AND password_hash IS NULL AND pseudonymized_at IS NOT NULL FROM users WHERE id = due);
    ASSERT (SELECT nickname FROM profiles WHERE user_id = due) = 'Gelöschter Nutzer';
    ASSERT NOT EXISTS (SELECT 1 FROM refresh_tokens WHERE user_id = due);
    ASSERT NOT EXISTS (SELECT 1 FROM sensitive_data WHERE user_id = due);
    ASSERT (SELECT user_id FROM consent_logs WHERE document = 'agb-v1') = '00000000-0000-0000-0000-000000000000',
           'Nachweis bleibt, aber ohne Personenbezug';
    ASSERT NOT EXISTS (SELECT 1 FROM users_pending_pseudonymization);

    BEGIN
        PERFORM pseudonymize_user(active);          -- aktives Konto: muss werfen
    EXCEPTION WHEN raise_exception THEN threw := true;
    END;
    ASSERT threw;
    threw := false;
    BEGIN
        PERFORM pseudonymize_user(due);             -- zweiter Lauf: muss werfen
    EXCEPTION WHEN raise_exception THEN threw := true;
    END;
    ASSERT threw;
    ASSERT (SELECT email FROM users WHERE id = active) = 'active@example.com';
    RAISE NOTICE 'ok';
END $$;
