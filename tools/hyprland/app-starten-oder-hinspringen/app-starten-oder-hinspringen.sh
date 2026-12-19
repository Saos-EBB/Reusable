#!/usr/bin/env bash
# „Starten oder fokussieren oder durchschalten" für eine App unter Hyprland
#
# Wozu:      Eine Taste pro App statt Alt+Tab-Suche. Dieselbe Taste macht je nach Lage das
#            Richtige: App starten, zu ihr springen oder zwischen ihren Fenstern wechseln.
# Ablauf:    1. `hyprctl clients -j` liefert alle Fenster als JSON; jq filtert auf die
#               Fensterklasse (Regex) und wirft Fenster auf Special-Workspaces raus.
#            2. Kein Fenster         -> Befehl starten, vom Aufrufer abgelöst.
#            3. Fokus woanders       -> zum zuletzt benutzten Fenster der App.
#            4. Fokus schon auf App  -> zum nächsten Fenster der App (im Kreis).
# Herkunft:  eigenes Projekt (privat): bin/saos-app
# Braucht:   bash, jq, Hyprland (hyprctl). Der Dispatch-Aufruf unten ist die Lua-Schreibweise
#            ab Hyprland 0.56; ältere Versionen: `hyprctl dispatch focuswindow address:0x...`.
# Starten:   app-starten-oder-hinspringen.sh '^firefox$' firefox
#            in der Hyprland-Konfig an eine Taste binden, z. B. SUPER+B.
#            bash app-starten-oder-hinspringen.sh --selftest   (ohne Hyprland)
# Geprüft:   teilweise, am 2026-11-16 mit `bash -n` und `bash app-starten-oder-hinspringen.sh
#            --selftest` (bash 5.2, jq 1.7): Die Auswahl des Zielfensters läuft gegen ein
#            JSON-Beispiel. Die hyprctl-Aufrufe selbst sind nicht geprüft (kein Hyprland).
set -u

# Entscheidet nur, hat keine Nebenwirkung: gibt "" (App läuft nicht) oder die Zieladresse aus.
# $1 = Klassen-Regex, $2 = Adresse des aktiven Fensters, stdin = JSON von `hyprctl clients -j`
pick_target() {
  local pattern=$1 active=$2 windows cycle target
  # --arg reicht das Regex als jq-Variable hinein. Nie in den jq-Text einsetzen: Ein
  # Anführungszeichen oder Backslash im Muster würde das Programm zerlegen.
  # Special-Workspaces (Scratchpads) ausfiltern: Ein Sprung dorthin würde den Scratchpad
  # aufklappen, und ein dort geparktes Fenster soll nicht als "App läuft" zählen.
  # focusHistoryID: 0 = gerade aktiv, 1 = davor, ... Aufsteigend sortiert steht das zuletzt
  # benutzte Fenster oben.
  windows=$(jq -r --arg m "$pattern" '
    [.[] | select(.class | test($m)) | select(.workspace.name | startswith("special:") | not)]
    | sort_by(.focusHistoryID) | .[].address')
  [ -n "$windows" ] || return 0

  if grep -qxF -- "$active" <<< "$windows"; then
    # Zum Durchschalten eine STABILE Reihenfolge nehmen (Adresse). Nach focusHistoryID geht
    # es nicht: Jeder Sprung ändert die Reihenfolge, und man pendelt nur zwischen zwei Fenstern.
    cycle=$(sort <<< "$windows")
    target=$(awk -v a="$active" 'found { print; exit } $0 == a { found = 1 }' <<< "$cycle")
    [ -n "$target" ] || target=$(head -n 1 <<< "$cycle")     # hinter dem letzten: wieder vorn
  else
    target=$(head -n 1 <<< "$windows")
  fi
  printf '%s\n' "$target"
}

main() {
  [ $# -ge 2 ] || { echo "Aufruf: $0 <klassen-regex> <befehl ...>" >&2; return 1; }
  local pattern=$1 active target
  shift
  active=$(hyprctl activewindow -j | jq -r '.address // ""')   # ohne Fenster kommt {} zurück
  target=$(hyprctl clients -j | pick_target "$pattern" "$active")

  if [ -z "$target" ]; then
    # setsid -f: eigene Sitzung und sofort zurück. Sonst hinge die App am Skript bzw. am
    # Prozess, der die Taste ausgewertet hat, und stürbe mit ihm.
    setsid -f "$@" > /dev/null 2>&1
    return
  fi
  hyprctl dispatch "hl.dsp.focus({ window = \"address:$target\" })" > /dev/null
}

selftest() {
  local clients='[
    {"address":"0xb","class":"firefox","focusHistoryID":3,"workspace":{"name":"2"}},
    {"address":"0xa","class":"firefox","focusHistoryID":1,"workspace":{"name":"1"}},
    {"address":"0xc","class":"firefox","focusHistoryID":0,"workspace":{"name":"special:pad"}},
    {"address":"0xd","class":"kitty","focusHistoryID":2,"workspace":{"name":"1"}},
    {"address":"0xe","class":"firefox-esr","focusHistoryID":4,"workspace":{"name":"3"}}]'
  check() {   # $1 erwartet, $2 Muster, $3 aktives Fenster
    local got; got=$(pick_target "$2" "$3" <<< "$clients")
    [ "$got" = "$1" ] || { echo "FEHLER: '$2' aktiv=$3 -> '$got', erwartet '$1'" >&2; exit 1; }
  }
  check ""    '^thunderbird$' 0xd     # läuft nicht -> starten
  check 0xa   '^firefox$'     0xd     # Fokus woanders -> zuletzt benutztes (ID 1), nicht 0xc (special)
  check 0xb   '^firefox$'     0xa     # Fokus auf App -> nächstes nach Adresse
  check 0xa   '^firefox$'     0xb     # letztes -> wieder das erste
  check 0xe   '^firefox'      0xb     # Regex ohne $ nimmt auch firefox-esr mit
  check 0xd   '^kitty$'       0xd     # einziges Fenster und schon aktiv: bleibt
  echo "Selbsttest ok"
}

if [ "${1:-}" = "--selftest" ]; then selftest; else main "$@"; fi
