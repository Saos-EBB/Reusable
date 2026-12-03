#!/bin/sh
# Probe-Wiederherstellung: neueste Sicherung in einen Wegwerf-Container einspielen und Tabellen/Zeilen zählen
#
# Wozu:      Eine Sicherung, die lesbar ist, lässt sich noch lange nicht einspielen (fehlende Erweiterung, falsche
#            Version, leere Datenbank gesichert). Einmal im Monat echt einspielen, dann weiß man es.
# Ablauf:    1. Neueste db-*.dump(.gpg) im Ordner; .gpg mit Passphrase (Datei oder Env, über fd 3) entschlüsseln.
#            2. docker run mit demselben Postgres-Image wie die Produktion (PostGIS: das PostGIS-Image), Daten nur
#               im RAM (--tmpfs). Warten über TCP: beim ersten Start lauscht kurz ein Hilfsserver nur am Socket.
#            3. pg_restore --no-owner --no-privileges --exit-on-error, dann jede Tabelle zählen (\gexec).
#               0 Tabellen oder 0 Zeilen = Fehler. Container wird immer entfernt (EXIT-Trap).
#            4. Optional RESTORE_PUSH_URL: Uptime Kuma "up"/"down".
#            Ohne pipefail: scheitert gpg, scheitert pg_restore an der leeren/abgeschnittenen Eingabe.
# Herkunft:  myWebLib: bin/backup-restore-test.sh (eigener Code).
# Braucht:   sh, docker, gpg (für .gpg); curl nur mit RESTORE_PUSH_URL.
# Starten:   BACKUP_PASSPHRASE_FILE=~/.config/sicherung/app.pass probe-wiederherstellung-docker.sh <ordner> [image]
#            monatlich per systemd-Timer (OnCalendar=monthly, Persistent=true) oder cron.
# Geprüft:   teilweise, am 2026-12-03 mit einer Docker-Attrappe (run/exec/rm auf lokalem PostgreSQL 16, Registry
#            gesperrt): Dump einer Shop-DB unverschlüsselt und verschlüsselt → 18 Tabellen wie die Quelle; falsche
#            Passphrase, abgeschnittener Dump, leerer Ordner → exit 1 und "down"; keine Reste. Echtes Docker nicht.
set -eu

[ $# -ge 1 ] || { echo "Aufruf: probe-wiederherstellung-docker.sh <ordner> [image]" >&2; exit 2; }
dir=$1
image=${2:-postgres:16.16-alpine3.24}
name="restore-probe-$$"

push() {
  [ -n "${RESTORE_PUSH_URL:-}" ] || return 0
  curl -fsS -m 10 -o /dev/null -G "${RESTORE_PUSH_URL%%\?*}" --data-urlencode "status=$1" --data-urlencode "msg=$2" ||
    echo "Hinweis: Push an Uptime Kuma fehlgeschlagen" >&2
}
cleanup() {
  status=$?
  docker rm -f "$name" > /dev/null 2>&1 || true
  [ "$status" -eq 0 ] || push down "Probe-Wiederherstellung fehlgeschlagen"
}
trap cleanup EXIT

dump=$(ls -t "$dir"/db-*.dump "$dir"/db-*.dump.gpg 2>/dev/null | head -n 1) || true
[ -n "$dump" ] || { echo "FEHLER: keine db-*.dump(.gpg) in $dir" >&2; exit 1; }
echo "Sicherung: $(basename "$dump")"
case "$dump" in *.gpg)
  [ -n "${BACKUP_PASSPHRASE:-}${BACKUP_PASSPHRASE_FILE:-}" ] ||
    { echo "FEHLER: $(basename "$dump") ist verschlüsselt, BACKUP_PASSPHRASE oder BACKUP_PASSPHRASE_FILE fehlt" >&2; exit 1; } ;;
esac

# Dump nach stdout, .gpg mit der Passphrase über fd 3 (nicht als Argument, sonst steht sie in der Prozessliste)
read_dump() {
  case "$dump" in
    *.gpg)
      if [ -n "${BACKUP_PASSPHRASE_FILE:-}" ]; then
        gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 3 -d "$dump" 3< "$BACKUP_PASSPHRASE_FILE"
      elif [ -n "${BACKUP_PASSPHRASE:-}" ]; then
        gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 3 -d "$dump" 3<<PASS
$BACKUP_PASSPHRASE
PASS
      fi ;;
    *) cat "$dump" ;;
  esac
}

docker run -d --rm --name "$name" -e POSTGRES_PASSWORD=probe -e POSTGRES_DB=probe \
  --tmpfs /var/lib/postgresql/data "$image" > /dev/null

# Über TCP warten: beim ersten Start läuft kurz ein Hilfsserver nur auf dem Socket, danach der echte.
i=0
until docker exec "$name" pg_isready -q -h 127.0.0.1 -U postgres; do
  i=$((i + 1)); [ "$i" -le 60 ] || { echo "FEHLER: Datenbank im Container startet nicht" >&2; exit 1; }
  sleep 1
done

# --no-owner/--no-privileges: die Rollen des Kunden gibt es hier nicht, Inhalt und Struktur zählen.
# Ohne pipefail (fehlt in dash vor Debian-Version 0.5.12-7): scheitert gpg, bekommt pg_restore eine leere oder
# abgeschnittene Eingabe und bricht selbst mit Fehler ab.
read_dump | docker exec -i "$name" pg_restore -U postgres -d probe --no-owner --no-privileges --exit-on-error

counts=$(docker exec -i "$name" psql -U postgres -d probe -At -F ' ' <<'SQL'
SELECT format('SELECT %L, count(*) FROM %I.%I', table_schema || '.' || table_name, table_schema, table_name)
FROM information_schema.tables
WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema')
ORDER BY 1
\gexec
SQL
)
tables=$(printf '%s\n' "$counts" | grep -c . || true)
rows=$(printf '%s\n' "$counts" | awk '{ s += $2 } END { print s + 0 }')
printf '%s\n' "$counts" | sort -k2 -n -r | head -n 5 | sed 's/^/  /'
[ "$tables" -gt 0 ] && [ "$rows" -gt 0 ] || { echo "FEHLER: eingespielt, aber leer ($tables Tabellen, $rows Zeilen)" >&2; exit 1; }

echo "Probe ok: $(basename "$dump") → $tables Tabellen, $rows Zeilen"
push up "$(basename "$dump"): $tables Tabellen, $rows Zeilen"
