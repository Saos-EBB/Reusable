#!/usr/bin/env bash
#
# Tokens vor dem Lasttest einmal holen und als Pool wiederverwenden
#
# Wozu:      Beim Lasttest der EIGENEN Anwendung soll der Login (teuer: Passwort-Hash) nicht
#            mitgemessen werden und die Messung nicht verfälschen. Ein Vorlauf loggt jeden
#            Test-User genau einmal ein und legt `email,token` in einer CSV ab. Im Last-Loop
#            bekommt Worker i das Token `i % <Zahl der erfolgreich geholten Tokens>`. Die Zahl gleichzeitiger Worker (= Last)
#            ist damit von der Zahl angelegter Test-Accounts entkoppelt.
# Ablauf:    1. Lokalen Demo-Server starten (Port 0 = freier Port), der /login und /items anbietet.
#            2. users.csv erzeugen (email,password je Zeile).
#            3. Prefetch: Logins in Batches von BATCH_SIZE parallel, mit Retries; jeder Login
#               schreibt in eine eigene Datei, nach dem Batch werden sie in Reihenfolge angehängt.
#               Pro Batch eine Zeile `PREFETCH x/y` auf stdout (maschinenlesbar, z. B. fürs Dashboard).
#            4. Last-Loop: Worker i nimmt Token (i % AVAILABLE, nur erfolgreich geholte). Fehlgeschlagene Logins
#               bleiben Lücken im Pool; ihre Zahl steht beim Start. Kein Login im Loop.
#            5. Auswertung: Statuscodes zählen, Assertions.
# Herkunft:  eigenes Projekt (privat): engine/prefetch-tokens.sh, engine/loadtest.sh, engine/run-loadtest.sh,
#            engine/generate-users-csv.sh
# Braucht:   bash 5, curl, python3 (nur für den eingebauten Demo-Server). Geprüft mit bash 5.2,
#            curl 8, python 3.13.
# Starten:   bash token-pool-vorab-holen.sh
# Geprüft:   ja, am 2026-11-16 mit `bash token-pool-vorab-holen.sh`
#
# Wichtig:   Das Skript zielt ausschließlich auf den hier selbst gestarteten Server auf 127.0.0.1.
#            So ein Werkzeug gehört nur gegen eigene Systeme und eine eigene Lasttest-Datenbank.
#
# Bewusst KEIN `set -e`: ein einzelner fehlgeschlagener Login/Request soll protokolliert und
# übersprungen werden, nicht das ganze Skript beenden.
set -uo pipefail

BATCH_SIZE="${BATCH_SIZE:-4}"     # parallele Logins pro Batch. Den Wert aus einer EIGENEN Messung
                                  # der Login-Kapazität nehmen und im Kommentar datieren (im Original:
                                  # "20, gemessen 2026-08-05, ab 30/s erste Fehler"). Nach Hardware-
                                  # Wechsel neu messen, nicht blind hochdrehen: der Vorlauf darf die
                                  # Login-Grenze nicht selbst reißen, sonst fehlen Tokens.
