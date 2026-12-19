#!/usr/bin/env bash
# Eigener Migrations-Runner für nummerierte SQL-Dateien (Fassung mit psql, für Dev-Skript und Entrypoint)
# Wozu:      Dasselbe wie der Node-Runner daneben, aber ohne Node: eine Bash-Funktion spielt alle
#            migrations/NNN_*.sql in Reihenfolge ein und merkt sich Erledigtes in einer Tabelle.
#            Gut für ein dev.sh ("up" bringt die lokale DB auf Stand) oder einen Container-Entrypoint.
# Ablauf:    1. Merktabelle anlegen (IF NOT EXISTS).
#            2. Dateien per Glob [0-9][0-9][0-9]_*.sql durchgehen (der Glob sortiert alphabetisch).
#            3. Schon eingetragen? Überspringen. Sonst mit psql einspielen und eintragen.
#            4. Erster Fehler bricht ab (ON_ERROR_STOP + ausdrückliches return 1), Exit-Code ungleich 0.
# Herkunft:  eigenes Projekt (privat): dev.sh (migrate); YourBrand: backend/docker-entrypoint.sh (Reihenfolge vor dem Start)
# Braucht:   bash, psql, PostgreSQL (geprüft mit 16). Verbindung über PG*-Umgebungsvariablen.
# Starten:   createdb ref_demo && PGDATABASE=ref_demo ./migrations-runner-sql-dateien.sh         (Demo)
#            PGDATABASE=app ./migrations-runner-sql-dateien.sh migrations/                        (Ordner einspielen)
#            PGDATABASE=app ./migrations-runner-sql-dateien.sh migrations/ node dist/main.js      (Entrypoint: danach starten)
# Geprüft:   ja, am 2026-11-15 mit PGDATABASE=<eigene DB> bash migrations-runner-sql-dateien.sh (bash 5.2, psql 16)
#
# Kein Schutz gegen zwei gleichzeitige Läufe: psql öffnet pro Aufruf eine neue Sitzung, ein Advisory-Lock
# hielte also nicht über die Schleife. Für parallele Containerstarts den Node-Runner (.cli-lock.ts) nehmen.
# Nicht atomar: Die Datei läuft in einer Transaktion (-1), der Eintrag in schema_migrations folgt in einer
# ZWEITEN Verbindung. Stürzt der Lauf dazwischen ab, wird die Datei beim nächsten Start wiederholt;
# Migrationsdateien müssen für diesen Fall idempotent sein (der Node-Runner trägt in derselben Transaktion ein).
set -euo pipefail

# ON_ERROR_STOP ist der wichtigste Schalter: ohne ihn macht psql nach einem Fehler mit dem nächsten
# Statement weiter und endet mit Exit-Code 0. Die halb gelaufene Datei würde als erledigt eingetragen.
# -X: keine ~/.psqlrc lesen, -q: still. client_min_messages: kein "already exists, skipping" bei jedem Lauf.
sql() { PGOPTIONS='-c client_min_messages=warning' psql -X -q -v ON_ERROR_STOP=1 "$@"; }

migrate() {
  local dir=$1 path file
  sql -c "CREATE TABLE IF NOT EXISTS schema_migrations (file text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())" || return 1
  # nullglob: ein leerer Ordner ergibt keine Schleifenrunde statt des wörtlichen Musters
  shopt -s nullglob
  for path in "$dir"/[0-9][0-9][0-9]_*.sql; do
    file=$(basename "$path")
    # Der Dateiname geht als psql-Variable hinein (:'file' setzt die Anführungszeichen richtig),
    # nicht per "... = '$file'" in den SQL-Text. Variablen gibt es nur bei Eingabe über stdin/-f, nicht bei -c.
    if [[ -n $(sql -tA -v file="$file" <<<"SELECT 1 FROM schema_migrations WHERE file = :'file'") ]]; then
      continue
    fi
    echo "   $file"
    # -1 = die ganze Datei in einer Transaktion: ganz oder gar nicht. Für Dateien mit
    # CREATE INDEX CONCURRENTLY muss -1 weg (darf nicht in einer Transaktion laufen).
    # `|| return 1` ausdrücklich, nicht auf `set -e` verlassen: Ruft jemand die Funktion in einer Bedingung
    # auf (`if migrate ...`, `migrate ... || ...`), schaltet bash `set -e` darin ab. Die Schleife liefe dann
    # nach dem Fehler weiter und trüge die gescheiterte Datei als erledigt ein.
    sql -1 -f "$path" >/dev/null || return 1
    sql -v file="$file" <<<"INSERT INTO schema_migrations (file) VALUES (:'file')" || return 1
  done
  shopt -u nullglob
}

demo() {
  local dir; dir=$(mktemp -d)
  # Einfache Anführungszeichen: der trap-Text bleibt fest, $DEMO_DIR wird erst beim EXIT gelesen.
  # Globale Variable, weil die lokale $dir beim EXIT nicht mehr existiert; so bricht auch ein
  # Verzeichnisname mit ' nichts (shellcheck SC2064).
  DEMO_DIR=$dir
  trap 'rm -rf "$DEMO_DIR"' EXIT
  echo "CREATE TABLE items (id int PRIMARY KEY);"            >"$dir/001_items.sql"
  echo "ALTER TABLE items ADD COLUMN name text;"             >"$dir/002_name.sql"
  echo "SELECT 1/0;"                                         >"$dir/readme.sql"      # passt nicht aufs Muster
  migrate "$dir"
  migrate "$dir"                                             # zweiter Lauf: nichts zu tun, kein Fehler
  [[ $(sql -tAc "SELECT count(*) FROM schema_migrations") == 2 ]]

  # Kaputte Datei: Lauf bricht ab, nichts bleibt hängen, nichts wird eingetragen.
  echo "CREATE TABLE half_done (id int); SELECT 1/0;"        >"$dir/003_broken.sql"
  if migrate "$dir" 2>/dev/null; then echo "Fehler wurde verschluckt"; exit 1; fi
  [[ $(sql -tAc "SELECT to_regclass('half_done') IS NULL") == t ]]
  [[ $(sql -tAc "SELECT count(*) FROM schema_migrations") == 2 ]]

  # Repariert: der nächste Lauf setzt dort fort.
  echo "CREATE TABLE half_done (id int);"                    >"$dir/003_broken.sql"
  migrate "$dir"
  [[ $(sql -tAc "SELECT count(*) FROM schema_migrations") == 3 ]]
  echo "migrations-runner (sh): alle Prüfungen bestanden"
}

if [[ $# -eq 0 ]]; then
  demo
else
  migrate "$1"; shift
  # Entrypoint-Muster: erst migrieren, dann den eigentlichen Befehl per exec starten. exec ersetzt die
  # Shell, damit die Anwendung PID 1 ist und SIGTERM von `docker stop` direkt bekommt.
  if [[ $# -gt 0 ]]; then exec "$@"; fi
fi
