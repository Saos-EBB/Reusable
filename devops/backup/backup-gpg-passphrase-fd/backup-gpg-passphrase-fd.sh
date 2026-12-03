#!/bin/sh
# Nächtliches Backup im Container: pg_dump (+ optional Medien-tar), gpg-Passwort über fd 3, jede Sicherung zurückgelesen,
# Meldung an Uptime Kuma, löscht nur eigene Sicherungen
#
# Wozu:      Ein Backup-Dienst neben der Datenbank (gleiches Compose-Projekt), der jede Nacht sichert, die Dateien
#            verschlüsselt (sie sollen den Server verlassen) und alte aufräumt. Drei Fallen, die das Skript vermeidet:
#            - Passwort als Argument (--passphrase "$X") steht in der Prozessliste (ps, /proc) jedes Containers mit
#              gleichem PID-Namespace. Hier geht es über einen eigenen Dateideskriptor (fd 3, Here-Doc).
#            - pg_dump scheitert, gpg verschlüsselt trotzdem die leere Ausgabe: ohne pipefail liegt eine "gültige",
#              leere Sicherung da und die alte wird später weggeräumt.
#            - Aufräumen per "find /backups -mtime +14 -delete" löscht auch fremde Dateien im Ordner.
#            - Eine Sicherung, die nie gelesen wird, kann wochenlang kaputt sein, bis man sie braucht. Hier wird
#              jede ganz zurückgelesen, bevor sie ihren Namen bekommt, und Uptime Kuma erfährt das Ergebnis.
# Ablauf:    1. set -eu, set -o pipefail, umask 077 (Sicherungen nur für den Besitzer lesbar).
#            2. store(): stdin → $1.gpg (AES-256, Passwort über fd 3) oder, ohne BACKUP_PASSPHRASE, unverändert nach $1
#               (und das steht laut im Log).
#            3. run_backup(): Dump (und Medien-tar, falls MEDIA_DIR gesetzt) durch store() nach <name>.part, erst
#               nach Erfolg umbenennen; dann nur die eigenen Namensmuster älter als KEEP_DAYS löschen. Scheitert der
#               Dump, endet das Skript vor dem Umbenennen und vor dem Aufräumen: die alten Sicherungen bleiben.
#               Vor dem Umbenennen: Probe. load() liest die .part-Datei (entschlüsselt) ganz zurück, durch
#               `pg_restore -f /dev/null` bzw. `tar -tzf -`. Defekt → Abbruch, ebenfalls vor dem Aufräumen.
#            4. Optional BACKUP_PUSH_URL (Push-Monitor in Uptime Kuma, Intervall gut ein Tag): nach Erfolg
#               "up", bei jedem Abbruch über einen EXIT-Trap sofort "down". Bleibt die Meldung ganz aus (Server
#               weg), meldet Kuma das nach dem Intervall selbst. Ein Fehler beim Push stoppt die Sicherung nicht.
#            5. Ohne Argument: Schleife, täglich um 03:00. "once": sofort einmal (Test, vor einem Update).
# Herkunft:  myWebLib: skeletons/s2-product/deploy/backup.sh, skeletons/s4-community/deploy/backup.sh (Medien-tar);
#            das Schreiben nach .part mit Umbenennen ist hier ergänzt (die Quelle ließ bei Fehler die Teildatei liegen).
#            Probe und Kuma-Meldung aus myWebLib (2026-12-03); Idee der Probe aus `restic check`/`borg check`
#            (restic BSD-2-Clause, borg BSD-3-Clause), Push-Schnittstelle laut Quelltext von Uptime Kuma (MIT):
#            GET/POST /api/push/<token>?status=up|down&msg=…
# Braucht:   POSIX-sh mit pipefail (bash, busybox ash; dash erst ab Debian-Paket 0.5.12-7, also z. B. Debian 13,
#            nicht Ubuntus 0.5.12-6), pg_dump, pg_restore, gpg, GNU date (für 03:00); curl nur mit BACKUP_PUSH_URL.
#            Das Image postgres:16-<debian> bringt pg_dump, pg_restore und gpg mit, aber kein curl (wget wird dort
#            nach dem gosu-Download wieder entfernt): für die Kuma-Meldung ein kleines eigenes Image
#            FROM postgres:16-trixie + `apt-get install -y --no-install-recommends curl ca-certificates`.
# Starten:   Im Compose-Dienst: entrypoint ["/bin/sh", "/backup.sh"], Umgebung PGHOST, PGPASSWORD, POSTGRES_USER,
#            POSTGRES_DB, BACKUP_PASSPHRASE, optional MEDIA_DIR=/media (Volume read-only gemountet),
#            optional BACKUP_PUSH_URL (die Push-URL aus Kuma, so wie angezeigt; die Query wird ersetzt).
#            Demo ohne Datenbank: DEMO=1 sh backup-gpg-passphrase-fd.sh demo
# Geprüft:   teilweise: am 2026-12-02 mit `DEMO=1 sh backup-gpg-passphrase-fd.sh demo` (bash als sh, gpg 2.4.9):
#            Verschlüsseln und Zurücklesen, Rechte 600, scheiternder Dump bricht ohne Datei mit gültigem Namen ab,
#            Rotation lässt fremde Dateien stehen.
#            pg_dump selbst nicht (Dump in der Demo simuliert), dash nicht.
#            Am 2026-12-03 Probe und Kuma ergänzt, Demo erweitert (bash als sh): kaputte Probe → exit 1, keine Datei
#            mit gültigem Namen, alte Sicherung bleibt; gegen eine Kuma-Attrappe "down" bei Abbruch, "up" bei
#            Erfolg. Die echte Probe (pg_restore, tar) lief so in myWebLib gegen PostgreSQL 16 (abgeschnittener
#            Dump → "end of file", gekipptes Bit in der .gpg → Abbruch).
#
# Wiederherstellen: gpg --batch --pinentry-mode loopback --passphrase-fd 3 -d db-2026-12-02.dump.gpg 3<pw.txt \
#                     | pg_restore --clean --if-exists -d "$POSTGRES_DB"
set -eu
# auch ein Fehler von pg_dump/tar VOR der Pipe bricht ab, sonst läge eine leere Sicherung da
set -o pipefail
umask 077

