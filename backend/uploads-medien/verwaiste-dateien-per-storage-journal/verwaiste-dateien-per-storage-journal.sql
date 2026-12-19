-- Storage-Journal für verwaiste Dateien (Schema + die Abfragen der einzelnen Schritte)
-- Wozu:      Tabelle zu StorageJournal.java: jeder Schlüssel, der noch nicht sicher in einer Zeile steht, liegt hier.
--            Jede Datei steht damit in `files` oder im Journal (oder in beiden, kurz).
-- Ablauf:    1. `storage_journal` hält Schlüssel, Zeitpunkt und Fehlversuche.
--            2. `files.storage_key` darf nur bei abgelehnten Zeilen NULL sein: eine abgelehnte Zeile hält nie einen
--               Schlüssel, sonst hielte das Aufräumen ihn für "in Benutzung" und löschte die Datei nie.
--            3. Die Abfragen der Schritte stehen unten als Kommentar (Platzhalter $1, $2 ...).
-- Herkunft:  YourBrand.Java: mod-media/src/main/resources/db/media/004.sql, mod-media/src/main/java/yb/mod/media/
--            MediaJournal.java, MediaCleanup.java; docs/decisions.md („media Aufräumen: Journal statt Listing“)
-- Braucht:   PostgreSQL (geprüft mit 17)
-- Starten:   psql -v ON_ERROR_STOP=1 -d <db> -f verwaiste-dateien-per-storage-journal.sql   (legt nur Tabellen an)
-- Geprüft:   ja, am 2026-12-07 im Wegwerf-Container postgres:17-alpine (PostgreSQL 17.12) mit
--            docker exec -i … psql -v ON_ERROR_STOP=1 < verwaiste-dateien-per-storage-journal.sql (zweimal, läuft
--            wiederholt), danach alle Abfragen unten mit Testdaten in einer tx mit ROLLBACK; CHECKs lehnen
--            'media/../x', 'chat/x' und eine pending-Zeile ohne Schlüssel ab

CREATE TABLE IF NOT EXISTS files (
    id          uuid PRIMARY KEY,
    status      text NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
    storage_key text UNIQUE,
    created_at  timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT files_key_rejected_chk CHECK (status = 'rejected' OR storage_key IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS storage_journal (
    -- Gleiche Whitelist wie der Storage-Port: die DB nimmt keinen Schlüssel an, den der Port ablehnen würde.
    storage_key   text PRIMARY KEY
        CHECK (storage_key ~ '^media/[A-Za-z0-9._/-]{1,200}$' AND position('..' IN storage_key) = 0),
    created_at    timestamptz NOT NULL DEFAULT now(),
    attempts      int NOT NULL DEFAULT 0,        -- gescheiterte Löschversuche, ab 10 liegen lassen
    last_error_at timestamptz
);
-- Passt zur Sortierung des Aufräum-Jobs: erst wenig Fehlversuche, dann die ältesten.
CREATE INDEX IF NOT EXISTS storage_journal_attempts_created_idx ON storage_journal (attempts, created_at);

-- Hochladen
--   tx 1:  INSERT INTO storage_journal (storage_key) VALUES ($1) ON CONFLICT DO NOTHING;
--   put (ohne tx)
--   tx 2:  INSERT INTO files (id, status, storage_key) VALUES ($1, 'pending', $2);
--          DELETE FROM storage_journal WHERE storage_key = $2;
-- Löschen
--   tx 1:  DELETE FROM files WHERE id = $1 RETURNING storage_key;   -- dann denselben Schlüssel ins Journal
--          INSERT INTO storage_journal (storage_key) VALUES ($2) ON CONFLICT DO NOTHING;
--   Datei löschen (ohne tx), dann:  DELETE FROM storage_journal WHERE storage_key = $1;
-- Ablehnen (Datei soll weg, Zeile bleibt)
--   tx:    UPDATE files SET status = 'rejected', storage_key = NULL WHERE id = $1 RETURNING ...;  + Journal-INSERT
-- Aufräumen (stündlich)
--   SELECT storage_key FROM storage_journal
--    WHERE created_at < now() - interval '1 day' AND attempts < 10
--    ORDER BY attempts, created_at LIMIT 500;
--   SELECT count(*) FROM storage_journal WHERE attempts >= 10;                 -- > 0 → WARN
--   je Schlüssel: SELECT EXISTS (SELECT 1 FROM files WHERE storage_key = $1);  -- true → nur Eintrag löschen
--   Löschen gescheitert:
--     UPDATE storage_journal SET attempts = attempts + 1, last_error_at = now() WHERE storage_key = $1;
