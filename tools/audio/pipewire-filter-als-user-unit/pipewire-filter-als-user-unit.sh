#!/usr/bin/env bash
# Audio-Filter (Bass-Boost) als PipeWire-filter-chain, per Skript an- und ausschaltbar
#
# Wozu:      Systemweiter Klangfilter ohne EasyEffects o. ä.: ein zweiter, kleiner PipeWire-Prozess lädt
#            nur das Modul filter-chain und stellt ein virtuelles Ausgabegerät bereit. Alles, was dorthin
#            spielt, läuft durch den Filter und dann zum echten Gerät. Das Skript schaltet das an und aus.
# Ablauf:    1. Echtes Ausgabegerät bestimmen (Standard-Sink; falls der Filter selbst Standard ist: das andere).
#            2. Konfig per Here-Doc nach $XDG_RUNTIME_DIR schreiben (tmpfs, nach dem Abmelden weg).
#            3. `systemd-run --user --unit=… pipewire -c <konfig>` startet den Filter als transiente User-Unit.
#            4. Warten, bis das virtuelle Gerät existiert, es zur Standardausgabe machen.
#            5. Lautstärke am Filter regeln, echtes Gerät auf 100 % (sonst zwei Regler hintereinander).
#            6. Zustand (an/aus) in ~/.local/state merken; `restore` beim Login stellt ihn wieder her.
# Herkunft:  eigenes Projekt (privat): bin/saos-bassboost, bin/saos-vol-tile (nur die Aufrufstellen)
# Braucht:   pipewire (mit pipewire-pulse), pactl, jq, systemd als User-Instanz
# Starten:   ./pipewire-filter-als-user-unit.sh on|off|toggle|status|restore|target <sink>|config
#            Autostart z. B. in der Sitzung:  pipewire-filter-als-user-unit.sh restore
# Geprüft:   syntax, am 2026-11-16 mit `bash -n`; zusätzlich `… config` ausgeführt (gibt nur die Konfig aus).
#            An/Aus selbst nicht geprüft: in der Prüfumgebung gibt es weder PipeWire noch eine systemd-User-Sitzung.
set -u   # kein -e: viele Aufrufe unten dürfen scheitern (Gerät weg, Unit läuft nicht)

UNIT=bassboost-filter
SINK=bassboost_sink                                   # node.name des virtuellen Geräts
STATE_FILE="${XDG_STATE_HOME:-$HOME/.local/state}/bassboost/state"
CONF="${XDG_RUNTIME_DIR:-/tmp}/bassboost-filter.conf"

volume_of() { pactl get-sink-volume "$1" 2>/dev/null | grep -oE '[0-9]+%' | head -1; }
is_running() { systemctl --user -q is-active "$UNIT"; }
remember() { mkdir -p "${STATE_FILE%/*}"; echo "$1" > "$STATE_FILE"; }

# Fallstrick: Ist der Filter an, dann IST er der Standard-Sink. Würde man ihn als Ziel nehmen,
# spielte der Filter in sich selbst. Dann also das erste andere Gerät nehmen.
real_sink() {
  local def; def=$(pactl get-default-sink)
  if [ "$def" = "$SINK" ]; then
    pactl -f json list sinks 2>/dev/null | jq -r --arg s "$SINK" '[.[] | select(.name != $s)][0].name'
  else
    echo "$def"
  fi
}

