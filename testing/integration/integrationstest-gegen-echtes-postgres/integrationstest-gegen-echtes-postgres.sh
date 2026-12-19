#!/usr/bin/env bash
# Integrations- und Nebenläufigkeitstests gegen echtes Postgres: frische Test-DB anlegen und Tests starten
#
# Wozu:      Die Integrationstests daneben (*.ablauf.ts, *.parallel.ts) laufen nur, wenn IT_DB gesetzt
#            ist. Dieses Skript ist der eine Befehl dafür: Test-DB wegwerfen, neu anlegen, Schema
#            einspielen, Tests mit gesetztem Schalter starten. So beginnt jeder Lauf im selben Zustand.
# Ablauf:    1. DROP DATABASE … WITH (FORCE) und CREATE DATABASE (über die Wartungs-DB `postgres`).
#            2. Alle Migrationen der Reihe nach einspielen (hier: ein Schema im Heredoc).
#            3. Tests mit IT_DB=<name> starten, nacheinander statt parallel.
#            4. Test-DB wieder löschen (KEEP_DB=1 lässt sie zum Nachsehen stehen).
# Herkunft:  eigenes Projekt (privat): dev.sh (cmd_test)
# Braucht:   bash, psql + PostgreSQL ≥ 13 (für WITH (FORCE); geprüft mit 16), Node 22, Paket pg 8.
#            Verbindung über die üblichen PG*-Variablen (PGHOST, PGPORT, PGUSER, PGPASSWORD).
# Starten:   ./integrationstest-gegen-echtes-postgres.sh
# Geprüft:   ja, am 2026-11-16 mit PGHOST=/var/run/postgresql PGUSER=root ./integrationstest-gegen-echtes-postgres.sh
#            (Paket pg im Ordner installiert; 5 Tests grün, Test-DB danach gelöscht)
set -euo pipefail
cd "$(dirname "$0")"

# Eigener Name nur für Tests. Nie die Entwicklungs-DB nehmen: sie wird gleich gelöscht.
TEST_DB=${TEST_DB:-ref_27_testing_integrationstest}
case "$TEST_DB" in
  *test*) ;;
  *) echo "TEST_DB muss 'test' im Namen tragen (Schutz vor DROP auf der falschen DB)" >&2; exit 2 ;;
esac

# WITH (FORCE) trennt hängengebliebene Verbindungen eines abgebrochenen Laufs. Ohne das scheitert
# DROP mit "database is being accessed by other users". DROP/CREATE DATABASE geht nicht in einer
# Transaktion, deshalb zwei -c statt einer Datei mit BEGIN.
psql -X -q -v ON_ERROR_STOP=1 -d postgres \
  -c "DROP DATABASE IF EXISTS \"$TEST_DB\" WITH (FORCE)" \
  -c "CREATE DATABASE \"$TEST_DB\""

# Im Projekt: for f in migrations/[0-9][0-9][0-9]_*.sql; do psql … <"$f"; done
# Der Glob sortiert alphabetisch, deshalb dreistellige Nummern mit führenden Nullen.
# ON_ERROR_STOP=1, sonst läuft psql nach einem Fehler weiter und meldet trotzdem Exit 0.
psql -X -q -v ON_ERROR_STOP=1 -d "$TEST_DB" <<'SQL'
CREATE TABLE products (
  id    serial PRIMARY KEY,
  title text NOT NULL,
  stock int  CHECK (stock IS NULL OR stock >= 0)   -- NULL = unbegrenzt
);
CREATE TABLE orders (
  id             serial PRIMARY KEY,
  product_id     int  NOT NULL REFERENCES products(id),
  buyer_email    text NOT NULL,
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  reject_reason  text,
  payment_ref    text,
  -- Geschäftsregel in der DB: Ablehnung braucht einen Grund
  CONSTRAINT reject_needs_reason CHECK (status <> 'rejected' OR reject_reason IS NOT NULL)
);
CREATE TABLE order_events (
  id       serial PRIMARY KEY,
  order_id int  NOT NULL REFERENCES orders(id),
  type     text NOT NULL
);
CREATE TABLE users (id serial PRIMARY KEY, name text NOT NULL);
CREATE TABLE wallets (
  user_id int PRIMARY KEY REFERENCES users(id),
  balance int NOT NULL CHECK (balance >= 0)
);
CREATE TABLE wallet_entries (
  id      serial PRIMARY KEY,
  user_id int  NOT NULL REFERENCES users(id),
  type    text NOT NULL,
  amount  int  NOT NULL
);
SQL

status=0
# --test-concurrency=1: die Dateien teilen sich eine DB, also nacheinander (bei Jest: --runInBand).
IT_DB="$TEST_DB" node --test --test-concurrency=1 \
  integrationstest-gegen-echtes-postgres.ablauf.ts \
  integrationstest-gegen-echtes-postgres.parallel.ts || status=$?

if [ "${KEEP_DB:-0}" != 1 ]; then
  psql -X -q -d postgres -c "DROP DATABASE IF EXISTS \"$TEST_DB\" WITH (FORCE)"
fi
exit "$status"
