-- Hybride Dokumentsuche in Postgres: Tabellen für Dokumente und Chunks mit Vektor- und Volltext-Index
-- Wozu:      Eine Frage soll sowohl inhaltlich ähnliche Stellen finden (Embedding, pgvector) als auch Stellen mit
--            genau den Wörtern der Frage (Rechnungsnummern, Namen, Fachbegriffe, die ein Embedding verwischt).
--            Beide Suchen laufen auf derselben Tabelle `chunk`; die Abfragen und die Fusion stehen in der .ts.
-- Ablauf:    1. Bricht verständlich ab, wenn die Extension fehlt (sie legt ein Superuser an, siehe .superuser.sql).
--            2. dokument: Besitzer, Freigabe, Status. Nur `fertig` ist durchsuchbar.
--            3. chunk: Text, Embedding (NULL bis ein Job es nachträgt), tsvector als generierte Spalte.
--            4. HNSW-Index (Kosinus) auf embedding, GIN-Index auf tsv.
-- Herkunft:  myWebLib (Saos' eigener Code): module/wissen/sql/001.sql. Gekürzt: ohne quelle/upload_id und ohne
--            GRANT an die Modul-Rolle (im Original: GRANT USAGE ON SCHEMA public TO wissen und die Tabellenrechte).
-- Braucht:   PostgreSQL 16 oder neuer mit pgvector >= 0.8, vorher hybrid-suche-pgvector-volltext-rrf.superuser.sql
-- Starten:   psql -v ON_ERROR_STOP=1 -d <db> -c 'SET search_path = <schema>, public' -f hybrid-suche-pgvector-volltext-rrf.sql
--            Die Prüfungen stehen in hybrid-suche-pgvector-volltext-rrf.test.ts (spielt diese Datei im Schema demo_hybrid ein).
-- Geprüft:   ja, am 2026-12-17 über den Test (pgvector/pgvector:pg16, PostgreSQL 16.16, pgvector 1.0.0); ohne Extension
--            bricht die Datei mit der Meldung unten ab

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector') THEN
    RAISE EXCEPTION 'Extension vector fehlt: hybrid-suche-pgvector-volltext-rrf.superuser.sql als Superuser ausführen';
  END IF;
END $$;

CREATE TABLE dokument (
    id        uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    titel     text        NOT NULL CHECK (length(titel) BETWEEN 1 AND 200),
    -- Nutzer-ID aus der Konto-Verwaltung; kein Fremdschlüssel, falls die in einem anderen Schema liegt
    besitzer  uuid        NOT NULL,
    freigabe  boolean     NOT NULL DEFAULT false,
    status    text        NOT NULL DEFAULT 'neu' CHECK (status IN ('neu', 'fertig', 'fehler')),
    erstellt  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX dokument_besitzer ON dokument (besitzer);

CREATE TABLE chunk (
    id          uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
    dokument_id uuid    NOT NULL REFERENCES dokument (id) ON DELETE CASCADE,
    nr          integer NOT NULL,
    text        text    NOT NULL,
    -- Dimension = Ausgabe des Embedding-Modells (1024 bei bge-m3). Ein HNSW-Index braucht eine feste Dimension;
    -- ein Modellwechsel mit anderer Dimension heißt: Spalte neu anlegen und alle Embeddings neu rechnen.
    embedding   public.vector(1024),
    -- 'german' ist fest im Ausdruck, sonst wäre die generierte Spalte nicht IMMUTABLE
    tsv         tsvector GENERATED ALWAYS AS (to_tsvector('german', text)) STORED,
    UNIQUE (dokument_id, nr)
);
-- Kosinus-Abstand (<=>); NULL-Embeddings landen nicht im Index
CREATE INDEX chunk_embedding ON chunk USING hnsw (embedding public.vector_cosine_ops);
CREATE INDEX chunk_tsv ON chunk USING gin (tsv);
