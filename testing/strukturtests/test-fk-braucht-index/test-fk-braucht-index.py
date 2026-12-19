"""
Strukturtest: jeder Fremdschlüssel mit löschbarem Elternteil hat einen Index

Wozu:      PostgreSQL legt für die Kind-Spalte eines Fremdschlüssels KEINEN Index an. Wird eine
           Elternzeile gelöscht (CASCADE / SET NULL / auch nur die Prüfung bei NO ACTION), sucht die
           Datenbank die Kindzeilen per Komplettdurchlauf der Kindtabelle, und zwar je gelöschter Zeile.
           Das fällt erst mit vielen Daten auf. Der Test fragt den Systemkatalog und schlägt fehl,
           sobald ein neuer Fremdschlüssel ohne passenden Index dazukommt.
Ablauf:    1. Abfrage auf pg_constraint (contype = 'f') ohne passenden Eintrag in pg_index.
              "Passend" = die FK-Spalten stehen VORN im Index (ein Index (a, b) hilft für b nicht).
           2. Elterntabellen, deren Zeilen nie gelöscht werden, sind ausgenommen (NEVER_DELETED_PARENTS).
           3. Einzelne Ausnahmen stehen mit Begründung in EXCEPTIONS.
           4. Der Rest muss leer sein. Zusätzlich: eine Ausnahme, die nicht mehr zutrifft, ist ein Fehler
              (sonst wächst die Liste nur).
Herkunft:  eigenes Projekt (privat): backend/tests/test_fk_indexes.py; YourBrand: backend/migrations/014_fk_missing_indexes.sql
Braucht:   PostgreSQL (geprüft mit 16), pytest 9, psycopg 3. Im Original Django: dort
           `@pytest.mark.django_db` und `connection.cursor()` statt der Fixture `conn`.
Starten:   createdb ref_28_testing_fk && TEST_DSN="dbname=ref_28_testing_fk" pytest test-fk-braucht-index.py; dropdb ref_28_testing_fk
Geprüft:   ja, am 2026-11-16 mit dem Befehl oben (pytest 9.2, psycopg 3.3, PostgreSQL 16)

Fallstricke:
- Im Original prüft die Abfrage nur die erste FK-Spalte (`indkey[0] = conkey[1]`). Das reicht für
  einspaltige Fremdschlüssel. Hier werden alle FK-Spalten als Präfix des Index verlangt.
- Teilindizes (`WHERE ...`) und ungültige Indizes (abgebrochenes CREATE INDEX CONCURRENTLY) zählen nicht:
  beide kann der Planer für die Suche nach Kindzeilen nicht (verlässlich) nutzen.
- Der Test läuft gegen die Test-Datenbank mit dem vollständigen Schema (nach allen Migrationen),
  sonst prüft er einen alten Stand.
"""

import os

import psycopg
import pytest

# Eltern, deren Zeilen nie gelöscht werden (z. B. Benutzer werden nur anonymisiert).
# Ohne Löschen der Elternzeile gibt es die teure Suche nicht, ein Index wäre nur Schreiblast.
NEVER_DELETED_PARENTS = {"users"}

# (Kindtabelle, erste FK-Spalte) → Begründung. Der Text zwingt dazu, den Grund aufzuschreiben.
EXCEPTIONS = {
    ("profiles", "city_id"): "Städte sind Stammdaten und werden nie gelöscht.",
}

# conkey = Spaltennummern des FK in der Kindtabelle (1-basiertes Array),
# indkey = Spaltennummern des Index (int2vector, nach Umwandlung in int2[] 0-basiert).
QUERY = """
SELECT c.conrelid::regclass::text  AS child,
       a.attname                   AS first_column,
       c.confrelid::regclass::text AS parent
FROM pg_constraint c
JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
WHERE c.contype = 'f'
  AND c.connamespace = %s::regnamespace
  AND NOT EXISTS (
    SELECT 1
    FROM pg_index i
    WHERE i.indrelid = c.conrelid
      AND i.indisvalid
      AND i.indpred IS NULL
      -- die ersten n Indexspalten sind genau die n FK-Spalten (Reihenfolge untereinander egal)
      AND (i.indkey::int2[])[0:cardinality(c.conkey) - 1] @> c.conkey
  )
"""


