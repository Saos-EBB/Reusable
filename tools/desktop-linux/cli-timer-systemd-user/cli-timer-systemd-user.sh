#!/usr/bin/env bash
# CLI-Timer, der als systemd-User-Timer weiterläuft, auch wenn das Terminal zu ist
#
# Wozu:      `sleep 600 && notify-send …` stirbt mit dem Terminal. Ein transienter systemd-User-Timer
#            läuft unabhängig weiter, überlebt das Schließen des Fensters und ist mit systemctl sichtbar
#            und abbrechbar. Nebenbei liegt pro Timer eine kleine Zustandsdatei für ein Leisten-Widget.
# Ablauf:    1. `HH:MM:SS` per Regex prüfen und in Sekunden umrechnen.
#            2. Stapelbare Optionen in einer while/case-Schleife lesen (-m text, Farbe, -beep mehrfach).
#            3. Alles, was beim Ablauf gebraucht wird, in Dateien unter dem Zustandsordner ablegen.
#            4. `systemd-run --user --on-active=<s>` legt Timer + Dienst an. Der Dienst ruft DIESES Skript
#               mit `fire <unit>` wieder auf.
#            5. `fire`: Zustandsdateien lesen und löschen, Benachrichtigung, Blitz, Töne; warten, bis
#               alles fertig ist.
#            6. `list` / `stop` arbeiten über das Namensmuster der Units.
# Herkunft:  eigenes Projekt (privat): bin/timer (Aufbau, Optionen, systemd-run), bin/saos-timer-tile (liest den
#            Text aus der Datei), bin/pinkflash (der Blitz, hier die Python-Datei daneben)
# Braucht:   bash >= 4, systemd (User-Instanz), notify-send; optional pw-play (PipeWire) für Töne und
#            python3 + PySide6 für den Blitz (cli-timer-systemd-user.py im selben Ordner)
# Starten:   bash cli-timer-systemd-user.sh 00:10:00 -m "Tee ist fertig" -blue -beep -beep
#            bash cli-timer-systemd-user.sh list | stop
#            bash cli-timer-systemd-user.sh --test     (Trockenlauf: Parser und Zustandsdateien, ohne systemd)
# Geprüft:   syntax, am 2026-11-16 mit `bash -n` und `bash cli-timer-systemd-user.sh --test` (Zeit-Parser,
#            Optionen, Zustandsdateien und der `fire`-Zweig im Trockenlauf). In der Prüfumgebung gibt es keine
#            systemd-User-Instanz: `systemd-run`, `systemctl` und `notify-send` wurden NICHT ausgeführt.
#
# Fallstricke:
# - Zahlen mit führender Null sind in $(( )) oktal: 08 und 09 sind Fehler ("value too great for base").
#   Mit `10#` vor jeder Zahl die Basis erzwingen.
# - systemd-Timer sind standardmäßig auf bis zu 1 Minute ungenau (AccuracySec). Für einen Kurzzeitwecker
#   `--timer-property=AccuracySec=1s` setzen.
# - Freitext (die Nachricht) nie in die Befehlszeile des Dienstes bauen: sie liefe durch die Shell-
#   Quotierung UND durch systemds eigene `$`/`%`-Ersetzung. Text in eine Datei, in der Befehlszeile nur
#   der Unit-Name (nur Ziffern und Buchstaben). Das Original setzt den Befehl als sh -c-Zeichenkette
#   zusammen; hier ruft der Dienst stattdessen das Skript selbst mit `fire` auf.
# - Der Dienst erbt NICHT die Umgebung des Terminals. Für Fenster/Benachrichtigungen WAYLAND_DISPLAY,
#   DISPLAY mit --setenv mitgeben.
# - Im Dienst nichts mit setsid/& abkoppeln und sofort enden: endet der Hauptprozess, räumt systemd alle
#   übrigen Prozesse der Unit ab (das Fenster wäre sofort wieder zu). Am Ende `wait`.
# - Transiente Units verschwinden nach Ablauf von selbst; `--collect` räumt auch fehlgeschlagene weg.
# - Schriftfarbe zur Hintergrundfarbe passend wählen (Schwarz auf Dunkelrot ist unlesbar).

