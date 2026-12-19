#!/usr/bin/env bash
# Bash-Grundgerüst: strikter Modus, Skriptverzeichnis, usage aus dem Kopfkommentar, Temp-Aufräumen
#
#   ./tool.sh run [ANZAHL]   Beispielarbeit: ANZAHL Schritte, Fehlschläge werden gezählt (Default 5)
#   ./tool.sh where          zeigt Skriptordner und Arbeitsordner
#   ./tool.sh greet NAME     ruft eine Funktion dieser Datei in einer frischen Shell auf
#   ./tool.sh version        gibt an ein anderes Programm ab (exec)
#   ./tool.sh selftest       prüft alle Bausteine
#
# Parameter per Umgebung, z. B.:  BATCH_SIZE=10 FAIL_EVERY=3 ./tool.sh run 20
#
# Wozu:      Die Bausteine, die in fast jedem Bash-Skript wieder gebraucht werden, an einer Stelle:
#            früh scheitern statt mit kaputtem Zustand weiterlaufen, unabhängig vom Aufrufort sein,
#            Hilfe ohne doppelte Pflege, Temp-Dateien immer wegräumen, Parameter mit Defaults.
# Ablauf:    1. set -euo pipefail (oder bewusst ohne -e, siehe unten).
#            2. Eigenes Verzeichnis bestimmen (BASH_SOURCE, nicht $0).
#            3. Parameter mit ${VAR:-default} lesen.
#            4. usage() druckt den Kopfkommentar.
#            5. mktemp -d und sofort danach trap … EXIT.
#            6. case-Dispatch über den Unterbefehl; abgeben mit exec.
#            7. Hauptteil nur ausführen, wenn die Datei gestartet und nicht gesourct wurde.
# Herkunft:  eigenes Projekt (privat): lt, engine/login-capacity.sh, engine/prefetch-tokens.sh, engine/lib/target.sh;
#            eigenes Projekt (privat): scripts/llama-server.sh
# Braucht:   bash ≥ 4, coreutils, sed
# Starten:   bash bash-skript-grundgeruest.sh selftest
# Geprüft:   ja, am 2026-11-15 mit `bash bash-skript-grundgeruest.sh selftest` (bash 5.2)

# -e  Abbruch, sobald ein Befehl fehlschlägt.
# -u  Unbekannte Variable ist ein Fehler (Tippfehler wie "$TMPDRI" löschen sonst im Zweifel "/").
# -o pipefail  Eine Pipe scheitert, wenn irgendein Glied scheitert, nicht nur das letzte.
# Bewusst OHNE -e (also `set -uo pipefail`) schreibt man Skripte, in denen einzelne Fehlschläge
# gezählt und übersprungen werden sollen, etwa hunderte Requests in einer Schleife. Dann gehört der
# Grund als Kommentar an die Zeile, sonst "repariert" es jemand. Hier bleibt -e an, und die eine
# Stelle, die scheitern darf, fängt das selbst ab (siehe cmd_run).
set -euo pipefail

# Verzeichnis dieser Datei, absolut. BASH_SOURCE[0] statt $0: Wird die Datei gesourct, ist $0 der Name
# des AUFRUFERS (oder "bash"), BASH_SOURCE[0] aber immer diese Datei. cd + pwd macht den Pfad absolut,
# damit er nach einem späteren cd noch stimmt.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SELF="$SCRIPT_DIR/$(basename "${BASH_SOURCE[0]}")"

# Parameter: Umgebung gewinnt, sonst Default. ${VAR:-x} greift auch bei leerem Wert (VAR=""),
# ${VAR-x} nur, wenn VAR gar nicht gesetzt ist.
BATCH_SIZE="${BATCH_SIZE:-20}"   # Schritte pro Durchgang
# Steht ein Default auf einer Messung, gehört sie mit Datum dazu, sonst traut sich später niemand,
# ihn zu ändern, oder ändert ihn ohne neue Messung. Beispiel für die Form:
# 2026-10-24: 20 parallel ohne Fehler, ab 40 erste Timeouts (lokal, 8 Kerne). Nur mit neuer Messung ändern.
FAIL_EVERY="${FAIL_EVERY:-0}"    # jeder n-te Schritt schlägt fehl (0 = keiner); nur zum Vorführen

# Hilfe = Zeilen 4 bis 10 des Kopfkommentars ohne das führende "# ". Die Beschreibung steht so nur
# einmal. Verschiebt sich der Kopf, muss der Zeilenbereich mit. Ausgabe nach stderr, Status 1:
# eine Hilfe wegen falschem Aufruf ist ein Fehler und soll nicht in einer Pipe landen.
usage() {
  sed -n '4,10p' "$SELF" | sed 's/^# \{0,1\}//' >&2
  exit 1
}

# Eine Funktion, die auch andere Skripte per `source` nutzen können.
greet() { printf 'hello %s from %s\n' "$1" "$(basename "$SCRIPT_DIR")"; }

step() { # schlägt bei jedem FAIL_EVERY-ten Schritt fehl
  ((FAIL_EVERY == 0 || $1 % FAIL_EVERY != 0))
}

