#!/bin/sh
# Selbsttest für zweite-kopie-ausser-haus-restic.sh mit lokalem Repository und Kuma-Attrappe (curl im PATH).
# Starten: sh zweite-kopie-ausser-haus-restic.test.sh   (braucht restic)
set -eu
hier=$(cd "$(dirname "$0")" && pwd)
t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
mkdir -p "$t/bin" "$t/quelle"
printf 'geheim\n' > "$t/pw"; printf 'falsch\n' > "$t/pw-falsch"
cat > "$t/bin/curl" <<X
#!/bin/sh
echo "push \$*" >> "$t/log"
X
chmod +x "$t/bin/curl"
export PATH="$t/bin:$PATH" RESTIC_REPOSITORY="$t/repo" RESTIC_PASSWORD_FILE="$t/pw" PUSH_URL="https://kuma.test/api/push/abc" \
  CHECK_SUBSET=100%
s="$hier/zweite-kopie-ausser-haus-restic.sh"
fail() { echo "FEHLER: $*"; cat "$t/log" 2>/dev/null; exit 1; }

# 1. Ohne Repository → Abbruch (kein stilles init), "down"
if sh "$s" "$t/quelle" >/dev/null 2>&1; then fail "ohne Repository nicht abgebrochen"; fi
grep -q "status=down" "$t/log" || fail "kein down ohne Repository"
[ ! -e "$t/repo" ] || fail "Repository wurde still angelegt"

# 2. Repository von Hand anlegen, zwei Läufe mit geänderten Daten → zwei Schnappschüsse
restic init -q
printf 'dump-1' > "$t/quelle/db-2026-12-06.sql.gz.gpg"
sh "$s" "$t/quelle" >/dev/null
printf 'dump-2' > "$t/quelle/db-2026-12-07.sql.gz.gpg"
sh "$s" "$t/quelle" >/dev/null
n=$(restic snapshots --json | python3 -c 'import sys,json; print(len(json.load(sys.stdin)))')
[ "$n" -eq 2 ] || fail "erwartet 2 Schnappschüsse, sind $n"
grep -q "status=up" "$t/log" || fail "kein up nach Erfolg"

# 3. Wiederherstellen und vergleichen
restic restore latest --target "$t/zurueck" -q
diff -r "$t/quelle" "$t/zurueck$t/quelle" || fail "Wiederherstellung weicht ab"

# 4. Falsches Passwort → Abbruch mit down
: > "$t/log"
if RESTIC_PASSWORD_FILE="$t/pw-falsch" sh "$s" "$t/quelle" >/dev/null 2>&1; then fail "falsches Passwort nicht erkannt"; fi
grep -q "status=down" "$t/log" || fail "kein down bei falschem Passwort"

echo ok
