#!/usr/bin/env bash
# HTTP-Request in Bash messen: Status und Body trennen, Dauer, CSV-Zeile, Fehlerlog
#
# Wozu:      Baustein für einen Lasttest der eigenen Anwendung mit Bash und curl: ein Aufruf liefert
#            Status, Antworttext und Dauer und schreibt eine CSV-Zeile, aus der sich später
#            Durchsatz und Antwortzeiten je Endpunkt berechnen lassen.
# Ablauf:    1. curl hängt mit -w den Statuscode als letzte Zeile an den Body.
#            2. Parameter-Expansion trennt beides wieder, ohne zweiten curl-Aufruf.
#            3. Dauer = Differenz zweier Millisekunden-Zeitstempel.
#            4. Pfad normalisieren (IDs → :id, Query weg), CSV-Zeile anhängen.
#            5. Nur 5xx und 000 (keine Verbindung) kommen zusätzlich ins Fehlerlog.
# Herkunft:  eigenes Projekt (privat): engine/lib/requests.sh (do_request, normalize_path, log_error_if_needed, jwt_sub)
# Braucht:   bash ≥ 4, curl, GNU date (für %3N), base64; für die Demo node (lokaler Testserver).
# Starten:   ./curl-request-messen-in-bash.sh
#            Die Demo startet einen eigenen Server auf 127.0.0.1 und misst nur diesen.
# Geprüft:   ja, am 2026-11-16 mit ./curl-request-messen-in-bash.sh
set -euo pipefail

# Vom Aufrufer zu setzen: BASE_URL, ERRORS_FILE. Optionale Zusatz-Header als Array, das leer sein darf.
EXTRA_HEADERS=()

# IDs im Pfad durch ":id" ersetzen und die Query abschneiden. Sonst wäre jede Zeile ein eigener
# „Endpunkt" und eine Auswertung je Route unmöglich. Setzt LOG_PATH (kein Subshell-Aufruf nötig).
normalize_path() {
  LOG_PATH="${1%%\?*}"
  # =~ findet immer nur den ersten Treffer, deshalb die Schleife. Sie endet, weil ":id"
  # selbst nicht mehr auf das Muster passt.
  while [[ "$LOG_PATH" =~ ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}) ]]; do
    LOG_PATH="${LOG_PATH/${BASH_REMATCH[1]}/:id}"
  done
}

# 4xx gehören bei Zufallslast dazu („schon vorhanden", „nicht erlaubt") und sind kein Befund.
# Ins Fehlerlog kommt nur, was auf ein Problem des Servers zeigt: 5xx und 000.
# Args: <METHOD> <path> <status> <body>
log_error_if_needed() {
  local method="$1" path="$2" status="$3" body="$4"
  if [ "$status" = "000" ] || { [[ "$status" =~ ^[0-9]+$ ]] && [ "$status" -ge 500 ]; }; then
    local snippet="${body:0:500}"          # Antwort kürzen, HTML-Fehlerseiten sind lang
    snippet="${snippet//$'\n'/ }"          # eine Zeile pro Fehler, sonst bricht die TSV-Datei
    snippet="${snippet//$'\t'/ }"
    printf '%s\t%s\t%s\t%s\t%s\n' "$(date -Iseconds)" "$method" "$path" "$status" "$snippet" >> "$ERRORS_FILE"
  fi
}

# Args: <logfile> <token|-> <METHOD> <path> [json_body]
# Setzt RESPONSE_STATUS und RESPONSE_BODY für Folgeaktionen (z. B. eine ID aus der Antwort lesen).
# Deshalb NICHT als $(do_request …) aufrufen: in einer Subshell gingen die Variablen verloren.
do_request() {
  local logfile="$1" token="$2" method="$3" path="$4" body="${5:-}"
  # Arrays statt Strings für optionale Argumente: ein leeres Array expandiert zu „nichts",
  # ein leerer String "$header" wäre ein leeres Argument, das curl als URL deutet.
  local auth_header=() body_args=()
  [ "$token" != "-" ] && auth_header=(-H "Authorization: Bearer ${token}")
  [ -n "$body" ] && body_args=(-H "Content-Type: application/json" -d "$body")

  local start end raw status
  start=$(date +%s%3N)    # %3N = Millisekunden; nur GNU date. Auf macOS: gdate oder $EPOCHREALTIME.
  # -s: keine Fortschrittsanzeige. -m 10: Zeitlimit, sonst hängt ein Worker ewig an einem toten Server.
  # -w hängt nach dem Body eine neue Zeile mit dem Statuscode an.
  # `|| true`: curl endet bei Verbindungsfehlern mit Exit ≠ 0, das soll `set -e` nicht auslösen.
  raw=$(curl -s -m 10 -X "$method" "${BASE_URL}${path}" \
    "${auth_header[@]}" "${EXTRA_HEADERS[@]}" "${body_args[@]}" -w $'\n%{http_code}') || true
  end=$(date +%s%3N)

  RESPONSE_BODY="${raw%$'\n'*}"      # alles vor dem LETZTEN Zeilenumbruch (Body darf selbst welche enthalten)
  status="${raw##*$'\n'}"            # alles nach dem letzten Zeilenumbruch
  # curl schreibt bei „keine Verbindung" selbst 000. Wird curl abgeschossen, fehlt die Zeile ganz.
  [ -z "$status" ] && status="000"
  RESPONSE_STATUS="$status"

  normalize_path "$path"
  # Eine Logdatei pro Worker: mehrere Prozesse, die in dieselbe Datei anhängen, können Zeilen mischen.
  echo "$(date -Iseconds),${method},${LOG_PATH},${status},$(( end - start ))" >> "$logfile"
  log_error_if_needed "$method" "$path" "$status" "$RESPONSE_BODY"
}

