-- Neues Gerät per Mail bestätigen, höchstens zwei Geräte mit Session, gleitende Session mit Obergrenze (Schema + Funktionen)
-- Wozu:      Ein gestohlenes Passwort allein soll nicht reichen: Ein unbekannter Browser bekommt erst eine Session,
--            wenn der Link aus der Mail IM SELBEN Browser geöffnet wird. Dazu begrenzt die DB die Sessions pro User
--            und eine Session lebt höchstens 90 Tage, auch wenn sie ständig benutzt wird.
-- Ablauf:    1. Login mit richtigem Passwort: device_for_login(user, hash(cookie), hash(neues_cookie), label).
--               Das Geräte-Cookie (400 Tage, in der DB nur SHA-256) gehört zu genau einem User. Kein, fremdes oder
--               unbekanntes Cookie -> neues, unbestätigtes Gerät, die Anwendung setzt das neue Cookie.
--            2. Gerät bestätigt -> start_session. Unbestätigt -> issue_device_token (30 min, ältere offene Tokens
--               des Geräts verfallen), Mail mit dem Link.
--            3. POST /device/confirm: confirm_device(hash(token), hash(cookie)). Passt das Cookie nicht zum Gerät
--               des Tokens (anderer Browser, Mail-Scanner), DV002, und das Token bleibt unbenutzt. Danach start_session.
--            4. start_session sperrt die User-Zeile (FOR UPDATE: parallele Logins desselben Users laufen
--               nacheinander), prüft unter der Sperre gelöscht/Löschung angefragt (YB003), gesperrt (YB001),
--               unbestätigt (YB002), löscht die alte Session des Geräts (eine pro Gerät) und wirft bei mehr als
--               2 Geräten mit Session das mit dem ältesten last_seen_at raus (nie das aktuelle). Rückgabe: dessen
--               Id, damit die Anwendung "anderes Gerät abgemeldet" zeigen kann.
--            5. Jeder Request: touch_session(hash(cookie)). Schreibt höchstens alle 5 min; expires_at gleitet auf
--               least(now()+30 Tage, created_at+90 Tage), ältere Sessions gelten nicht mehr.
--            Grenzen: Wer Mailkonto UND Passwort hat, kommt rein. Jeder Login ohne Cookie legt ein Gerät an:
--            unbestätigte Geräte per Job nach 7 Tagen löschen, dazu ein Konto-Rate-Limit (siehe
--            login-limit-ohne-aussperren). touch_session ohne Cache: Sperre wirkt beim nächsten Request.
-- Herkunft:  YourBrand.Java: mod-auth/src/main/resources/db/auth/001.sql, 002.sql, 003.sql (start_session);
--            mod-auth/src/main/java/yb/mod/auth/Login.java, SessionResolver.java, Cookies.java; docs/decisions.md
--            ("auth Login: Review-Fixes", "Gerät pro User"). Dort als Java-Statements, hier als Funktionen.
-- Braucht:   PostgreSQL 13 oder neuer (gen_random_uuid), geprüft mit 17
-- Starten:   psql -v ON_ERROR_STOP=1 -d <db> -f neues-geraet-per-mail-bestaetigen.sql   (nur Schema, löscht nichts)
--            Demo mit Prüfungen: neues-geraet-per-mail-bestaetigen.demo.sql (löscht Daten, nur Wegwerf-DB)
-- Geprüft:   ja, am 2026-12-07 mit dem Aufruf in der .demo.sql (PostgreSQL 17, Wegwerf-Container)
--            dazu von Hand: zwei parallele start_session (zwei psql, pg_sleep vor COMMIT) auf Gerät 3 und 4
--            -> danach 2 Geräte mit Session; ohne FOR UPDATE auf users blieben 3.

CREATE TABLE IF NOT EXISTS users (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    verified_at         timestamptz,
    banned_until        timestamptz,
    deleted_at          timestamptz,
    delete_requested_at timestamptz
);

