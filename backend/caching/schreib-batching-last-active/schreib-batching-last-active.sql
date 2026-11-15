-- Häufige Schreibzugriffe bündeln: Sammel-UPDATE aus zwei Arrays (SQL-Teil)
--
-- Wozu:      Viele Zeilen sollen je einen eigenen neuen Wert bekommen (hier: last_active_at pro Nutzer).
--            Statt N einzelner UPDATEs schickt die Anwendung zwei gleich lange Arrays und ein Statement.
--            Woher die Arrays kommen (Redis, einmal pro Minute), zeigt schreib-batching-last-active.ts.
-- Ablauf:    1. Anwendung sammelt (id, wert)-Paare und übergibt sie als $1::uuid[] und $2::timestamptz[].
--            2. unnest($1, $2) macht daraus eine Tabelle mit einer Zeile pro Paar.
--            3. UPDATE ... FROM verbindet sie mit der Zieltabelle.
-- Herkunft:  YourBrand: backend/src/common/last-active/last-active.service.ts (flush)
-- Braucht:   PostgreSQL 16 (unnest mit mehreren Arrays ab 9.4), keine Erweiterung.
-- Starten:   createdb ref_demo && psql -v ON_ERROR_STOP=1 -d ref_demo -f schreib-batching-last-active.sql
-- Geprüft:   ja, am 2026-11-15 mit psql -v ON_ERROR_STOP=1 -f schreib-batching-last-active.sql (PostgreSQL 16, eigene Test-DB)

CREATE TABLE profiles (
    user_id        uuid PRIMARY KEY,
    last_active_at timestamptz
);

INSERT INTO profiles (user_id, last_active_at) VALUES
    ('00000000-0000-0000-0000-000000000001', NULL),
    ('00000000-0000-0000-0000-000000000002', '2026-01-01 12:00+00'),
    ('00000000-0000-0000-0000-000000000003', '2026-01-01 12:00+00');

-- Das Sammel-Update. In der Anwendung: $1 = uuid[], $2 = timestamptz[] (gleiche Länge, gleiche Reihenfolge).
--
-- unnest(a, b) in der FROM-Klausel läuft beide Arrays parallel durch. Sind sie verschieden lang, wird das
-- kürzere mit NULL aufgefüllt; die Anwendung muss also selbst für gleiche Längen sorgen.
-- (Die ältere Schreibweise "SELECT unnest($1), unnest($2)" in der SELECT-Liste tut seit PostgreSQL 10
-- dasselbe, davor bildete sie bei ungleichen Längen das kleinste gemeinsame Vielfache an Zeilen.)
--
-- GREATEST ignoriert NULL: ein Nutzer ohne bisherigen Wert bekommt den neuen, und ein verspätet
-- eintreffender älterer Wert überschreibt keinen neueren.
PREPARE flush_last_active(uuid[], timestamptz[]) AS
UPDATE profiles p
   SET last_active_at = GREATEST(p.last_active_at, v.ts)
  FROM unnest($1, $2) AS v(user_id, ts)
 WHERE p.user_id = v.user_id;

-- ---------- Demo ----------
-- Nutzer 1: erster Wert. Nutzer 2: neuerer Wert. Nutzer 3: verspäteter älterer Wert. Nutzer 9: gibt es nicht.
EXECUTE flush_last_active(
    ARRAY['00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000002',
          '00000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000009']::uuid[],
    ARRAY['2026-01-01 12:05+00', '2026-01-01 12:06+00', '2026-01-01 11:00+00', '2026-01-01 12:07+00']::timestamptz[]
);

DO $$
DECLARE got text[];
BEGIN
    SELECT array_agg(to_char(last_active_at AT TIME ZONE 'UTC', 'HH24:MI') ORDER BY user_id) INTO got FROM profiles;
    ASSERT got = ARRAY['12:05', '12:06', '12:00'], format('unerwartet: %s', got);
    RAISE NOTICE 'ok';
END $$;
