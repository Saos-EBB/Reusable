-- Strikes mit eskalierender Sperre, ganz im SQL (Lock pro User, ein Strike pro Fall, Owner geschützt)
-- Wozu:      Moderation vergibt Strikes für bestätigte Fälle. Ab N Strikes in D Tagen folgt eine Sperre auf Zeit,
--            schwere Kategorien (z. B. Gewaltdrohung) sperren sofort dauerhaft. Die Regeln stehen in der DB, damit
--            jeder Aufrufer (Admin-Oberfläche, Job, anderes Modul) sie einhält und keiner sie vergessen kann.
-- Ablauf:    1. add_strike nimmt pg_advisory_xact_lock pro User: zwei parallele Strikes zählen nacheinander und
--               unterlaufen die Schwelle nicht (sonst sähe jeder nur den eigenen, noch nicht committeten Strike).
--            2. Prüfungen im SQL: Owner ist geschützt, unbekannter User scheitert, der Fall muss gegen GENAU
--               diesen User laufen (sonst ließe sich mit einem fremden Fall jeder sperren).
--            3. Ein Strike pro (User, Fall): Primärschlüssel + ON CONFLICT DO NOTHING, GET DIAGNOSTICS sagt, ob
--               wirklich eingefügt wurde. Ein Doppelklick oder Retry zählt also nicht doppelt.
--            4. Perma-Kategorie: sofort ban(..., until NULL). Sonst Strikes im gleitenden Fenster der letzten
--               D Tage zählen; ab N folgt ban(..., now() + X Tage).
--            5. ban ist ein Upsert: NULL (dauerhaft) gewinnt immer, sonst greatest(until). Eine kürzere Sperre
--               verkürzt nie eine längere, jeder weitere Strike über der Schwelle verlängert.
--            Grenzen: Kein Entsperren und kein Ablauf der Strikes (sie fallen nur aus dem Fenster). Kein
--            Fall-Protokoll; wer eins will: db/trigger-constraints/append-only-tabelle-per-trigger. Die Sperre
--            selbst (Login verweigern, Sitzungen beenden) macht die Anwendung, hier steht nur bans.until.
--            Ein Owner, der zwischen Prüfung und Sperre ernannt wird, ist nicht gedeckt.
-- Herkunft:  YourBrand.Java: mod-security/src/main/resources/db/security/002.sql (ban, add_strike),
--            mod-security/src/main/java/yb/mod/security/Policy.java (Standardwerte 3 Strikes / 90 Tage / 7 Tage),
--            docs/decisions.md (2026-12-06, security Fälle, Strikes, Sperren)
--            Siehe auch backend/lastschutz-robustheit/auto-sperre-nach-meldungen (Sperre aus Meldungen, ohne Strikes).
-- Braucht:   PostgreSQL (geprüft mit 17)
-- Starten:   psql -v ON_ERROR_STOP=1 -d <db> -f strikes-und-eskalierende-sperre.sql   (nur Schema, löscht nichts)
--            Demo mit Prüfungen: strikes-und-eskalierende-sperre.demo.sql (löscht Daten, nur Wegwerf-DB, siehe dort)
-- Geprüft:   ja, am 2026-12-07 mit dem Aufruf in der .demo.sql (postgres:17-alpine, PostgreSQL 17.12, Wegwerf-Container),
--            dazu der Race-Test am Ende der .demo.sql (zwei Sitzungen, Sperre greift)

CREATE TABLE IF NOT EXISTS users (
    id   bigint PRIMARY KEY,
    role text NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin', 'owner'))
);

-- Ein Fall = eine bestätigte Meldung/Entscheidung gegen subject_id.
CREATE TABLE IF NOT EXISTS cases (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    subject_id bigint REFERENCES users (id) ON DELETE SET NULL,
    category   text NOT NULL
);

CREATE TABLE IF NOT EXISTS strikes (
    user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    case_id bigint NOT NULL REFERENCES cases (id),
    at      timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, case_id)          -- ein Strike pro Fall, egal wie oft gerufen wird
);
CREATE INDEX IF NOT EXISTS strikes_user_at_idx ON strikes (user_id, at);

CREATE TABLE IF NOT EXISTS bans (
    user_id    bigint PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    case_id    bigint NOT NULL REFERENCES cases (id),   -- Fall, der die aktuell geltende Frist begründet
    until      timestamptz,                             -- NULL = dauerhaft
    created_at timestamptz NOT NULL DEFAULT now()
);

-- Gemeinsame Prüfungen von ban und add_strike. Eigene SQLSTATEs, damit die Anwendung sie ohne Textvergleich
-- unterscheiden kann (SK010 Owner, SK011 unbekannt, SK012 fremder Fall).
CREATE OR REPLACE FUNCTION strike_guard(p_user bigint, p_case bigint) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
    v_role text;
