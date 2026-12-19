#!/usr/bin/env bash
# Kachel-Fenster per Skript öffnen/schließen (hyprctl + jq) mit Fensterregeln in Lua
#
# Wozu:      Kleine Info-Fenster ("Kacheln": Netzwerk, Akku, Lautstärke) hängen an Knöpfen der
#            Leiste. Ein Klick öffnet die Kachel, derselbe Klick schließt sie wieder, ein Klick
#            auf einen anderen Knopf ersetzt sie. Es ist immer höchstens eine offen.
# Ablauf:    1. Jede Kachel ist ein Terminal-Fenster mit fester Klasse (`tile`) und dem
#               Kachelnamen als Titel; darin läuft ein Skript.
#            2. `hyprctl clients -j | jq` liefert Titel und PID aller offenen Kacheln.
#            3. Alle offenen schließen. War die gewünschte dabei: fertig (Umschalter).
#            4. Sonst das Terminal neu starten, vom Aufrufer abgelöst.
#            5. Lage und Größe stehen NICHT hier, sondern als Fensterregel in der Hyprland-Konfig
#               (kachel-umschalten-hyprctl.lua): Die Klasse ist die Schnittstelle zwischen beiden.
# Herkunft:  eigenes Projekt (privat): bin/saos-tile, README.md
# Braucht:   bash, jq, Hyprland, kitty (jedes Terminal mit einstellbarer Klasse und Titel geht).
# Starten:   kachel-umschalten-hyprctl.sh net        (z. B. als on-click in Waybar)
#            bash kachel-umschalten-hyprctl.sh --selftest
# Geprüft:   teilweise, am 2026-11-16 mit `bash -n` und `bash kachel-umschalten-hyprctl.sh
#            --selftest` (bash 5.2, jq 1.7): Die Entscheidung "schließen/öffnen" läuft gegen ein
#            JSON-Beispiel. hyprctl und kitty selbst sind nicht geprüft.
set -u

TILE_CLASS=tile

# Was ist zu tun? stdin = JSON von `hyprctl clients -j`, $1 = gewünschter Titel.
# Ausgabe: eine Zeile "kill <pid>" je offener Kachel, danach "open", falls geöffnet werden soll.
plan() {
  local wanted=$1 title pid open=yes
  # Auf die Klasse filtern, nicht auf den Titel: Der Titel einer fremden App kann zufällig "NET"
  # heißen. Fenster, die NICHT mitgeschlossen werden sollen (z. B. eine Timer-Meldung an
  # derselben Stelle), bekommen einfach eine andere Klasse.
  while read -r pid title; do
    [ -n "$pid" ] || continue
    echo "kill $pid"
    [ "$title" = "$wanted" ] && open=no
  done < <(jq -r --arg c "$TILE_CLASS" '.[] | select(.class == $c) | "\(.pid) \(.title)"')
  [ "$open" = yes ] && echo open
  return 0
}

main() {
  local title program
  # Feste Tabelle statt "$1" direkt als Programmname: So startet ein vertippter oder fremder
  # Parameter nie ein beliebiges Programm.
  case "${1:-}" in
    net) title=NET; program=tile-net ;;
    bat) title=BAT; program=tile-battery ;;
    vol) title=VOL; program=tile-volume ;;
    *) echo "Aufruf: $0 <net|bat|vol>" >&2; return 1 ;;
  esac

  local action arg
  while read -r action arg; do
    case "$action" in
      kill) kill "$arg" 2> /dev/null ;;      # SIGTERM an das Terminal schließt das Fenster
      open)
        # setsid -f löst das Fenster vom Aufrufer (Leiste, Tastendienst): Es überlebt dessen
        # Neustart und blockiert ihn nicht. confirm_os_window_close=0, sonst fragt kitty beim
        # Schließen nach und die Kachel bleibt stehen.
        setsid -f kitty --class "$TILE_CLASS" --title "$title" \
          -o window_padding_width=14 -o confirm_os_window_close=0 \
          "$HOME/.local/bin/$program" > /dev/null 2>&1
        ;;
    esac
  done < <(hyprctl clients -j | plan "$title")
}

selftest() {
  local clients='[
    {"class":"tile","title":"NET","pid":101},
    {"class":"firefox","title":"NET","pid":102},
    {"class":"tile-timer","title":"BAT","pid":103}]'
  expect() {   # $1 Titel, $2 erwartete Ausgabe
    local got; got=$(plan "$1" <<< "$clients" | tr '\n' ';')
    [ "$got" = "$2" ] || { echo "FEHLER: $1 -> '$got', erwartet '$2'" >&2; exit 1; }
  }
  expect NET 'kill 101;'            # dieselbe Kachel: nur schließen
  expect BAT 'kill 101;open;'       # andere Kachel: ersetzen; tile-timer und firefox bleiben
  clients='[]'
  expect VOL 'open;'                # nichts offen: öffnen
  echo "Selbsttest ok"
}

if [ "${1:-}" = "--selftest" ]; then selftest; else main "$@"; fi
