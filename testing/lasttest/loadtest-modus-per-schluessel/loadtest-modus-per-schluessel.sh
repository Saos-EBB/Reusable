#!/usr/bin/env bash
# Lasttest-Modus der App nur mit geteiltem Schlüssel im Header (Lastgenerator-Seite)
#
# Wozu:      Der Lastgenerator für die eigene Anwendung schickt bei jedem Request den Header
#            X-Loadtest-Key. Die App hebt Rate-Limits nur auf, wenn ihr eigener Schlüssel gleich ist.
#            Dieses Skript zeigt die Seite des Generators: Schlüssel anlegen, sicher ablegen,
#            als optionalen Header an curl hängen.
# Ablauf:    1. Schlüssel aus Env LOADTEST_KEY oder aus der Schlüsseldatei lesen.
#            2. Fehlt die Datei: mit openssl erzeugen, Dateirechte 600.
#            3. Header als Bash-Array bauen, das leer sein darf (kein Schlüssel = kein Header).
#            4. Das Array an jeden curl-Aufruf hängen.
# Herkunft:  eigenes Projekt (privat): engine/lib/target.sh (LOADTEST_KEY_HEADER), lt (Kommando key), README.md
#            (Abschnitt „Loadtest-Schlüssel"). Gegenstück (App-Seite): loadtest-modus-per-schluessel.ts
# Braucht:   bash ≥ 4.4, curl ≥ 7.55 (-H @datei), openssl; für die Demo node (lokale Beispiel-App).
# Starten:   ./loadtest-modus-per-schluessel.sh
#            Die Demo startet eine eigene Beispiel-App auf 127.0.0.1 und spricht nur mit ihr.
# Geprüft:   ja, am 2026-11-16 mit ./loadtest-modus-per-schluessel.sh
set -euo pipefail

# Liegt im Projekt unter data/<ziel>/loadtest.key und steht in .gitignore. Kein Standardwert:
# ohne gesetzten Pfad würde `ensure_key` nach "" schreiben. Geprüft wird erst beim Gebrauch,
# denn mit LOADTEST_KEY in der Umgebung braucht es keine Datei.
KEY_FILE=${KEY_FILE:-}

# Legt den Schlüssel an, falls er fehlt, und gibt ihn aus (im Original: ./lt <ziel> key).
ensure_key() {
  [ -n "$KEY_FILE" ] || { echo "KEY_FILE nicht gesetzt (Pfad der Schlüsseldatei, z. B. data/<ziel>/loadtest.key)" >&2; return 1; }
  if [ ! -s "$KEY_FILE" ]; then
    # umask in einer Subshell: die Datei entsteht gleich mit Rechten 600. Erst anlegen und dann
    # chmod ließe ein kurzes Fenster, in dem andere Benutzer sie lesen können.
    (umask 077; openssl rand -hex 32 > "$KEY_FILE")
  fi
  cat "$KEY_FILE"
}

# Setzt LOADTEST_KEY_HEADER. Ein gesetztes Env LOADTEST_KEY gewinnt gegen die Datei (praktisch in CI).
load_key_header() {
  local key="${LOADTEST_KEY:-$(cat "$KEY_FILE" 2>/dev/null || true)}"
  # Array statt String: leer expandiert "${arr[@]}" zu gar keinem Argument. Ein leerer String
  # "$header" wäre dagegen ein leeres Argument, das curl als URL deutet. (Leere Arrays unter
  # `set -u` gehen erst ab bash 4.4.)
  LOADTEST_KEY_HEADER=()
  if [ -n "$key" ]; then
    # Der Schlüssel steht NICHT in den curl-Argumenten: die wären in `ps` und /proc/<pid>/cmdline für andere
    # lokale Benutzer lesbar (das wäre die Mühe mit Dateirechten 600 wert). `-H @datei` liest die Header aus
    # einer Datei (curl ≥ 7.55); mktemp legt sie mit 600 an, umask 077 zusätzlich. Aufräumen ist Sache des Aufrufers.
    LOADTEST_HEADER_FILE="${LOADTEST_HEADER_FILE:-$(umask 077; mktemp)}"
    (umask 077; printf 'X-Loadtest-Key: %s\n' "$key" > "$LOADTEST_HEADER_FILE")
    LOADTEST_KEY_HEADER=(-H "@$LOADTEST_HEADER_FILE")
  fi
  return 0
}

