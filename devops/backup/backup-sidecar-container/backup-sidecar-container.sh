#!/bin/sh
# Nächtliches Backup als kleiner Sidecar-Container (das Skript, das im Container läuft)
#
# Wozu:      Datenbank und hochgeladene Dateien jede Nacht sichern, ohne cron auf dem Host und ohne eigenes
#            Image: ein Container aus dem Postgres-Image (bringt pg_dump in der passenden Version mit) führt
#            dieses Skript als Endlosschleife aus.
# Ablauf:    1. Sekunden bis zur nächsten Laufzeit (BACKUP_TIME, Standard 03:00) selbst ausrechnen, `sleep`.
#            2. `pg_dump -Fc | age -r <öffentlicher Schlüssel>` in eine .tmp-Datei, erst bei Erfolg umbenennen.
#            3. Upload-Verzeichnis als tar.gz, ebenso verschlüsselt und über .tmp.
#            4. Alles löschen, was älter als KEEP_DAYS Tage ist.
#            5. Von vorn.
#            Alle Dateien mit umask 077 (nur der Besitzer liest). Ohne BACKUP_AGE_RECIPIENT startet das Skript
#            nicht, außer BACKUP_UNENCRYPTED=1 ist ausdrücklich gesetzt.
# Herkunft:  eigenes Projekt (privat): deploy/backup.sh (Einbindung: deploy/compose.yml, Wiederherstellung: docs/deploy.md)
# Braucht:   POSIX-sh, pg_dump (geprüft mit PostgreSQL 16), tar, find, age (https://age-encryption.org; Alpine:
#            `apk add age`). Env: DB_HOST, POSTGRES_USER, POSTGRES_DB, PGPASSWORD (liest pg_dump selbst), TZ,
#            BACKUP_AGE_RECIPIENT (age1…, öffentlicher Schlüssel). Einbindung siehe backup-sidecar-container.yml.
# Starten:   im Container als entrypoint: /bin/sh /backup.sh
#            einmal sofort (Test, vor einem Update):  BACKUP_ONCE=1 sh backup-sidecar-container.sh
# Geprüft:   ja, am 2026-11-15 mit `BACKUP_ONCE=1 sh backup-sidecar-container.sh` (dash) gegen lokales
#            PostgreSQL 16 samt pg_restore des Dumps, und mit `SELFTEST=1 sh backup-sidecar-container.sh`
#            (Zeitrechnung). Die Endlosschleife im Container selbst lief nicht (kein Docker-Daemon).
#            Die Verschlüsselung (2026-11-22) nur mit Attrappen für pg_dump und age (sh = bash im POSIX-Modus).
#
# Schlüssel: einmal auf dem EIGENEN Rechner `age-keygen -o backup-key.txt`; nur die Zeile "public key: age1…"
# kommt als BACKUP_AGE_RECIPIENT auf den Server. Wer den Server übernimmt, kann alte Sicherungen nicht lesen.
#
# Wiederherstellen (gehört zu jedem Backup dazu, sonst ist es nur eine Hoffnung):
#   age -d -i backup-key.txt db-2026-11-01.dump.age | docker compose exec -T db pg_restore -U app -d app --clean --if-exists
#   age -d -i backup-key.txt files-2026-11-01.tar.gz.age | docker compose run --rm -T backup tar -xzf - -C /uploads
#   (für den zweiten Befehl das Upload-Volume ohne :ro einhängen)
#
# Was dieses Skript NICHT löst:
#   - Die Sicherungen liegen auf demselben Server. Regelmäßig wegkopieren, z. B. vom eigenen Rechner:
#     rsync -a server.example.com:/srv/backups/app/ ~/app-backups/
#   - Schlüssel, mit denen Felder in der DB verschlüsselt sind (APP_ENCRYPTION_KEY o. ä.), stehen nicht im Dump.
#     Ohne sie sind diese Felder verloren. Den Schlüssel getrennt und sicher aufbewahren.

set -eu
umask 077 # Dumps enthalten alles (Passwort-Hashes, Kundendaten): nur für den Besitzer lesbar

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

# Verschlüsseln mit dem öffentlichen Schlüssel; der private liegt nicht auf dem Server.
if [ -n "${BACKUP_AGE_RECIPIENT:-}" ]; then
    SUFFIX=.age
    encrypt() { age -r "$BACKUP_AGE_RECIPIENT"; }
elif [ "${BACKUP_UNENCRYPTED:-}" = 1 ]; then
    SUFFIX=
    encrypt() { cat; }
elif [ "${SELFTEST:-}" != 1 ]; then
    echo "FEHLER: BACKUP_AGE_RECIPIENT fehlt (oder BACKUP_UNENCRYPTED=1 ausdrücklich setzen)" >&2; exit 1
fi

# save <zieldatei> <befehl…>: Befehl | encrypt > .tmp, erst bei Erfolg umbenennen. Bricht der Befehl ab,
# bleibt keine halbe Datei liegen, die wie ein Backup aussieht. POSIX-sh kennt kein pipefail: den Erfolg
# des ersten Befehls darum über eine Merker-Datei prüfen, sonst zählt nur der Exit-Code von age.
save() {
    target=$1; shift
    flag="$target.ok"
    rm -f "$flag"
    if { "$@" && : > "$flag"; } | encrypt > "$target.tmp" && [ -f "$flag" ]; then
        mv "$target.tmp" "$target"; rm -f "$flag"; return 0
    fi
    rm -f "$target.tmp" "$flag"; return 1
}

run_backup() {
    stamp=$(date +%Y-%m-%d)
    ok=0
    # -Fc = komprimiertes Custom-Format: pg_restore kann daraus einzelne Tabellen holen und --clean benutzen.
    # `if` statt nacktem Befehl, weil `set -e` sonst die ganze Schleife beendet und die Dateien nie gesichert werden.
    if ! save "$BACKUP_DIR/db-$stamp.dump$SUFFIX" pg_dump -h "$DB_HOST" -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"; then
        ok=1; echo "FEHLER: pg_dump fehlgeschlagen" >&2
    fi
    # -C wechselt ins Verzeichnis, damit das Archiv relative Pfade enthält und überall entpackt werden kann.
    if ! save "$BACKUP_DIR/files-$stamp.tar.gz$SUFFIX" tar -czf - -C "$UPLOAD_DIR" .; then
        ok=1; echo "FEHLER: tar fehlgeschlagen" >&2
    fi
    # Nur aufräumen, wenn die neue Sicherung da ist. Sonst löscht ein dauerhaft kaputtes Backup
    # nach KEEP_DAYS Tagen still die letzte brauchbare Sicherung.
    if [ "$ok" -eq 0 ]; then
        find "$BACKUP_DIR" -type f \( -name 'db-*.dump*' -o -name 'files-*.tar.gz*' \) ! -name '*.tmp' -mtime +"$KEEP_DAYS" -delete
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
