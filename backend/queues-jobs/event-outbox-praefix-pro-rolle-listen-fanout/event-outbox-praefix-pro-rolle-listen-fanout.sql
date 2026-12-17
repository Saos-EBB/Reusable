-- Event-Outbox in Postgres: jedes Modul sendet nur Events mit eigenem Präfix, ein Verteiler fächert auf Jobs je Hörer auf
-- Wozu:      Module (je eine DB-Login-Rolle) sollen sich gegenseitig Events schicken ("bestellung.bezahlt" →
--            Rechnung, Mail, Lager), ohne sich direkt aufzurufen und ohne Redis. Das Event muss mit der Fachänderung
--            stehen oder fallen, und kein Modul darf Events im Namen eines anderen senden.
-- Ablauf:    1. Das Modul ruft in SEINER Transaktion sende_event(name, daten) auf. Die Funktion ist SECURITY DEFINER,
--               Module haben auf outbox selbst keine Rechte. Sie prüft das Namensformat (sonst 22023) und dass das
--               Präfix vor dem Punkt (mit '-' → '_') gleich session_user ist (sonst 42501): Rolle mod_a darf nur
--               "mod-a.*" senden. session_user, nicht current_user: im Definer ist current_user der Eigentümer.
--            2. INSERT in outbox und pg_notify(<kanal>) laufen in der Transaktion des Moduls. Rollback nimmt beides
--               mit; NOTIFY wird erst beim Commit zugestellt, der Verteiler sieht also nie ein halbes Event.
--            3. Der Verteiler (eigene Rolle, siehe .ts) hört per LISTEN, holt Zeilen mit DELETE ... WHERE id IN
--               (SELECT ... FOR UPDATE SKIP LOCKED) RETURNING und legt je Hörer einen Job "ev.<hörer>.<event>" in
--               jobs an, alles in EINER Transaktion. Mehrere Verteiler stören sich nicht.
--            4. jobs: Worker holt fällige Jobs ebenfalls mit SKIP LOCKED; Fehler → versuche + 1 und Backoff, nach
--               N Versuchen queue = 'tot' (eigene Dead-Queue, alte Queue in queue_vorher).
--            Grenzen: Zustellung mindestens einmal (Handler müssen idempotent sein, event_id hilft). Reihenfolge
--            nur innerhalb eines Verteiler-Stapels nach id, nicht über Hörer hinweg. Superuser und der Eigentümer
--            umgehen die Prüfung (direkter INSERT); Module dürfen darum keine dieser Rollen sein.
-- Herkunft:  Saos' eigener Code, myWebLib: packages/kernel/db/kernel/002.sql (kernel.outbox, kernel.sende_event),
--            packages/kernel/src/queue.ts (Verteiler mit LISTEN, 5-s-Polling, pg-boss-Queues ev.<hoerer>.<event>,
--            Dead-Letter kernel.tot). Hier eigene kleine Fassung mit einfacher Jobtabelle statt pg-boss (MIT).
--            Abgrenzung: backend/mail-dokumente/mail-outbox-skip-locked (eine Outbox, ein Empfänger: SMTP),
--            backend/queues-jobs/queue-und-cron-in-postgres-pg-boss (Jobs mit pg-boss, dort gehört die Jobtabelle
--            im Projekt hin), db/trigger-constraints/audit-trigger-security-definer (gleiches Definer-Muster für Audit).
-- Braucht:   PostgreSQL 13+ (geprüft mit 16); einspielen als NICHT-Superuser-Rolle, die danach Eigentümer ist.
-- Starten:   als Eigentümer: psql -v ON_ERROR_STOP=1 -d <db> -c 'SET search_path = <schema>' \
--              -f event-outbox-praefix-pro-rolle-listen-fanout.sql
--            dann je Modul-Rolle: SELECT outbox_erlaube_modul('<rolle>');
--            und für die Verteiler-Rolle: SELECT outbox_erlaube_verteiler('<rolle>');
--            Demo mit Prüfungen: event-outbox-praefix-pro-rolle-listen-fanout.test.ts (legt Rollen an, nur Wegwerf-Cluster)
-- Geprüft:   ja, am 2026-12-17 mit dem Test in der .test.ts: 9 Tests grün (PostgreSQL 16.16 aus postgres:16-alpine,
--            Wegwerf-Container); Gegenprobe mit current_user statt session_user: 5 Tests rot

CREATE TABLE IF NOT EXISTS outbox (
    id      bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name    text        NOT NULL,
    daten   jsonb       NOT NULL,
    erstellt timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS jobs (
    id           bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    queue        text        NOT NULL,              -- ev.<hörer>.<event> oder 'tot'
    queue_vorher text,                              -- gesetzt, sobald der Job in 'tot' liegt
    event_id     bigint      NOT NULL,              -- outbox.id: Schlüssel für idempotente Handler
    daten        jsonb       NOT NULL,
    versuche     int         NOT NULL DEFAULT 0,
    faellig      timestamptz NOT NULL DEFAULT now(),
    fehler       text,
    -- Zweite Sicherung: dasselbe Event landet je Hörer höchstens einmal (auch nach Absturz und Wiederholung).
    UNIQUE (event_id, queue)
);
CREATE INDEX IF NOT EXISTS jobs_faellig ON jobs (queue, faellig) WHERE queue <> 'tot';

CREATE OR REPLACE FUNCTION sende_event(p_name text, p_daten jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
    IF p_name IS NULL OR p_name !~ '^[a-z][a-z0-9-]*\.[a-z][a-z0-9_]*$' THEN
        RAISE EXCEPTION 'Eventname ungültig: %', p_name USING ERRCODE = '22023';
    END IF;
    IF replace(split_part(p_name, '.', 1), '-', '_') <> session_user THEN
        RAISE EXCEPTION 'Rolle % darf Event % nicht senden', session_user, p_name USING ERRCODE = '42501';
    END IF;
    INSERT INTO outbox (name, daten) VALUES (p_name, coalesce(p_daten, 'null'::jsonb));
    PERFORM pg_notify('outbox', '');   -- leer: der Verteiler liest ohnehin die Tabelle
END $$;

-- Fester search_path mit pg_temp am Ende, sonst könnte ein Aufrufer eine temporäre Tabelle "outbox" unterschieben.
-- Mit festem Schema im Projekt direkt in CREATE FUNCTION: SET search_path = pg_catalog, <schema>, pg_temp
DO $$ BEGIN
    EXECUTE format('ALTER FUNCTION sende_event(text, jsonb) SET search_path = pg_catalog, %I, pg_temp', current_schema());
END $$;
REVOKE ALL ON FUNCTION sende_event(text, jsonb) FROM PUBLIC;

-- Modul-Rolle: nur EXECUTE auf sende_event, keine Rechte auf outbox oder jobs.
CREATE OR REPLACE FUNCTION outbox_erlaube_modul(p_rolle text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO %I', current_schema(), p_rolle);
    EXECUTE format('GRANT EXECUTE ON FUNCTION sende_event(text, jsonb) TO %I', p_rolle);
END $$;

-- Verteiler: liest und löscht outbox (UPDATE nur, weil FOR UPDATE es verlangt), schreibt und bearbeitet jobs.
CREATE OR REPLACE FUNCTION outbox_erlaube_verteiler(p_rolle text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO %I', current_schema(), p_rolle);
    EXECUTE format('GRANT SELECT, UPDATE, DELETE ON outbox TO %I', p_rolle);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON jobs TO %I', p_rolle);
END $$;
REVOKE ALL ON FUNCTION outbox_erlaube_modul(text), outbox_erlaube_verteiler(text) FROM PUBLIC;
