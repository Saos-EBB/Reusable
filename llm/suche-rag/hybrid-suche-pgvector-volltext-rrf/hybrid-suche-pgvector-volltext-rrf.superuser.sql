-- Hybride Dokumentsuche: Extension pgvector einmalig als Superuser anlegen
-- Wozu:      pgvector ist keine "trusted" Extension. Die Rolle, die sonst die Migrationen einspielt, darf
--            CREATE EXTENSION nicht (und soll es auch nicht dürfen). Deshalb liegt dieser eine Befehl in einer
--            eigenen Datei, die ein Superuser beim Einrichten der Datenbank einmal ausführt. Die eigentliche
--            Migration (hybrid-suche-pgvector-volltext-rrf.sql) prüft nur, ob die Extension da ist.
-- Ablauf:    Extension im Schema public anlegen. Die Rolle der Anwendung braucht USAGE auf public (im Original per
--            GRANT in der Migration) und public in ihrer search_path, sonst findet sie den Operator <=> nicht.
-- Herkunft:  myWebLib (Saos' eigener Code): module/wissen/sql/superuser.sql. pgvector selbst steht unter der
--            PostgreSQL License und wird nur als Extension genutzt, nichts daraus kopiert.
-- Braucht:   PostgreSQL mit installiertem pgvector (z. B. Image pgvector/pgvector:pg16), pgvector >= 0.8 für hnsw.iterative_scan
-- Starten:   psql -v ON_ERROR_STOP=1 -U postgres -d <db> -f hybrid-suche-pgvector-volltext-rrf.superuser.sql
-- Geprüft:   ja, am 2026-12-17 mit dem Aufruf oben (pgvector/pgvector:pg16, pgvector 1.0.0)

CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;
