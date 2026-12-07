#!/bin/sh
# Zweite Kopie außer Haus: die abgeholten Sicherungen mit restic versioniert, verschlüsselt und geprüft ablegen
#
# Wozu:      Nach sicherung-abholen-rrsync liegen die Sicherungen auf dem Abholer (PC, Raspberry Pi). Brennt der
#            ab, sind sie wieder weg. restic legt eine weitere Kopie auf einer externen Platte oder bei einem
#            Speicheranbieter (S3, B2, SFTP) ab: verschlüsselt, mit Schnappschüssen über Monate und mit einer
#            Prüfung, ob die Daten im Ziel noch lesbar sind (3-2-1: drei Kopien, zwei Medien, eine außer Haus).
# Ablauf:    1. Repository beim ersten Lauf anlegen (restic init), Passwort aus einer Datei, nie auf der Kommandozeile.
#            2. restic backup <ordner> als neuer Schnappschuss (unveränderte Dateien kosten keinen Platz).
#            3. Aufbewahrung: täglich 14, wöchentlich 8, monatlich 12, danach prune (Platz wirklich freigeben).
#            4. restic check mit einem Teil der Daten (CHECK_SUBSET, Standard 5 %): liest echte Blöcke aus dem
#               Ziel, nicht nur das Inhaltsverzeichnis. Über die Wochen kommt so jeder Block einmal dran.
#            5. Optional PUSH_URL: Uptime Kuma "up" nach Erfolg, "down" bei jedem Abbruch (EXIT-Trap).
# Herkunft:  restic (restic/restic, BSD-2-Clause), Doku: init, backup, forget --keep-* --prune,
#            check --read-data-subset, RESTIC_REPOSITORY / RESTIC_PASSWORD_FILE. Push-Muster wie
#            sicherung-abholen-rrsync. Eigene Datei.
# Braucht:   sh, restic ≥ 0.16 (geprüft mit 0.16.4 aus Ubuntu 24.04), curl nur mit PUSH_URL
# Starten:   einmalig: RESTIC_REPOSITORY=/mnt/usb/restic RESTIC_PASSWORD_FILE=~/.config/restic/pw restic init
#            dann:     RESTIC_REPOSITORY=/mnt/usb/restic RESTIC_PASSWORD_FILE=~/.config/restic/pw \
#                        zweite-kopie-ausser-haus-restic.sh <ordner-mit-sicherungen>
#            S3/B2: RESTIC_REPOSITORY=s3:… plus AWS_ACCESS_KEY_ID/AWS_SECRET_ACCESS_KEY (siehe restic-Doku).
#            Zeitplan: direkt nach dem Abholen (gleicher Timer, zweiter Befehl).
# Geprüft:   ja, am 2026-12-07 mit restic 0.16.4 und lokalem Repository (zweite-kopie-ausser-haus-restic.test.sh):
#            ohne init → Abbruch, zwei Läufe → zwei Schnappschüsse, Wiederherstellung identisch, falsches
#            Passwort → Abbruch mit "down". Nicht mit S3/B2/SFTP und nicht auf einem Pi.
#
# Fallstricke:
#   - Passwort verloren = Kopie verloren. Passwortdatei getrennt aufbewahren (Passwortmanager, Papier im Safe).
#   - Die Sicherungen sind schon mit gpg verschlüsselt: restic kann sie deshalb kaum deduplizieren, jede neue
#     Datei kostet ihren vollen Platz. Aufbewahrung danach wählen.
#   - Zugangsdaten zum Speicheranbieter so beschränken, dass sie nicht löschen dürfen (Object Lock /
#     Append-only), sonst kann ein Angreifer auf dem Abholer auch die Kopie außer Haus löschen. prune läuft
#     dann von einem anderen Rechner mit Lösch-Rechten.
#   - Probe-Wiederherstellung trotzdem regelmäßig von Hand (siehe probe-wiederherstellung-docker): check
#     zeigt nur, dass die Blöcke lesbar sind, nicht, dass der Dump sich einspielen lässt.
set -eu

[ $# -eq 1 ] || { echo "Aufruf: zweite-kopie-ausser-haus-restic.sh <ordner>" >&2; exit 2; }
quelle=$1
[ -d "$quelle" ] || { echo "Ordner fehlt: $quelle" >&2; exit 2; }
: "${RESTIC_REPOSITORY:?RESTIC_REPOSITORY fehlt}"
: "${RESTIC_PASSWORD_FILE:?RESTIC_PASSWORD_FILE fehlt}"
export RESTIC_REPOSITORY RESTIC_PASSWORD_FILE
subset=${CHECK_SUBSET:-5%}

push() {
  [ -n "${PUSH_URL:-}" ] || return 0
  curl -fsS -m 10 -o /dev/null -G "${PUSH_URL%%\?*}" --data-urlencode "status=$1" --data-urlencode "msg=$2" ||
    echo "Hinweis: Push an Uptime Kuma fehlgeschlagen" >&2
}
trap '[ $? -eq 0 ] || push down "restic-Kopie fehlgeschlagen"' EXIT

# 1. Repository muss erreichbar sein und zum Passwort passen. Kein automatisches init: ist die USB-Platte
#    nicht eingehängt, würde sonst still ein neues Repository im leeren Mountpunkt auf der Systemplatte entstehen.
restic cat config >/dev/null || { echo "Repository fehlt, ist nicht eingehängt oder Passwort falsch" >&2; exit 1; }

# 2. Schnappschuss
restic backup --tag sicherungen "$quelle"

# 3. Aufbewahrung
restic forget --tag sicherungen --keep-daily 14 --keep-weekly 8 --keep-monthly 12 --prune

# 4. Stichprobe echter Daten lesen
restic check --read-data-subset "$subset"

push up "restic-Kopie ok"
