-- Lese-Kopien fremder Moduldaten: Schema eines Moduls (hier "board"), ohne Fremdschlüssel in fremde Schemas
-- Wozu:      Ein Modul zeigt Namen und Bilder aus "profil" an und hält Gesperrte fern, die "moderation" sperrt.
--            Statt REFERENCES profil.profile(user_id) oder eines Aufrufs ins Profil-Modul hält es eine eigene
--            Kopie, die nur Event-Hörer schreiben. Jedes Modul, das die Daten braucht, hat seine eigene Kopie.
-- Ablauf:    1. Die Kopien (personen, sperren) liegen im Schema des Moduls, das sie liest.
--            2. Konto-IDs sind nackte uuid-Spalten: kein FK in das Konto- oder Profil-Schema.
--            3. Hörer in lese-kopie-per-event-statt-fremdschluessel.ts füllen und leeren die Tabellen.
-- Herkunft:  Saos' eigener Code: myWebLib module/chat/sql/001.sql (personen, sperren, bilder),
--            module/board/sql/002.sql (autoren); Idee aus seinem S4-Skelett (Community-Vorlage "kiez")
-- Braucht:   PostgreSQL 13+ (gen_random_uuid ohne Extension); geprüft mit 16.16
-- Starten:   wird von lese-kopie-per-event-statt-fremdschluessel.test.ts in den Schemas demo_lk_board und
--            demo_lk_chat eingespielt (search_path); ohne Schema-Präfix, damit jedes Modul dieselbe Datei nutzt
-- Geprüft:   ja, am 2026-12-17 über den Test daneben (PostgreSQL 16.16 im Wegwerf-Container, siehe dessen Kopf)

-- Snapshot aus profil.geaendert. 'privat' kommt nie hier an: der Hörer löscht die Zeile stattdessen.
CREATE TABLE personen (
    user_id        uuid        PRIMARY KEY,   -- kein REFERENCES: das Profil-Schema gehört einem anderen Modul
    anzeigename    text        NOT NULL,
    bild_medien_id uuid,                      -- ebenfalls nur ein loser Verweis (Medien-Modul)
    sichtbarkeit   text        NOT NULL CHECK (sichtbarkeit IN ('oeffentlich', 'angemeldet')),
    kopiert        timestamptz NOT NULL DEFAULT now()
);

-- Spiegel aus moderation.gesperrt / moderation.entsperrt. Aktiv, wenn bis NULL (unbefristet) oder in der Zukunft ist.
-- Läuft eine befristete Sperre ab, kommt kein Event: jede Abfrage prüft bis selbst (siehe GESPERRT in der .ts).
CREATE TABLE sperren (
    user_id uuid PRIMARY KEY,
    bis     timestamptz
);

-- Eigene Fachdaten des Moduls. user_id ist ebenfalls ohne FK; Aufräumen läuft über konto.geloescht.
CREATE TABLE beitraege (
    id      uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid        NOT NULL,
    text    text        NOT NULL CHECK (length(text) BETWEEN 1 AND 2000),
    erstellt timestamptz NOT NULL DEFAULT now()
);
-- Das Löschen je Konto (konto.geloescht) sucht nach user_id; ohne Index wäre das ein Seq Scan.
CREATE INDEX beitraege_user ON beitraege (user_id);
