#!/bin/sh
# Entrypoint: auf die Datenbank warten, dann den eigentlichen Befehl per exec starten
#
# Wozu:      Ein Image, viele Befehle (Webserver, WebSocket-Server, Job-Runner): der Entrypoint erledigt
#            einmal, was alle brauchen, und übergibt dann an den Befehl aus `command:` bzw. `CMD`.
#            Hier: warten, bis die Datenbank der Anwendung wirklich Verbindungen annimmt.
# Ablauf:    1. In einer Schleife eine echte Verbindung mit den Zugangsdaten der Anwendung versuchen.
#            2. Gelingt sie, `exec "$@"`: der Befehl ersetzt die Shell und wird PID 1.
#            3. Nach einer Obergrenze aufgeben und mit Fehler enden (Docker startet dann neu oder man sieht es).
# Herkunft:  eigenes Projekt (privat): backend/entrypoint.sh (dazu backend/Dockerfile, docker-compose.yml)
# Braucht:   POSIX-sh, Python 3 mit psycopg 3 (geprüft mit Python 3.13, psycopg 3.3, PostgreSQL 16).
#            Variablen DB_NAME, DB_USER, DB_PASSWORD, DB_HOST, DB_PORT; optional DB_WAIT_SECONDS (60).
# Starten:   Im Dockerfile:   ENTRYPOINT ["/app/entrypoint.sh"]
#                             CMD ["gunicorn", "config.wsgi:application", "--bind", "0.0.0.0:8000"]
#            Von Hand:        DB_NAME=app DB_USER=app DB_HOST=localhost ./compose-web-ws-jobs-tools.sh echo ok
# Geprüft:   ja, am 2026-11-15 gegen lokales PostgreSQL 16: erreichbare Datenbank → Befehl läuft als
#            derselbe Prozess weiter (gleiche PID wie das Skript); nicht vorhandene Datenbank mit
#            DB_WAIT_SECONDS=3 → Exit-Code 1 mit Meldung; Passwort mit Anführungszeichen stört nicht.
#            Im Container nicht gelaufen (kein Docker-Daemon).
#
# Fallstricke:
#   - `exec "$@"` ist die wichtigste Zeile. Ohne exec bleibt die Shell PID 1, der Server ist ihr Kind und
#     bekommt das SIGTERM von `docker stop` nie: kein sauberes Herunterfahren, nach 10 s SIGKILL.
#   - `"$@"` in Anführungszeichen, sonst zerfallen Argumente mit Leerzeichen.
#   - Zugangsdaten nicht in den Python-Quelltext einsetzen (so im Original: password='$DB_PASSWORD').
#     Ein Passwort mit ' bricht den Code oder wird ausgeführt. Python liest sie hier selbst aus os.environ.
#   - Warum nicht einfach `depends_on: service_healthy`? Der Healthcheck prüft den Server. Ob die Datenbank
#     und die Rolle der Anwendung schon existieren, zeigt erst eine echte Anmeldung. Umgekehrt darf ein
#     Dienst, der diese Datenbank erst anlegt (Admin-Werkzeuge), diesen Entrypoint nicht benutzen: in
#     Compose mit `entrypoint: []` abschalten.
#   - Eine Endlosschleife versteckt Tippfehler in den Zugangsdaten als "wartet noch". Darum Obergrenze
#     und beim Aufgeben die letzte Fehlermeldung zeigen.
#   - Das Warten schützt nur den Start. Bricht die Datenbank später weg, muss die Anwendung selbst neu
#     verbinden.
#   - Die Datei braucht das Ausführungsrecht im Image (`chmod +x` vor dem COPY oder `RUN chmod +x`) und
#     Unix-Zeilenenden, sonst meldet Docker nur "no such file or directory".
set -eu

deadline=$(( $(date +%s) + ${DB_WAIT_SECONDS:-60} ))

try_connect() {
    # connect_timeout: ein nicht erreichbarer Host soll den Versuch nicht minutenlang aufhalten.
    python3 -c '
import os, psycopg
psycopg.connect(
    dbname=os.environ["DB_NAME"], user=os.environ["DB_USER"], password=os.environ.get("DB_PASSWORD", ""),
    host=os.environ.get("DB_HOST", "localhost"), port=os.environ.get("DB_PORT", "5432"), connect_timeout=3,
).close()
'
}

# Fehlertext des letzten Versuchs aufheben, aber erst beim Aufgeben zeigen.
until last_error=$(try_connect 2>&1); do
    if [ "$(date +%s)" -ge "$deadline" ]; then
        echo "Database not reachable, giving up:" >&2
        echo "$last_error" | tail -n 1 >&2
        exit 1
    fi
    echo "Waiting for database..."
    sleep 2
done

exec "$@"
