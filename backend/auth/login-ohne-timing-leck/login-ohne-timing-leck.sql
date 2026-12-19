/*
Login per E-Mail-HMAC ohne Zeitunterschied und sparsame Session-User-Abfrage (SQL-Teil)

Wozu:      Die zwei Abfragen des Login-Pfads und das Schema, das sie schnell macht:
           (1) Login sucht den User über den HMAC der normalisierten Adresse (die Adresse selbst liegt
               verschlüsselt daneben und ist nicht durchsuchbar).
           (2) Jeder Request mit Session lädt den User samt dem einen Profil-Feld, das er braucht, in EINER
               Abfrage und ohne die E-Mail-Spalten.
Ablauf:    1. Tabellen: users.email_hash UNIQUE (der Index dient zugleich der Suche), profiles 1:1 mit
              users.id als Primärschlüssel.
           2. Login-Abfrage: WHERE email_hash = $1. Kein Treffer ist ein normaler Fall; die Anwendung
              rechnet dann trotzdem einen Passwort-Hash (siehe login-ohne-timing-leck.py).
           3. Session-Abfrage: ausgeschriebene Spaltenliste + LEFT JOIN profiles. LEFT, weil ein User ohne
              Profil trotzdem eingeloggt sein kann (p.user_id ist dann NULL).
Herkunft:  eigenes Projekt (privat): backend/accounts/backends.py (_SESSION_USER_SQL), backend/tests/test_session_user.py
Braucht:   PostgreSQL 16 mit Erweiterung pgcrypto (nur für die Demo-Daten: hmac() und crypt()).
Starten:   createdb ref_login_demo && psql -v ON_ERROR_STOP=1 -d ref_login_demo -f login-ohne-timing-leck.sql
Geprüft:   ja, am 2026-11-15 mit dem Befehl oben gegen PostgreSQL 16 (DO-Blöcke am Ende prüfen die Ergebnisse)

Wichtig: In der Anwendung wird der HMAC im ANWENDUNGSCODE gebildet; der HMAC-Schlüssel kommt nie in die
Datenbank und steht in keinem Query-Log. hmac() unten gibt es nur, damit die Datei allein lauffähig ist.
*/

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE users (
    id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    email_encrypted bytea,                 -- AES-GCM-Blob, nur zum Entschlüsseln für den Mailversand
    email_hash      bytea UNIQUE,          -- HMAC-SHA256(normalisierte Adresse), 32 Byte; UNIQUE = Index für die Suche
    password        text   NOT NULL,       -- Passwort-Hash (argon2/bcrypt), nie Klartext
    role            text   NOT NULL DEFAULT 'user',
    banned_until    timestamptz,
    created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE profiles (
    user_id        bigint PRIMARY KEY REFERENCES users (id),   -- 1:1, deshalb zugleich Primärschlüssel
    nickname       text    NOT NULL,
    bio            text    NOT NULL DEFAULT '',
    hide_profanity boolean NOT NULL DEFAULT false
);

-- Demo-Daten. Normalisierung (trim + lower) gehört VOR den HMAC, sonst findet "Anna@Example.com" nichts.
INSERT INTO users (email_encrypted, email_hash, password)
SELECT '\x00'::bytea,
       hmac(lower(btrim(email)), 'demo-key', 'sha256'),
       crypt('a-long-password', gen_salt('bf', 6))
FROM (VALUES ('anna@example.com'), ('ben@example.com')) AS t (email);

INSERT INTO profiles (user_id, nickname, hide_profanity)
SELECT id, 'Anna', true FROM users WHERE email_hash = hmac('anna@example.com', 'demo-key', 'sha256');

-- (1) Login: User zur eingegebenen Adresse. $1 = HMAC der normalisierten Eingabe, von der Anwendung berechnet.
PREPARE login_user (bytea) AS
    SELECT id, password, role, banned_until
      FROM users
     WHERE email_hash = $1;

-- (2) Session-User: bei jedem Request. Spalten ausgeschrieben statt u.*: die E-Mail-Spalten bleiben weg,
--     und vom Profil kommt nur das eine Feld, das jeder Request braucht. Die Sperre (banned_until) kommt mit,
--     damit die Anwendung ohne weitere Abfrage entscheiden kann, ob die Session noch gilt.
PREPARE session_user_row (bigint) AS
    SELECT u.id, u.password, u.role, u.banned_until, u.created_at,
           p.user_id AS profile_user_id,          -- NULL = kein Profil
           p.hide_profanity
      FROM users u
      LEFT JOIN profiles p ON p.user_id = u.id
     WHERE u.id = $1;

-- Anschauen:
EXECUTE login_user (hmac('anna@example.com', 'demo-key', 'sha256'));
EXECUTE session_user_row (1);
EXECUTE session_user_row (2);

-- Prüfungen ---------------------------------------------------------------------------------------------
DO $$
DECLARE
    found   bigint;
    row_a   record;
    row_b   record;
    plan    text;
BEGIN
    -- Suche ist unabhängig von der Schreibweise, wenn vor dem HMAC normalisiert wird.
    SELECT id INTO found FROM users WHERE email_hash = hmac(lower(btrim('  ANNA@Example.com ')), 'demo-key', 'sha256');
    ASSERT found = 1, 'normalisierte Adresse muss den User finden';

    -- Unbekannte Adresse: einfach keine Zeile (kein Fehler). Den Zeitausgleich macht die Anwendung.
    SELECT id INTO found FROM users WHERE email_hash = hmac('nobody@example.com', 'demo-key', 'sha256');
    ASSERT found IS NULL, 'unbekannte Adresse darf nichts finden';

    -- Session-Abfrage: eine Zeile mit Profil-Feld; ohne Profil kommt die Zeile trotzdem, mit NULL.
    SELECT u.id, p.user_id AS profile_user_id, p.hide_profanity INTO row_a
      FROM users u LEFT JOIN profiles p ON p.user_id = u.id WHERE u.id = 1;
    ASSERT row_a.profile_user_id = 1 AND row_a.hide_profanity, 'Profil muss mitkommen';
    SELECT u.id, p.user_id AS profile_user_id, p.hide_profanity INTO row_b
      FROM users u LEFT JOIN profiles p ON p.user_id = u.id WHERE u.id = 2;
    ASSERT row_b.id = 2 AND row_b.profile_user_id IS NULL, 'User ohne Profil muss trotzdem geladen werden';

    -- Die Login-Suche läuft über den UNIQUE-Index (bei so kleiner Tabelle nur mit abgeschaltetem Seq Scan sichtbar).
    SET LOCAL enable_seqscan = off;
    FOR plan IN EXPLAIN SELECT id FROM users WHERE email_hash = '\x00'::bytea LOOP
        IF plan LIKE '%users_email_hash_key%' THEN
            RAISE NOTICE 'ok: Login-Suche nutzt den Index users_email_hash_key';
            RETURN;
        END IF;
    END LOOP;
    RAISE EXCEPTION 'Login-Suche nutzt den Index nicht';
END $$;

-- Doppelte Adresse wird von der DB abgelehnt, auch wenn zwei Registrierungen gleichzeitig laufen.
DO $$
BEGIN
    INSERT INTO users (email_hash, password) VALUES (hmac('anna@example.com', 'demo-key', 'sha256'), 'x');
    RAISE EXCEPTION 'doppelte Adresse wurde angenommen';
EXCEPTION WHEN unique_violation THEN
    RAISE NOTICE 'ok: doppelte Adresse abgelehnt';
END $$;
