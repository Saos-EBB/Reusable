#!/usr/bin/env bash
# Admin-Konto per CLI anlegen, Passwort nie als Argument (Shell-Seite)
#
# Wozu:      Fragt das Passwort verdeckt ab und reicht es als Umgebungsvariable an das eigentliche
#            Skript weiter. So steht es weder in der Shell-History noch in der Prozessliste.
# Ablauf:    1. Mail als einziges Argument prüfen.
#            2. Passwort mit `read -rs` lesen (ohne Echo), zur Kontrolle zweimal.
#            3. Kommando mit `ADMIN_PASSWORD=… befehl` starten: die Variable gilt nur für diesen einen Prozess.
# Herkunft:  eigenes Projekt (privat): dev.sh (cmd_admin), docs/deploy.md (Schritt 7)
# Braucht:   bash >= 4, Node >= 22.18 für das Skript daneben (admin-cli-passwort-aus-umgebung.ts)
# Starten:   ./admin-cli-passwort-aus-umgebung.sh admin@example.com
#            Probelauf ohne Datenbank:  ADMIN_CLI_DRY_RUN=1 ./admin-cli-passwort-aus-umgebung.sh a@example.com
# Geprüft:   ja, am 2026-11-22 mit `bash -n` und dem Probelauf oben (Passwort per stdin eingespeist)
set -euo pipefail

die() { echo "Fehler: $*" >&2; exit 1; }

email=${1:-}
[[ -n $email ]] || die "Aufruf: $0 <mail>"

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# Befehl als Array: Jedes Element bleibt ein Argument, auch wenn der Pfad Leerzeichen oder * enthält.
# Kein frei setzbarer Befehl aus der Umgebung: Wer die Umgebung beeinflusst, bekäme sonst das Passwort.
# Der Probelauf ist fest verdrahtet und zeigt nur die Länge, nie das Passwort.
cmd=(node "$here/admin-cli-passwort-aus-umgebung.ts")
if [[ ${ADMIN_CLI_DRY_RUN:-} == 1 ]]; then
  cmd=(bash -c 'echo "Probelauf: $1 bekäme ein Passwort mit ${#ADMIN_PASSWORD} Zeichen"' _)
fi

# -r: Backslashes nicht deuten (Passwörter enthalten welche), -s: nichts anzeigen, -p: Prompt.
# IFS= davor, sonst schneidet read führende/abschließende Leerzeichen ab.
# Das `echo` danach ist nötig, weil -s auch den Zeilenumbruch der Eingabetaste verschluckt.
IFS= read -rsp "Passwort für $email (mind. 10 Zeichen): " pw; echo >&2
IFS= read -rsp "Wiederholen: " pw2; echo >&2
[[ $pw == "$pw2" ]] || die "Eingaben stimmen nicht überein"
(( ${#pw} >= 10 )) || die "mindestens 10 Zeichen"

# VAR=wert befehl: nur dieser Prozess bekommt die Variable, die Shell selbst nicht (kein export!).
# Falsch wäre:  "${cmd[@]}" "$email" "$pw"     -> Passwort in `ps aux` für alle sichtbar
#               export ADMIN_PASSWORD=$pw       -> bleibt in der Shell und erbt sich weiter
ADMIN_PASSWORD=$pw "${cmd[@]}" "$email"

# Ohne dieses Skript, z. B. im Container:
#    docker compose exec -e ADMIN_PASSWORD backend node dist/cli/set-admin admin@example.com
# `-e NAME` ohne Wert übernimmt die Variable aus der aufrufenden Shell; mit `-e NAME='geheim'` stünde das
# Passwort wieder in argv von docker. Vorher also:  read -rs ADMIN_PASSWORD; export ADMIN_PASSWORD
# Tippt man das Passwort doch einmal direkt in eine Zeile: Leerzeichen an den Zeilenanfang, dann lässt
# bash sie bei HISTCONTROL=ignorespace (oder ignoreboth) aus der History.
