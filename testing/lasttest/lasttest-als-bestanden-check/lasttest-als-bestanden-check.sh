#!/usr/bin/env bash
# Lasttest als Regel: fester Lauf, Grenzwerte aus dem Profil, Exit-Code (Einstieg)
#
# Wozu:      Ein Befehl, der einen festen Lasttest gegen die eigene Anwendung fährt und mit
#            Exit 0 (bestanden), 1 (nicht bestanden) oder 2 (Lauf nicht möglich) endet. Die
#            Grenzwerte stehen im Profil des Ziels, nicht im Auswertungsskript.
# Ablauf:    1. Profil (Shell-Datei mit CHECK_*-Variablen) mit `set -a` sourcen: alles wird exportiert.
#            2. Auswertung starten (lasttest-als-bestanden-check.js im selben Ordner).
#            3. Deren Exit-Code durchreichen.
# Herkunft:  eigenes Projekt (privat): lt (Kommando check), targets/yourbrand/target.sh (CHECK_*-Werte)
# Braucht:   bash, node ≥ 22.
# Starten:   ./lasttest-als-bestanden-check.sh
#            Die Demo startet einen eigenen Testserver auf 127.0.0.1 und prüft nur diesen.
# Geprüft:   ja, am 2026-11-16 mit ./lasttest-als-bestanden-check.sh
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
TMP="$(mktemp -d)"
SERVER_PID=""
trap '[ -n "$SERVER_PID" ] && kill "$SERVER_PID" 2>/dev/null; rm -rf "$TMP"' EXIT

# --- Demo-Ziel: drei Routen mit unterschiedlicher Antwortzeit ----------------------------------
node -e '
  const http = require("http"), fs = require("fs");
  const delay = { "/api/items": 5, "/api/search": 60, "/api/login": 150 };
  const server = http.createServer((req, res) =>
    setTimeout(() => { res.writeHead(200); res.end("ok"); }, delay[req.url] ?? 0));
  server.listen(0, "127.0.0.1", () => fs.writeFileSync(process.argv[1], String(server.address().port)));
' "$TMP/port" &
SERVER_PID=$!
for _ in $(seq 50); do [ -s "$TMP/port" ] && break; sleep 0.1; done

# --- Profil des Ziels (im Projekt: targets/<ziel>/target.sh) -----------------------------------
# `${VAR:-wert}`: ein vom Aufrufer gesetzter Wert gewinnt, z. B. CHECK_DURATION=10 ./… für einen
# kurzen Lauf. Regexe in einfachen Anführungszeichen, damit die Shell `$` und `|` in Ruhe lässt.
cat > "$TMP/target.sh" <<PROFILE
BASE_URL="http://127.0.0.1:$(cat "$TMP/port")"
CHECK_PATHS="/api/items,/api/items,/api/search,/api/login"
CHECK_RATE="\${CHECK_RATE:-40}"
CHECK_DURATION="\${CHECK_DURATION:-3}"
CHECK_MAX_503_PCT="\${CHECK_MAX_503_PCT:-1}"
CHECK_P95_MS_FAST="\${CHECK_P95_MS_FAST:-50}"
CHECK_P95_MS_HEAVY="\${CHECK_P95_MS_HEAVY:-200}"
CHECK_P95_MS_AUTH="\${CHECK_P95_MS_AUTH:-500}"
CHECK_HEAVY_RE='^/api/search$'
CHECK_AUTH_RE='^/api/(login|register)$'
PROFILE

# Der eigentliche Befehl. `source` setzt nur Shell-Variablen; ein Kindprozess (node) sieht sie
# erst, wenn sie exportiert sind. `set -a` exportiert alles, was ab jetzt zugewiesen wird,
# `set +a` schaltet das wieder ab. Spart ein `export` vor jeder Zeile des Profils.
# Die Subshell hält die Variablen aus dem Rest des Skripts heraus.
run_check() {
  (
    set -a
    # shellcheck source=/dev/null
    source "$1"
    set +a
    CHECK_LOGS_ROOT="$TMP/check-logs" node "$HERE/lasttest-als-bestanden-check.js"
  )
}

fail() { echo "FEHLER: $1" >&2; exit 1; }
expect_exit() {   # <erwarteter Code> <Befehl …>
  local want="$1" got=0; shift
  "$@" || got=$?     # `|| got=$?` fängt den Code ab, ohne dass `set -e` das Skript beendet
  [ "$got" -eq "$want" ] || fail "erwartet Exit $want, bekam $got"
}

echo "--- 1: Grenzwerte passen, Exit 0"
expect_exit 0 run_check "$TMP/target.sh"

echo "--- 2: Budget für die schnellen Routen zu knapp, Exit 1"
CHECK_P95_MS_FAST=1 expect_exit 1 run_check "$TMP/target.sh"

echo "--- 3: Grenzwert fehlt im Profil, Exit 2"
grep -v CHECK_P95_MS_AUTH "$TMP/target.sh" > "$TMP/broken.sh"
expect_exit 2 run_check "$TMP/broken.sh"

echo "--- 4: CHECK_PATHS fehlt, Exit 2 mit klarer Meldung (kein TypeError)"
grep -v CHECK_PATHS "$TMP/target.sh" > "$TMP/nopaths.sh"
out="$(run_check "$TMP/nopaths.sh" 2>&1)" && fail "ohne CHECK_PATHS darf der Check nicht laufen"
[[ "$out" == *"CHECK_PATHS fehlt im Profil"* ]] || fail "Meldung 'CHECK_PATHS fehlt im Profil' erwartet, bekam: $out"

echo "--- 5: Tippfehler in der Regex lässt eine Klasse leer, Warnung"
sed "s|^CHECK_HEAVY_RE=.*|CHECK_HEAVY_RE='^/gibt-es-nicht\$'|" "$TMP/target.sh" > "$TMP/typo.sh"
out="$(run_check "$TMP/typo.sh" 2>&1)" || true  # Exit-Code egal (die Suche zählt jetzt als fast, Budget kann reißen); nur die Warnung zählt
[[ "$out" == *"Warnung: Klasse heavy ohne Requests"* ]] || fail "Warnung für leere Klasse erwartet"

echo "ok"
