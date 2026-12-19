#!/usr/bin/env bash
# WebSocket-Rampe: pro Stufe frischer Server, N Verbindungen halten, Ereignisse senden, Ressourcen mitschreiben
#
# Wozu:      Die Grenze der eigenen Anwendung bei gehaltenen WebSockets finden: bei welcher Zahl von
#            Verbindungen scheitern Handshakes, brechen Verbindungen ab oder kommen Ereignisse zu spät an,
#            und was kostet eine Verbindung an Speicher. Ergebnis ist eine Markdown-Tabelle, eine Zeile je Stufe.
# Ablauf:    1. Pro Stufe den Server neu starten (saubere Speicher-Grundlinie) und den Grundwert merken.
#            2. Halter im Hintergrund starten (die .js-Datei daneben, Modus `hold`), auf dessen „ready" warten.
#            3. Im Hintergrund CPU und Speicher des Servers mitschreiben.
#            4. Ereignisse mit fester Rate senden lassen, dann auf den Halter warten.
#            5. Halter-JSON und Stichproben zu einer Tabellenzeile verrechnen.
#            6. Abbruch der Rampe, wenn Fehlschläge + Abbrüche > 1 % oder p95 der Zustellung über der Grenze.
# Herkunft:  eigenes Projekt (privat): eigenes Projekt (privat)/ws-ramp.sh, eigenes Projekt (privat)/ws-hold.js, eigenes Projekt (privat)/README.md
# Braucht:   bash ≥ 4, node ≥ 22, curl, ps; die Datei lasttest-websocket-und-profiling.js im selben Ordner.
# Starten:   ./lasttest-websocket-und-profiling.sh
#            Ohne Argumente läuft die Demo: Server auf 127.0.0.1 mit künstlicher Grenze von 50 Verbindungen,
#            Stufen 20, 40, 80; die Rampe muss bei 80 stoppen.
#            Eigene Stufen: STEPS="500 1000 2000" WS_RATE=100 WS_SECONDS=20 ./lasttest-websocket-und-profiling.sh
# Geprüft:   ja, am 2026-11-16 mit ./lasttest-websocket-und-profiling.sh
#
# Im Original läuft der Server im Container: Neustart per `docker compose restart ws`, Stichproben per
# `docker stats --no-stream --format '{{.Name}} {{.CPUPerc}} {{.MemUsage}}'`, Senden über die App selbst.
# Hier startet das Skript den Testserver aus der .js-Datei direkt und misst ihn mit ps. Der Aufbau ist derselbe.
# Bewusst kein `set -e`: Hintergrundjobs, grep ohne Treffer und der Exit-Code 3 der Auswertung sind erwartet.
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
JS=./lasttest-websocket-und-profiling.js

STEPS="${STEPS:-20 40 80}"
WS_RATE="${WS_RATE:-100}" WS_SECONDS="${WS_SECONDS:-2}"
P95_LIMIT_MS="${P95_LIMIT_MS:-1000}"
export WS_MAX="${WS_MAX:-50}"                 # künstliche Grenze des Testservers (Demo)
SESSION_COUNT="${SESSION_COUNT:-30}"

OUT=$(mktemp -d)
SERVER_PID="" SAMPLER_PID=""
cleanup() {
  [ -n "$SAMPLER_PID" ] && kill "$SAMPLER_PID" 2>/dev/null
  [ -n "$SERVER_PID" ] && kill "$SERVER_PID" 2>/dev/null
  rm -rf "$OUT"
}
trap cleanup EXIT

# Sessions vorab, eine Zeile `user_id,sessionid`. In der echten Anwendung schreibt ein kleines Skript die
# Sessions direkt in den Session-Speicher (siehe .py daneben), statt tausendmal einzuloggen.
# Weniger Sessions als Verbindungen heißt: mehrere Sockets pro Nutzer, also mehr Zustellungen je Ereignis.
for (( i = 1; i <= SESSION_COUNT; i++ )); do echo "$i,s-$i"; done > "$OUT/sessions.csv"

start_server() {
  [ -n "$SERVER_PID" ] && { kill "$SERVER_PID" 2>/dev/null; wait "$SERVER_PID" 2>/dev/null; }
  node "$JS" server 0 > "$OUT/server.txt" &
  SERVER_PID=$!
  until grep -q '^listening' "$OUT/server.txt" 2>/dev/null; do
    kill -0 "$SERVER_PID" 2>/dev/null || { echo "Server startet nicht" >&2; exit 1; }
    sleep 0.1
  done
  PORT=$(cut -d' ' -f2 "$OUT/server.txt")
  sleep 0.5                                   # kurz setzen lassen, bevor die Grundlinie gemessen wird
}

