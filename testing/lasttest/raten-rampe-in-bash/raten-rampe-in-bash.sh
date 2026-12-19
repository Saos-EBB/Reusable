#!/usr/bin/env bash
# Gestufte Raten-Rampe: N Requests pro Sekunde als Hintergrundjobs, pro Stufe auswerten
#
# Wozu:      Findet heraus, wie viele Requests pro Sekunde ein Endpunkt der eigenen Anwendung
#            verträgt (z. B. der Login mit seinem teuren Passwort-Hash). Die Rate steigt stufenweise;
#            die Kapazitätsgrenze ist die Stufe, ab der die Erfolgsquote einbricht oder p95 hochschießt.
# Ablauf:    1. Pro Stufe STEP_SEC Sekunden lang: RATE Requests als Hintergrundjobs starten,
#               den Rest der Sekunde schlafen.
#            2. Jeder Request schreibt "OK|FAIL,dauer_ms" in seine eigene Datei.
#            3. Nach der Stufe auf alle Jobs warten, mit awk zu Versuchen/Erfolgen/avg/p95/max verdichten.
#            4. Rate erhöhen, bis MAX_RATE erreicht ist oder die Erfolgsquote unter die Schwelle fällt.
# Herkunft:  eigenes Projekt (privat): engine/login-capacity.sh
# Braucht:   bash ≥ 4, curl, awk, GNU date (%3N); für die Demo node (lokaler Testserver).
# Starten:   ./raten-rampe-in-bash.sh
#            Ohne TARGET_URL startet das Skript einen eigenen Server auf 127.0.0.1 und misst nur diesen.
#            Eigene Anwendung: TARGET_URL=http://localhost:3000/health MAX_RATE=100 ./raten-rampe-in-bash.sh
#            Nur gegen Systeme richten, die einem selbst gehören, am besten gegen einen eigenen Lasttest-Stack.
# Geprüft:   ja, am 2026-11-16 mit ./raten-rampe-in-bash.sh (Demo-Server, Rampe stoppt wie erwartet)
set -euo pipefail

START_RATE=${START_RATE:-5}
RATE_STEP=${RATE_STEP:-10}
MAX_RATE=${MAX_RATE:-45}
STEP_SEC=${STEP_SEC:-2}
SUCCESS_THRESHOLD=${SUCCESS_THRESHOLD:-95}   # Prozent; darunter stoppt die Rampe
TARGET_URL=${TARGET_URL:-}

TMP_ROOT="$(mktemp -d)"
SERVER_PID=""
trap '[ -n "$SERVER_PID" ] && kill "$SERVER_PID" 2>/dev/null; rm -rf "$TMP_ROOT"' EXIT

DEMO=0
if [ -z "$TARGET_URL" ]; then
  DEMO=1
  # Demo-Ziel: bearbeitet höchstens 30 Anfragen gleichzeitig (je 150 ms), alles darüber bekommt 503.
  node -e '
    const http = require("http"), fs = require("fs");
    let busy = 0;
    const server = http.createServer((req, res) => {
      if (busy >= 30) { res.writeHead(503); return res.end(); }
      busy++;
      setTimeout(() => { busy--; res.writeHead(200); res.end("ok"); }, 150);
    });
    server.listen(0, "127.0.0.1", () => fs.writeFileSync(process.argv[1], String(server.address().port)));
  ' "$TMP_ROOT/port" &
  SERVER_PID=$!
  for _ in $(seq 50); do [ -s "$TMP_ROOT/port" ] && break; sleep 0.1; done
  TARGET_URL="http://127.0.0.1:$(cat "$TMP_ROOT/port")/"
fi

# Ein Versuch. Schreibt genau eine Zeile in SEINE Datei. Eine Datei pro Request, weil viele
# Hintergrundjobs, die gleichzeitig an dieselbe Datei anhängen, Zeilen zerreißen können.
attempt() {
  local out_file="$1" start end status
  start=$(date +%s%3N)
  status=$(curl -s -o /dev/null -m 10 -w '%{http_code}' "$TARGET_URL") || true
  end=$(date +%s%3N)
  # Erfolg eng fassen: nur 2xx. Bei einem Login zusätzlich prüfen, dass wirklich ein Token im
  # Body steht; ein 200 mit Fehlertext wäre sonst ein „Erfolg".
  if [[ "$status" =~ ^2[0-9][0-9]$ ]]; then
    printf 'OK,%s\n' "$(( end - start ))" > "$out_file"
  else
    printf 'FAIL,%s\n' "$(( end - start ))" > "$out_file"
  fi
}

