#!/usr/bin/env bash
# Kleine Terminal-Oberflächen in Bash: Truecolor, Balken, flackerfreies Neuzeichnen, Tasten mit Timeout
#
# Wozu:      Eine Statusanzeige im Terminal (Akku, Netz, Dienste), die sich selbst auffrischt und auf einzelne
#            Tasten reagiert, ohne ncurses/dialog. Reicht für kleine "Kacheln" in einem schwebenden Terminal.
# Ablauf:    1. Bausteine (oben): Farben als Variablen, bar/header/row/rule/footer.
#            2. tui_start: Cursor verstecken, Echo aus, und per trap EXIT beides sicher zurücksetzen.
#            3. render: den GANZEN Bildschirminhalt erst sammeln, dann in einem printf schreiben
#               (Cursor nach oben links, Inhalt, Rest löschen). Kein clear -> kein Flackern.
#            4. Schleife: zeichnen, dann `read -rsn1 -t N`: Taste auswerten ODER nach N Sekunden
#               Timeout -> Daten neu holen und neu zeichnen.
# Herkunft:  eigenes Projekt (privat): bin/saos-tile-lib (Bausteine), bin/saos-net-tile, bin/saos-bat-tile (Schleifen).
#            Dort liegt die Bibliothek in einer eigenen Datei und wird per `. pfad/lib` geladen; hier steht
#            beides in einer Datei, der Bibliotheksteil endet an der markierten Stelle.
# Braucht:   bash >= 4, ein Terminal mit Truecolor und UTF-8 (geprüft mit bash 5.2). Keine weiteren Programme.
# Starten:   bash bash-tui-bausteine.sh            (interaktiv: [+/-] Wert, [r] neu laden, [q] Ende)
#            bash bash-tui-bausteine.sh --test     (ein Bild zeichnen und Bausteine prüfen, ohne Terminal)
# Geprüft:   ja, am 2026-11-16 mit `LC_ALL=C.UTF-8 bash bash-tui-bausteine.sh --test` und `bash -n`; die interaktive Schleife
#            zusätzlich mit Tasten aus einer Pipe (`printf '+r+q' | bash bash-tui-bausteine.sh`), nicht in
#            einem echten Terminal angesehen.
#
# Fallstricke:
# - `clear` + neu schreiben flackert, weil der Bildschirm kurz leer ist. Besser: ESC[H (nach oben links),
#   Inhalt überschreiben, ESC[J (alles dahinter löschen).
# - Viele einzelne printf/echo direkt aufs Terminal flackern ebenfalls. Erst sammeln, einmal schreiben.
# - Ein `{ ...; } | render` läuft in einer Unter-Shell: Variablen/Arrays, die dort gefüllt werden, sind
#   danach weg. Alles, was die Tastenschleife später braucht (z. B. die Liste hinter den Ziffern 1-9),
#   VOR der Pipe füllen.
# - printf-Breiten (%-12s) zählen Bytes, nicht Zeichen: "Gerät" hat 5 Zeichen, aber 6 Bytes, und Farbcodes
#   zählen auch mit. Deshalb selbst auffüllen: Leerzeichen-Anzahl = Breite - ${#text} (in einer UTF-8-Locale
#   zählt ${#text} Zeichen).
# - Ohne trap bleibt nach Strg+C der Cursor unsichtbar und das Echo aus (dann hilft `reset`).
# - `read -t` liefert bei Timeout einen Status > 128; mit `set -e` würde das Skript dort abbrechen.

set -u

# ───────────────────────────── Bibliotheksteil (sonst eigene Datei, per `.` laden) ─────────────────────────────
# Truecolor: ESC[38;2;R;G;Bm setzt die Vordergrundfarbe. $'…' lässt Bash das \e auswerten.
ACCENT=$'\e[38;2;205;87;255m'; TEXT=$'\e[38;2;245;245;246m'; DIM=$'\e[38;2;138;138;147m'
TRACK=$'\e[38;2;60;40;70m'; BOLD=$'\e[1m'; OFF=$'\e[0m'
WIDTH=46

# repeat <zeichen> <anzahl> – ohne seq (ein Prozess weniger pro Aufruf), funktioniert auch bei 0.
repeat() { local i out=''; for (( i = 0; i < $2; i++ )); do out+=$1; done; printf '%s' "$out"; }

# bar <prozent> [breite] – Füllstandsbalken. Werte außerhalb 0..100 werden begrenzt.
bar() {
  local p=${1:-0} w=${2:-$WIDTH} n
  (( p < 0 )) && p=0; (( p > 100 )) && p=100
  n=$(( p * w / 100 ))
  printf '%s%s%s%s%s' "$ACCENT" "$(repeat ━ "$n")" "$TRACK" "$(repeat ━ $(( w - n )))" "$OFF"
}

