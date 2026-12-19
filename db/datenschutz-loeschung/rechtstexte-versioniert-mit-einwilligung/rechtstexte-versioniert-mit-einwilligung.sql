-- Rechtstexte versioniert (Hash entscheidet) und Einwilligung auf genau die Version (Art. 7 Abs. 1 DSGVO)
-- Wozu:      Wer eine Einwilligung belegen muss, braucht später den genauen Text, dem zugestimmt wurde. Darum hat
--            jede Fassung von AGB/Datenschutz eine eigene Zeile mit Versionsnummer, und jede Einwilligung zeigt per
--            Fremdschlüssel auf genau diese Zeile. Ein Import beim Start legt nur dann eine neue Version an, wenn
--            sich der Text wirklich geändert hat.
-- Ablauf:    1. documents: UNIQUE (kind, lang, version), dazu sha256 des normalisierten Texts.
--            2. import_document(kind, lang, body) normalisiert (CRLF -> LF, außen getrimmt, ein \n am Ende),
--               rechnet sha256 selbst und legt Version n+1 nur bei anderem Hash an. Das läuft unter einem
--               Advisory Lock in der Zwei-int-Form (Namensraum, Schlüssel): Bei Blue-Green starten zwei
--               Instanzen gleichzeitig, ohne Lock rechnen beide "n+1": eine scheitert am UNIQUE (mit
--               ON CONFLICT DO NOTHING ginge ihre Fassung still verloren). Mit Lock wartet die zweite und sieht
--               danach den neuen Hash (gleicher Text: nichts tun, anderer Text: n+2).
--            3. state ist eine Ein-Zeilen-Tabelle (id boolean PRIMARY KEY CHECK (id)) für die Standardsprache.
--            4. consents ist nur zum Anhängen (Trigger, siehe db/trigger-constraints/append-only-tabelle-per-trigger)
--               und speichert document_id: der Beleg, welcher Fassung zugestimmt wurde.
--            5. record_consent(user, kinds[]) prüft ERST alle Arten und schreibt DANN: eine unbekannte Art
--               schreibt gar nichts (alles oder nichts). Doppelte Arten zählen einmal.
--            6. record_own_consent(kinds[]) ist ein schmaler Port für andere Module: User kommt aus
--               current_user_id() (app.current_user_id der Transaktion), nur art9_*-Arten. Ein Modul kann damit
--               weder für fremde User noch AGB-Zustimmungen schreiben.
--            Grenzen: Widerruf ist nicht erfasst (consents kennt nur "zugestimmt"); dafür braucht es eine eigene
--            Art oder Tabelle. Keine Aufbewahrungsfrist. Die Einwilligung gilt der neuesten Version der
--            STANDARDSPRACHE, nicht der Sprache, die der User gelesen hat. Die Funktionen sind SECURITY DEFINER;
--            die Rechte (REVOKE/GRANT) stehen am Ende als Muster.
-- Herkunft:  YourBrand.Java: mod-legal/src/main/resources/db/legal/001.sql, 002.sql,
--            mod-legal/src/main/java/yb/mod/legal/LegalImport.java (Import dort in Java, hier als SQL-Funktion),
--            docs/decisions.md (2026-12-05 legal; Art.-9-Port und offene Frage Widerruf)
-- Braucht:   PostgreSQL 11+ (sha256()), geprüft mit 17
-- Starten:   psql -v ON_ERROR_STOP=1 -d <db> -f rechtstexte-versioniert-mit-einwilligung.sql   (nur Schema, löscht nichts)
--            Demo mit Prüfungen: rechtstexte-versioniert-mit-einwilligung.demo.sql (nur Wegwerf-DB, siehe dort)
-- Geprüft:   ja, am 2026-12-07 mit dem Aufruf in der .demo.sql (postgres:17-alpine, PostgreSQL 17.12, Wegwerf-Container),
--            dazu von Hand zwei Sitzungen parallel (A: BEGIN; import; pg_sleep(3); COMMIT, B: import):
--            anderer Text -> B wartet und bekommt Version 2, gleicher Text -> B bekommt dieselbe Version