# Verdichtet alle Ergebnisdateien einer Stufe. Ausgabe: attempts ok avg p95 max (Tab-getrennt).
# Zeiten nur über erfolgreiche Requests: ein sofortiges 503 ist schnell und würde den Schnitt schönen.
aggregate_step() {
  cat "$1"/*.csv 2>/dev/null | sort -t, -k2,2n | awk -F, '
    { n++ }
    $1 == "OK" { dur[ok++] = $2; sum += $2 }          # dank sort schon aufsteigend
    END {
      if (ok == 0) { printf "%d\t0\t0\t0\t0\n", n; exit }
      # p95 als Rangmethode (wie lasttest-als-bestanden-check.js): ceil(ok*0.95)-ter Wert, 1-basiert = Index ceil-1.
      # Ganzzahlrechnung statt Fließkomma: ceil(ok*95/100). Bei 20 Erfolgen der 19. Wert, nicht das Maximum.
      idx = int((ok * 95 + 99) / 100) - 1; if (idx >= ok) idx = ok - 1
      printf "%d\t%d\t%.0f\t%d\t%d\n", n, ok, sum / ok, dur[idx], dur[ok - 1]
    }'
}

printf '%-5s %-9s %-9s %-8s %-9s %-7s %-7s %-7s\n' step rate/s attempts success success% avg_ms p95_ms max_ms

RATE=$START_RATE
STEP_NUM=0
STOPPED_AT=""
while [ "$RATE" -le "$MAX_RATE" ]; do
  STEP_NUM=$((STEP_NUM + 1))
  STEP_DIR="$TMP_ROOT/step_$STEP_NUM"
  mkdir -p "$STEP_DIR"

  PIDS=()
  REQ_NUM=0
  for (( sec = 0; sec < STEP_SEC; sec++ )); do
    tick_start=$(date +%s%3N)
    for (( r = 0; r < RATE; r++ )); do
      REQ_NUM=$((REQ_NUM + 1))
      # Mit Testkonten: hier durch die Nutzerliste rotieren (idx = REQ_NUM % Anzahl),
      # damit nicht ein einzelnes Konto gesperrt oder gecacht wird.
      # Fallstrick: alle RATE Requests einer Sekunde starten fast gleichzeitig, als Stoß am
      # Sekundenanfang, nicht gleichmäßig verteilt. Gemessen wird also eher „verträgt RATE
      # gleichzeitige Requests" als „verträgt RATE pro Sekunde". Für gleichmäßige Last zwischen
      # den Starts schlafen (1/RATE s) oder einen Generator mit festem Sendetakt nehmen.
      attempt "$STEP_DIR/req_$REQ_NUM.csv" &
      PIDS+=($!)
    done
    # Das Starten von RATE Prozessen kostet selbst Zeit. Deshalb nicht stur `sleep 1`,
    # sondern nur den Rest der Sekunde; sonst läge die echte Rate unter der eingestellten.
    elapsed=$(( $(date +%s%3N) - tick_start ))
    if [ "$elapsed" -lt 1000 ]; then
      # Bash rechnet nur ganzzahlig, den Bruchteil für sleep liefert awk.
      sleep "$(awk -v ms="$(( 1000 - elapsed ))" 'BEGIN { printf "%.3f", ms / 1000 }')"
    fi
    # Dauert das Starten länger als 1 s, ist die Grenze des Lastgenerators erreicht, nicht die
    # des Servers. Dann stimmt die Spalte rate/s nicht mehr (attempts / STEP_SEC nachrechnen).
  done

  # Die Stufe ist vorbei, aber langsame Requests laufen noch. Genau die will man messen,
  # also auf alle warten statt sie abzuschneiden. `|| true`: wait gibt den Exit-Code des Jobs zurück.
  for pid in "${PIDS[@]}"; do wait "$pid" 2>/dev/null || true; done

  IFS=$'\t' read -r attempts ok avg_ms p95_ms max_ms < <(aggregate_step "$STEP_DIR")
  # Fließkomma und Vergleiche in awk: `[ 93.3 -lt 95 ]` ist in Bash ein Fehler.
  success_pct=$(awk -v ok="$ok" -v n="$attempts" 'BEGIN { printf "%.1f", n ? ok / n * 100 : 0 }')
  printf '%-5s %-9s %-9s %-8s %-9s %-7s %-7s %-7s\n' \
    "$STEP_NUM" "$RATE" "$attempts" "$ok" "$success_pct" "$avg_ms" "$p95_ms" "$max_ms"

  rm -rf "$STEP_DIR"   # tausende kleine Dateien pro Stufe nicht liegen lassen

  if awk -v p="$success_pct" -v t="$SUCCESS_THRESHOLD" 'BEGIN { exit !(p + 0 < t + 0) }'; then
    STOPPED_AT=$RATE
    echo "Stopp: Erfolgsquote ${success_pct} % unter ${SUCCESS_THRESHOLD} % bei ${RATE}/s"
    break
  fi
  RATE=$(( RATE + RATE_STEP ))
done

# Demo-Prüfung: der Server hat 30 Plätze, die Stöße der Stufen 5, 15, 25 passen hinein,
# bei 35 bekommen fünf Requests pro Sekunde ein 503 und die Rampe muss stoppen.
if [ "$DEMO" = 1 ]; then
  [ "$STEP_NUM" -eq 4 ] || { echo "FEHLER: Rampe stoppte zu früh (Stufe $STEP_NUM)" >&2; exit 1; }
  [ "$STOPPED_AT" = 35 ] || { echo "FEHLER: Rampe hätte stoppen müssen" >&2; exit 1; }
  echo "ok"
fi
