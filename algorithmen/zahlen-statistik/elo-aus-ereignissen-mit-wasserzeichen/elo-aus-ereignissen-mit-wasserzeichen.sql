-- Elo-Wertung aus Ereignissen, stapelweise mit Wasserzeichen (PostgreSQL-Fassung)
--
-- Wozu:      Wertungen (Elo/MMR) nicht bei jedem Klick im Request ändern, sondern alle paar Minuten in
--            einem Lauf aus den seither angefallenen Ereignissen nachrechnen. Das Wasserzeichen merkt
--            sich, bis zu welchem Zeitpunkt schon gezählt wurde, damit nichts doppelt und nichts gar
--            nicht in die Wertung eingeht.
-- Ablauf:    1. Wasserzeichen-Zeile anlegen (falls neu) und mit FOR UPDATE sperren.
--            2. Fenster festlegen: (letzter Lauf, jetzt]  - links offen, rechts geschlossen.
--            3. Ereignisse im Fenster lesen und je Spieler die Änderung nach der Elo-Formel summieren,
--               gerechnet mit den Wertungen zu BEGINN des Laufs.
--            4. Ein einziges UPDATE schreibt alle Änderungen (nie unter 0).
--            5. Wasserzeichen auf "jetzt" setzen, in DERSELBEN Transaktion.
-- Herkunft:  eigenes Projekt (privat): backend/league/services.py (update_mmr, APPLY_SQL), backend/league/jobs.py
--            (dort werden die Änderungen in Python gerechnet, siehe Abschnitt 4 und die .py-Datei)
-- Braucht:   PostgreSQL 12+ (geprüft mit 16), keine Erweiterungen.
-- Starten:   createdb elo_demo && psql -v ON_ERROR_STOP=1 -d elo_demo -f elo-aus-ereignissen-mit-wasserzeichen.sql
--            (danach: dropdb elo_demo)
-- Geprüft:   ja, am 2026-11-15 mit psql -v ON_ERROR_STOP=1 gegen PostgreSQL 16 in einer eigenen Datenbank

-- ---------------------------------------------------------------- 1. Tabellen
CREATE TABLE players (
    id     bigint PRIMARY KEY,
    rating integer NOT NULL DEFAULT 1000 CHECK (rating >= 0)
);

-- Ein Ereignis: "giver" hat "receiver" bewertet. Bei kind = 'win' ist giver der Verlierer und
-- receiver der Gewinner; so passen alle Arten in dieselbe Form.
CREATE TABLE rating_events (
    id          bigserial PRIMARY KEY,
    giver_id    bigint NOT NULL REFERENCES players (id),
    receiver_id bigint NOT NULL REFERENCES players (id),
    kind        text   NOT NULL CHECK (kind IN ('like', 'superlike', 'skip', 'win')),
    created_at  timestamptz NOT NULL DEFAULT now()
);
-- Der Lauf fragt immer nach einem Zeitfenster; ohne Index wird das mit der Zeit ein Volltabellen-Scan.
CREATE INDEX rating_events_created_at_idx ON rating_events (created_at);

-- Eine Zeile pro Job. last_ok_at = "Ereignisse bis hierher sind gezählt".
CREATE TABLE job_watermarks (
    name       text PRIMARY KEY,
    last_ok_at timestamptz
);

-- ---------------------------------------------------------------- 2. Elo-Formel
-- Erwartungswert des Empfängers gegen den Geber (0..1). Gleiche Wertung -> 0.5.
-- 400.0 (nicht 400): mit ganzen Zahlen würde die Division abschneiden.
CREATE FUNCTION elo_expected(giver integer, receiver integer) RETURNS double precision
    LANGUAGE sql IMMUTABLE AS
$$ SELECT 1 / (1 + power(10::double precision, (giver - receiver) / 400.0)) $$;