CREATE TABLE IF NOT EXISTS documents (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kind         text  NOT NULL CHECK (kind IN ('terms', 'privacy', 'imprint', 'art9_health', 'art9_religion')),
    lang         text  NOT NULL CHECK (lang ~ '^[a-z]{2}$'),
    version      int   NOT NULL CHECK (version >= 1),
    body         text  NOT NULL CHECK (body <> ''),
    sha256       bytea NOT NULL,
    published_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (kind, lang, version)
);

CREATE TABLE IF NOT EXISTS consents (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id     bigint NOT NULL,                              -- nur die ID: bleibt nach Löschung des Users als Beleg
    document_id bigint NOT NULL REFERENCES documents (id),    -- genau die Fassung, der zugestimmt wurde
    kind        text   NOT NULL,                              -- doppelt geführt, damit Export/Abfrage ohne Join geht
    version     int    NOT NULL,
    given_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS consents_user_idx ON consents (user_id);

-- Ein-Zeilen-Tabelle: der PK ist boolean und darf nur true sein, also gibt es höchstens eine Zeile.
CREATE TABLE IF NOT EXISTS state (
    id           boolean PRIMARY KEY DEFAULT true CHECK (id),
    default_lang text NOT NULL CHECK (default_lang ~ '^[a-z]{2}$')
);

-- Nur anhängen, auch für den Eigentümer (ein REVOKE bindet den Eigentümer nicht, der Trigger schon).
CREATE OR REPLACE FUNCTION consents_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'consents ist nur zum Anhängen' USING ERRCODE = 'integrity_constraint_violation';
END $$;
DROP TRIGGER IF EXISTS consents_no_change ON consents;
CREATE TRIGGER consents_no_change BEFORE UPDATE OR DELETE ON consents
    FOR EACH ROW EXECUTE FUNCTION consents_append_only();
DROP TRIGGER IF EXISTS consents_no_truncate ON consents;
CREATE TRIGGER consents_no_truncate BEFORE TRUNCATE ON consents
    FOR EACH STATEMENT EXECUTE FUNCTION consents_append_only();

CREATE OR REPLACE FUNCTION current_user_id() RETURNS bigint LANGUAGE sql STABLE AS $$
    SELECT nullif(current_setting('app.current_user_id', true), '')::bigint
$$;

-- Standardsprache setzen (Upsert auf die eine Zeile). Läuft beim Import mit.
CREATE OR REPLACE FUNCTION set_default_lang(p_lang text) RETURNS void LANGUAGE sql AS $$
    INSERT INTO state (id, default_lang) VALUES (true, p_lang)
    ON CONFLICT (id) DO UPDATE SET default_lang = excluded.default_lang
$$;

-- Text importieren. Rückgabe: die danach geltende Version (neu oder unverändert).
CREATE OR REPLACE FUNCTION import_document(p_kind text, p_lang text, p_body text) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
    v_body   text;
    v_sha    bytea;
    v_latest int;
    v_old    bytea;
BEGIN
    -- Zwei-int-Form: eigener Namensraum ('LEGA' als int), Schlüssel 1 = Import. Überschneidet sich nicht mit
    -- Locks in der bigint-Form (getrennte Schlüsselräume).
    PERFORM pg_advisory_xact_lock(x'4C454741'::int, 1);
    v_body := btrim(regexp_replace(p_body, E'\r\n?', E'\n', 'g'), E' \n\t﻿');
    IF v_body = '' THEN
        RAISE EXCEPTION 'import_document: % % ist leer', p_kind, p_lang;
    END IF;
    v_body := v_body || E'\n';
    v_sha  := sha256(convert_to(v_body, 'UTF8'));

    SELECT d.version, d.sha256 INTO v_latest, v_old
    FROM documents d WHERE d.kind = p_kind AND d.lang = p_lang
    ORDER BY d.version DESC LIMIT 1;
    IF v_old = v_sha THEN
        RETURN v_latest;                                    -- gleicher Text: keine neue Version
    END IF;
    -- Auch die Rückkehr zu einem älteren Text ist eine neue Version: Einwilligungen zeigen auf Zeilen, nicht auf Hashes.
    INSERT INTO documents (kind, lang, version, body, sha256)
    VALUES (p_kind, p_lang, coalesce(v_latest, 0) + 1, v_body, v_sha);
    RETURN coalesce(v_latest, 0) + 1;
END $$;

-- Neueste Fassung pro Art in der Standardsprache.
CREATE OR REPLACE VIEW current_documents AS
SELECT DISTINCT ON (d.kind) d.id, d.kind, d.lang, d.version
FROM documents d JOIN state s ON s.default_lang = d.lang
ORDER BY d.kind, d.version DESC;

CREATE OR REPLACE FUNCTION record_consent(p_user bigint, p_kinds text[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
    k text;
BEGIN
    IF p_user IS NULL THEN
        RAISE EXCEPTION 'record_consent: user ist NULL';
    END IF;
    IF p_kinds IS NULL OR cardinality(p_kinds) = 0 THEN
        RAISE EXCEPTION 'record_consent: keine Arten';
    END IF;
    -- Erst alles prüfen ...
    FOR k IN SELECT DISTINCT unnest(p_kinds) LOOP
        IF k IS NULL OR NOT EXISTS (SELECT 1 FROM current_documents c WHERE c.kind = k) THEN
            RAISE EXCEPTION 'record_consent: kein Dokument für Art %', k USING ERRCODE = 'no_data_found';
        END IF;
    END LOOP;
    -- ... dann schreiben (ein Statement, DISTINCT über die View: doppelte Arten zählen einmal).
    INSERT INTO consents (user_id, document_id, kind, version)
    SELECT p_user, c.id, c.kind, c.version FROM current_documents c WHERE c.kind = ANY (p_kinds);
END $$;

-- Schmaler Port: kein User-Parameter, nur Art.-9-Einwilligungen.
CREATE OR REPLACE FUNCTION record_own_consent(p_kinds text[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
    v_user bigint := current_user_id();
    k      text;
BEGIN
    IF v_user IS NULL THEN
        RAISE EXCEPTION 'record_own_consent: kein User in der Transaktion';
    END IF;
    IF p_kinds IS NULL OR cardinality(p_kinds) = 0 THEN
        RAISE EXCEPTION 'record_own_consent: keine Arten';
    END IF;
    FOREACH k IN ARRAY p_kinds LOOP
        IF k IS NULL OR k NOT LIKE 'art9\_%' THEN
            RAISE EXCEPTION 'record_own_consent: nur art9_*-Arten, nicht %', k USING ERRCODE = 'insufficient_privilege';
        END IF;
    END LOOP;
    PERFORM record_consent(v_user, p_kinds);
END $$;

-- SECURITY DEFINER braucht einen festen search_path mit pg_temp am Ende, sonst kann ein Aufrufer per temporärer
-- Tabelle "documents" unterschieben. Im Projekt mit festem Schemanamen direkt in CREATE FUNCTION schreiben
-- (SET search_path = pg_catalog, legal, pg_temp); hier ist das Schema erst beim Einspielen bekannt.
DO $$
DECLARE
    f text;
BEGIN
    FOREACH f IN ARRAY ARRAY['import_document(text, text, text)', 'record_consent(bigint, text[])',
                             'record_own_consent(text[])'] LOOP
        EXECUTE format('ALTER FUNCTION %s SET search_path = pg_catalog, %I, pg_temp', f, current_schema());
        EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    END LOOP;
END $$;
-- Im Projekt danach z. B.:
--   GRANT EXECUTE ON FUNCTION record_consent(bigint, text[]) TO auth;      -- Registrierung (AGB, Datenschutz)
--   GRANT EXECUTE ON FUNCTION record_own_consent(text[])     TO profile;   -- nur eigene Art.-9-Einwilligungen
--   GRANT SELECT ON consents TO legal;                                     -- Export; geschrieben wird nur per Funktion
