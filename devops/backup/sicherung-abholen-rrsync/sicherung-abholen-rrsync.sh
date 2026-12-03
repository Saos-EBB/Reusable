#!/bin/sh
# Sicherungen vom Server abholen (Pull per rsync, Schlüssel am Server auf rrsync -ro festgenagelt)
#
# Wozu:      Sicherungen, die nur auf dem Server liegen, sind mit dem Server weg (Ausfall, Übernahme, Löschung).
#            Ein anderer Rechner (eigener PC, Raspberry Pi, zweiter Server) holt sie ab. Pull statt Push: der Server
#            hat keinen Zugang zum Abholer und kann die Kopien weder lesen noch löschen. Die Dateien bleiben
#            verschlüsselt, der Abholer braucht die Passphrase nicht.
# Ablauf:    1. rsync -rt vom Server (Zeitstempel bleiben, Rechte nach umask 077), --partial-dir, kein --delete.
#            2. Lokal nur eigene Namensmuster (db-*, fotos-*, medien-*) älter als KEEP_DAYS löschen (> Server-Frist,
#               sonst holt rsync gelöschte Dateien wieder).
#            3. Fehler, wenn die neueste db-* älter als MAX_AGE_HOURS ist (Server sichert nicht mehr / Abholen hängt).
#            4. Optional PULL_PUSH_URL: Uptime Kuma "up" nach Erfolg, "down" bei jedem Abbruch (EXIT-Trap).
#            Server: in /root/.ssh/authorized_keys (Sicherungen gehören root, umask 077 im Container):
#              command="rrsync -ro /srv/app/backups",restrict ssh-ed25519 AAAA… sicherung-pc
#            -ro = nur lesen, kein --delete/--remove; restrict = kein Terminal, keine Weiterleitungen.
#            Achtung: rrsync vor rsync 3.5.0 lässt sich aus dem Ordner heraus missbrauchen (CVE-2026-53783).
# Herkunft:  myWebLib: bin/backup-pull.sh, Anleitung docs/sicherung-wegholen.md (eigener Code). rsync/rrsync
#            (GPL-3) werden nur als Programm aufgerufen, kein Code übernommen; von Saos freigegeben.
# Braucht:   sh (ohne pipefail), rsync + ssh auf beiden Seiten, Server rsync ≥ 3.5.0; curl nur mit PULL_PUSH_URL.
# Starten:   sicherung-abholen-rrsync.sh <ssh-host aus ~/.ssh/config> <lokaler-ordner>
#            PC: systemd-User-Timer mit OnCalendar=*-*-* 06:30 und Persistent=true (holt verpasste Läufe nach);
#            Pi/Server: cron.
# Geprüft:   ja, am 2026-12-03 gegen lokales sshd + rrsync (rsync 3.2.8, Testnutzer statt root): Abholen, Rechte
#            600/700, zweiter Lauf; über den Schlüssel abgelehnt: Lesen außerhalb, Schreiben, Shell-Befehl,
#            --remove-source-files. Veraltet → exit 1, Server weg → exit 255, beide "down" an eine Kuma-Attrappe.
#            Nicht mit echtem root-Schlüssel, systemd-Timer oder Pi.
set -eu

[ $# -eq 2 ] || { echo "Aufruf: sicherung-abholen-rrsync.sh <ssh-host> <lokaler-ordner>" >&2; exit 2; }
host=$1
dest=$2
keep=${KEEP_DAYS:-90}
max_age=${MAX_AGE_HOURS:-36}
[ "$keep" -gt 14 ] || { echo "KEEP_DAYS muss größer als 14 sein (Server hebt 14 Tage auf)" >&2; exit 2; }

# wie backup.sh: up nach Erfolg, down bei jedem Abbruch, ein Fehler beim Push stoppt nichts
push() {
  [ -n "${PULL_PUSH_URL:-}" ] || return 0
  curl -fsS -m 10 -o /dev/null -G "${PULL_PUSH_URL%%\?*}" --data-urlencode "status=$1" --data-urlencode "msg=$2" ||
    echo "Hinweis: Push an Uptime Kuma fehlgeschlagen" >&2
}
trap '[ $? -eq 0 ] || push down "Abholen von $host fehlgeschlagen"' EXIT

umask 077
mkdir -p "$dest"

# -rt: Dateien samt Zeitstempel vom Server (für die Altersprüfung unten), Rechte nach umask 077 statt vom Server.
# --partial-dir: abgebrochene Übertragung landet nicht als halbe Datei neben den fertigen.
# Kein --delete: hier verschwindet nur, was KEEP_DAYS überschreitet.
rsync -rt --partial-dir=.teil -e "ssh -o BatchMode=yes" "$host:" "$dest/"

# nur Dateien aus backup.sh, nie fremde
find "$dest" -maxdepth 1 -type f \( -name 'db-*' -o -name 'fotos-*' -o -name 'medien-*' \) -mtime +"$keep" -delete

# Die neueste Sicherung muss frisch sein, sonst sichert der Server nicht mehr (oder das Abholen hängt).
if ! find "$dest" -maxdepth 1 -type f -name 'db-*' -mmin -"$((max_age * 60))" | grep -q .; then
  echo "FEHLER: keine Sicherung jünger als $max_age h in $dest" >&2; exit 1
fi

newest=$(ls -t "$dest"/db-* | head -n 1)
echo "Abgeholt von $host: neueste $(basename "$newest"), $(find "$dest" -maxdepth 1 -type f | wc -l) Dateien in $dest"
push up "neueste $(basename "$newest")"
