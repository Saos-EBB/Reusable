#!/bin/sh
# Nächtliches Backup als kleiner Sidecar-Container (das Skript, das im Container läuft)
#
# Wozu:      Datenbank und hochgeladene Dateien jede Nacht sichern, ohne cron auf dem Host und ohne eigenes
#            Image: ein Container aus dem Postgres-Image (bringt pg_dump in der passenden Version mit) führt
#            dieses Skript als Endlosschleife aus.
# Ablauf:    1. Sekunden bis zur nächsten Laufzeit (BACKUP_TIME, Standard 03:00) selbst ausrechnen, `sleep`.
#            2. `pg_dump -Fc` in eine .tmp-Datei, erst bei Erfolg umbenennen.
#            3. Upload-Verzeichnis als tar.gz, ebenfalls über .tmp.
#            4. Alles löschen, was älter als KEEP_DAYS Tage ist.
#            5. Von vorn.
# Herkunft:  shop00: deploy/backup.sh (Einbindung: deploy/compose.yml, Wiederherstellung: docs/deploy.md)
# Braucht:   POSIX-sh, pg_dump (geprüft mit PostgreSQL 16), tar, find. Env: DB_HOST, POSTGRES_USER, POSTGRES_DB,
#            PGPASSWORD (liest pg_dump selbst), TZ. Einbindung siehe backup-sidecar-container.yml.
# Starten:   im Container als entrypoint: /bin/sh /backup.sh
#            einmal sofort (Test, vor einem Update):  BACKUP_ONCE=1 sh backup-sidecar-container.sh
# Geprüft:   ja, am 2026-11-15 mit `BACKUP_ONCE=1 sh backup-sidecar-container.sh` (dash) gegen lokales
#            PostgreSQL 16 samt pg_restore des Dumps, und mit `SELFTEST=1 sh backup-sidecar-container.sh`
#            (Zeitrechnung). Die Endlosschleife im Container selbst lief nicht (kein Docker-Daemon).
#
# Wiederherstellen (gehört zu jedem Backup dazu, sonst ist es nur eine Hoffnung):
#   docker compose exec -T db pg_restore -U app -d app --clean --if-exists < backups/db-2026-11-01.dump
#   docker compose run --rm -v "$PWD/backups:/b" backup sh -c 'tar -xzf /b/files-2026-11-01.tar.gz -C /uploads'
#   (für den zweiten Befehl das Upload-Volume ohne :ro einhängen)
#
# Was dieses Skript NICHT löst:
#   - Die Sicherungen liegen auf demselben Server. Regelmäßig wegkopieren, z. B. vom eigenen Rechner:
#     rsync -a server.example.com:app/backups/ ~/app-backups/
#   - Schlüssel, mit denen Felder in der DB verschlüsselt sind (APP_ENCRYPTION_KEY o. ä.), stehen nicht im Dump.
#     Ohne sie sind diese Felder verloren. Den Schlüssel getrennt und sicher aufbewahren.

set -eu

BACKUP_DIR="${BACKUP_DIR:-/backups}"
UPLOAD_DIR="${UPLOAD_DIR:-/uploads}"
BACKUP_TIME="${BACKUP_TIME:-03:00}"   # Ortszeit des Containers. Ohne TZ ist das UTC, also 4 oder 5 Uhr in Mitteleuropa.
KEEP_DAYS="${KEEP_DAYS:-14}"
DB_HOST="${DB_HOST:-db}"

