-- Demo mit Prüfungen zu prompt-kandidat-gegen-pruefset-befoerdern.sql (nur Wegwerf-DB)
-- ACHTUNG: Diese Datei löscht Daten (TRUNCATE) und legt Beispieldaten an. Nie in eine echte Datenbank
--          einspielen. Sie bricht ab, wenn nicht im Schema demo_prompt gearbeitet wird; der Aufruf unten
--          legt dieses Schema an, spielt Schema und Demo darin ein und löscht es wieder.
-- Starten:   psql -v ON_ERROR_STOP=1 -d <wegwerf-db> -c 'CREATE SCHEMA demo_prompt' -c 'SET search_path = demo_prompt' \
--              -f prompt-kandidat-gegen-pruefset-befoerdern.sql -f prompt-kandidat-gegen-pruefset-befoerdern.demo.sql \
--              -c 'DROP SCHEMA demo_prompt CASCADE'
-- Geprüft:   ja, am 2026-12-17 mit dem Aufruf oben gegen postgres:17-alpine (PostgreSQL 17.12, Wegwerf-Container)
--            → "demo ok"; Gegenprobe ohne Trigger bricht mit "satz ließ sich umhängen" ab, im Schema public
--            bricht die Schutzprüfung ab

DO $$ BEGIN
    IF current_schema() IS DISTINCT FROM 'demo_prompt' THEN
        RAISE EXCEPTION 'Demo nur im Schema demo_prompt (siehe Starten), nicht in %', current_schema();
    END IF;
END $$;

TRUNCATE labels, prompt_versionen;

-- 1. satz ist fest: UPDATE von satz wirft, UPDATE der Kategorie geht.
INSERT INTO labels (id, fall_ref, text, kategorie, satz)
VALUES ('00000000-0000-4000-8000-000000000001', 'mail-1', 'Rechnung Nr. 4711 anbei', 'rechnung', 'pruefung');

DO $$ BEGIN
    BEGIN
        UPDATE labels SET satz = 'beispiel' WHERE fall_ref = 'mail-1';
        RAISE EXCEPTION 'FEHLER: satz ließ sich umhängen';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM NOT LIKE '%ist nach dem Einfügen fest%' THEN RAISE; END IF;
    END;
    UPDATE labels SET kategorie = 'mahnung' WHERE fall_ref = 'mail-1';
    ASSERT (SELECT kategorie FROM labels WHERE fall_ref = 'mail-1') = 'mahnung', 'Kategorie ließ sich nicht ändern';
END $$;

-- 2. Zweite Korrektur desselben Falls: Kategorie neu, satz bleibt der des ersten Labels.
INSERT INTO labels (id, fall_ref, text, kategorie, satz)
VALUES (gen_random_uuid(), 'mail-1', 'Rechnung Nr. 4711 anbei', 'rechnung', 'beispiel')
ON CONFLICT (fall_ref) WHERE fall_ref IS NOT NULL DO UPDATE SET kategorie = EXCLUDED.kategorie;

DO $$ BEGIN
    ASSERT (SELECT count(*) FROM labels) = 1, 'zweites Label statt Update';
    ASSERT (SELECT satz FROM labels WHERE fall_ref = 'mail-1') = 'pruefung', 'satz wurde durch die zweite Korrektur geändert';
    ASSERT (SELECT kategorie FROM labels WHERE fall_ref = 'mail-1') = 'rechnung', 'Kategorie nicht übernommen';
END $$;

-- 3. Höchstens eine aktive Version, höchstens ein Kandidat.
INSERT INTO prompt_versionen (kontext, status) VALUES ('alt', 'aktiv'), ('neu', 'kandidat');

DO $$ BEGIN
    BEGIN
        INSERT INTO prompt_versionen (kontext, status) VALUES ('zweite aktive', 'aktiv');
        RAISE EXCEPTION 'FEHLER: zweite aktive Version angelegt';
    EXCEPTION WHEN unique_violation THEN NULL;
    END;
    BEGIN
        INSERT INTO prompt_versionen (kontext, status) VALUES ('zweiter Kandidat', 'kandidat');
        RAISE EXCEPTION 'FEHLER: zweiter Kandidat angelegt';
    EXCEPTION WHEN unique_violation THEN NULL;
    END;
    -- Falsche Reihenfolge beim Umschalten (erst Kandidat aktiv) verletzt den Index.
    BEGIN
        UPDATE prompt_versionen SET status = 'aktiv' WHERE kontext = 'neu';
        RAISE EXCEPTION 'FEHLER: zwei aktive Versionen beim Umschalten';
    EXCEPTION WHEN unique_violation THEN NULL;
    END;
    -- Richtige Reihenfolge: erst ablösen, dann aktivieren.
    UPDATE prompt_versionen SET status = 'abgeloest' WHERE kontext = 'alt';
    UPDATE prompt_versionen SET status = 'aktiv' WHERE kontext = 'neu';
    ASSERT (SELECT kontext FROM prompt_versionen WHERE status = 'aktiv') = 'neu';
END $$;

-- 4. Beispiel-Abfrage (wie in der .ts) liefert nie Prüfset-Zeilen.
INSERT INTO labels (text, kategorie, satz) VALUES ('Termin morgen?', 'termin', 'beispiel'), ('Mahnung 2', 'mahnung', 'pruefung');
DO $$ BEGIN
    ASSERT NOT EXISTS (SELECT 1 FROM (SELECT satz FROM labels WHERE satz = 'beispiel' ORDER BY erstellt DESC LIMIT 20) b
                       WHERE satz <> 'beispiel'), 'Beispiel-Abfrage liefert Prüfset';
    ASSERT (SELECT count(*) FROM labels WHERE satz = 'beispiel') = 1;
END $$;

SELECT 'demo ok' AS ergebnis;