# Die Konfig eines eigenständigen PipeWire-Prozesses, der nur diesen einen Filter betreibt.
# Here-Doc OHNE Anführungszeichen am Marker: $SINK und $1 werden eingesetzt.
write_config() {   # $1 = Name des echten Sinks
  cat <<CONF
context.spa-libs = {
  audio.convert.* = audioconvert/libspa-audioconvert
  support.*       = support/libspa-support
}
context.modules = [
  { name = libpipewire-module-rt flags = [ ifexists nofail ] }
  { name = libpipewire-module-protocol-native }
  { name = libpipewire-module-client-node }
  { name = libpipewire-module-adapter }
  { name = libpipewire-module-filter-chain
    args = {
      node.description = "Bass-Boost"
      media.name       = "Bass-Boost"
      filter.graph = {
        nodes = [
          # Erst leiser machen, dann anheben: +9 dB ohne Vorabsenkung übersteuert (Clipping).
          # Ein Highshelf bei 0 Hz wirkt auf alle Frequenzen, ist also ein einfacher Pegelsteller.
          { type = builtin name = pre  label = bq_highshelf control = { "Freq" = 0.0   "Q" = 1.0 "Gain" = -5.0 } }
          { type = builtin name = bass label = bq_lowshelf  control = { "Freq" = 100.0 "Q" = 0.7 "Gain" = 9.0 } }
        ]
        links = [ { output = "pre:Out" input = "bass:In" } ]
      }
      audio.channels = 2
      audio.position = [ FL FR ]
      # capture = die Seite, in die Programme hineinspielen. media.class Audio/Sink macht daraus ein
      # wählbares Ausgabegerät.
      capture.props  = { node.name = "$SINK" node.description = "Bass-Boost" media.class = Audio/Sink }
      # playback = die Seite zum echten Gerät. dont-reconnect: verschwindet das Ziel (Kopfhörer ab),
      # soll der Filter nicht irgendwo anders andocken, womöglich an sich selbst.
      playback.props = { node.name = "${SINK}_out" node.passive = true target.object = "$1" node.dont-reconnect = true }
    }
  }
]
CONF
}

turn_on() {
  local target=${1:-$(real_sink)} vol
  # Lautstärke übernehmen, damit es beim Umschalten nicht plötzlich laut wird:
  # läuft der Filter schon (Zielwechsel), gilt sein Regler, sonst der des echten Geräts.
  if is_running; then vol=$(volume_of "$SINK"); else vol=$(volume_of "$target"); fi
  is_running && systemctl --user stop "$UNIT"

  write_config "$target" > "$CONF"

  # reset-failed: eine abgestürzte Unit gleichen Namens blockiert sonst den Neustart ("unit already exists").
  systemctl --user reset-failed "$UNIT" 2>/dev/null
  # --collect: Unit nach dem Ende auch im Fehlerfall wegräumen. Kein --scope/--wait: der Prozess
  # gehört jetzt systemd und überlebt das Terminal.
  systemd-run --user -q --collect --unit="$UNIT" pipewire -c "$CONF"

  # Das Gerät taucht erst nach kurzer Zeit auf; ohne Warten scheitert set-default-sink stillschweigend.
  local i
  for i in $(seq 20); do pactl list short sinks | grep -q "$SINK" && break; sleep 0.1; done

  pactl set-default-sink "$SINK"
  pactl set-sink-volume "$SINK" "${vol:-50%}"
  pactl set-sink-volume "$target" 100%
  remember on
}

turn_off() {
  local target vol; target=$(real_sink)
  if is_running; then
    vol=$(volume_of "$SINK")
    systemctl --user stop "$UNIT"
    # Das echte Gerät stand auf 100 %: zurück auf die gehörte Lautstärke, BEVOR wieder etwas direkt dorthin spielt.
    pactl set-sink-volume "$target" "${vol:-50%}"
  fi
  pactl set-default-sink "$target" 2>/dev/null
  remember off
}

case "${1:-status}" in
  on)      turn_on ;;
  off)     turn_off ;;
  # if/else statt `is_running && turn_off || turn_on`: bei der Kurzform liefe turn_on auch dann,
  # wenn turn_off mit Fehler endet.
  toggle)  if is_running; then turn_off; else turn_on; fi ;;
  status)  if is_running; then echo on; else echo off; fi ;;
  restore) [ "$(cat "$STATE_FILE" 2>/dev/null)" = on ] && turn_on ;;
  target)  turn_on "${2:?Aufruf: $0 target <sink-name>}" ;;   # Ausgabe gewechselt: Filter an das neue Gerät hängen
  config)  write_config "${2:-alsa_output.example}" ;;       # nur ansehen, ändert nichts
  *) echo "Aufruf: $0 <on|off|toggle|status|restore|target SINK|config>" >&2; exit 1 ;;
esac
