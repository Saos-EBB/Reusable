-- Upload-Budget pro Nutzer und Tageslimit, unter Advisory-Lock reserviert (Schema + Funktion reserve)
-- Wozu:      Profil-Medien haben ein Byte-Budget pro Nutzer, Chat-Uploads ein Limit pro Tag. Zwei parallele
--            Uploads dürfen das Budget nicht gemeinsam sprengen (jeder sähe die Summe ohne den anderen), und
--            Löschen darf das Tageslimit nicht zurücksetzen (hochladen, löschen, wieder hochladen).
-- Ablauf:    reserve() in der Transaktion des Uploads:
--            1. pg_advisory_xact_lock(Namespace, hashtext(owner)): Uploads desselben Nutzers laufen nacheinander,
--               auch wenn es noch keine Zeile zum Sperren gibt. Andere Nutzer warten nicht.
--            2. profile: Summe der Bytes über pending + approved (abgelehnte und gelöschte zählen nicht mehr)
--               plus die neue Datei > Budget -> 'budget'.
--               chat: Zähler in upload_daily für (owner, heutiger UTC-Tag) anlegen bzw. lesen, >= Limit ->
--               'daily', sonst +1. Der Zähler steht in einer eigenen Tabelle, nicht als count(*) über uploads:
--               Gelöschte Dateien geben so kein Kontingent zurück.
--            3. Zeile mit Status pending einfügen, 'ok' zurückgeben.
--            Rückgabe als Text ('ok' / 'budget' / 'daily') statt Exception: Die Anwendung macht daraus 413 bzw.
--            429, und die Transaktion bleibt benutzbar.
-- Im Upload: 1. Billige Vorprüfung ohne Lock (dieselben Regeln, nur lesend): Wer klar drüber liegt, schreibt
--               nichts auf die Platte. Maßgeblich bleibt reserve().
--            2. Datei speichern (z. B. tmp/<id>), ERST DANN reserve() aufrufen. Umgekehrt hielte die Transaktion
--               den Lock, während ein langsamer Client hochlädt, und blockierte alle Uploads dieses Nutzers.
--            3. Ist das Ergebnis nicht 'ok' oder wirft etwas: Datei im finally wieder löschen. Scheitert auch das,
--               bleibt eine Waise; ein Journal der geschriebenen Schlüssel plus Aufräum-Job findet sie.
--            4. Nach dem Transkodieren (echte Größe, echte Dauer) denselben Lock nehmen, die Zeile FOR UPDATE
--               lesen (nur noch pending?) und das Budget mit den echten Werten noch einmal prüfen.
-- Grenzen:   Der Tag ist der UTC-Tag; um Mitternacht UTC ist das Limit wieder frei (nicht 24 h gleitend).
--            hashtext kann für zwei Nutzer gleich sein: dann warten sie unnötig aufeinander, mehr nicht.
--            Der Namespace (hier 1835363689 = 'medi') muss im Projekt eindeutig sein. Läuft die Funktion als
--            SECURITY DEFINER, braucht sie ein festes search_path (im Original: pg_catalog, media, pg_temp).
--            Alte Zeilen in upload_daily (gestern und älter) per Job löschen.
-- Herkunft:  YourBrand.Java: mod-media/src/main/resources/db/media/001.sql (files, reserve), 002.sql (chat_daily),
--            mod-media/src/main/java/yb/mod/media/MediaUploads.java (store, precheck), docs/decisions.md
-- Braucht:   PostgreSQL (geprüft mit 17)
-- Starten:   createdb ref_upload && psql -v ON_ERROR_STOP=1 -d ref_upload -f upload-budget-und-tageslimit.sql   (nur Schema)
--            Demo mit Prüfungen: upload-budget-und-tageslimit.demo.sql (löscht Daten, nur Wegwerf-DB, siehe dort)
-- Geprüft:   ja, am 2026-12-07 mit Schema plus .demo.sql (Starten dort) in einem Wegwerf-Container
--            postgres:17-alpine (PostgreSQL 17.12); dazu zwei parallele psql-Sitzungen: die zweite wartet am
--            Lock (2 s) und bekommt danach 'budget'; ohne die Lock-Zeile bekommen beide 'ok' (1200 von 1000 Bytes)

CREATE TABLE IF NOT EXISTS uploads (
    id          bigint PRIMARY KEY,
    owner_id    bigint NOT NULL,
    purpose     text   NOT NULL CHECK (purpose IN ('profile', 'chat')),
    status      text   NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    bytes       bigint NOT NULL CHECK (bytes > 0),
    storage_key text   NOT NULL UNIQUE,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS uploads_owner_idx ON uploads (owner_id, purpose, status);

-- Tageszähler: Löschen einer Datei zählt nicht zurück.
CREATE TABLE IF NOT EXISTS upload_daily (
    owner_id bigint NOT NULL,
    day      date   NOT NULL,           -- Tag in UTC
    n        int    NOT NULL CHECK (n >= 0),
    PRIMARY KEY (owner_id, day)
);

CREATE OR REPLACE FUNCTION reserve(p_id bigint, p_owner bigint, p_purpose text, p_bytes bigint, p_key text,
                                   p_budget bigint, p_daily int)
RETURNS text
LANGUAGE plpgsql
AS $$
DECLARE
    v_used bigint;
    v_n    int;
    v_day  date := (now() AT TIME ZONE 'UTC')::date;
BEGIN
    PERFORM pg_advisory_xact_lock(1835363689, hashtext(p_owner::text));
    IF p_purpose = 'profile' THEN
        SELECT coalesce(sum(bytes), 0) INTO v_used FROM uploads
            WHERE owner_id = p_owner AND purpose = 'profile' AND status IN ('pending', 'approved');
        IF v_used + p_bytes > p_budget THEN
            RETURN 'budget';
        END IF;
    ELSE
        INSERT INTO upload_daily (owner_id, day, n) VALUES (p_owner, v_day, 0) ON CONFLICT DO NOTHING;
        SELECT n INTO v_n FROM upload_daily WHERE owner_id = p_owner AND day = v_day;
        IF v_n >= p_daily THEN
            RETURN 'daily';
        END IF;
        UPDATE upload_daily SET n = n + 1 WHERE owner_id = p_owner AND day = v_day;
    END IF;
    INSERT INTO uploads (id, owner_id, purpose, status, bytes, storage_key)
    VALUES (p_id, p_owner, p_purpose, 'pending', p_bytes, p_key);
    RETURN 'ok';
END
$$;