CREATE TABLE IF NOT EXISTS devices (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    token_hash   bytea NOT NULL UNIQUE,            -- SHA-256 des Geräte-Cookies
    label        text,                             -- User-Agent, gekürzt
    confirmed_at timestamptz,
    created_at   timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS devices_user_id_idx ON devices (user_id);

CREATE TABLE IF NOT EXISTS sessions (
    token_hash   bytea PRIMARY KEY,
    user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    device_id    uuid NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
    created_at   timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz NOT NULL DEFAULT now(),
    expires_at   timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user_id_idx ON sessions (user_id);
CREATE INDEX IF NOT EXISTS sessions_device_id_idx ON sessions (device_id);

CREATE TABLE IF NOT EXISTS device_tokens (
    token_hash bytea PRIMARY KEY,
    user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    device_id  uuid NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL,
    used_at    timestamptz
);
CREATE INDEX IF NOT EXISTS device_tokens_device_id_idx ON device_tokens (device_id);

-- Schritt 1. Ein Cookie, das nicht zu DIESEM User gehört, wird nie übernommen: neues Gerät mit p_new_hash.
CREATE OR REPLACE FUNCTION device_for_login(p_user uuid, p_cookie_hash bytea, p_new_hash bytea, p_label text)
    RETURNS TABLE (device_id uuid, confirmed boolean, is_new boolean)
    LANGUAGE plpgsql
AS $$
BEGIN
    RETURN QUERY SELECT d.id, d.confirmed_at IS NOT NULL, false
                 FROM devices d WHERE d.token_hash = p_cookie_hash AND d.user_id = p_user;
    IF NOT FOUND THEN
        RETURN QUERY INSERT INTO devices (user_id, token_hash, label) VALUES (p_user, p_new_hash, left(p_label, 100))
                     RETURNING id, false, true;
    END IF;
END
$$;

-- Schritt 2 (unbestätigt). Nur das neueste Token eines Geräts gilt.
CREATE OR REPLACE FUNCTION issue_device_token(p_device uuid, p_token_hash bytea) RETURNS void
    LANGUAGE sql
AS $$
    DELETE FROM device_tokens WHERE device_id = p_device AND used_at IS NULL;
    INSERT INTO device_tokens (token_hash, user_id, device_id, expires_at)
    SELECT p_token_hash, user_id, id, now() + interval '30 minutes' FROM devices WHERE id = p_device;
$$;

-- Schritt 3. DV001 Token ungültig/abgelaufen/benutzt, DV002 anderer Browser, YB001 gesperrt. Rückgabe: Gerät.
CREATE OR REPLACE FUNCTION confirm_device(p_token_hash bytea, p_cookie_hash bytea) RETURNS uuid
    LANGUAGE plpgsql
AS $$
DECLARE
    v_device uuid;
    v_dev_hash bytea;
    v_banned boolean;
BEGIN
    SELECT t.device_id, d.token_hash, coalesce(u.banned_until > now(), false)
    INTO v_device, v_dev_hash, v_banned
    FROM device_tokens t JOIN devices d ON d.id = t.device_id JOIN users u ON u.id = t.user_id
    WHERE t.token_hash = p_token_hash AND t.used_at IS NULL AND t.expires_at > now()
      AND u.deleted_at IS NULL AND u.delete_requested_at IS NULL AND u.verified_at IS NOT NULL
    FOR UPDATE OF t;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'confirm_device: token invalid' USING ERRCODE = 'DV001';
    END IF;
    -- Nur im selben Browser. Vergleich zweier SHA-256-Werte: der Zeitunterschied verrät nichts über das Cookie.
    IF p_cookie_hash IS NULL OR p_cookie_hash <> v_dev_hash THEN
        RAISE EXCEPTION 'confirm_device: other browser' USING ERRCODE = 'DV002';
    END IF;
    IF v_banned THEN
        RAISE EXCEPTION 'confirm_device: user is banned' USING ERRCODE = 'YB001';
    END IF;
    UPDATE device_tokens SET used_at = now() WHERE token_hash = p_token_hash;
    UPDATE devices SET confirmed_at = coalesce(confirmed_at, now()) WHERE id = v_device;
    RETURN v_device;
END
$$;

-- Schritt 4. Das Session-Token erzeugt immer der Server neu (gegen Session-Fixation), hier kommt nur sein Hash an.
CREATE OR REPLACE FUNCTION start_session(p_user uuid, p_device uuid, p_token_hash bytea, p_ttl interval) RETURNS uuid
    LANGUAGE plpgsql
AS $$
DECLARE
    v_removed  uuid;
    v_verified timestamptz;
    v_banned   timestamptz;
    v_deleted  timestamptz;
    v_delreq   timestamptz;
BEGIN
    -- Zwischen Passwortprüfung (langsamer Hash) und hier kann eine Sperre gekommen sein: unter der Sperre neu prüfen.
    SELECT verified_at, banned_until, deleted_at, delete_requested_at INTO v_verified, v_banned, v_deleted, v_delreq
    FROM users WHERE id = p_user FOR UPDATE;
    IF NOT FOUND OR v_deleted IS NOT NULL OR v_delreq IS NOT NULL THEN
        RAISE EXCEPTION 'start_session: unknown user' USING ERRCODE = 'YB003';
    END IF;
    IF v_banned IS NOT NULL AND v_banned > now() THEN
        RAISE EXCEPTION 'start_session: user is banned' USING ERRCODE = 'YB001';
    END IF;
    IF v_verified IS NULL THEN
        RAISE EXCEPTION 'start_session: user is not verified' USING ERRCODE = 'YB002';
    END IF;
    PERFORM 1 FROM devices WHERE id = p_device AND user_id = p_user AND confirmed_at IS NOT NULL;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'start_session: device is not confirmed or belongs to another user';
    END IF;
    DELETE FROM sessions WHERE user_id = p_user AND expires_at <= now();
    DELETE FROM sessions WHERE device_id = p_device;              -- ein Gerät, eine Session
    INSERT INTO sessions (token_hash, user_id, device_id, expires_at) VALUES (p_token_hash, p_user, p_device, now() + p_ttl);
    UPDATE devices SET last_seen_at = now() WHERE id = p_device;
    IF (SELECT count(DISTINCT device_id) FROM sessions WHERE user_id = p_user) > 2 THEN
        SELECT s.device_id INTO v_removed
        FROM sessions s
        WHERE s.user_id = p_user AND s.device_id <> p_device
        ORDER BY s.last_seen_at, s.device_id
        LIMIT 1;
        DELETE FROM sessions WHERE user_id = p_user AND device_id = v_removed;
    END IF;
    RETURN v_removed;
END
$$;

-- Schritt 5. Eine Abfrage über Session, User und Gerät, ohne Cache. NULL = keine gültige Session.
CREATE OR REPLACE FUNCTION touch_session(p_token_hash bytea) RETURNS uuid
    LANGUAGE plpgsql
AS $$
DECLARE
    v_user   uuid;
    v_device uuid;
    v_stale  boolean;
BEGIN
    SELECT s.user_id, s.device_id, s.last_seen_at < now() - interval '5 minutes'
    INTO v_user, v_device, v_stale
    FROM sessions s JOIN users u ON u.id = s.user_id JOIN devices d ON d.id = s.device_id
    WHERE s.token_hash = p_token_hash AND s.expires_at > now() AND s.created_at > now() - interval '90 days'
      AND u.deleted_at IS NULL AND u.delete_requested_at IS NULL
      AND (u.banned_until IS NULL OR u.banned_until <= now()) AND d.confirmed_at IS NOT NULL;
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;
    IF v_stale THEN  -- höchstens alle 5 min schreiben, sonst wäre jeder Request ein UPDATE
        UPDATE sessions SET last_seen_at = now(),
                            expires_at = least(now() + interval '30 days', created_at + interval '90 days')
        WHERE token_hash = p_token_hash AND last_seen_at < now() - interval '5 minutes';
        UPDATE devices SET last_seen_at = now() WHERE id = v_device;
    END IF;
    RETURN v_user;
END
$$;
