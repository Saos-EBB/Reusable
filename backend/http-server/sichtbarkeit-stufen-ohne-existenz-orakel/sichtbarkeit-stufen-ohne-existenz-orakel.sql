-- Tabellen zu sichtbarkeit-stufen-ohne-existenz-orakel.ts: Einträge mit Stufe und Ablauf, Autoren-Schnappschuss, Sperren.
-- Herkunft: myWebLib (Saos' eigener Code): module/board/sql/001.sql und 002.sql (beitraege, autoren, sperren).
--           Im Original kennt ein Beitrag nur 'angemeldet' und 'oeffentlich'; 'privat' (nur der Autor) stammt hier
--           aus der Profilstufe von module/profil (SICHTBARKEIT) und steht für Entwürfe oder Notizen an sich selbst.
-- Einspielen: in ein eigenes Schema, die .ts-Datei liest diese Datei in ihren Tests ein.

-- user_id ohne Fremdschlüssel: das Konto liegt in einem anderen Modul. Gelöscht wird über ein Ereignis.
CREATE TABLE eintraege (
    id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id      uuid        NOT NULL,
    titel        text        NOT NULL CHECK (length(titel) BETWEEN 1 AND 80),
    sichtbarkeit text        NOT NULL CHECK (sichtbarkeit IN ('oeffentlich', 'angemeldet', 'privat')),
    laeuft_ab    timestamptz NOT NULL,
    erstellt     timestamptz NOT NULL DEFAULT now()
);
-- Liste: neueste zuerst (Keyset über erstellt, id).
CREATE INDEX eintraege_erstellt ON eintraege (erstellt DESC, id DESC);

-- Schnappschuss des Profils (im Original aus dem Ereignis profil.geaendert): Name, Bild und die Stufe,
-- mit der der Autor selbst gesehen werden will. Fehlt die Zeile, gilt der Autor als nicht freigegeben.
CREATE TABLE autoren (
    user_id      uuid PRIMARY KEY,
    anzeigename  text NOT NULL,
    bild_id      uuid,
    sichtbarkeit text NOT NULL CHECK (sichtbarkeit IN ('oeffentlich', 'angemeldet', 'privat'))
);

-- Sperren (im Original aus moderation.gesperrt): aktiv, wenn bis leer (unbefristet) oder in der Zukunft.
CREATE TABLE sperren (
    user_id uuid PRIMARY KEY,
    bis     timestamptz
);
