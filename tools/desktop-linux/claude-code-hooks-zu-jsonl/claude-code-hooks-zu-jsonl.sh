#!/usr/bin/env bash
# Claude-Code-Hooks und Statusline anzapfen: Ereignisse als JSONL, Nutzung pro Session
#
# Wozu:      Ein eigenes Werkzeug (Leisten-Widget, Dashboard) soll wissen, was die laufenden
#            Claude-Code-Sitzungen tun: fertig, wartet auf Rückfrage, neuer Prompt, Kontext-Füllstand, Kosten.
#            Claude Code ruft dafür konfigurierte Befehle auf und gibt ihnen JSON auf stdin. Dieses Skript
#            ist so ein Befehl: es schreibt das Wichtige in Dateien, die jedes andere Programm lesen kann.
# Ablauf:    hook <Ereignis>:
#              1. Hook-Namen über ein assoziatives Array auf einen eigenen Typ abbilden.
#              2. Payload von stdin mit jq auf EINE Zeile JSON eindampfen (Zeit, Typ, Session, Ordner, Pane).
#              3. Zeile an events.jsonl anhängen.
#            statusline [befehl …]:
#              1. stdin einmal ganz lesen (man kann es nur einmal lesen).
#              2. Füllstand/Kosten/Limits nach usage/<session>.json schreiben, atomar (.tmp + mv).
#              3. Die gemerkte Eingabe an die eigentliche Statusline weiterreichen (`exec "$@" <<<"$input"`).
# Herkunft:  eigenes Projekt (privat): agent-tile/scripts/agent-hook.sh, agent-tile/scripts/agent-statusline.sh,
#            agent-tile/docs/cc-format.md (Aufbau der Payloads, Stand 2026-11-10)
# Braucht:   bash >= 4 (assoziative Arrays), jq (geprüft mit jq 1.7), GNU date (%3N)
# Starten:   Eintragen in ~/.claude/settings.json (Pfad anpassen):
#              "hooks": {
#                "Stop":             [{ "hooks": [{ "type": "command", "command": "/pfad/skript.sh hook Stop" }] }],
#                "Notification":     [{ "hooks": [{ "type": "command", "command": "/pfad/skript.sh hook Notification" }] }],
#                "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "/pfad/skript.sh hook UserPromptSubmit" }] }]
#              },
#              "statusLine": { "type": "command", "command": "/pfad/skript.sh statusline /pfad/alte-statusline.sh" }
#            Selbsttest ohne Claude Code: bash claude-code-hooks-zu-jsonl.sh --test
# Geprüft:   ja, am 2026-11-16 mit `bash claude-code-hooks-zu-jsonl.sh --test` (nachgebaute Payloads nach
#            cc-format.md, in einem Temp-Ordner) und `bash -n`. Nicht von einem echten Claude Code aufgerufen;
#            die Feldnamen der Payloads und das settings.json-Format können sich mit neuen Versionen ändern.
#
# Fallstricke:
# - Ein Hook darf die Sitzung nie stören: bei Stop/UserPromptSubmit kann ein Exit-Code != 0 bzw. Text auf
#   stdout den Ablauf beeinflussen. Deshalb: nichts auf stdout, Fehler schlucken, immer exit 0.
# - JSONL anhängen ist ohne Sperre sicher, solange jede Zeile mit EINEM kurzen write geschrieben wird
#   (jq -c + `>>`). Mehrere Sitzungen schreiben gleichzeitig in dieselbe Datei.
# - Zustandsdateien, die jemand anderes pollt, nie direkt überschreiben: der Leser sieht sonst halbe
#   Dateien. In .tmp schreiben, dann mv (im selben Ordner ist das ein atomares rename).
# - stdin ist nach dem ersten Lesen leer. Wer die Eingabe selbst auswertet UND weiterreichen will, muss
#   sie in eine Variable lesen.
# - Welche Sitzung in welchem Terminal läuft, steht nicht in der Payload. Das startende Programm gibt
#   jedem Terminal eine Umgebungsvariable mit (hier AGENT_PANE); der Hook erbt sie und schreibt sie dazu.
# - `${map[$key]}` mit unbekanntem Schlüssel bricht unter `set -u` ab: mit `:-` absichern.
# - `--argjson` für Zahlen (ts bleibt Zahl), `--arg` für Text (jq maskiert selbst; nie Text in den
#   Filter-String einsetzen).
# - events.jsonl wächst unbegrenzt: der Leser sollte nur das Ende lesen, und irgendwer muss kürzen.

set -uo pipefail

CACHE_DIR=${AGENT_CACHE_DIR:-$HOME/.cache/agent-events}    # per Variable umlenkbar (Selbsttest)

now_ms() { date +%s%3N; }    # Millisekunden wie Date.now() in JS, damit ein Node-Leser direkt vergleichen kann

