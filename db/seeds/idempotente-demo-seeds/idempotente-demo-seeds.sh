#!/bin/sh
# Demo-Daten per YAML, idempotente Seeds und "Alter" der Daten nachstellen: der Container-Entrypoint
# Wozu:      Bei jedem Containerstart laufen alle Seeds in fester Reihenfolge, danach startet die Anwendung.
#            Weil jeder Schritt Vorhandenes überspringt, ist das auf einem befüllten Volume ein No-op und
#            auf einem leeren Volume der komplette Aufbau. Kein "wurde schon geseedet?"-Merker nötig.
# Ablauf:    1. schema     (im echten Projekt: Migrationen)
#            2. users      zuerst, alles Weitere verweist auf sie
#            3. relations  braucht die User aus 2
#            4. extra      Menge über SEED_USERS, ohne Variable passiert nichts
#            5. backdate   IMMER zuletzt: es verschiebt Zeitstempel, die die Schritte davor mit "jetzt" anlegen
#            6. exec "$@"  die eigentliche Anwendung
# Herkunft:  YourBrand: backend/docker-entrypoint.sh
# Braucht:   sh, Node 22, idempotente-demo-seeds.ts und .yml im selben Ordner, PostgreSQL über PG*-Variablen.
# Starten:   SEED_USERS=20 SEED_AGE_DAYS=30 PGDATABASE=ref_demo ./idempotente-demo-seeds.sh node dist/main.js
#            Im Dockerfile: ENTRYPOINT ["./idempotente-demo-seeds.sh"]  und  CMD ["node", "dist/main.js"]
# Geprüft:   ja, am 2026-11-15 zweimal hintereinander mit SEED_USERS=3 SEED_AGE_DAYS=10 PGDATABASE=<eigene DB>
#            sh idempotente-demo-seeds.sh echo started (zweiter Lauf: überall "0 created")

# Ein fehlgeschlagener Seed stoppt den Start. Sonst liefe die Anwendung mit halben Demo-Daten los
# und der nächste Schritt arbeitete auf einer Grundlage, die es nicht gibt.
set -eu

# Pfad des Skripts, nicht das aktuelle Verzeichnis: der Entrypoint wird von überall aufgerufen.
here=$(dirname "$0")
seed() { node "$here/idempotente-demo-seeds.ts" "$1"; }

seed schema
seed users
seed relations      # nach users: löst Nicknames in IDs auf
seed extra          # nach users, vor allem, was "für alle User" etwas anlegt
seed backdate       # zuletzt, siehe oben

# exec ersetzt die Shell durch die Anwendung: sie wird PID 1 und bekommt SIGTERM von `docker stop`
# direkt. Ohne exec bliebe die Shell davor und die Anwendung würde nach 10 Sekunden hart beendet.
exec "$@"