# Sekunden von "jetzt" (als Sekunden seit Mitternacht) bis zur nächsten Uhrzeit HH:MM.
# Selbst gerechnet statt `date -d "... 03:00"`: das versteht busybox (Alpine) anders als GNU date.
# Ungenauigkeit: in der Nacht der Zeitumstellung läuft das Backup einmal eine Stunde versetzt. Egal.
seconds_until() {   # $1 = HH:MM, $2 = Sekunden seit Mitternacht
    h=${1%%:*}; m=${1##*:}
    # Führende Null entfernen: "08" wäre in $(( )) eine ungültige Oktalzahl.
    h=${h#0}; m=${m#0}
    wait=$(( (${h:-0} * 3600 + ${m:-0} * 60 - $2 + 86400) % 86400 ))
    # Genau zur Zielzeit: nicht sofort noch einmal laufen, sondern morgen.
    [ "$wait" -eq 0 ] && wait=86400
    echo "$wait"
}

now_seconds_of_day() {
    # %-H gibt es nicht überall, deshalb die führende Null von Hand entfernen.
    set -- $(date '+%H %M %S')
    h=${1#0}; m=${2#0}; s=${3#0}
    echo $(( ${h:-0} * 3600 + ${m:-0} * 60 + ${s:-0} ))
}

run_backup() {
    stamp=$(date +%Y-%m-%d)
    ok=0
    # -Fc = komprimiertes Custom-Format: pg_restore kann daraus einzelne Tabellen holen und --clean benutzen.
    # Erst in .tmp schreiben: bricht pg_dump ab, bleibt keine halbe Datei liegen, die wie ein Backup aussieht.
    # `if` statt nacktem Befehl, weil `set -e` sonst die ganze Schleife beendet und die Dateien nie gesichert werden.
    if pg_dump -h "$DB_HOST" -U "$POSTGRES_USER" -Fc "$POSTGRES_DB" > "$BACKUP_DIR/db-$stamp.dump.tmp"; then
        mv "$BACKUP_DIR/db-$stamp.dump.tmp" "$BACKUP_DIR/db-$stamp.dump"
    else
        rm -f "$BACKUP_DIR/db-$stamp.dump.tmp"; ok=1
        echo "FEHLER: pg_dump fehlgeschlagen" >&2
    fi
    # -C wechselt ins Verzeichnis, damit das Archiv relative Pfade enthält und überall entpackt werden kann.
    if tar -czf "$BACKUP_DIR/files-$stamp.tar.gz.tmp" -C "$UPLOAD_DIR" .; then
        mv "$BACKUP_DIR/files-$stamp.tar.gz.tmp" "$BACKUP_DIR/files-$stamp.tar.gz"
    else
        rm -f "$BACKUP_DIR/files-$stamp.tar.gz.tmp"; ok=1
        echo "FEHLER: tar fehlgeschlagen" >&2
    fi
    # Nur aufräumen, wenn die neue Sicherung da ist. Sonst löscht ein dauerhaft kaputtes Backup
    # nach KEEP_DAYS Tagen still die letzte brauchbare Sicherung.
    if [ "$ok" -eq 0 ]; then
        find "$BACKUP_DIR" -type f \( -name 'db-*.dump' -o -name 'files-*.tar.gz' \) -mtime +"$KEEP_DAYS" -delete
        echo "Sicherung $stamp fertig"
    fi
    return "$ok"
}

if [ "${SELFTEST:-}" = 1 ]; then
    [ "$(seconds_until 03:00 0)" -eq 10800 ]      # Mitternacht -> in 3 Stunden
    [ "$(seconds_until 03:00 10800)" -eq 86400 ]  # genau 3 Uhr -> morgen
    [ "$(seconds_until 03:00 10801)" -eq 86399 ]  # knapp danach -> fast ein Tag
    [ "$(seconds_until 08:09 0)" -eq 29340 ]      # führende Nullen
    n=$(now_seconds_of_day); [ "$n" -ge 0 ] && [ "$n" -lt 86400 ]
    echo "Selbsttest ok"; exit 0
fi

mkdir -p "$BACKUP_DIR"
if [ "${BACKUP_ONCE:-}" = 1 ]; then run_backup; exit $?; fi

# Kein cron im Container nötig: schlafen bis zur nächsten Laufzeit. Der Container hat genau einen Prozess,
# Ausgaben landen in `docker compose logs backup`.
while true; do
    sleep "$(seconds_until "$BACKUP_TIME" "$(now_seconds_of_day)")"
    # `|| true`: ein fehlgeschlagener Lauf steht im Log, morgen wird es wieder versucht.
    run_backup || true
done