-- ---------------------------------------------------------------- 3. Der Lauf
CREATE FUNCTION run_rating_update(
    p_now   timestamptz DEFAULT now(),
    p_k     double precision DEFAULT 16,  -- Gewicht für like/skip
    p_k_win double precision DEFAULT 24   -- Gewicht für Siege
) RETURNS integer
    LANGUAGE plpgsql AS
$$
DECLARE
    v_since   timestamptz;
    v_changed integer;
BEGIN
    INSERT INTO job_watermarks (name) VALUES ('rating') ON CONFLICT (name) DO NOTHING;

    -- FOR UPDATE sperrt die Zeile bis zum Ende der Transaktion. Startet ein zweiter Lauf gleichzeitig
    -- (Cron überlappt, zwei Worker), wartet er hier, liest danach das NEUE Wasserzeichen und findet ein
    -- leeres Fenster. Ohne die Sperre würden beide dasselbe Fenster rechnen und alles doppelt zählen.
    SELECT coalesce(last_ok_at, p_now - interval '15 minutes')  -- erster Lauf: nur die letzten 15 Minuten
    INTO v_since
    FROM job_watermarks
    WHERE name = 'rating'
    FOR UPDATE;

    -- Zeitpunkt nicht nach dem Wasserzeichen (Uhr-Sprung, Handaufruf mit älterer Zeit): nichts rechnen. Das Wasserzeichen darf nie zurückwandern, sonst würden schon gewertete Ereignisse im nächsten Lauf noch einmal zählen.
    IF p_now <= v_since THEN
        RETURN 0;
    END IF;

    -- Ein einziges Statement: alle Zeilen sehen die Wertungen zu Beginn. Die Reihenfolge der Ereignisse
    -- im Fenster spielt deshalb keine Rolle (anders als beim klassischen Elo Spiel für Spiel).
    WITH scored AS (
        SELECT e.kind, e.giver_id, e.receiver_id, elo_expected(g.rating, r.rating) AS expected
        FROM rating_events e
                 JOIN players g ON g.id = e.giver_id
                 JOIN players r ON r.id = e.receiver_id
             -- Links offen (>), rechts geschlossen (<=): ein Ereignis genau auf der Grenze gehört zu
             -- genau einem Lauf. Mit >= und <= würde es zweimal gezählt.
        WHERE e.created_at > v_since
          AND e.created_at <= p_now
    ),
    parts AS (
        SELECT receiver_id AS player_id,
               CASE kind
                   WHEN 'skip'      THEN -p_k * expected             -- erwarteter Korb kostet wenig
                   WHEN 'like'      THEN  p_k * (1 - expected)       -- unerwarteter Zuspruch bringt viel
                   WHEN 'superlike' THEN  p_k * (1 - expected) * 2
                   WHEN 'win'       THEN  p_k_win * (1 - expected)
               END AS delta
        FROM scored
        UNION ALL
        -- Ein Sieg ist ein Nullsummenspiel: der Verlierer verliert, was der Gewinner bekommt.
        SELECT giver_id, -p_k_win * (1 - expected)
        FROM scored
        WHERE kind = 'win'
    ),
    delta AS (
        -- Erst summieren, dann EINMAL runden. Jede Einzeländerung zu runden würde die Fehler aufaddieren.
        SELECT player_id, round(sum(delta))::integer AS delta
        FROM parts
        GROUP BY player_id
        HAVING round(sum(delta)) <> 0
    )
    UPDATE players p
    SET rating = greatest(0, p.rating + d.delta)
    FROM delta d
    WHERE p.id = d.player_id;
    GET DIAGNOSTICS v_changed = ROW_COUNT;

    -- In derselben Transaktion wie das UPDATE: bricht der Lauf ab, rollt beides zurück, und der
    -- nächste Lauf rechnet dasselbe Fenster noch einmal vollständig.
    UPDATE job_watermarks SET last_ok_at = p_now WHERE name = 'rating';
    RETURN v_changed;
END
$$;