BACKUP_DIR=${BACKUP_DIR:-/backups}
KEEP_DAYS=${KEEP_DAYS:-14}

# stdin verschlüsselt nach $1.gpg, ohne Passwort unverändert nach $1.
# Passwort über einen eigenen Kanal (fd 3), nicht als Argument: sonst steht es in der Prozessliste.
# Geschrieben wird nach <name>.part; erst nach erfolgreicher Pipe benennt run_backup um. Scheitert der Dump,
# bricht set -e vorher ab, und es liegt keine halbe Datei mit gültigem Namen herum.
target() { if [ -n "${BACKUP_PASSPHRASE:-}" ]; then echo "$1.gpg"; else echo "$1"; fi; }
store() {
  if [ -n "${BACKUP_PASSPHRASE:-}" ]; then
    gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-fd 3 --symmetric --cipher-algo AES256 -o "$1.part" 3<<PASS
$BACKUP_PASSPHRASE
PASS
  else
    cat > "$1.part"
  fi
}

# Gegenstück zu store: liest $1 (mit Passphrase entschlüsselt) nach stdout
load() {
  if [ -n "${BACKUP_PASSPHRASE:-}" ]; then
    gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 3 -d "$1" 3<<PASS
$BACKUP_PASSPHRASE
PASS
  else
    cat "$1"
  fi
}

# Uptime Kuma (optional): Query der kopierten URL (?status=up&msg=OK&ping=) abschneiden, eigene Werte anhängen
push() {
  [ -n "${BACKUP_PUSH_URL:-}" ] || return 0
  curl -fsS -m 10 -o /dev/null -G "${BACKUP_PUSH_URL%%\?*}" --data-urlencode "status=$1" --data-urlencode "msg=$2" ||
    echo "Hinweis: Push an Uptime Kuma fehlgeschlagen" >&2
}