BATCH_PAUSE="${BATCH_PAUSE:-0}"   # Sekunden Pause zwischen Batches
RETRIES="${RETRIES:-2}"           # zusätzliche Versuche nach dem ersten Fehlschlag
POOL_SIZE="${POOL_SIZE:-10}"      # Test-Accounts; Faustregel im Original: Worker / 10
NUM_WORKERS="${NUM_WORKERS:-25}"  # gleichzeitige Worker = die eigentliche Last
REQUESTS_PER_WORKER="${REQUESTS_PER_WORKER:-3}"

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/token-pool.XXXXXX")"
SERVER_PID=""
cleanup() {
  [ -n "$SERVER_PID" ] && kill "$SERVER_PID" 2>/dev/null
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

# ── 1. Demo-Server (steht für die eigene Anwendung) ─────────────────────────
# Port 0: das Betriebssystem vergibt einen freien Port, der Server schreibt ihn in eine Datei.
# user_0003 schlägt absichtlich immer fehl, damit die "Prefetch-Lücke" sichtbar wird.
python3 - "$WORK_DIR/port" <<'PY' &
import json, sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args): pass
    def send(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
        if self.path == "/login" and body.get("password") == "demo-password" and body.get("email") != "user_0003@example.com":
            return self.send(200, {"token": "tok-" + body["email"].split("@")[0]})
        self.send(401, {"error": "invalid login"})
    def do_GET(self):
        ok = self.headers.get("Authorization", "").startswith("Bearer tok-")
        self.send(200 if ok else 401, {"items": []} if ok else {"error": "no token"})

server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
open(sys.argv[1], "w").write(str(server.server_address[1]))
server.serve_forever()
PY
SERVER_PID=$!
for _ in $(seq 50); do [ -s "$WORK_DIR/port" ] && break; sleep 0.1; done
BASE_URL="http://127.0.0.1:$(cat "$WORK_DIR/port")"

# ── 2. users.csv: der Token-Pool, NICHT ein Eintrag pro simuliertem Worker ──
USERS_FILE="$WORK_DIR/users.csv"
TOKENS_FILE="$WORK_DIR/tokens.csv"
for i in $(seq 1 "$POOL_SIZE"); do
  printf 'user_%04d@example.com,demo-password\n' "$i"
done > "$USERS_FILE"

# ── 3. Prefetch ─────────────────────────────────────────────────────────────
# Gibt "status<newline>body" aus. -m 10: ein hängender Login blockiert den Batch nicht ewig.
login_raw() {
  # Anführungszeichen und Backslash maskieren, sonst bricht ein `"` im Passwort das JSON.
  local e="${1//\\/\\\\}" p="${2//\\/\\\\}"
  e="${e//\"/\\\"}"; p="${p//\"/\\\"}"
  curl -s -m 10 -o - -w '\n%{http_code}' -X POST "$BASE_URL/login" \
    -H 'Content-Type: application/json' \
    -d "{\"email\":\"$e\",\"password\":\"$p\"}" | awk '{ lines[NR] = $0 } END { print lines[NR]; for (i = 1; i < NR; i++) print lines[i] }'
}

# Schreibt bei Erfolg "email,token" in die eigene Ausgabedatei. Eine Datei pro Login, weil
# parallele Hintergrundprozesse sonst durcheinander in dieselbe Datei schreiben würden.
login_with_retry() {
  local email="$1" password="$2" out_file="$3" attempt raw status body token
  for (( attempt = 0; attempt <= RETRIES; attempt++ )); do
    raw="$(login_raw "$email" "$password")"
    status="${raw%%$'\n'*}"
    body="${raw#*$'\n'}"
    if [[ "$status" =~ ^2[0-9][0-9]$ ]]; then
      token="$(sed -n 's/.*"token"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' <<< "$body")"
      if [ -n "$token" ]; then
        printf '%s,%s\n' "$email" "$token" > "$out_file"
        return 0
      fi
    fi
  done
  echo "$email" >> "$WORK_DIR/skipped.txt"   # eine kurze Zeile je Aufruf: append ist hier unkritisch
  return 1
}

mapfile -t USER_LINES < "$USERS_FILE"
TOTAL="${#USER_LINES[@]}"
: > "$TOKENS_FILE"
: > "$WORK_DIR/skipped.txt"

# Fortschritt zählt "bearbeitet", nicht "erhalten": so erreicht auch ein Lauf mit ein paar
# übersprungenen Logins 100 %, und ein Dashboard kann die Zeile stumpf mitlesen.
echo "PREFETCH 0/${TOTAL}"
ACQUIRED=0
IDX=0
while [ "$IDX" -lt "$TOTAL" ]; do
  PIDS=()
  BATCH_START="$IDX"
  for (( i = 0; i < BATCH_SIZE && IDX < TOTAL; i++, IDX++ )); do
    IFS=',' read -r email password <<< "${USER_LINES[$IDX]}"
    login_with_retry "$email" "$password" "$WORK_DIR/$IDX.csv" &
    PIDS+=($!)
  done
  for pid in "${PIDS[@]}"; do wait "$pid" 2>/dev/null; done   # Batch ganz abwarten = Drossel

  for (( j = BATCH_START; j < IDX; j++ )); do                # in Reihenfolge einsammeln
    if [ -f "$WORK_DIR/$j.csv" ]; then
      cat "$WORK_DIR/$j.csv" >> "$TOKENS_FILE"
      ACQUIRED=$((ACQUIRED + 1))
    fi
  done
  echo "PREFETCH ${IDX}/${TOTAL}"
  [ "$IDX" -lt "$TOTAL" ] && sleep "$BATCH_PAUSE"
done
SKIPPED="$(wc -l < "$WORK_DIR/skipped.txt" | tr -d ' ')"
echo "${ACQUIRED} von ${TOTAL} Tokens geholt, ${SKIPPED} übersprungen"

if [ "$ACQUIRED" -eq 0 ]; then
  echo "Fehler: kein einziges Token, Lasttest wäre sinnlos." >&2
  exit 1
fi

# ── 4. Last-Loop: nur Tokens aus dem Pool, kein Login ───────────────────────
mapfile -t TOKEN_LINES < "$TOKENS_FILE"
AVAILABLE="${#TOKEN_LINES[@]}"

worker() {
  local idx="$1" token="$2" logfile="$WORK_DIR/worker_$1.csv" n status
  # Leeres Token: kommt nur aus einer von Hand geänderten tokens.csv (der Prefetch schreibt nur
  # erfolgreiche Logins; Lücken stehen beim Start im Log). Defensiv. Der Prefetch hat für diesen Platz nichts geliefert. Das ist ein eigener,
  # benannter Fall im Log und kein "401 unter Last", sonst sucht man später am falschen Ort.
  if [ -z "$token" ]; then
    echo "LOGIN,-,PREFETCH_GAP" >> "$logfile"
    return
  fi
  for (( n = 0; n < REQUESTS_PER_WORKER; n++ )); do
    status="$(curl -s -m 10 -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $token" "$BASE_URL/items")"
    echo "GET,/items,$status" >> "$logfile"
  done
}