BEGIN
    SELECT u.role INTO v_role FROM users u WHERE u.id = p_user;
    IF v_role IS NULL THEN
        RAISE EXCEPTION 'User % unbekannt', p_user USING ERRCODE = 'SK011';
    END IF;
    IF v_role = 'owner' THEN
        -- Auch Strikes, nicht nur Sperren: sonst wäre ein Owner "fast gesperrt".
        RAISE EXCEPTION 'Owner ist geschützt' USING ERRCODE = 'SK010';
    END IF;
    IF p_case IS NULL OR NOT EXISTS (SELECT 1 FROM cases c WHERE c.id = p_case AND c.subject_id = p_user) THEN
        RAISE EXCEPTION 'Fall % gehört nicht zu User %', p_case, p_user USING ERRCODE = 'SK012';
    END IF;
END $$;

CREATE OR REPLACE FUNCTION user_lock(p_user bigint) RETURNS void LANGUAGE sql AS $$
    -- Transaktions-Lock: endet mit COMMIT/ROLLBACK, kann nicht "hängen bleiben".
    SELECT pg_advisory_xact_lock(hashtextextended('strikes.user:' || p_user, 0));
$$;

-- Sperre setzen oder verlängern. Rückgabe: die danach geltende Frist ('infinity' = dauerhaft).
CREATE OR REPLACE FUNCTION ban(p_user bigint, p_case bigint, p_until timestamptz) RETURNS timestamptz
LANGUAGE plpgsql AS $$
DECLARE
    v_until timestamptz;
BEGIN
    PERFORM user_lock(p_user);   -- derselbe Lock wie add_strike; im selben tx erneut nehmen ist erlaubt
    IF p_until IS NOT NULL AND p_until <= now() THEN
        RAISE EXCEPTION 'until liegt nicht in der Zukunft' USING ERRCODE = 'SK013';
    END IF;
    PERFORM strike_guard(p_user, p_case);
    INSERT INTO bans AS b (user_id, case_id, until) VALUES (p_user, p_case, p_until)
    ON CONFLICT (user_id) DO UPDATE SET
        -- case_id folgt der Frist, die am Ende gilt
        case_id = CASE WHEN b.until IS NULL THEN b.case_id
                       WHEN excluded.until IS NULL OR excluded.until > b.until THEN excluded.case_id
                       ELSE b.case_id END,
        -- dauerhaft gewinnt immer; sonst die spätere Frist (greatest ignoriert NULL, darum der CASE davor)
        until   = CASE WHEN b.until IS NULL OR excluded.until IS NULL THEN NULL
                       ELSE greatest(b.until, excluded.until) END
    RETURNING coalesce(b.until, 'infinity') INTO v_until;
    RETURN v_until;
END $$;

-- Strike vergeben. p_perma: Kategorie sperrt sofort dauerhaft. p_count/p_days/p_ban_days: N, D, X aus der Config
-- (Standard im Original: 3 Strikes in 90 Tagen -> 7 Tage). Rückgabe: Sperre bis ('infinity' = dauerhaft),
-- NULL = keine Sperre ausgelöst ODER Strike für diesen Fall gab es schon.
CREATE OR REPLACE FUNCTION add_strike(p_user bigint, p_case bigint, p_perma boolean,
                                      p_count int, p_days int, p_ban_days int) RETURNS timestamptz
LANGUAGE plpgsql AS $$
DECLARE
    v_new int;
    v_n   int;
BEGIN
    PERFORM user_lock(p_user);
    IF p_count < 1 OR p_days < 1 OR p_ban_days < 1 THEN
        RAISE EXCEPTION 'Config ungültig' USING ERRCODE = 'SK015';   -- Serverfehler, nicht Schuld des Clients
    END IF;
    PERFORM strike_guard(p_user, p_case);

    INSERT INTO strikes (user_id, case_id) VALUES (p_user, p_case) ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS v_new = ROW_COUNT;
    IF v_new = 0 THEN
        RETURN NULL;                       -- derselbe Fall noch einmal: zählt nicht
    END IF;

    IF p_perma THEN
        RETURN ban(p_user, p_case, NULL);
    END IF;

    -- Gleitendes Fenster: alles, was in den letzten D Tagen liegt, den neuen Strike eingeschlossen.
    SELECT count(*) INTO v_n FROM strikes
     WHERE user_id = p_user AND at > now() - make_interval(days => p_days);
    IF v_n >= p_count THEN
        RETURN ban(p_user, p_case, now() + make_interval(days => p_ban_days));
    END IF;
    RETURN NULL;
END $$;

-- Im Projekt: Funktionen nur der Moderations-Rolle geben, z. B.
--   REVOKE EXECUTE ON FUNCTION add_strike(bigint, bigint, boolean, int, int, int), ban(bigint, bigint, timestamptz) FROM PUBLIC;
--   GRANT  EXECUTE ON FUNCTION ... TO moderation;   -- plus SELECT, INSERT auf strikes und SELECT, INSERT, UPDATE auf bans