set -eu

STATE_DIR=${TIMER_STATE_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/cli-timer}
UNIT_PREFIX=cli-timer
SELF=$(readlink -f "${BASH_SOURCE[0]}")
FLASH=$(dirname "$SELF")/cli-timer-systemd-user.py
SOUND=${TIMER_SOUND:-/usr/share/sounds/freedesktop/stereo/complete.oga}

usage() {
  echo "Aufruf: timer HH:MM:SS [-m \"text\"] [-pink|-blue|-red|-green] [-beep]...  |  timer list  |  timer stop" >&2
  exit 2
}

# to_seconds HH:MM:SS -> Sekunden auf stdout, Rückgabe 1 bei falscher Form oder 0 Sekunden.
to_seconds() {
  [[ $1 =~ ^([0-9]+):([0-5][0-9]):([0-5][0-9])$ ]] || return 1
  local secs=$(( 10#${BASH_REMATCH[1]} * 3600 + 10#${BASH_REMATCH[2]} * 60 + 10#${BASH_REMATCH[3]} ))
  (( secs > 0 )) || return 1
  echo "$secs"
}

# run … – führt den Befehl aus; im Trockenlauf wird er nur gezeigt.
run() {
  if [ -n "${TIMER_DRY_RUN:-}" ]; then printf 'TROCKENLAUF:'; printf ' %q' "$@"; echo; else "$@"; fi
}

start_timer() {
  local label=$1 secs color='' beeps=0 text='' unit
  secs=$(to_seconds "$label") || usage
  shift
  # Stapelbare Optionen: jede Runde verbraucht eine Option, -m zusätzlich ihr Argument.
  while [ $# -gt 0 ]; do
    case "$1" in
      -pink)  color='#ff2dbe' ;;
      -blue)  color='#89cff0' ;;
      -red)   color='#7b1230' ;;
      -green) color='#a6ff00' ;;
      -m)     [ $# -ge 2 ] && [ -n "$2" ] || usage; text=$2; shift ;;
      -beep)  beeps=$(( beeps + 1 )) ;;       # mehrfach angeben = mehrfach abspielen
      *)      usage ;;
    esac
    shift
  done

  mkdir -p "$STATE_DIR"
  # Eindeutiger Unit-Name; Nanosekunden reichen, zwei Timer in derselben Nanosekunde gibt es nicht.
  unit="$UNIT_PREFIX-$(date +%s%N)"
  # .t  = "Endzeit Bezeichnung" für ein Widget, das den Countdown zeigt
  # .o  = Optionen für den Ablauf (eine pro Zeile), .m = Nachricht (beliebiger Text, auch mehrzeilig)
  echo "$(( $(date +%s) + secs )) $label" > "$STATE_DIR/$unit.t"
  printf '%s\n%s\n%s\n' "$label" "$color" "$beeps" > "$STATE_DIR/$unit.o"
  [ -n "$text" ] && printf '%s' "$text" > "$STATE_DIR/$unit.m"

  run systemd-run --user --quiet --collect --unit="$unit" \
    --on-active="${secs}s" --timer-property=AccuracySec=1s \
    --setenv=WAYLAND_DISPLAY="${WAYLAND_DISPLAY:-wayland-0}" --setenv=DISPLAY="${DISPLAY:-}" \
    --setenv=TIMER_STATE_DIR="$STATE_DIR" \
    "$SELF" fire "$unit"

  echo "Timer $label läuft – fertig um $(date -d "+${secs} seconds" +%H:%M:%S)."
}