cmd_run() {
  local total=${1:-5} i failed=0 work
  # Eigener Ordner statt fester Namen in /tmp: zwei gleichzeitige Läufe stören sich nicht.
  work="$(mktemp -d "${TMPDIR:-/tmp}/tool.XXXXXX")"
  # Direkt nach mktemp setzen, bevor irgendetwas scheitern kann. EXIT feuert bei normalem Ende, bei
  # Abbruch durch set -e und bei exit; für Strg+C/kill zusätzlich INT TERM auf exit umlenken.
  # Doppelte Anführungszeichen, weil `work` lokal ist: der Pfad wird jetzt eingesetzt. Der Trap läuft
  # erst am Skriptende, dann gibt es die Variable nicht mehr. Bei globalen Variablen einfache nehmen.
  trap "rm -rf '$work'" EXIT
  trap 'exit 130' INT TERM
  [[ -z ${KEEP_PATH_FILE:-} ]] || echo "$work" > "$KEEP_PATH_FILE" # nur für den Selbsttest

  for ((i = 1; i <= total; i++)); do
    # Ein Befehl, der scheitern DARF, steht in einer Bedingung: dort bricht set -e nicht ab.
    if step "$i"; then
      echo "$i" >> "$work/done.txt"
    else
      # Nicht ((failed++)): das liefert Status 1, wenn der alte Wert 0 war, und unter set -e endet
      # das Skript genau beim ersten gezählten Fehler.
      failed=$((failed + 1))
    fi
    ((i % BATCH_SIZE != 0)) || echo "  $i/$total"
  done
  echo "fertig: $((total - failed)) ok, $failed fehlgeschlagen"
  # Der Exit-Code trägt das Ergebnis, damit Aufrufer (CI, andere Skripte) es prüfen können.
  ((failed == 0))
}

main() {
  local cmd=${1:-}
  [[ $# -gt 0 ]] && shift
  case "$cmd" in
    run) cmd_run "$@" ;;
    where) echo "script=$SCRIPT_DIR cwd=$PWD" ;;
    # Funktion dieser Datei in einer frischen Shell aufrufen. Der Code steht in EINFACHEN
    # Anführungszeichen, Werte kommen als Argumente: so kann ein Pfad oder Name mit Leerzeichen oder
    # Anführungszeichen den Code nicht verändern. Das "_" belegt $0 der inneren Shell; ohne es
    # rutschte das erste Argument dorthin und $1 wäre schon das zweite.
    greet) bash -c 'source "$1"; greet "$2"' _ "$SELF" "${1:?NAME fehlt}" ;;
    # exec ersetzt diese Shell durch das Programm: kein wartender Zwischenprozess, Signale und
    # Exit-Code gehören direkt dem Programm. Nach exec wird nichts mehr ausgeführt, auch kein
    # EXIT-Trap dieser Shell.
    version) exec bash --version ;;
    selftest) selftest ;;
    *) usage ;;
  esac
}

selftest() {
  fail() { echo "selftest FEHLER: $*" >&2; exit 1; }
  local out keep rc
  keep=$(mktemp)

  # strikter Modus + Zählen: Lauf mit Fehlschlägen läuft durch, meldet sie und endet mit Status 1
  out=$(KEEP_PATH_FILE=$keep FAIL_EVERY=3 BATCH_SIZE=4 bash "$SELF" run 9) && rc=0 || rc=$?
  [[ $rc -eq 1 && $out == *"fertig: 6 ok, 3 fehlgeschlagen"* && $out == *"8/9"* ]] || fail "run: rc=$rc $out"
  # trap: der Arbeitsordner ist danach weg, auch bei Status 1
  [[ -n $(cat "$keep") && ! -e $(cat "$keep") ]] || fail "Temp-Ordner nicht aufgeräumt"
  out=$(KEEP_PATH_FILE=$keep bash "$SELF" run) || fail "run ohne Fehler"
  [[ $out == *"fertig: 5 ok, 0 fehlgeschlagen"* && ! -e $(cat "$keep") ]] || fail "Defaults: $out"
  # ${VAR:-default} greift auch bei leerem Wert
  out=$(BATCH_SIZE="" bash "$SELF" run 20) && [[ $out == *"20/20"* ]] || fail "leerer Wert: $out"
  rm -f "$keep"

  # Skriptverzeichnis stimmt unabhängig vom Aufrufort und über einen relativen Pfad
  out=$(cd / && bash "$SELF" where) && [[ $out == "script=$SCRIPT_DIR cwd=/" ]] || fail "where: $out"
  out=$(cd "$SCRIPT_DIR" && bash "./$(basename "$SELF")" where) && [[ $out == "script=$SCRIPT_DIR "* ]] || fail "relativ: $out"

  # gesourct: main läuft nicht, SCRIPT_DIR zeigt trotzdem auf diese Datei, nicht auf den Aufrufer
  out=$(cd / && bash -c 'source "$1"; echo "$SCRIPT_DIR"' _ "$SELF") && [[ $out == "$SCRIPT_DIR" ]] || fail "source: $out"
  out=$(bash "$SELF" greet "it's me") && [[ $out == "hello it's me from $(basename "$SCRIPT_DIR")" ]] || fail "greet: $out"

  # usage: Text aus dem Kopf, auf stderr, Status 1
  out=$(bash "$SELF" nonsense 2>&1 > /dev/null) && rc=0 || rc=$?
  [[ $rc -eq 1 && $(wc -l <<< "$out") -eq 7 && $out == "  ./tool.sh run "* && $out == *"FAIL_EVERY=3 ./tool.sh run 20" ]] || fail "usage: rc=$rc $out"
  [[ -z $(bash "$SELF" 2> /dev/null || true) ]] || fail "usage schreibt nach stdout"

  # exec
  [[ $(bash "$SELF" version | head -1) == "GNU bash"* ]] || fail "exec"
  echo "selftest ok"
}

# Nur ausführen, wenn die Datei direkt gestartet wurde. Beim Sourcen (BASH_SOURCE[0] != $0) stehen
# nur Variablen und Funktionen bereit. Achtung: Eine gesourcte Datei setzt auch `set -euo pipefail`
# in der Shell des Aufrufers.
if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  main "$@"
fi
