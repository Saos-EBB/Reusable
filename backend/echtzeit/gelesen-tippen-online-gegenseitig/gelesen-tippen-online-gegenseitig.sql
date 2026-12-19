-- Lesemarke, die nur vorrückt, und Schalter der Gegenseite (Schema zu ReadTypingPresence.java)
-- Wozu:      Gelesen-Marke pro Seite einer Unterhaltung. mark_read setzt sie nur, wenn p_upto eine Nachricht dieser
--            Unterhaltung ist und neuer als die bisherige Marke (UUIDv7 sind zeitlich sortiert, uuid vergleicht
--            Postgres bytweise). Falle: das Ergebnis heißt "Unterhaltung getroffen", nicht "vorgerückt". Wer nur
--            bei Fortschritt senden will, misst die eigene Marke vorher und nachher (siehe ReadTypingPresence.read).
--            peer_flags liefert die Schalter der Gegenseite, ohne Einstellungszeile alles an.
-- Herkunft:  YourBrand.Java: mod-chat/src/main/resources/db/chat/001.sql (conversations, mark_read), 003.sql (peer_flags).
--            Dort SECURITY DEFINER mit festem search_path und der User aus der Sitzung (RLS); hier der Kürze halber
--            als Parameter p_me und mit Rechten des Aufrufers.
-- Braucht:   PostgreSQL 13+ (getestet mit 17)
-- Starten:   siehe gelesen-tippen-online-gegenseitig.demo.sql
-- Geprüft:   ja, am 2026-12-07 zusammen mit der Demo-Datei (PostgreSQL 17.12)

CREATE TABLE conversations (
    a_id        uuid NOT NULL,
    b_id        uuid NOT NULL,
    a_read_upto uuid,
    b_read_upto uuid,
    PRIMARY KEY (a_id, b_id),
    CHECK (a_id < b_id)                         -- ein Paar, eine Zeile: kleinere Id immer in a
);

CREATE TABLE messages (
    id   uuid PRIMARY KEY,                      -- UUIDv7 aus der Anwendung
    a_id uuid NOT NULL,
    b_id uuid NOT NULL,
    FOREIGN KEY (a_id, b_id) REFERENCES conversations
);

CREATE TABLE settings (
    user_id       uuid PRIMARY KEY,
    read_receipts boolean NOT NULL DEFAULT true,
    typing        boolean NOT NULL DEFAULT true,
    online        boolean NOT NULL DEFAULT true
);

CREATE FUNCTION mark_read(p_me uuid, p_other uuid, p_upto uuid) RETURNS boolean
LANGUAGE sql VOLATILE AS $$
    WITH upd AS (
        UPDATE conversations c SET
            a_read_upto = CASE WHEN p_me = c.a_id AND (c.a_read_upto IS NULL OR c.a_read_upto < p_upto)
                               THEN p_upto ELSE c.a_read_upto END,
            b_read_upto = CASE WHEN p_me = c.b_id AND (c.b_read_upto IS NULL OR c.b_read_upto < p_upto)
                               THEN p_upto ELSE c.b_read_upto END
        WHERE p_me IS NOT NULL AND p_other IS NOT NULL AND p_me <> p_other
          AND c.a_id = least(p_me, p_other) AND c.b_id = greatest(p_me, p_other)
          AND EXISTS (SELECT 1 FROM messages m WHERE m.id = p_upto AND m.a_id = c.a_id AND m.b_id = c.b_id)
        RETURNING 1)
    SELECT EXISTS (SELECT 1 FROM upd)
$$;

-- Immer genau eine Zeile (ohne Einstellungen alles true). Aufrufer prüfen vorher, dass beide verbunden sind.
CREATE FUNCTION peer_flags(p_other uuid) RETURNS TABLE (read_receipts boolean, typing boolean, online boolean)
LANGUAGE sql STABLE AS $$
    SELECT COALESCE(s.read_receipts, true), COALESCE(s.typing, true), COALESCE(s.online, true)
    FROM (SELECT 1) x LEFT JOIN settings s ON s.user_id = p_other
$$;
