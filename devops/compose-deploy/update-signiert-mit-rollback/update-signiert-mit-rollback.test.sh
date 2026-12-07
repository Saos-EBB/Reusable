#!/usr/bin/env bash
# Selbsttest für update-signiert-mit-rollback.sh mit Attrappen für docker, cosign und curl im PATH.
# Starten: bash update-signiert-mit-rollback.test.sh
set -euo pipefail
HIER="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/clients/demo1" "$T/clients/demo2" "$T/clients/kunde"

GUT="reg.example.com/app@sha256:$(printf 'a%.0s' {1..64})"
NEU="reg.example.com/app@sha256:$(printf 'b%.0s' {1..64})"
for s in demo1 demo2 kunde; do printf 'APP_IMAGE=%s\nSMOKE_URL=https://%s.test/healthz\n' "$GUT" "$s" > "$T/clients/$s/.env"; done

# cosign: gültig nur für Images, die in $T/signiert stehen
cat > "$T/bin/cosign" <<EOF
#!/usr/bin/env bash
grep -qxF "\${@: -1}" "$T/signiert"
EOF
# docker: protokolliert, welches Image beim Start in der .env steht
cat > "$T/bin/docker" <<EOF
#!/usr/bin/env bash
dir="\$PWD"; echo "up \$(basename "\$dir") \$(grep '^APP_IMAGE=' "\$dir/.env" | cut -d= -f2-)" >> "$T/log"
EOF
# curl: Smoke rot für Hosts in $T/kaputt, Alarm-POSTs werden protokolliert
cat > "$T/bin/curl" <<EOF
#!/usr/bin/env bash
url="\${@: -1}"
case "\$url" in */alarme) echo "alarm \$*" >> "$T/log"; exit 0;; esac
host="\${url#https://}"; host="\${host%%.*}"
grep -qxF "\$host" "$T/kaputt" 2>/dev/null && exit 22 || exit 0
EOF
chmod +x "$T/bin/"*
export PATH="$T/bin:$PATH" MYLIB_CLIENTS="$T/clients" SMOKE_VERSUCHE=2 SMOKE_PAUSE=0 TMPDIR="$T" \
  NTFY_URL="https://ntfy.test" NTFY_TOKEN="tk_x"
U="$HIER/update-signiert-mit-rollback.sh"
fail() { echo "FEHLER: $*"; cat "$T/log" 2>/dev/null; exit 1; }

# 1. Tag statt Digest → Exit 2
set +e; bash "$U" reg.example.com/app:latest demo1 2>/dev/null; rc=$?; set -e
[ $rc -eq 2 ] || fail "Tag nicht abgelehnt ($rc)"

# 2. Nicht signiert → Exit 4, nichts gestartet
: > "$T/signiert"
set +e; bash "$U" "$NEU" demo1 2>/dev/null; rc=$?; set -e
[ $rc -eq 4 ] || fail "unsigniert nicht abgelehnt ($rc)"
grep -q '^up' "$T/log" 2>/dev/null && fail "trotz falscher Signatur gestartet"

# 3. Signiert, demo1 grün, demo2 rot → demo2 zurück, kunde unberührt, Exit 1
echo "$NEU" > "$T/signiert"; echo demo2 > "$T/kaputt"; : > "$T/log"
set +e; bash "$U" "$NEU" demo1 demo2 kunde 2>/dev/null; rc=$?; set -e
[ $rc -eq 1 ] || fail "Rollback-Exit falsch ($rc)"
grep -q "^APP_IMAGE=$NEU$" "$T/clients/demo1/.env" || fail "demo1 nicht neu"
grep -q "^APP_IMAGE=$GUT$" "$T/clients/demo2/.env" || fail "demo2 nicht zurück"
grep -q "^APP_IMAGE=$GUT$" "$T/clients/kunde/.env" || fail "kunde angefasst"
grep -q "^up demo2 $GUT$" "$T/log" || fail "demo2 nicht mit altem Image neu gestartet"
grep -q "^alarm .*demo2: Update zurueckgerollt" "$T/log" || fail "kein Alarm"
grep -q "kunde" "$T/log" && fail "Welle nicht gestoppt"

# 4. Nochmal mit allen grün → demo1 „schon aktuell“, Rest neu, Exit 0
: > "$T/kaputt"; : > "$T/log"
out="$(bash "$U" "$NEU" demo1 demo2 kunde)"
echo "$out" | grep -q "demo1: schon aktuell" || fail "demo1 erneut gestartet"
[ "$(grep -c '^up' "$T/log")" -eq 2 ] || fail "falsche Anzahl Starts"
grep -q SMOKE_URL "$T/clients/demo2/.env" || fail ".env-Zeilen verloren"

echo ok