# Jeder Request des Generators hängt das Array an. Gibt nur den Statuscode aus.
status_of() {
  curl -s -o /dev/null -m 10 -w '%{http_code}' "${LOADTEST_KEY_HEADER[@]}" "$1" || true
}

# ------------------------------------------------------------------------ Demo
TMP="$(mktemp -d)"
APP_PID=""
trap '[ -n "$APP_PID" ] && kill "$APP_PID" 2>/dev/null; rm -rf "$TMP" "${LOADTEST_HEADER_FILE:-}"' EXIT
fail() { echo "FEHLER: $1" >&2; exit 1; }

KEY_FILE="$TMP/loadtest.key"
unset LOADTEST_KEY
KEY=$(ensure_key)
[ "${#KEY}" -eq 64 ] || fail "Schlüssel sollte 64 Hex-Zeichen haben"
[ "$(stat -c %a "$KEY_FILE")" = 600 ] || fail "Schlüsseldatei ist nicht 600"
[ "$(ensure_key)" = "$KEY" ] || fail "zweiter Aufruf darf keinen neuen Schlüssel erzeugen"

# Beispiel-App: höchstens 3 Requests ohne Schlüssel, danach 429. Sie bekommt denselben Schlüssel
# über ihre Umgebung (im Projekt: LOADTEST_MODE=true und LOADTEST_KEY=… in der .env des Lasttest-Stacks).
LOADTEST_MODE=true LOADTEST_KEY="$KEY" node -e '
  const http = require("http"), fs = require("fs"), { timingSafeEqual } = require("crypto");
  const key = Buffer.from(process.env.LOADTEST_KEY);
  let hits = 0;
  const server = http.createServer((req, res) => {
    const sent = Buffer.from(String(req.headers["x-loadtest-key"] || ""));
    const loadtest = process.env.LOADTEST_MODE === "true" && key.length >= 32
      && sent.length === key.length && timingSafeEqual(sent, key);
    if (!loadtest && ++hits > 3) { res.writeHead(429); return res.end(); }
    res.writeHead(200); res.end("ok");
  });
  server.listen(0, "127.0.0.1", () => fs.writeFileSync(process.argv[1], String(server.address().port)));
' "$TMP/port" &
APP_PID=$!
for _ in $(seq 50); do [ -s "$TMP/port" ] && break; sleep 0.1; done
URL="http://127.0.0.1:$(cat "$TMP/port")/"

# Mit Schlüssel: zehn Requests, kein Limit.
load_key_header
[[ "${LOADTEST_KEY_HEADER[*]}" != *"$KEY"* ]] || fail "Schlüssel darf nicht in den curl-Argumenten stehen"
[ "$(stat -c %a "$LOADTEST_HEADER_FILE")" = 600 ] || fail "Header-Datei ist nicht 600"
for _ in $(seq 10); do [ "$(status_of "$URL")" = 200 ] || fail "mit Schlüssel erwartet 200"; done

# Ohne Schlüsseldatei: leeres Array, die App verhält sich normal und begrenzt.
KEY_FILE="$TMP/missing.key"
load_key_header
[ "${#LOADTEST_KEY_HEADER[@]}" -eq 0 ] || fail "Header sollte leer sein"
codes=""
for _ in $(seq 4); do codes+="$(status_of "$URL") "; done
[ "$codes" = "200 200 200 429 " ] || fail "ohne Schlüssel erwartet 3×200 dann 429, bekam: $codes"

# Falscher Schlüssel per Env: ebenfalls normales Verhalten.
LOADTEST_KEY="wrong" load_key_header
[ "$(status_of "$URL")" = 429 ] || fail "falscher Schlüssel darf das Limit nicht aufheben"

# Ohne KEY_FILE und ohne LOADTEST_KEY: harter Fehler statt Schreiben nach "".
(KEY_FILE=""; ensure_key) 2>/dev/null && fail "ensure_key ohne KEY_FILE muss scheitern"

echo "ok"
