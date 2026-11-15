#!/bin/sh
# Entrypoint für das dev-Ziel: erst Seeds, dann den Server per exec starten
#
# Wozu:      Ein Dev-/Demo-Container soll bei jedem Start einen bekannten Datenstand haben und danach
#            den Server so starten, dass `docker stop` ihn sauber beendet.
# Ablauf:    1. `set -eu`: Der erste fehlgeschlagene Seed bricht den Start ab.
#            2. Seeds in fester Reihenfolge ausführen (Stammdaten vor Daten, die darauf verweisen).
#            3. `exec`: Die Shell wird durch den Serverprozess ersetzt, er bekommt PID 1 und die Signale.
# Herkunft:  YourBrand: backend/docker-entrypoint.sh (gehört zu Dockerfile.dev-und-prod, dort als
#            docker-entrypoint.sh ins Image kopiert)
# Braucht:   sh (POSIX), node und npm im Image; Seed-Skripte unter dist/seeds/ bzw. per ts-node.
# Starten:   im Dockerfile: CMD ["sh", "./docker-entrypoint.sh"]
#            Eigener Startbefehl statt des Defaults: sh ./docker-entrypoint.sh node dist/main
# Geprüft:   ja, am 2026-11-15 mit `sh dockerfile-nestjs-mehrstufig.sh` in einem Temp-Ordner mit
#            Attrappen für node und npm im PATH (Reihenfolge, Abbruch bei Seed-Fehler, SKIP_SEEDS,
#            exec behält die PID). Nicht im Container geprüft: kein Docker-Daemon.
set -eu

run_seed() {
  echo "seed: $1"
  node "dist/seeds/$1.js"
}

# Jeder Seed muss idempotent sein (vorhandene Datensätze überspringen), denn der Container startet oft
# auf einem Volume, das schon Daten hat. Ausnahme ist der Reset ganz vorn: er räumt bewusst auf.
# Dieses Skript gehört deshalb NIE in ein Produktions-Image.
if [ "${SKIP_SEEDS:-false}" != "true" ]; then
  run_seed reset-demo        # zurück auf den kuratierten Ausgangszustand
  run_seed reference-data    # Stammdaten zuerst: spätere Seeds schlagen darin nach
  run_seed demo-users
  run_seed backdate          # zuletzt: verschiebt Zeitstempel aller vorher mit NOW() angelegten Zeilen
fi

# Ohne Argumente den Dev-Server starten, sonst den übergebenen Befehl (Compose `command:`).
[ "$#" -gt 0 ] || set -- npm run start:dev

# exec ist der Kniff: Ohne exec bliebe diese Shell PID 1 und der Server ein Kind. `docker stop` schickt
# SIGTERM nur an PID 1; die Shell reicht es nicht weiter, Docker wartet 10 s und tötet dann hart.
exec "$@"
