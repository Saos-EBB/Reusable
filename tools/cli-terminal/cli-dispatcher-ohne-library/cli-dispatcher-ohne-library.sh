#!/usr/bin/env bash
# CLI ohne Framework in Bash: case über $1, Hilfe-Text, Setup-Kommando mit Checkliste
#
# Wozu:      Dasselbe Muster wie in der TypeScript-Fassung, für Werkzeuge, die ohnehin nur andere Programme
#            aufrufen: ein Skript, mehrere Unterkommandos, und `setup` zeigt als Checkliste, was fehlt.
# Ablauf:    1. Erstes Argument ist das Kommando, `shift`, der Rest geht an die Kommando-Funktion.
#            2. `case`: je Kommando eine Funktion `cmd_<name>`. Leer/--help -> Hilfe, unbekannt -> Hilfe
#               auf stderr und Exit-Code 2.
#            3. `setup`: Prüfschritte mit ✓/✗ und Hinweis; .env nur aus der Vorlage kopieren, wenn sie fehlt.
# Herkunft:  ReleaseWatcher: scripts/setup.sh (Setup-Schritte), src/cli/index.ts (Verteiler, dort TypeScript)
# Braucht:   bash >= 4 (geprüft mit 5.2)
# Starten:   bash cli-dispatcher-ohne-library.sh --help
#            bash cli-dispatcher-ohne-library.sh demo     (Selbsttest in einem Temp-Ordner)
# Geprüft:   ja, am 2026-11-16 mit `bash cli-dispatcher-ohne-library.sh demo` und `bash -n`
#
# Fallstricke:
# - Das Original-Setup installiert die fehlende Laufzeit per `curl … | bash` und löscht die Datenbank
#   ohne Rückfrage. Beides gehört nicht in ein Skript, das man "mal eben" startet: hier wird nur geprüft
#   und gesagt, was zu tun ist.
# - `set -e` + Prüfungen: ein fehlgeschlagener Test würde das Skript beenden. Darum laufen die Prüfungen
#   in `if`/`&&`-Ketten, wo -e nicht greift, und `check` gibt immer 0 zurück.
# - `command -v` statt `which`: eingebaut, überall gleich, und findet auch Funktionen/Aliase.
# - `"$@"` immer in Anführungszeichen, sonst zerfallen Argumente mit Leerzeichen.
# - .env nur kopieren, wenn sie fehlt (Abfrage davor), sonst sind eingetragene Schlüssel weg.

set -euo pipefail

ROOT=${TOOL_ROOT:-$PWD}     # Arbeitsordner; per Variable umlenkbar, damit der Selbsttest nichts Echtes anfasst

usage() {
  cat <<'TEXT'
notes-tool

Aufruf:
  setup          Prüft, ob alles eingerichtet ist, und legt .env an
  add <text>     Notiz hinzufügen
  list           Notizen anzeigen
  --help         Diese Hilfe anzeigen
TEXT
}

# check <label> <0|1> [hinweis] – eine Zeile pro Schritt; merkt sich, ob etwas fehlte.
all_ok=1
check() {
  if [ "$2" -eq 0 ]; then printf '  ✓ %s\n' "$1"
  else printf '  ✗ %s\n' "$1"; [ -n "${3:-}" ] && printf '    → %s\n' "$3"; all_ok=0; fi
  return 0
}

cmd_setup() {
  echo 'Setup'; echo
  local rc
  # 1. Benötigte Programme. Schleife statt kopierter Blöcke.
  local tool
  for tool in bash cp grep; do
    rc=0; command -v "$tool" >/dev/null 2>&1 || rc=1
    check "$tool gefunden" "$rc" "$tool installieren"
  done
  # 2. .env nur anlegen, wenn sie fehlt.
  if [ ! -f "$ROOT/.env" ] && [ -f "$ROOT/.env.example" ]; then
    cp "$ROOT/.env.example" "$ROOT/.env"
    echo '  … .env aus .env.example erstellt'
  fi
  rc=0; [ -f "$ROOT/.env" ] || rc=1
  check '.env vorhanden' "$rc" '.env von Hand anlegen'
  # 3. Pflichtwert gesetzt? Nur prüfen, nie ausgeben. `^API_KEY=.` = Zeilenanfang und mindestens ein Zeichen.
  if [ -f "$ROOT/.env" ]; then
    rc=0; grep -q '^API_KEY=.' "$ROOT/.env" || rc=1
    check 'API_KEY gesetzt' "$rc" 'API_KEY in .env eintragen'
  fi
  echo
  if [ "$all_ok" -eq 1 ]; then echo 'Alles bereit.'; else echo 'Noch nicht fertig, siehe ✗ oben.'; return 1; fi
}

cmd_add() {
  [ $# -ge 1 ] || { echo 'Aufruf: add <text>' >&2; return 2; }
  printf '%s\n' "$*" >> "$ROOT/notes.txt"      # "$*" fügt alle Argumente zu einem Text zusammen
  echo "hinzugefügt: $*"
}

cmd_list() {
  if [ -s "$ROOT/notes.txt" ]; then cat -n "$ROOT/notes.txt"; else echo '(keine Notizen)'; fi
}

cmd_demo() {
  local dir self rc out
  self=$(readlink -f "${BASH_SOURCE[0]}")
  dir=$(mktemp -d); trap 'rm -rf "$dir"' RETURN
  export TOOL_ROOT=$dir
  # Jeder Aufruf als eigener Prozess: so wird der echte Exit-Code geprüft.
  rc=0; bash "$self" frobnicate >/dev/null 2>&1 || rc=$?;  [ "$rc" -eq 2 ] || { echo "unbekannt: rc=$rc"; return 1; }
  rc=0; bash "$self" add >/dev/null 2>&1 || rc=$?;         [ "$rc" -eq 2 ] || { echo "add leer: rc=$rc"; return 1; }
  bash "$self" add Milch kaufen >/dev/null
  out=$(bash "$self" list); [[ $out == *'Milch kaufen'* ]] || { echo 'list falsch'; return 1; }
  printf '# API_KEY=aus\nAPI_KEY=\n' > "$dir/.env.example"
  rc=0; bash "$self" setup >/dev/null || rc=$?;            [ "$rc" -eq 1 ] || { echo "setup 1: rc=$rc"; return 1; }
  echo 'API_KEY=platzhalter' > "$dir/.env"
  out=$(bash "$self" setup)                                 # zweiter Lauf: Code 0, .env unverändert
  [ "$(cat "$dir/.env")" = 'API_KEY=platzhalter' ] || { echo '.env überschrieben'; return 1; }
  [[ $out != *platzhalter* ]] || { echo 'Schlüssel ausgegeben'; return 1; }
  printf '%s\n\nDemo ok\n' "$out"
}

# ── Verteiler ────────────────────────────────────────────────────────────────────────────────────────
command=${1:-}
[ $# -gt 0 ] && shift

case "$command" in
  setup) cmd_setup "$@" ;;
  add)   cmd_add "$@" ;;
  list)  cmd_list "$@" ;;
  demo)  cmd_demo ;;
  ''|-h|--help) usage ;;
  *) echo "Unbekanntes Kommando: $command" >&2; usage >&2; exit 2 ;;
esac
