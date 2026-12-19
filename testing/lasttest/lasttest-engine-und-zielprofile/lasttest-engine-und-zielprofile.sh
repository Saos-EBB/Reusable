#!/usr/bin/env bash
# Lasttest mit Bash/curl: allgemeine Engine, austauschbare Ziel-Profile, Laufdaten pro Ziel
#
# Wozu:      Ein Lasttest-Werkzeug für mehrere eigene Anwendungen, ohne die Skripte pro Anwendung
#            zu kopieren. Die Engine weiß nichts über die App. Ein Ziel-Profil (eine Shell-Datei)
#            sagt, wie die App angesprochen wird: Adresse, Login, Test-Nutzer, Aktionen.
# Ablauf:    1. Einstieg `lt <ziel> <modus>`: Profil targets/<ziel>/target.sh sourcen.
#            2. Ein vom Aufrufer gesetztes BASE_URL gewinnt gegen das Profil.
#            3. Optionale Profil-Funktionen bekommen Defaults.
#            4. Modus „run": Tokens einmal vorab holen, dann N Worker, die in einer Schleife
#               zufällige Aktionen des Profils ausführen und je eine CSV schreiben.
#            5. Laufdaten (Tokens, Logs) liegen getrennt pro Ziel in data/<ziel>/.
#            6. Am Ende alle CSVs mit awk je Endpunkt zusammenfassen.
# Herkunft:  eigenes Projekt (privat): lt, engine/lib/target.sh, targets/shop/target.sh, targets/shop/actions.sh,
#            README.md; YourBrand: backend/scripts/eigenes Projekt (privat)/README.md (drei Modi, Tokens vorab)
# Braucht:   bash ≥ 4.4, curl, awk, GNU date; für die Demo node (lokaler Testserver).
# Starten:   ./lasttest-engine-und-zielprofile.sh
#            Die Demo legt alles in einem Temp-Ordner an, startet einen Testserver auf 127.0.0.1
#            und lässt die Engine nur gegen diesen laufen.
# Geprüft:   ja, am 2026-11-16 mit ./lasttest-engine-und-zielprofile.sh
#
# Aufbau im echten Projekt (hier in einer Datei, die Profile entstehen in der Demo per Heredoc):
#   lt                         Einstieg: ./lt <ziel> <modus>
#   engine/                    allgemein, kennt keine App
#   targets/<ziel>/target.sh   Profil: Variablen und Funktionen
#   data/<ziel>/               Laufdaten, steht in .gitignore
# Drei Modi haben sich bewährt: Login-Kapazität (Rampe nur gegen den Login), viele Nutzer mit
# Zufallsaktionen (dieser hier) und eine Raten-Rampe gegen ausgewählte Endpunkte.
set -euo pipefail