-- Fallstrick Zeitstempel-Wasserzeichen: Ein Ereignis, dessen Transaktion VOR p_now begonnen hat, aber
-- erst NACH dem Lauf committet, trägt einen Zeitstempel im schon abgeschlossenen Fenster und wird nie
-- gezählt. Wo das vorkommen kann (lange Transaktionen), p_now um eine Sicherheitsspanne zurücksetzen
-- (z. B. now() - interval '30 seconds').

-- ---------------------------------------------------------------- 4. Demo mit Prüfungen
INSERT INTO players (id) VALUES (1), (2), (3), (4), (5), (6);

-- Feste Zeitpunkte statt now(), damit die Demo bei jedem Start dasselbe rechnet.
INSERT INTO job_watermarks (name, last_ok_at) VALUES ('rating', '2026-01-01 12:00+00');
INSERT INTO rating_events (giver_id, receiver_id, kind, created_at) VALUES
    (2, 1, 'like',      '2026-01-01 12:05+00'),
    (3, 4, 'skip',      '2026-01-01 12:06+00'),
    (4, 2, 'superlike', '2026-01-01 12:07+00'),
    (6, 5, 'win',       '2026-01-01 12:08+00'),  -- 5 schlägt 6
    (2, 3, 'like',      '2026-01-01 12:15+00'),  -- genau auf der Grenze des ersten Laufs
    (1, 3, 'like',      '2026-01-01 12:20+00');  -- gehört erst zum zweiten Lauf

DO $$
DECLARE
    n integer;
BEGIN
    ASSERT elo_expected(1000, 1000) = 0.5;
    -- Zuspruch von einem höher Bewerteten zählt mehr als von einem niedriger Bewerteten.
    ASSERT 16 * (1 - elo_expected(1400, 1000)) > 16 * (1 - elo_expected(600, 1000));

    n := run_rating_update('2026-01-01 12:15+00');
    ASSERT n = 6, format('erster Lauf: %s geändert', n);
    ASSERT (SELECT array_agg(rating ORDER BY id) FROM players) = ARRAY [1008, 1016, 1008, 992, 1012, 988],
        (SELECT array_agg(rating ORDER BY id)::text FROM players);

    -- Zweiter Lauf zum selben Zeitpunkt: leeres Fenster, nichts wird doppelt gezählt.
    ASSERT run_rating_update('2026-01-01 12:15+00') = 0;
    -- Älterer Zeitpunkt (Handaufruf, Uhr-Sprung): nichts rechnen, Wasserzeichen bleibt bei 12:15.
    ASSERT run_rating_update('2026-01-01 12:03+00') = 0;
    ASSERT (SELECT last_ok_at FROM job_watermarks WHERE name = 'rating') = '2026-01-01 12:15+00';

    -- Dritter Lauf: nur das Ereignis von 12:20, das Grenz-Ereignis von 12:15 nicht noch einmal.
    ASSERT run_rating_update('2026-01-01 12:30+00') = 1;
    ASSERT (SELECT rating FROM players WHERE id = 3) = 1016;
    ASSERT (SELECT last_ok_at FROM job_watermarks WHERE name = 'rating') = '2026-01-01 12:30+00';
END
$$;

-- Variante wie im Original: Die Anwendung rechnet die Änderungen selbst und schreibt sie mit EINEM
-- Sammel-UPDATE statt einem UPDATE pro Spieler. Die VALUES-Liste wird mit Platzhaltern gebaut
-- (%s::bigint, %s::int je Zeile), nie durch Einsetzen von Werten in den SQL-Text. Die Typangaben
-- sind nötig, weil PostgreSQL Platzhalter in VALUES sonst als text ansieht.
UPDATE players AS p
SET rating = greatest(0, p.rating + v.delta)
FROM (VALUES (1::bigint, 8::int), (4, -2000)) AS v (player_id, delta)
WHERE p.id = v.player_id;

DO $$
BEGIN
    ASSERT (SELECT rating FROM players WHERE id = 1) = 1016;
    ASSERT (SELECT rating FROM players WHERE id = 4) = 0;  -- greatest(0, ...) fängt den Absturz ab
    RAISE NOTICE 'ok';
END
$$;
