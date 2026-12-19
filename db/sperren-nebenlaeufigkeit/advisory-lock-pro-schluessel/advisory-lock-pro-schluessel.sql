-- Transaktions-Advisory-Lock pro Schlüssel oder Paar
-- Wozu:      Zwei gleichzeitige Vorgänge zum selben Schlüssel (User, Paar) sollen nacheinander laufen,
--            obwohl es noch keine Zeile gibt, die man mit FOR UPDATE sperren könnte ("lesen, rechnen,
--            einfügen"). Ein Advisory-Lock sperrt keinen Datensatz, sondern eine frei gewählte Zahl.
-- Ablauf:    1. Transaktion beginnen.
--            2. pg_advisory_xact_lock(<Zahl aus dem Schlüssel>) holen; der zweite Aufrufer wartet hier.
--            3. ERST DANACH prüfen (Idempotenz, vorhandener Stand) und schreiben.
--            4. COMMIT/ROLLBACK gibt die Sperre von selbst frei.
--            Voraussetzung (Paar-Sperre): Isolationsstufe READ COMMITTED (PostgreSQL-Standard). Unter
--            REPEATABLE READ/SERIALIZABLE entsteht der Snapshot schon beim ersten Statement der Transaktion,
--            also vor dem Sperren: das Gegen-Like bleibt unsichtbar und es gibt gar kein Match. Dann die
--            Sperre als allererstes Statement holen (vor jeder Abfrage) oder Transaktion bei Konflikt wiederholen.
-- Herkunft:  YourBrand: backend/src/modules/core/payment/premium-unlock.provider.ts (Lock pro User),
--            eigenes Projekt (privat): backend/discover/services.py (Lock pro sortiertem Nutzerpaar)
-- Braucht:   PostgreSQL (geprüft mit 16), sonst nichts.
-- Starten:   createdb ref_demo && psql -v ON_ERROR_STOP=1 -d ref_demo -f advisory-lock-pro-schluessel.sql
-- Geprüft:   ja, am 2026-11-15 mit psql -v ON_ERROR_STOP=1 -f (PostgreSQL 16, eigene Datenbank; eine Sitzung,
--            das Warten zweier Sitzungen zeigen die .ts- und die .django.py-Datei)

-- Kniffe:
-- - "xact"-Variante nehmen: sie hängt an der Transaktion. pg_advisory_lock (ohne xact) hängt an der
--   Sitzung und bleibt bei Connection-Pools liegen, wenn man das Freigeben vergisst.
-- - Der Schlüssel ist eine Zahl (bigint oder zwei int). Aus Text macht hashtext() 32 Bit,
--   hashtextextended(text, 0) 64 Bit. Ein Hash-Zusammenstoß ist harmlos: zwei fremde Schlüssel
--   warten dann unnötig aufeinander, falsch wird nichts. Beide Funktionen sind interne Hashes und
--   nicht für gespeicherte Werte gedacht; für eine Sperre, die nur im Arbeitsspeicher lebt, reicht das.
-- - Präfix im Schlüsseltext ('premium-', 'swipe:'), damit sich verschiedene Verwendungen nicht treffen.
-- - Setzt READ COMMITTED voraus (siehe Kopf): Test mit zwei Sitzungen, die swipe(1,2) und swipe(2,1) gleichzeitig
--   aufrufen, ergibt dort genau ein Match, unter REPEATABLE READ keines.
-- - Alle Code-Pfade, die sich ausschließen sollen, müssen dieselbe Sperre holen. Sie schützt nur,
--   wer mitmacht.

CREATE TABLE subscriptions (
    id              bigserial PRIMARY KEY,
    user_id         int NOT NULL,
    idempotency_key text NOT NULL UNIQUE,
    started_at      timestamptz NOT NULL,
    expires_at      timestamptz NOT NULL
);

-- ── Variante 1: Lock pro Schlüssel gegen überlappende Doppelbuchung ─────────────────────────────
-- Mehrere Gutscheine stapeln sich: der neue Zeitraum beginnt, wo der letzte endet. Ohne Sperre lesen
-- zwei gleichzeitige Einlösungen dasselbe MAX(expires_at) und die Zeiträume überlappen.
CREATE FUNCTION grant_premium(p_user int, p_days int, p_key text) RETURNS boolean
    LANGUAGE plpgsql AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(hashtext('premium-' || p_user));
    -- Idempotenz erst NACH der Sperre prüfen: vorher könnte ein paralleler Lauf mit demselben
    -- Schlüssel gerade einfügen, und man sähe ihn noch nicht.
    IF EXISTS (SELECT 1 FROM subscriptions WHERE idempotency_key = p_key) THEN
        RETURN false;
    END IF;
    INSERT INTO subscriptions (user_id, idempotency_key, started_at, expires_at)
    SELECT p_user, p_key, s.start, s.start + make_interval(days => p_days)
      -- Aggregat ohne GROUP BY liefert immer genau eine Zeile, auch ohne Treffer (dann MAX = NULL).
      FROM (SELECT GREATEST(now(), COALESCE(max(expires_at), now())) AS start
              FROM subscriptions
             WHERE user_id = p_user AND expires_at > now()) s;
    RETURN true;
END;
$$;

-- ── Variante 2: Lock pro Paar, gegenseitiges Like wird genau ein Match ──────────────────────────
CREATE TABLE swipes (
    swiper_id int NOT NULL,
    swiped_id int NOT NULL,
    action    text NOT NULL CHECK (action IN ('like', 'skip')),
    PRIMARY KEY (swiper_id, swiped_id)
);
CREATE TABLE matches (
    user_a_id int NOT NULL,
    user_b_id int NOT NULL,
    CHECK (user_a_id < user_b_id),
    PRIMARY KEY (user_a_id, user_b_id)
);

CREATE FUNCTION swipe(p_me int, p_other int, p_action text) RETURNS boolean  -- true = neues Match
    LANGUAGE plpgsql AS $$
DECLARE
    low  int := least(p_me, p_other);
    high int := greatest(p_me, p_other);
    is_new boolean := false;
BEGIN
    -- IDs sortieren: A->B und B->A müssen denselben Sperrschlüssel bilden, sonst sperren sie
    -- verschiedene Zahlen und sehen das Like des anderen beide nicht (kein Match).
    PERFORM pg_advisory_xact_lock(hashtextextended(format('swipe:%s:%s', low, high), 0));
    INSERT INTO swipes VALUES (p_me, p_other, p_action)
        ON CONFLICT (swiper_id, swiped_id) DO UPDATE SET action = EXCLUDED.action;
    IF p_action = 'like' AND EXISTS (
        SELECT 1 FROM swipes WHERE swiper_id = p_other AND swiped_id = p_me AND action = 'like') THEN
        INSERT INTO matches VALUES (low, high) ON CONFLICT DO NOTHING;
        -- FOUND ist nur wahr, wenn wirklich eingefügt wurde: Benachrichtigungen nur bei neuem Match.
        is_new := FOUND;
    END IF;
    RETURN is_new;
END;
$$;


-- ───────────────────────────── Demo mit Prüfungen ─────────────────────────────
DO $$
BEGIN
    ASSERT grant_premium(1, 30, 'code-A');
    ASSERT grant_premium(1, 30, 'code-B');
    ASSERT NOT grant_premium(1, 30, 'code-A'), 'gleicher Schluessel bucht nicht nochmal';
    ASSERT (SELECT count(*) FROM subscriptions) = 2;
    -- Zeiträume liegen lückenlos hintereinander: B beginnt, wo A endet.
    ASSERT (SELECT b.started_at = a.expires_at FROM subscriptions a, subscriptions b
             WHERE a.idempotency_key = 'code-A' AND b.idempotency_key = 'code-B'), 'gestapelt statt ueberlappt';
    ASSERT (SELECT max(expires_at) = now() + interval '60 days' FROM subscriptions);

    ASSERT NOT swipe(1, 2, 'like'), 'einseitiges Like ist kein Match';
    ASSERT swipe(2, 1, 'like'),     'Gegen-Like macht das Match';
    ASSERT NOT swipe(1, 2, 'like'), 'wiederholtes Like meldet kein neues Match';
    ASSERT (SELECT count(*) FROM matches) = 1;

    -- Die Sperre ist in pg_locks sichtbar und gehört zu dieser Transaktion.
    ASSERT (SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid()) >= 2;
    RAISE NOTICE 'advisory-lock: alle Pruefungen bestanden';
END;
$$;
-- Nach dem Ende der Transaktion (hier: des DO-Blocks) ist nichts mehr gesperrt.
DO $$
BEGIN
    ASSERT (SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid()) = 0;
END;
$$;