# ============================================================== Engine: Profil laden
# Setzt TARGET_DIR, DATA_DIR und alles, was das Profil definiert. Args: <root> <ziel>
load_target() {
  local root="$1" target="$2"
  # Zielname wird Teil eines Pfads und per `source` geladen: nur einfache Namen, nie `../..`.
  [[ $target =~ ^[a-z0-9_-]+$ ]] || { echo "Ungültiger Zielname '$target' (erlaubt: a-z, 0-9, _ und -)" >&2; return 1; }
  TARGET_DIR="$root/targets/$target"
  if [ ! -f "$TARGET_DIR/target.sh" ]; then
    echo "Unbekanntes Ziel '$target'. Verfügbar: $(ls "$root/targets" | tr '\n' ' ')" >&2
    return 1
  fi

  # Das Profil weist BASE_URL schlicht zu und würde einen Wert aus der Umgebung überschreiben.
  # Deshalb vorher merken und danach zurücksetzen: `BASE_URL=http://localhost:3999 ./lt …` gewinnt.
  # So bleiben die Profile simpel (kein ${BASE_URL:-…} in jeder Zeile nötig).
  local override="${BASE_URL:-}"
  TOKEN_FIELD="accessToken"          # Default, bevor das Profil geladen wird; das Profil darf ihn ändern
  # Reste eines früher geladenen Profils entfernen. Sonst hält die Prüfung unten eine Funktion
  # des vorigen Ziels für eine des neuen (wichtig, sobald ein Prozess zwei Ziele lädt).
  unset -f login_body user_line stack_hint
  unset TARGET_NAME LOGIN_PATH ACTIONS
  # shellcheck source=/dev/null
  source "$TARGET_DIR/target.sh"
  [ -n "$override" ] && BASE_URL="$override"

  # Pflichtteile prüfen, statt später mit einer kryptischen curl-Meldung zu scheitern.
  local name
  for name in TARGET_NAME BASE_URL LOGIN_PATH; do
    [ -n "${!name:-}" ] || { echo "Profil $target: $name fehlt" >&2; return 1; }
  done
  # ACTIONS leer: `RANDOM % ${#ACTIONS[@]}` im Worker würde mit "Division durch 0" abbrechen.
  [ "${#ACTIONS[@]}" -gt 0 ] || { echo "Profil $target: ACTIONS ist leer oder fehlt" >&2; return 1; }
  # Keine Sperre, nur ein Hinweis: ein Lasttest gegen einen fremden Host ist selten gewollt.
  [[ $BASE_URL =~ ^https?://(localhost|127\.0\.0\.1|\[::1\])([:/]|$) ]] || echo "Warnung: BASE_URL $BASE_URL ist nicht lokal" >&2
  for name in login_body user_line; do
    declare -F "$name" >/dev/null || { echo "Profil $target: Funktion $name fehlt" >&2; return 1; }
  done

  # Optionale Funktionen: nur definieren, wenn das Profil sie nicht mitbringt.
  # `declare -F name` ist wahr, wenn eine Funktion dieses Namens existiert.
  declare -F stack_hint >/dev/null || stack_hint() { echo "(das Profil nennt keinen Start-Befehl)"; }

  DATA_DIR="$root/data/$target"      # pro Ziel getrennt, sonst mischen sich Tokens und Logs
  mkdir -p "$DATA_DIR"
}

# ============================================================== Engine: Requests
# Args: <logfile> <token|-> <METHOD> <path> [json]. Setzt RESPONSE_STATUS/RESPONSE_BODY.
do_request() {
  local logfile="$1" token="$2" method="$3" path="$4" body="${5:-}"
  local auth=() data=() start raw
  [ "$token" != "-" ] && auth=(-H "Authorization: Bearer $token")
  [ -n "$body" ] && data=(-H "Content-Type: application/json" -d "$body")
  start=$(date +%s%3N)
  raw=$(curl -s -m 10 -X "$method" "${BASE_URL}${path}" "${auth[@]}" "${data[@]}" -w $'\n%{http_code}') || true
  RESPONSE_BODY="${raw%$'\n'*}"
  RESPONSE_STATUS="${raw##*$'\n'}"
  [ -n "$RESPONSE_STATUS" ] || RESPONSE_STATUS="000"
  local log_path="${path%%\?*}"
  [[ "$log_path" =~ ^(.*)/[0-9]+$ ]] && log_path="${BASH_REMATCH[1]}/:id"   # je Route gruppieren
  echo "$(date -Iseconds),$method,$log_path,$RESPONSE_STATUS,$(( $(date +%s%3N) - start ))" >> "$logfile"
}

# Tokens VOR dem Lauf holen und wiederverwenden. Ein Login pro Aktion würde vor allem den
# Passwort-Hash messen (absichtlich teuer) und alles andere überdecken. Die Zahl der Worker ist
# damit auch unabhängig von der Zahl der Testkonten: Worker teilen sich die Tokens reihum.
# Erst die Login-Kapazität messen und hier nicht schneller einloggen, als die App verträgt.
prefetch_tokens() {
  local count="$1" i id pw
  : > "$DATA_DIR/tokens.csv"
  for (( i = 1; i <= count; i++ )); do
    IFS=, read -r id pw <<< "$(user_line "$i")"
    do_request /dev/null - POST "$LOGIN_PATH" "$(login_body "$id" "$pw")"
    # Token ohne jq aus der Antwort fischen; reicht für flaches JSON.
    printf '%s\n' "$RESPONSE_BODY" | grep -o "\"$TOKEN_FIELD\":\"[^\"]*\"" | cut -d'"' -f4 >> "$DATA_DIR/tokens.csv" || true
  done
  [ "$(wc -l < "$DATA_DIR/tokens.csv")" -eq "$count" ] || { echo "Nicht alle Logins gelangen" >&2; return 1; }
}

# ============================================================== Engine: Modus „run"
# Args: <worker> <sekunden>
mode_run() {
  local workers="$1" seconds="$2" log_dir w
  log_dir="$DATA_DIR/logs/$(date +%Y%m%d-%H%M%S)"
  mkdir -p "$log_dir"
  local pool=$(( workers / 2 > 0 ? workers / 2 : 1 ))    # weniger Konten als Worker
  prefetch_tokens "$pool"
  mapfile -t TOKENS < "$DATA_DIR/tokens.csv"

  local end=$(( $(date +%s) + seconds )) pids=()
  for (( w = 0; w < workers; w++ )); do
    (
      RANDOM=$(( w + 1 ))      # jede Subshell erbt sonst denselben Zufallsstand: alle täten dasselbe
      token="${TOKENS[$(( w % ${#TOKENS[@]} ))]}"
      while [ "$(date +%s)" -lt "$end" ]; do
        # ACTIONS kommt aus dem Profil: Namen von Funktionen action_<key>(<logfile>, <token>).
        "${ACTIONS[$(( RANDOM % ${#ACTIONS[@]} ))]}" "$log_dir/user_$w.csv" "$token"
        sleep "0.$(( RANDOM % 3 ))"      # Denkpause; echte Nutzer klicken nicht im Dauerfeuer
      done
    ) &
    pids+=($!)
  done
  # Nur auf die eigenen Worker warten. Ein nacktes `wait` wartet auf ALLE Hintergrundjobs der
  # Shell, also auch auf einen daneben gestarteten Server oder ein Dashboard, und kehrt nie zurück.
  wait "${pids[@]}"

  # Zusammenfassung je Methode+Pfad: Anzahl, Durchschnitt, p95, Fehler (5xx und 000).
  echo "== $TARGET_NAME: $workers Worker, ${seconds}s, $BASE_URL =="
  cat "$log_dir"/*.csv | sort -t, -k5,5n | awk -F, '
    { k = $2 " " $3; n[k]++; sum[k] += $5; d[k, n[k]] = $5
      if ($4 == "000" || $4 >= 500) err[k]++ }
    END { for (k in n) printf "%-22s n=%-4d avg=%-4.0f p95=%-4d err=%d\n", k, n[k], sum[k] / n[k], d[k, int(n[k] * 0.95) + (n[k] * 0.95 > int(n[k] * 0.95))], err[k] + 0 }' | sort
  LAST_LOG_DIR="$log_dir"
}

# ============================================================== Einstieg
# Im Projekt ist das die Datei `lt`: ROOT="$(cd "$(dirname "$0")" && pwd)", dann wie hier.
lt() {
  local root="$1" target="$2" cmd="$3"; shift 3
  load_target "$root" "$target" || return 1
  case "$cmd" in
    run)  mode_run "${1:-4}" "${2:-10}" ;;
    info) echo "$TARGET_NAME → $BASE_URL"; stack_hint ;;
    *)    echo "Modi: run [WORKER] [SEKUNDEN] | info" >&2; return 1 ;;
  esac
}

# ============================================================== Demo
ROOT="$(mktemp -d)"
SERVER_PID=""
trap '[ -n "$SERVER_PID" ] && kill "$SERVER_PID" 2>/dev/null; rm -rf "$ROOT"' EXIT
fail() { echo "FEHLER: $1" >&2; exit 1; }

node -e '
  const http = require("http"), fs = require("fs");
  const server = http.createServer((req, res) => {
    const json = (status, body) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
    if (req.url === "/api/login") return json(200, { accessToken: "tok-" + Math.random().toString(36).slice(2) });
    if (!String(req.headers.authorization || "").startsWith("Bearer tok-")) return json(401, {});
    if (req.url.startsWith("/api/items/")) return json(200, { id: 1 });
    if (req.url.startsWith("/api/items")) return json(200, [{ id: 1 }, { id: 2 }]);
    json(404, {});
  });
  server.listen(0, "127.0.0.1", () => fs.writeFileSync(process.argv[1], String(server.address().port)));
' "$ROOT/port" &
SERVER_PID=$!
for _ in $(seq 50); do [ -s "$ROOT/port" ] && break; sleep 0.1; done
PORT=$(cat "$ROOT/port")

# Profil 1: vollständig. Beschreibt nur, WIE die App angesprochen wird.
mkdir -p "$ROOT/targets/demo" "$ROOT/targets/minimal"
cat > "$ROOT/targets/demo/target.sh" <<PROFILE
TARGET_NAME="Demo-App"
BASE_URL="http://127.0.0.1:$PORT/api"
LOGIN_PATH="/login"
login_body() { printf '{"email":"%s","password":"%s"}' "\$1" "\$2"; }
user_line()  { printf 'user%s@example.com,test-password\n' "\$1"; }      # Zeile i der Testkonten
stack_hint() { echo "Start: docker compose -f docker-compose.loadtest.yml up"; }

action_list()   { do_request "\$1" "\$2" GET "/items?page=\$(( RANDOM % 5 + 1 ))"; }
action_detail() { do_request "\$1" "\$2" GET "/items/\$(( RANDOM % 100 + 1 ))"; }
ACTIONS=(action_list action_list action_detail)      # doppelt genannt = doppelt so häufig
PROFILE

# Profil 2: nur das Nötigste, ohne stack_hint. Zeigt die Defaults und den BASE_URL-Vorrang.
cat > "$ROOT/targets/minimal/target.sh" <<'PROFILE'
TARGET_NAME="Minimal"
BASE_URL="http://localhost:9"
LOGIN_PATH="/auth/dev-login"
login_body() { printf '{"nickname":"%s"}' "$1"; }
user_line()  { printf 'user%s,\n' "$1"; }
action_ping() { :; }
ACTIONS=(action_ping)
PROFILE

# Profil 3: ACTIONS leer, muss beim Laden scheitern (statt später im Worker mit "Division durch 0").
mkdir -p "$ROOT/targets/empty"
sed 's/^ACTIONS=.*/ACTIONS=()/' "$ROOT/targets/minimal/target.sh" > "$ROOT/targets/empty/target.sh"

lt "$ROOT" demo run 4 2
[ -d "$ROOT/data/demo/logs" ] || fail "Laufdaten sollten unter data/demo liegen"
[ "$(wc -l < "$ROOT/data/demo/tokens.csv")" -eq 2 ] || fail "2 Tokens für 4 Worker erwartet"
[ "$(ls "$LAST_LOG_DIR" | wc -l)" -eq 4 ] || fail "eine CSV pro Worker erwartet"
cut -d, -f3,4 "$LAST_LOG_DIR"/*.csv | sort -u > "$ROOT/seen"
printf '%s\n' '/items,200' '/items/:id,200' | diff - "$ROOT/seen" || fail "unerwartete Pfade/Status"

# Im Projekt ist jeder `lt`-Aufruf ein eigener Prozess. Hier läuft alles in einer Shell, und das
# BASE_URL des Demo-Profils sähe für den nächsten Aufruf wie ein Wert des Aufrufers aus.
unset BASE_URL
# Subshells, damit `return 1` und die Variablen des Profils die Demo-Shell nicht verändern.
[ "$( (lt "$ROOT" minimal info) )" = "Minimal → http://localhost:9
(das Profil nennt keinen Start-Befehl)" ] || fail "Default für stack_hint"
[ "$( (BASE_URL=http://localhost:3999 lt "$ROOT" minimal info) | head -1 )" = "Minimal → http://localhost:3999" ] || fail "Env-BASE_URL muss gewinnen"
(lt "$ROOT" nope info) 2>/dev/null && fail "unbekanntes Ziel muss scheitern"
(lt "$ROOT" empty info) 2>/dev/null && fail "leere ACTIONS müssen scheitern"
(lt "$ROOT" ../targets/demo info) 2>/dev/null && fail "Zielname mit .. muss scheitern"
[[ "$( (lt "$ROOT" minimal info) 2>&1 >/dev/null )" == *"nicht lokal"* ]] && fail "lokale BASE_URL darf nicht warnen"
[[ "$( (BASE_URL=https://example.com lt "$ROOT" minimal info) 2>&1 >/dev/null )" == *"nicht lokal"* ]] || fail "fremde BASE_URL soll warnen"

echo "ok"
