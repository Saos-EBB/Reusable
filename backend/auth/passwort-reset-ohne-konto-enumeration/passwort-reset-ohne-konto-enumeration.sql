-- Passwort-Reset ohne Konto-Enumeration: Tabellen, billige Vorprüfung und atomares Einlösen (Schema + Funktionen)
-- Wozu:      Ein Reset-Formular verrät sonst, welche Adressen ein Konto haben (andere Antwort, andere Zeit), und
--            /reset/confirm wird zum Verstärker, wenn jedes erfundene Token Leak-Check und Passwort-Hash auslöst.
--            Nach dem Reset darf außerdem nichts übrig bleiben, was ein Angreifer vorher eingerichtet hat.
-- Ablauf:    Anfrage (siehe ResetRequest.java): POST /reset schlägt NICHTS nach, plant nur einen Job mit der
--            verschlüsselten Adresse und antwortet immer gleich. Erst der Job sucht den User, legt ein Token an
--            (nur SHA-256 in `tokens`) und schickt die Mail.
--            Einlösen (POST /reset/confirm), Reihenfolge in der Anwendung:
--            1. Token-Form prüfen (ResetTokens.wellFormed), Müll kostet keine DB-Abfrage.
--            2. reset_token_open(hash): billige Lese-Prüfung (Art reset, offen, nicht abgelaufen, Konto lebt).
--               Erfundene Tokens enden hier, vor Leak-Check und Hash.
--            3. Neues Passwort prüfen und hashen. Ist es ungültig, bleibt das Token unbenutzt (Link nicht verloren).
--            4. confirm_reset(hash, neuer_hash) in EINER Transaktion: UPDATE tokens SET used_at ... RETURNING
--               (maßgeblich, nur einer gewinnt), E-Mail gilt als bestätigt, neuer Hash, alle Sessions, alle offenen
--               Tokens jeder Art und alle Geräte weg (jedes Gerät muss neu per Mail bestätigt werden).
--            Grenzen: Die Vorprüfung ist nur eine Bremse, kein Ersatz für das atomare UPDATE. Das Token steht in der
--            URL: Proxy-Logs sehen es (kurz gültig, einmalig, GET zeigt nur das Formular, Cache-Control: no-store).
--            Rate-Limit pro IP vor Schritt 2 gehört in die Anwendung (yb-java: 10 pro IP/64 und 10 min).
-- Herkunft:  YourBrand.Java: mod-auth/src/main/java/yb/mod/auth/Reset.java, Tokens.java,
--            mod-auth/src/main/resources/db/auth/001.sql, 002.sql, 003.sql; docs/decisions.md ("/reset/confirm
--            ist kein Verstärker", "Ein erfolgreicher Reset vergisst alle Geräte"). Dort als Java-Statements,
--            hier als Funktion zusammengefasst.
-- Braucht:   PostgreSQL 13 oder neuer (gen_random_uuid), geprüft mit 17
-- Starten:   psql -v ON_ERROR_STOP=1 -d <db> -f passwort-reset-ohne-konto-enumeration.sql   (nur Schema, löscht nichts)
--            Demo mit Prüfungen: passwort-reset-ohne-konto-enumeration.demo.sql (löscht Daten, nur Wegwerf-DB)
-- Geprüft:   ja, am 2026-12-07 mit dem Aufruf in der .demo.sql (PostgreSQL 17, Wegwerf-Container)

CREATE TABLE IF NOT EXISTS users (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email_hash          bytea UNIQUE,              -- Such-Hash der Adresse (HMAC), die Adresse selbst verschlüsselt
    verified_at         timestamptz,
    deleted_at          timestamptz,
    delete_requested_at timestamptz                -- Löschanfrage: ab da wie gelöscht
);

CREATE TABLE IF NOT EXISTS credentials (
    user_id uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    secret  bytea NOT NULL                         -- Passwort-Hash (Argon2id)
);

CREATE TABLE IF NOT EXISTS devices (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    token_hash   bytea NOT NULL UNIQUE,
    confirmed_at timestamptz
);

CREATE TABLE IF NOT EXISTS sessions (
    token_hash bytea PRIMARY KEY,
    user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    device_id  uuid NOT NULL REFERENCES devices (id) ON DELETE CASCADE
);

-- Alle Mail-Tokens in einer Tabelle. Die DB kennt nur SHA-256 der 32 Rohbytes.
CREATE TABLE IF NOT EXISTS tokens (
    token_hash bytea PRIMARY KEY,
    user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    purpose    text NOT NULL CHECK (purpose IN ('verify', 'reset', 'device')),
    expires_at timestamptz NOT NULL,
    used_at    timestamptz
);
CREATE INDEX IF NOT EXISTS tokens_user_id_idx ON tokens (user_id);

-- Schritt 2: nur lesen, keine Sperre. Ein erfundenes Token löst danach nichts Teures aus.
CREATE OR REPLACE FUNCTION reset_token_open(p_hash bytea) RETURNS boolean
    LANGUAGE sql STABLE
AS $$
    SELECT EXISTS (
        SELECT 1 FROM tokens t JOIN users u ON u.id = t.user_id
        WHERE t.token_hash = p_hash AND t.purpose = 'reset' AND t.used_at IS NULL AND t.expires_at > now()
          AND u.deleted_at IS NULL AND u.delete_requested_at IS NULL)
$$;

-- Schritt 4: alles oder nichts. SQLSTATE RT001 = Token ungültig, abgelaufen, benutzt oder Konto weg (-> 400).
-- Durch die Exception rollt auch das schon gesetzte used_at zurück.
CREATE OR REPLACE FUNCTION confirm_reset(p_hash bytea, p_new_secret bytea) RETURNS uuid
    LANGUAGE plpgsql
AS $$
DECLARE
    v_user uuid;
BEGIN
    -- Maßgeblich: Bei zwei gleichzeitigen Einlösungen trifft nur eine die Zeile (die zweite wartet und sieht used_at).
    UPDATE tokens SET used_at = now()
    WHERE token_hash = p_hash AND purpose = 'reset' AND used_at IS NULL AND expires_at > now()
    RETURNING user_id INTO v_user;
    IF v_user IS NULL THEN
        RAISE EXCEPTION 'reset: token invalid' USING ERRCODE = 'RT001';
    END IF;
    -- Der Link beweist die Adresse.
    UPDATE users SET verified_at = coalesce(verified_at, now())
    WHERE id = v_user AND deleted_at IS NULL AND delete_requested_at IS NULL;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'reset: account gone' USING ERRCODE = 'RT001';
    END IF;
    UPDATE credentials SET secret = p_new_secret WHERE user_id = v_user;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'reset: no password credential' USING ERRCODE = 'RT001';
    END IF;
    DELETE FROM sessions WHERE user_id = v_user;
    -- Offene Tokens JEDER Art (verify, device, weitere resets) sind danach tot.
    UPDATE tokens SET used_at = now() WHERE user_id = v_user AND used_at IS NULL;
    -- Wer sein Passwort vergessen hat, weiß nicht, ob ein Fremder ein Gerät bestätigt hat: alle vergessen.
    DELETE FROM devices WHERE user_id = v_user;
    RETURN v_user;
END
$$;