echo "| Verbindungen | offen | Fehler/Abbrüche | Aufbau p50/p95 ms | zugestellt/gesendet | Zustellung p50/p95/p99 ms | CPU Ø/max | RAM | RAM/Verbindung |"
echo "|---|---|---|---|---|---|---|---|---|"
stopped_at=""
for n in $STEPS; do
  start_server
  base_kb=$(ps -o rss= -p "$SERVER_PID")

  # Halter im Hintergrund. Haltezeit = Sendezeit + Reserve, damit späte Zustellungen noch gezählt werden.
  node "$JS" hold "$OUT/sessions.csv" "$n" $(( WS_SECONDS + 2 )) "ws://127.0.0.1:$PORT/ws" > "$OUT/hold.txt" 2>&1 &
  hold_pid=$!
  # Auf „ready" warten ODER darauf, dass der Halter gestorben ist. Ohne die zweite Bedingung hängt die
  # Schleife für immer, wenn der Halter mit einem Fehler endet.
  until grep -q '^ready' "$OUT/hold.txt" 2>/dev/null || ! kill -0 "$hold_pid" 2>/dev/null; do sleep 0.1; done

  # Stichproben erst ab jetzt: der Verbindungsaufbau soll die Werte der Haltephase nicht verfälschen.
  # Achtung: `ps %cpu` ist der Durchschnitt über die ganze Laufzeit des Prozesses, kein Momentanwert.
  # Weil der Server pro Stufe frisch startet, taugt er hier als grober Vergleich; `docker stats` oder
  # zwei Lesungen von /proc/<pid>/stat liefern den echten Verlauf.
  : > "$OUT/stats.txt"
  ( while :; do ps -o %cpu=,rss= -p "$SERVER_PID" >> "$OUT/stats.txt"; sleep 0.2; done ) &
  SAMPLER_PID=$!

  pushed=$(curl -s -m $(( WS_SECONDS + 10 )) -X POST "http://127.0.0.1:$PORT/push?rate=$WS_RATE&seconds=$WS_SECONDS" | grep -oE '[0-9]+')
  kill "$SAMPLER_PID" 2>/dev/null; wait "$SAMPLER_PID" 2>/dev/null; SAMPLER_PID=""
  wait "$hold_pid"

  # Auswertung in einem Stück Node: liefert die Tabellenzeile und entscheidet per Exit-Code über den Abbruch.
  json=$(grep '^{' "$OUT/hold.txt")
  row=$(node -e '
    const [json, statsFile, baseKb, pushed, n, p95Limit] = process.argv.slice(1);
    if (!json) { console.log(`| ${n} | Halter lieferte kein Ergebnis |`); process.exit(3); }
    const j = JSON.parse(json);
    const samples = require("fs").readFileSync(statsFile, "utf8").trim().split("\n").filter(Boolean).map((l) => l.trim().split(/\s+/).map(Number));
    const cpu = samples.map((s) => s[0]);
    const memKb = Math.max(Number(baseKb), ...samples.map((s) => s[1]));
    // Erwartete Zustellungen = gesendet × Sockets je Nutzer. Sendet die App an Nutzer und teilen sich
    // mehrere Sockets eine Session, ist der Faktor n / Zahl der Sessions. Der Testserver hier schickt
    // jedes Ereignis an genau einen Socket, daher 1.
    const fanout = 1;
    const bad = j.failed + j.closed_later;
    console.log(`| ${n} | ${j.open} | ${bad} (${(bad / n * 100).toFixed(1)} %) | ${j.connect_p50}/${j.connect_p95} ` +
      `| ${j.delivered}/${pushed * fanout} | ${j.deliver_p50}/${j.deliver_p95}/${j.deliver_p99} ` +
      `| ${cpu.length ? (cpu.reduce((a, b) => a + b, 0) / cpu.length).toFixed(0) + " % / " + Math.max(...cpu).toFixed(0) + " %" : "–"} ` +
      `| ${(memKb / 1024).toFixed(0)} MiB | ${((memKb - baseKb) / Math.max(j.open, 1)).toFixed(1)} KiB |`);
    process.exit(bad / n > 0.01 || (j.deliver_p95 ?? 0) > Number(p95Limit) ? 3 : 0);
  ' "$json" "$OUT/stats.txt" "$base_kb" "${pushed:-0}" "$n" "$P95_LIMIT_MS")
  rc=$?
  echo "$row"
  if [ "$rc" -eq 3 ]; then
    stopped_at="$n"
    echo
    echo "STOP bei $n (Fehler/Abbrüche > 1 % oder p95 Zustellung > $P95_LIMIT_MS ms)"
    break
  fi
done

# Demo-Prüfung: nur wenn mit den Standardwerten gestartet (Grenze 50, Stufen 20 40 80).
if [ "$STEPS" = "20 40 80" ] && [ "$WS_MAX" = "50" ]; then
  [ "$stopped_at" = "80" ] || { echo "FEHLER: Rampe sollte bei 80 stoppen, war '${stopped_at:-nie}'" >&2; exit 1; }
  echo "ok"
fi