# Wird vom Dienst aufgerufen, wenn die Zeit um ist.
fire() {
  local unit=$1 label color beeps text='' i
  # Nur Namen nach unserem Muster annehmen: der Name wird Teil von Dateipfaden.
  [[ $unit =~ ^$UNIT_PREFIX-[0-9]+$ ]] || exit 2
  { read -r label; read -r color; read -r beeps; } < "$STATE_DIR/$unit.o"
  [ -f "$STATE_DIR/$unit.m" ] && text=$(cat "$STATE_DIR/$unit.m")
  rm -f "$STATE_DIR/$unit".{t,o,m}

  # `--` beendet die Optionen von notify-send: ein Text, der mit "-" beginnt, ist dann keine Option.
  run notify-send -a Timer -- 'Timer abgelaufen' "${text:-$label}" || true
  # Ohne Farbe und ohne Ton gibt es den Blitz in der Standardfarbe; nur Ton = kein Blitz.
  if [ -n "$color" ] || [ "$beeps" -eq 0 ]; then
    run python3 "$FLASH" 0.3 "${color:-#ff2dbe}" ${text:+--text "$text"} &
  fi
  for (( i = 0; i < beeps; i++ )); do run pw-play "$SOUND" || true; done   # nacheinander, nicht übereinander
  wait    # der Dienst muss leben, bis das Blitz-Fenster zu ist
}

self_test() {
  local dir out rc=0
  fail() { echo "FEHLER: $1"; rc=1; }
  [ "$(to_seconds 00:01:30)" = 90 ]      || fail '00:01:30'
  [ "$(to_seconds 08:09:09)" = 29349 ]   || fail 'führende Nullen (Oktal-Falle)'
  [ "$(to_seconds 100:00:00)" = 360000 ] || fail 'mehr als 99 Stunden'
  to_seconds 00:00:00 >/dev/null && fail '0 Sekunden angenommen'
  to_seconds 00:61:00 >/dev/null && fail '61 Minuten angenommen'
  to_seconds 90 >/dev/null       && fail 'falsche Form angenommen'

  dir=$(mktemp -d); export TIMER_STATE_DIR=$dir TIMER_DRY_RUN=1
  out=$(bash "$SELF" 00:00:05 -m 'Tee: 100% $HOME; fertig' -blue -beep -beep) || fail 'Start im Trockenlauf'
  [[ $out == *'--on-active=5s'* && $out == *'AccuracySec=1s'* ]] || fail "systemd-run-Zeile: $out"
  [[ $out != *Tee* ]] || fail 'Nachricht steht in der Befehlszeile'
  local unit; unit=$(basename "$dir"/*.o .o)
  [ "$(cat "$dir/$unit.m")" = 'Tee: 100% $HOME; fertig' ] || fail 'Nachrichtendatei'
  [ "$(sed -n 2,3p "$dir/$unit.o" | tr '\n' ' ')" = '#89cff0 2 ' ] || fail 'Optionsdatei'
  read -r end _ < "$dir/$unit.t"; (( end - $(date +%s) >= 4 && end - $(date +%s) <= 5 )) || fail 'Endzeit'

  out=$(bash "$SELF" fire "$unit")
  [ "$(grep -c 'pw-play' <<<"$out")" -eq 2 ] || fail 'zwei Töne erwartet'
  [[ $out == *notify-send* && $out == *'#89cff0'* ]] || fail "fire: $out"
  [ -z "$(ls -A "$dir")" ] || fail 'Zustandsdateien nicht aufgeräumt'
  bash "$SELF" fire '../x' 2>/dev/null && fail 'fremder Unit-Name angenommen'
  bash "$SELF" 00:00:05 -m 2>/dev/null && fail '-m ohne Text angenommen'
  bash "$SELF" 5 2>/dev/null && fail 'falsche Zeit angenommen'
  rm -rf "$dir"
  [ "$rc" -eq 0 ] && echo 'Selbsttest ok (Trockenlauf, ohne systemd)'
  return "$rc"
}

[ $# -ge 1 ] || usage
case "$1" in
  list)   run systemctl --user list-timers "$UNIT_PREFIX-*" --no-pager ;;
  stop)   run systemctl --user stop "$UNIT_PREFIX-*.timer"
          rm -f "$STATE_DIR"/"$UNIT_PREFIX"-*.{t,o,m}
          echo 'Alle Timer gestoppt.' ;;
  fire)   fire "${2:-}" ;;
  --test) self_test ;;
  *)      start_timer "$@" ;;
esac