GAPS=$(( POOL_SIZE > AVAILABLE ? POOL_SIZE - AVAILABLE : 0 ))
echo "Start: ${NUM_WORKERS} Worker teilen sich ${AVAILABLE} Tokens (${GAPS} Lücken im Pool: Login fehlgeschlagen, kein Worker nutzt sie)"
PIDS=()
for (( i = 0; i < NUM_WORKERS; i++ )); do
  # Mehrere Worker benutzen dasselbe Token gleichzeitig. Für reine Last ist das in Ordnung
  # (ein Token gilt für beliebig viele parallele Requests). Es passt NICHT, wenn der Test
  # Zustand pro Benutzer prüfen soll oder das Ziel pro Benutzer drosselt.
  IFS=',' read -r _email token <<< "${TOKEN_LINES[$(( i % AVAILABLE ))]}"
  worker "$i" "$token" &
  PIDS+=($!)
done
for pid in "${PIDS[@]}"; do wait "$pid"; done

# ── 5. Auswertung und Selbstprüfung ─────────────────────────────────────────
cat "$WORK_DIR"/worker_*.csv > "$WORK_DIR/all.csv"
echo "-- Statuscodes --"
cut -d',' -f3 "$WORK_DIR/all.csv" | sort | uniq -c

fail() { echo "ASSERTION FEHLGESCHLAGEN: $1" >&2; exit 1; }
[ "$ACQUIRED" -eq $((POOL_SIZE - 1)) ] || fail "erwartet $((POOL_SIZE - 1)) Tokens, bekommen $ACQUIRED"
[ "$SKIPPED" -eq 1 ] || fail "genau ein Login (user_0003) sollte übersprungen sein"
grep -q '^user_0003@' "$TOKENS_FILE" && fail "user_0003 darf nicht in tokens.csv stehen"
[ "$(head -1 "$TOKENS_FILE")" = "user_0001@example.com,tok-user_0001" ] || fail "Reihenfolge/Format von tokens.csv"
OK_COUNT="$(grep -c ',200$' "$WORK_DIR/all.csv")"
[ "$OK_COUNT" -eq $((NUM_WORKERS * REQUESTS_PER_WORKER)) ] || fail "erwartet $((NUM_WORKERS * REQUESTS_PER_WORKER)) x 200, bekommen $OK_COUNT"
echo "OK: alle Prüfungen bestanden"