# header <links> <rechts> – Titel links, Status rechtsbündig; Lücke selbst berechnet (siehe Fallstricke).
header() {
  local gap=$(( WIDTH - ${#1} - ${#2} )); (( gap < 1 )) && gap=1
  printf '%s%s%*s%s%s%s\n' "$BOLD$ACCENT" "$1" "$gap" '' "$OFF$TEXT" "$2" "$OFF"
}

# row <label> <wert> – Label auf 12 Zeichen aufgefüllt.
row() {
  local gap=$(( 12 - ${#1} )); (( gap < 1 )) && gap=1
  printf '%s%s%*s%s%s%s\n' "$DIM" "$1" "$gap" '' "$TEXT" "$2" "$OFF"
}

rule()   { printf '%s%s%s\n' "$TRACK" "$(repeat ─ "$WIDTH")" "$OFF"; }
footer() { printf '\n%s%s%s' "$DIM" "$1" "$OFF"; }   # ohne Zeilenende: letzte Zeile, sonst scrollt es

# Terminal vorbereiten und das Zurücksetzen garantieren. Nur wenn wirklich ein Terminal dranhängt.
tui_start() {
  [ -t 1 ] || return 0
  printf '\e[?25l'                        # Cursor verstecken
  stty -echo 2>/dev/null                  # getippte Tasten nicht anzeigen
  trap 'printf "\e[?25h\e[0m\n"; stty echo 2>/dev/null' EXIT
  trap 'exit 130' INT TERM                # Signal -> normales exit -> EXIT-trap läuft
}

# render – liest den fertigen Inhalt von stdin und schreibt ihn in EINEM Rutsch.
# ESC[H = Cursor oben links, ESC[J = ab Cursor bis Bildschirmende löschen (Reste des alten Bildes).
# ESC[K am Zeilenende löscht den Rest jeder Zeile, falls die neue Zeile kürzer ist als die alte.
render() {
  local s; s=$(cat)
  printf '\e[H%s\e[J' "${s//$'\n'/$'\e[K\n'}"
}
# ───────────────────────────────────────── Ende Bibliotheksteil ─────────────────────────────────────────

# ── Beispiel-"Kachel": Systemlast und ein paar Einträge zum Durchschalten ──────────────────────────────
level=40                 # Zustand, den die Tasten ändern
declare -a entries=()    # wird von load_data gefüllt und von der Tastenschleife gelesen

# Daten holen ist getrennt vom Zeichnen: so kann die Schleife nach Timeout nur neu laden.
load_data() {
  load=$(cut -d' ' -f1 /proc/loadavg 2>/dev/null || echo '?')
  # Doppelte entfernen, Reihenfolge behalten: awk merkt sich Gesehenes in s[], `!s[$1]++` ist nur beim
  # ersten Mal wahr. (sort -u würde umsortieren.)
  mapfile -t entries < <(printf '%s\n' 'Büro:80' 'Gäste:55' 'Büro:20' 'Keller:15' | awk -F: '!s[$1]++')
}

draw() {
  local hint=${1:-'[+/-] wert  [r] neu laden  [q] ende'}
  {
    header 'DEMO' "last $load"
    echo
    bar "$level"; echo; echo
    row 'wert' "$level %"
    row 'geändert' "$(date +%H:%M:%S)"          # Umlaut im Label: Spalte bleibt trotzdem gerade
    echo; rule
    local i=0 entry name pct
    for entry in "${entries[@]}"; do
      name=${entry%%:*}; pct=${entry##*:}; i=$(( i + 1 ))
      printf '%s%s %s%s%*s %s %s%3s%%%s\n' "$DIM" "$i" "$TEXT" "$name" $(( 10 - ${#name} )) '' \
        "$(bar "$pct" 10)" "$DIM" "$pct" "$OFF"
    done
    footer "$hint"
  } | render
}

self_test() {
  local plain out
  strip() { sed $'s/\e\\[[0-9;?]*[A-Za-z]//g'; }      # ANSI-Codes entfernen, um sichtbaren Text zu prüfen
  plain=$(bar 50 10 | strip);   [ "$plain" = '━━━━━━━━━━' ] || { echo 'bar: Breite falsch'; return 1; }
  [ "$(bar 150 4 | strip)" = '━━━━' ]                      || { echo 'bar: nicht begrenzt'; return 1; }
  [ "$(bar 50 10)" = "$ACCENT━━━━━$TRACK━━━━━$OFF" ]       || { echo 'bar: Füllung falsch'; return 1; }
  # Umlaut-Label und ASCII-Label müssen den Wert in derselben Spalte beginnen lassen.
  [ "$(row 'gerät' 'x' | strip)" = 'gerät       x' ]       || { echo 'row: Umlaut verschiebt Spalte'; return 1; }
  [ "$(row 'geraet' 'x' | strip)" = 'geraet      x' ]      || { echo 'row: Breite falsch'; return 1; }
  out=$(header 'AB' 'rechts' | strip); [ "${#out}" -eq "$WIDTH" ] || { echo "header: Breite ${#out}"; return 1; }
  load_data
  [ "${#entries[@]}" -eq 3 ] || { echo 'Doppelte nicht entfernt'; return 1; }
  out=$(draw)
  [[ $out == $'\e[H'* && $out == *$'\e[J' ]] || { echo 'render: Rahmen-Codes fehlen'; return 1; }
  printf '%s\n' "$out" | strip
  echo; echo 'Selbsttest ok'
}

if [ "${1:-}" = '--test' ]; then self_test; exit $?; fi

tui_start
load_data
while true; do
  draw
  # -r: Backslash nicht deuten, -s: kein Echo, -n1: genau ein Zeichen, -t 5: höchstens 5 s warten.
  # Timeout (Status > 128) -> frische Daten holen und neu zeichnen. Dateiende (stdin zu) -> beenden.
  IFS= read -rsn1 -t 5 key; status=$?
  if (( status > 128 )); then load_data; continue; fi
  (( status != 0 )) && exit 0
  case "$key" in
    q|$'\e') exit 0 ;;                                   # Esc kommt als einzelnes \e an
    +) (( level < 100 )) && level=$(( level + 10 )) ;;
    -) (( level > 0 )) && level=$(( level - 10 )) ;;
    r) draw 'lade …'; load_data ;;                       # Zwischenstand zeigen, bevor es dauert
    [1-9]) n=$(( key - 1 )); [ -n "${entries[$n]:-}" ] && level=${entries[$n]##*:} ;;
  esac
done