# Nutzer-ID ("sub") aus einem JWT lesen, OHNE die Signatur zu prüfen. Reicht, um im Lasttest zu
# wissen, als wer ein Token arbeitet; für Zugriffsentscheidungen taugt das nicht.
jwt_sub() {
  local payload="${1#*.}"            # Kopf abschneiden
  payload="${payload%%.*}"           # Signatur abschneiden
  # JWT nutzt base64url: andere Zeichen und kein Padding. `base64 -d` will das klassische Format.
  payload="${payload//-/+}"; payload="${payload//_//}"
  while [ $(( ${#payload} % 4 )) -ne 0 ]; do payload+="="; done
  printf '%s' "$payload" | base64 -d 2>/dev/null | grep -o '"sub":"[^"]*"' | cut -d'"' -f4
}

# ------------------------------------------------------------------------ Demo
# Startet einen kleinen Server nur auf 127.0.0.1 und misst ihn. Läuft nur bei direktem Aufruf,
# nicht wenn die Datei mit `source` als Bibliothek eingebunden wird.
if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  TMP="$(mktemp -d)"
  SERVER_PID=""
  trap '[ -n "$SERVER_PID" ] && kill "$SERVER_PID" 2>/dev/null; rm -rf "$TMP"' EXIT

  # Port 0 = das System vergibt einen freien Port; der Server schreibt ihn in eine Datei.
  node -e '
    const http = require("http"), fs = require("fs");
    const server = http.createServer((req, res) => {
      const path = req.url.split("?")[0];
      if (path === "/boom") { res.writeHead(500); return res.end("line one\nline two"); }
      if (path === "/missing") { res.writeHead(404); return res.end("{}"); }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ id: 7, auth: req.headers.authorization || null }) + "\n");
    });
    server.listen(0, "127.0.0.1", () => fs.writeFileSync(process.argv[1], String(server.address().port)));
  ' "$TMP/port" &
  SERVER_PID=$!
  for _ in $(seq 50); do [ -s "$TMP/port" ] && break; sleep 0.1; done

  BASE_URL="http://127.0.0.1:$(cat "$TMP/port")"
  ERRORS_FILE="$TMP/errors.tsv"
  LOG="$TMP/worker-1.csv"
  fail() { echo "FEHLER: $1" >&2; exit 1; }

  do_request "$LOG" - GET "/items/3f2b8c1e-9a4d-4c6b-8e1f-0a1b2c3d4e5f/parts/00000000-0000-4000-8000-000000000001?page=2"
  [ "$RESPONSE_STATUS" = 200 ] || fail "status $RESPONSE_STATUS"
  [[ "$RESPONSE_BODY" == *'"id":7'* ]] || fail "body $RESPONSE_BODY"

  do_request "$LOG" "tok123" POST /items '{"name":"x"}'
  [[ "$RESPONSE_BODY" == *'Bearer tok123'* ]] || fail "auth header fehlt"

  do_request "$LOG" - GET /missing    # 4xx: gezählt, aber kein Eintrag im Fehlerlog
  do_request "$LOG" - GET /boom       # 5xx: Fehlerlog
  kill "$SERVER_PID"; wait "$SERVER_PID" 2>/dev/null || true; SERVER_PID=""
  do_request "$LOG" - GET /items      # Server weg: 000
  [ "$RESPONSE_STATUS" = 000 ] || fail "erwartet 000, bekam $RESPONSE_STATUS"

  cut -d, -f2-4 "$LOG" > "$TMP/got"
  printf '%s\n' 'GET,/items/:id/parts/:id,200' 'POST,/items,200' 'GET,/missing,404' 'GET,/boom,500' 'GET,/items,000' > "$TMP/want"
  diff "$TMP/got" "$TMP/want" || fail "CSV weicht ab"
  [ "$(wc -l < "$ERRORS_FILE")" -eq 2 ] || fail "Fehlerlog sollte 2 Zeilen haben"
  grep -q $'\t500\tline one line two$' "$ERRORS_FILE" || fail "Body im Fehlerlog nicht einzeilig"

  # Token mit Payload {"sub":"user-42"} (Signatur ist ein Platzhalter)
  token="eyJhbGciOiJIUzI1NiJ9.$(printf '{"sub":"user-42"}' | base64 | tr '+/' '-_' | tr -d '=').sig"
  [ "$(jwt_sub "$token")" = "user-42" ] || fail "jwt_sub"

  cat "$LOG"
  echo "ok"
fi