dump_db() { pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"; }
# Probe: liest die ganze Sicherung (pg_restore schreibt das SQL nach /dev/null, tar listet alles; gpg prüft dabei
# seine Prüfsumme). Nur --list reicht nicht, das liest nur das Inhaltsverzeichnis.
probe_db() { pg_restore -f /dev/null; }
probe_media() { tar -tzf - > /dev/null; }
# Nur für die Demo: Dump scheitert nach ein paar Bytes
if [ "${DEMO_FAIL:-}" = 1 ]; then dump_db() { echo teil; return 1; }; fi
# Nur für die Demo: Dump läuft durch, die Probe findet ihn kaputt
if [ "${DEMO_BADPROBE:-}" = 1 ]; then dump_db() { echo "PGDMP-demo"; }; probe_db() { cat > /dev/null; return 1; }; fi

run_backup() {
  stamp=$(date +%Y-%m-%d)
  mkdir -p "$BACKUP_DIR"
  rm -f "$BACKUP_DIR"/db-*.part "$BACKUP_DIR"/medien-*.part   # Reste eines abgebrochenen Laufs
  f=$(target "$BACKUP_DIR/db-$stamp.dump")
  dump_db | store "$f"
  load "$f.part" | probe_db || { echo "FEHLER: Sicherung $stamp lässt sich nicht lesen, alte bleiben liegen" >&2; exit 1; }
  mv "$f.part" "$f"
  # Medien (z. B. MinIO-Datenordner) 1:1; Wiederherstellen = Ordner zurück ins Volume, gleiche MinIO-Version
  if [ -n "${MEDIA_DIR:-}" ]; then
    f=$(target "$BACKUP_DIR/medien-$stamp.tar.gz")
    tar -czf - -C "$MEDIA_DIR" . | store "$f"
    load "$f.part" | probe_media || { echo "FEHLER: Medien $stamp lassen sich nicht lesen, alte bleiben liegen" >&2; exit 1; }
    mv "$f.part" "$f"
  fi
  # nur eigene Namensmuster, nie fremde Dateien im Ordner
  find "$BACKUP_DIR" -maxdepth 1 -type f \( -name 'db-*.dump' -o -name 'db-*.dump.gpg' \
    -o -name 'medien-*.tar.gz' -o -name 'medien-*.tar.gz.gpg' \) -mtime +"$KEEP_DAYS" -delete
  if [ -n "${BACKUP_PASSPHRASE:-}" ]; then echo "Sicherung $stamp fertig (verschlüsselt)"
  else echo "Sicherung $stamp fertig, UNVERSCHLÜSSELT: BACKUP_PASSPHRASE fehlt"; fi
  push up "Sicherung $stamp ok"
}

demo() {
  d=$(mktemp -d)
  BACKUP_DIR="$d/backups"; MEDIA_DIR="$d/media"; BACKUP_PASSPHRASE="demo pass phrase"
  mkdir -p "$BACKUP_DIR" "$MEDIA_DIR"; echo bild > "$MEDIA_DIR/a.jpg"
  dump_db() { echo "PGDMP-demo"; }
  probe_db() { [ "$(cat)" = "PGDMP-demo" ]; }
  run_backup >/dev/null
  stamp=$(date +%Y-%m-%d)
  got=$(gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 3 -d "$BACKUP_DIR/db-$stamp.dump.gpg" 3<<PASS
$BACKUP_PASSPHRASE
PASS
)
  [ "$got" = "PGDMP-demo" ] || { echo "FEHLER: Rücklesen"; exit 1; }
  [ -f "$BACKUP_DIR/medien-$stamp.tar.gz.gpg" ] || { echo "FEHLER: Medien fehlen"; exit 1; }
  # Rechte: nur Besitzer
  [ "$(stat -c %a "$BACKUP_DIR/db-$stamp.dump.gpg")" = 600 ] || { echo "FEHLER: Rechte"; exit 1; }
  # Rotation: alte eigene Datei weg, fremde alte Datei bleibt
  touch -d '30 days ago' "$BACKUP_DIR/db-2000-01-01.dump.gpg" "$BACKUP_DIR/notizen.txt"
  run_backup >/dev/null
  [ ! -e "$BACKUP_DIR/db-2000-01-01.dump.gpg" ] && [ -e "$BACKUP_DIR/notizen.txt" ] || { echo "FEHLER: Rotation"; exit 1; }
  # Scheiternder Dump: eigener Prozess (in einem if-Zweig würde set -e NICHT greifen), Exit ≠ 0, keine
  # Datei mit gültigem Namen, die alte Sicherung bleibt.
  rm "$BACKUP_DIR/db-$stamp.dump.gpg"
  if BACKUP_DIR="$BACKUP_DIR" BACKUP_PASSPHRASE="$BACKUP_PASSPHRASE" DEMO_FAIL=1 sh "$0" once >/dev/null 2>&1; then
    echo "FEHLER: Dump-Fehler nicht erkannt"; exit 1
  fi
  [ ! -e "$BACKUP_DIR/db-$stamp.dump.gpg" ] || { echo "FEHLER: halbe Sicherung mit gültigem Namen"; exit 1; }
  # Probe schlägt an: Exit ≠ 0, keine Datei mit gültigem Namen, alte eigene Sicherung bleibt (kein Aufräumen)
  touch -d '30 days ago' "$BACKUP_DIR/db-2000-01-02.dump.gpg"
  if BACKUP_DIR="$BACKUP_DIR" BACKUP_PASSPHRASE="$BACKUP_PASSPHRASE" DEMO_BADPROBE=1 sh "$0" once >/dev/null 2>&1; then
    echo "FEHLER: kaputte Sicherung nicht erkannt"; exit 1
  fi
  [ ! -e "$BACKUP_DIR/db-$stamp.dump.gpg" ] && [ -e "$BACKUP_DIR/db-2000-01-02.dump.gpg" ] ||
    { echo "FEHLER: nach kaputter Probe falsch aufgeräumt"; exit 1; }
  rm -rf "$d"
  echo "ok: verschlüsselt und lesbar, 600, nur eigene Dateien rotiert, Dump-Fehler und kaputte Probe brechen ohne halbe Datei ab"
}

if [ "${1:-}" = demo ] && [ "${DEMO:-}" = 1 ]; then demo; exit 0; fi

# Jeder Abbruch (set -e, kaputte Probe) meldet "down"; ein normales Ende (once) nicht.
trap '[ $? -eq 0 ] || push down "Sicherung fehlgeschlagen, siehe Log des Backup-Containers"' EXIT
if [ "${1:-}" = once ]; then run_backup; exit 0; fi

while true; do
  now=$(date +%s)
  next=$(date -d "$(date +%Y-%m-%d) 03:00" +%s 2>/dev/null || echo $((now + 86400)))
  [ "$next" -le "$now" ] && next=$((next + 86400))
  sleep $((next - now))
  run_backup
done
