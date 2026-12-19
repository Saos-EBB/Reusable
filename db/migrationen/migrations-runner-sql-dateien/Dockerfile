# Eigener Migrations-Runner für nummerierte SQL-Dateien: wie er in den Containerstart kommt
# Wozu:      Zwei Wege, das Schema ohne Handarbeit in die Datenbank zu bekommen:
#            (a) Stufe `app`: Das Anwendungs-Image bringt migrations/ mit und spielt Fehlendes bei JEDEM
#                Start ein, bevor die Anwendung hochfährt. Neue Migrationen kommen so mit dem Deploy.
#            (b) Stufe `db`: Ein Postgres-Image mit den Dateien in /docker-entrypoint-initdb.d/. Das läuft
#                genau EINMAL, nur auf leerem Volume. Gut für "frische Umgebung ist sofort benutzbar",
#                aber kein Ersatz für (a): eine bestehende Datenbank bekommt darüber nie etwas Neues.
# Ablauf:    app: 1. Bauen (TypeScript → dist). 2. Schlankes Laufzeit-Image mit dist/ und migrations/.
#                 3. CMD: Runner, bei Erfolg (&&) die Anwendung.
#            db:  1. SQL-Dateien nach /docker-entrypoint-initdb.d/ kopieren. 2. Der Entrypoint des
#                 Postgres-Images führt sie beim ersten Start in Namensreihenfolge aus.
# Herkunft:  eigenes Projekt (privat): backend/Dockerfile (CMD migrate && main), deploy/compose.yml (Worker überschreibt den Befehl);
#            YourBrand: backend/db/Dockerfile (initdb.d)
# Braucht:   Docker. Im Build-Kontext: package.json, package-lock.json, tsconfig.json, src/ (mit src/cli/migrate.ts,
#            siehe migrations-runner-sql-dateien.cli-lock.ts) und migrations/NNN_*.sql.
# Starten:   docker build --target app -t demo-app .   &&   docker build --target db -t demo-db .
# Geprüft:   ja, am 2026-11-25 mit Docker: beide Ziele (`app`, `db`) bauen; zwei `app`-Container gleichzeitig gegen
#            ein `db`-Image: der eine meldet "applied: 001_a.sql, 002_b.sql", der andere "up to date", beide danach "main".

# ---------------------------------------------------------------- Bauen
FROM node:22-alpine AS build
WORKDIR /app
# Erst nur die Paketlisten kopieren: die npm-ci-Schicht bleibt im Cache, solange sich nur Code ändert.
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json ./
COPY src ./src
RUN npx tsc -p tsconfig.json

# ---------------------------------------------------------------- (b) Datenbank-Image für frische Umgebungen
FROM postgres:16 AS db
# Ausgeführt werden *.sql und *.sh in Namensreihenfolge, einmalig, nur wenn das Datenverzeichnis leer ist.
# Ein vorhandenes Volume bleibt unberührt, bis man es löscht (docker compose down -v).
# Der Ordner als Ganzes: einzelne COPY-Zeilen pro Datei vergisst man bei der nächsten Migration.
# Trotzdem alle Dateien idempotent halten, weil derselbe Ordner auch über den Runner (a) läuft.
COPY migrations/ /docker-entrypoint-initdb.d/

# ---------------------------------------------------------------- (a) Anwendung, migriert bei jedem Start
FROM node:22-alpine AS app
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY --from=build /app/dist ./dist
# Die SQL-Dateien gehören ins Image: Code und passendes Schema werden so immer zusammen ausgeliefert.
COPY migrations ./migrations
USER node
EXPOSE 3000
# `&&`: Scheitert die Migration (Exit-Code 1), startet die Anwendung nicht und der Container fällt
# sichtbar um, statt mit halbem Schema Anfragen anzunehmen.
# Starten mehrere Container aus diesem Image gleichzeitig, sorgt der Advisory-Lock im Runner dafür,
# dass nur einer einspielt. Ein Worker aus demselben Image überschreibt nur den zweiten Teil:
#   command: ["sh", "-c", "node dist/cli/migrate.js migrations && node dist/worker.js"]
CMD ["sh", "-c", "node dist/cli/migrate.js migrations && node dist/main.js"]