def fks_without_index(conn, schema="public"):
    """Alle Fremdschlüssel im Schema, deren Spalten nicht vorn in einem Index stehen."""
    return conn.execute(QUERY, [schema]).fetchall()


def check(conn, schema="public"):
    """Liefert (fehlende Indizes, veraltete Ausnahmen). Beides muss leer sein."""
    rows = fks_without_index(conn, schema)
    missing = sorted(
        f"{child}.{column} → {parent}"
        for child, column, parent in rows
        if parent.split(".")[-1] not in NEVER_DELETED_PARENTS
        and (child.split(".")[-1], column) not in EXCEPTIONS
    )
    found = {(child.split(".")[-1], column) for child, column, _ in rows}
    stale = sorted(f"{table}.{column}" for table, column in EXCEPTIONS.keys() - found)
    return missing, stale


# Im echten Projekt besteht die Datei aus genau diesem einen Test gegen das Projekt-Schema:
#
#   def test_every_fk_with_deletable_parent_has_an_index(conn):
#       assert check(conn) == ([], [])
#
# Unten folgt die Demo mit einem kleinen Schema, das beide Fälle zeigt.

DEMO_SCHEMA = """
CREATE SCHEMA fk_demo;
SET search_path = fk_demo;
CREATE TABLE users  (id int PRIMARY KEY);
CREATE TABLE cities (id int PRIMARY KEY);
CREATE TABLE posts  (id int PRIMARY KEY, author_id int REFERENCES users);
CREATE TABLE profiles (
    id      int PRIMARY KEY,
    city_id int REFERENCES cities           -- ohne Index, steht in EXCEPTIONS
);
CREATE TABLE comments (
    id        int PRIMARY KEY,
    post_id   int REFERENCES posts ON DELETE CASCADE,   -- ohne Index: der Fehlerfall
    author_id int REFERENCES users                      -- ohne Index, Elternteil wird nie gelöscht
);
CREATE TABLE order_items (order_id int, line_no int, PRIMARY KEY (order_id, line_no));
CREATE TABLE shipments (
    id int PRIMARY KEY, order_id int, line_no int, carrier text,
    FOREIGN KEY (order_id, line_no) REFERENCES order_items
);
-- (carrier, order_id, line_no): FK-Spalten stehen NICHT vorn, hilft also nicht.
CREATE INDEX shipments_wrong_order ON shipments (carrier, order_id, line_no);
"""


@pytest.fixture
def conn():
    # Alles in einer Transaktion, am Ende Rollback: der Test hinterlässt nichts in der Datenbank.
    with psycopg.connect(os.environ.get("TEST_DSN", "dbname=ref_28_testing_fk")) as connection:
        connection.execute(DEMO_SCHEMA)
        yield connection
        connection.rollback()


def test_missing_indexes_are_reported(conn):
    missing, stale = check(conn, "fk_demo")
    assert missing == ["comments.post_id → posts", "shipments.order_id → order_items"]
    assert stale == []


def test_clean_after_adding_indexes(conn):
    conn.execute("CREATE INDEX ON comments (post_id)")
    conn.execute("CREATE INDEX ON shipments (order_id, line_no, carrier)")  # FK-Spalten vorn: zählt
    assert check(conn, "fk_demo") == ([], [])


def test_partial_index_does_not_count(conn):
    conn.execute("CREATE INDEX ON comments (post_id) WHERE post_id > 100")
    missing, _ = check(conn, "fk_demo")
    assert "comments.post_id → posts" in missing


def test_exception_that_no_longer_applies_is_reported(conn):
    conn.execute("CREATE INDEX ON profiles (city_id)")
    _, stale = check(conn, "fk_demo")
    assert stale == ["profiles.city_id"]