hook() {
  # Hook-Name von Claude Code -> eigener, kurzer Typ für das Widget.
  local -A types=([Stop]=done [Notification]=waiting [UserPromptSubmit]=input)
  local type=${types[${1:-}]:-}
  [ -n "$type" ] || return 0                 # unbekanntes Ereignis: still ignorieren
  mkdir -p "$CACHE_DIR" || return 0
  # `// null`: Feld fehlt -> null statt Abbruch. message/kind gibt es nur bei Notification.
  jq -c --arg type "$type" --arg pane "${AGENT_PANE:-}" --argjson ts "$(now_ms)" \
    '{ts: $ts, type: $type, session: .session_id, cwd: .cwd, pane: $pane,
      message: (.message // null), kind: (.notification_type // null)}' \
    >> "$CACHE_DIR/events.jsonl" 2>/dev/null || true
}

statusline() {
  local input session dir target
  input=$(cat)
  dir=$CACHE_DIR/usage
  # Die Session-ID wird zum Dateinamen: nur harmlose Zeichen zulassen (kein "/", kein "..").
  session=$(jq -r '.session_id // empty' <<<"$input" 2>/dev/null)
  if [[ $session =~ ^[A-Za-z0-9_-]+$ ]] && mkdir -p "$dir"; then
    target=$dir/$session.json
    jq -c --argjson ts "$(now_ms)" '{
        ts: $ts,
        session: .session_id,
        context: .context_window.used_percentage,
        cost: .cost.total_cost_usd,
        fiveHour: .rate_limits.five_hour
      }' <<<"$input" > "$target.tmp" 2>/dev/null && mv "$target.tmp" "$target"
  fi
  # Eigentliche Statusline mit derselben Eingabe starten. exec ersetzt diesen Prozess: ihr stdout und
  # ihr Exit-Code gehen unverändert an Claude Code. Ohne weiteren Befehl bleibt die Statusline leer.
  if [ $# -gt 0 ]; then exec "$@" <<<"$input"; fi
}

self_test() {
  local dir rc=0 self line
  self=$(readlink -f "${BASH_SOURCE[0]}")
  dir=$(mktemp -d); export AGENT_CACHE_DIR=$dir
  fail() { echo "FEHLER: $1"; rc=1; }

  # Payloads wie in cc-format.md beschrieben (gekürzt).
  echo '{"session_id":"abc-123","cwd":"/work/app","hook_event_name":"Stop","last_assistant_message":"ok"}' \
    | AGENT_PANE=2 bash "$self" hook Stop || fail 'hook Stop: Exit-Code'
  echo '{"session_id":"abc-123","cwd":"/work/app","message":"Darf ich \"rm\" ausführen?","notification_type":"permission_prompt"}' \
    | bash "$self" hook Notification
  echo 'kein json' | bash "$self" hook Stop || fail 'kaputte Payload darf keinen Fehlercode geben'
  echo '{}' | bash "$self" hook Unbekannt || fail 'unbekanntes Ereignis darf keinen Fehlercode geben'

  [ "$(wc -l < "$dir/events.jsonl")" -eq 2 ] || fail "2 Zeilen erwartet, sind $(wc -l < "$dir/events.jsonl")"
  line=$(sed -n 1p "$dir/events.jsonl")
  [ "$(jq -r '[.type, .session, .pane, .message] | @tsv' <<<"$line")" = $'done\tabc-123\t2\t' ] || fail "Zeile 1: $line"
  [ "$(jq -r '.ts | type' <<<"$line")" = number ] || fail 'ts ist keine Zahl'
  [ "$(sed -n 2p "$dir/events.jsonl" | jq -r '.type + "/" + .kind + "/" + .message')" = 'waiting/permission_prompt/Darf ich "rm" ausführen?' ] \
    || fail 'Zeile 2 (Anführungszeichen in der Meldung)'

  # Statusline: Datei wird geschrieben UND die Eingabe kommt beim Folgebefehl vollständig an.
  local payload='{"session_id":"abc-123","context_window":{"used_percentage":42},"cost":{"total_cost_usd":1.5}}'
  [ "$(bash "$self" statusline jq -r '"ctx " + (.context_window.used_percentage|tostring) + "%"' <<<"$payload")" = 'ctx 42%' ] \
    || fail 'Eingabe nicht weitergereicht'
  [ "$(jq -r '[.context, .cost] | @tsv' "$dir/usage/abc-123.json")" = $'42\t1.5' ] || fail 'usage-Datei falsch'
  [ ! -e "$dir/usage/abc-123.json.tmp" ] || fail '.tmp liegen geblieben'
  bash "$self" statusline <<<'{"session_id":"../../evil"}'
  [ "$(find "$dir" -name '*evil*' | wc -l)" -eq 0 ] || fail 'Session-ID nicht geprüft'

  cat "$dir/events.jsonl"
  rm -rf "$dir"
  [ "$rc" -eq 0 ] && echo 'Selbsttest ok'
  return "$rc"
}

case "${1:-}" in
  hook)       hook "${2:-}"; exit 0 ;;          # immer 0, siehe Fallstricke
  statusline) shift; statusline "$@"; exit 0 ;;
  --test)     self_test ;;
  *) echo "Aufruf: $0 hook <Stop|Notification|UserPromptSubmit> | statusline [befehl …] | --test" >&2; exit 2 ;;
esac
