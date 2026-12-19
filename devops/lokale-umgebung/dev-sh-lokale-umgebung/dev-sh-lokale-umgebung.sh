#!/usr/bin/env bash
# Ein Bash-Skript für die ganze lokale Umgebung
#
#   ./dev.sh up        .env anlegen, Postgres + Redis starten, Migrationen, Backend und Frontend starten
#   ./dev.sh down      alles stoppen (Daten bleiben im Docker-Volume)
#   ./dev.sh reset     Datenbank samt Volume löschen (danach: up)
#   ./dev.sh logs      Logs von Backend und Frontend verfolgen
#   ./dev.sh status    was läuft gerade
#   ./dev.sh selftest  prüft die Bausteine ohne Docker (Temp-Ordner, Attrappen-Server auf localhost)
#
# Ports: 4201 Frontend · 4200 Backend · 55432 Postgres · 56379 Redis (alle nur auf 127.0.0.1)
# Logs und PIDs: .dev/
#
# Wozu:      Ein neuer Klon soll mit einem Befehl laufen, und ein zweiter Aufruf darf nichts kaputt
#            machen. Datenbank und Redis kommen aus Docker, die App-Prozesse laufen direkt (schneller
#            Watch-Modus), ihre PIDs und Logs liegen in .dev/.
# Ablauf:    1. ensure_env: .env aus .env.example erzeugen, leere Secrets mit Zufallswerten füllen.
#            2. start_container: vorhandenen Container starten, sonst neu anlegen.
#            3. Auf Postgres warten (pg_isready in einer Schleife), Datenbank bei Bedarf anlegen.
#            4. migrate: SQL-Dateien in Reihenfolge einspielen, Eingespieltes in einer Tabelle merken.
#            5. start_bg: Prozess in eigener Sitzung starten, PID und Log ablegen.
#            6. wait_for: auf die URL warten, aber sofort abbrechen, wenn der Prozess gestorben ist.
#            7. down: ganze Prozessgruppe beenden, Container stoppen.
# Herkunft:  eigenes Projekt (privat): dev.sh
# Braucht:   bash, Docker, openssl, curl, setsid (util-linux); für selftest zusätzlich python3.
#            Erwartet backend/.env.example, backend/migrations/NNN_*.sql, backend/ und frontend/ mit npm.
# Starten:   als dev.sh in die Projektwurzel legen, dann ./dev.sh up
# Geprüft:   ja, am 2026-11-15 mit `bash dev-sh-lokale-umgebung.sh selftest` (ensure_env, start_bg,
#            wait_for, stop_pid, Hilfe-Text). Die Docker-Teile (start_container, start_infra, migrate,
#            reset) liefen nicht: kein Docker-Daemon in der Prüfumgebung.

# -e: Abbruch beim ersten Fehler; -u: Tippfehler in Variablennamen fallen auf; pipefail: eine Pipe
# gilt als fehlgeschlagen, wenn irgendein Glied fehlschlägt, nicht nur das letzte.
set -euo pipefail
# Immer von der Projektwurzel aus arbeiten, egal von wo das Skript aufgerufen wird.
cd "$(dirname "$0")"
ROOT=$PWD
STATE=${STATE:-$ROOT/.dev}
# Eigene Namen und ungewöhnliche Ports: kein Zusammenstoß mit einem lokal installierten Postgres
# (5432) oder mit den Containern eines anderen Projekts.
DB=myapp_dev_db
REDIS=myapp_dev_redis
VOLUME=myapp_dev_pgdata
DB_USER=app
DB_NAME=myapp

die() { echo "Fehler: $*" >&2; exit 1; }
# kill -0 schickt kein Signal, sondern fragt nur, ob es den Prozess gibt. So fällt auch eine alte
# PID-Datei eines längst beendeten Prozesses nicht als "läuft" auf.
running() { [[ -f $1 ]] && kill -0 "$(cat "$1")" 2>/dev/null; }

ensure_env() {
  mkdir -p "$STATE"
  if [[ ! -f backend/.env ]]; then
    echo "== backend/.env anlegen (frische Secrets)"
    # Die Beispiel-Datei hat leere Zeilen `JWT_SECRET=`. Das `$` im Muster trifft nur leere Werte:
    # ein schon ausgefüllter Wert wird nie überschrieben. So hat jeder Klon eigene Secrets und im
    # Repo steht keins.
    # Subshell mit umask 077: die Datei enthält Secrets und soll nur für den Besitzer lesbar sein (600).
    ( umask 077
      sed -e "s/^JWT_SECRET=$/JWT_SECRET=$(openssl rand -hex 32)/" \
          -e "s/^ENCRYPTION_KEY=$/ENCRYPTION_KEY=$(openssl rand -hex 32)/" \
          backend/.env.example > backend/.env )
  fi
}

install_deps() {
  local dir
  for dir in backend frontend; do
    [[ -d $dir/node_modules ]] || (echo "== npm install ($dir)" && cd "$dir" && npm install --no-audit --no-fund)
  done
}

start_container() {
  local name=$1; shift
  # `docker run` mit einem schon vergebenen Namen schlägt fehl. Also: gibt es den Container
  # (auch gestoppt, daher -a), nur starten. grep -x vergleicht die ganze Zeile, sonst träfe
  # "myapp_dev_db" auch "myapp_dev_db2".
  if docker ps -a --format '{{.Names}}' | grep -qx "$name"; then
    docker start "$name" > /dev/null
  else
    docker run -d --name "$name" "$@" > /dev/null
  fi
}

# ON_ERROR_STOP=1: Ohne das macht psql nach einem SQL-Fehler mit der nächsten Anweisung weiter und
# endet mit Status 0; eine halb eingespielte Migration bliebe unbemerkt.
psql_() { docker exec -i "$DB" psql -U "$DB_USER" -v ON_ERROR_STOP=1 -q "$@"; }

start_infra() {
  echo "== Postgres + Redis"
  # 127.0.0.1 vor dem Port: sonst lauscht Docker auf allen Schnittstellen, an der Firewall vorbei,
  # und die Dev-Datenbank mit Standardpasswort ist im ganzen Netz erreichbar.
  start_container "$DB" -p 127.0.0.1:55432:5432 -v "$VOLUME":/var/lib/postgresql/data \
    -e POSTGRES_USER="$DB_USER" -e POSTGRES_PASSWORD=dev-only postgres:16-alpine
  start_container "$REDIS" -p 127.0.0.1:56379:6379 redis:7-alpine
  # Auf Bereitschaft warten statt `sleep 5`: so kurz wie möglich, so lang wie nötig. -h 127.0.0.1
  # prüft den TCP-Port; über den Socket meldet sich Postgres schon während der Initialisierung
  # kurz bereit und startet danach noch einmal neu.
  local ok=
  for _ in $(seq 60); do
    docker exec "$DB" pg_isready -h 127.0.0.1 -U "$DB_USER" -q && { ok=1; break; }
    sleep 1
  done
  [[ -n $ok ]] || die "Postgres startet nicht (docker logs $DB)"
  # CREATE DATABASE kennt kein IF NOT EXISTS, deshalb vorher nachsehen.
  if [[ -z $(psql_ -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname = '$DB_NAME'") ]]; then
    psql_ -d postgres -c "CREATE DATABASE $DB_NAME"
  fi
}

migrate() {
  echo "== Migrationen"
  psql_ -d "$DB_NAME" -c "CREATE TABLE IF NOT EXISTS schema_migrations (file text PRIMARY KEY, applied_at timestamptz DEFAULT now())"
  local f file
  # Das Muster NNN_*.sql sortiert die Dateien und hält alles andere im Ordner heraus. Der Dateiname
  # landet unten direkt im SQL; das ist hier vertretbar, weil er aus dem eigenen Repo stammt.
  # nullglob: ohne passende Datei bleibt das Muster sonst wörtlich stehen und psql scheitert an einer
  # Datei, die es nicht gibt. So läuft die Schleife dann gar nicht.
  shopt -s nullglob
  for f in backend/migrations/[0-9][0-9][0-9]_*.sql; do
    file=$(basename "$f")
    [[ -n $(psql_ -d "$DB_NAME" -tAc "SELECT 1 FROM schema_migrations WHERE file = '$file'") ]] && continue
    echo "   $file"
    # -1: Datei in einer Transaktion. Bricht sie ab, bleibt nichts Halbes zurück und der Eintrag
    # in schema_migrations fehlt, also läuft sie beim nächsten Mal noch einmal.
    psql_ -1 -d "$DB_NAME" < "$f" > /dev/null
    psql_ -d "$DB_NAME" -c "INSERT INTO schema_migrations (file) VALUES ('$file')"
  done
  shopt -u nullglob
}

# start_bg <name> <verzeichnis> <befehl...>
start_bg() {
  local name=$1 dir=$2; shift 2
  if running "$STATE/$name.pid"; then echo "   $name läuft schon"; return; fi
  # setsid: eigene Sitzung und damit eigene Prozessgruppe, deren Nummer gleich der PID ist. Watcher
  #         wie `nest start --watch` oder `npx` starten Kindprozesse; über die Gruppe erwischt
  #         stop_pid später alle, statt verwaiste Kinder auf dem Port zurückzulassen.
  # nohup:  überlebt das Schließen des Terminals.
  # exec:   ersetzt die Subshell, damit $! die PID des Prozesses selbst ist und nicht die einer
  #         Zwischen-Shell. (setsid forkt nur, wenn der Aufrufer schon Gruppenführer ist; das ist
  #         eine Hintergrund-Subshell in einem Skript nicht.)
  (cd "$dir" && exec setsid nohup "$@" > "$STATE/$name.log" 2>&1) &
  echo $! > "$STATE/$name.pid"
}

# wait_for <name> <url>
wait_for() {
  local name=$1 url=$2
  for _ in $(seq 120); do
    curl -s -o /dev/null "$url" && return
    # Der wichtige Teil: Ist der Prozess tot (Syntaxfehler, Port belegt), sofort mit Hinweis auf das
    # Log abbrechen, statt zwei Minuten bis zum Timeout zu warten.
    running "$STATE/$name.pid" || die "$name abgestürzt, siehe $STATE/$name.log"
    sleep 1
  done
  die "$name antwortet nicht, siehe $STATE/$name.log"
}

stop_pid() {
  if running "$1"; then
    # Minus vor der PID = ganze Prozessgruppe. `--` beendet die Optionen, sonst läse kill die
    # negative Zahl als Signalnummer. Fallback auf die einzelne PID, falls es keine Gruppe gibt.
    kill -- -"$(cat "$1")" 2>/dev/null || kill "$(cat "$1")"
    echo "   $2 gestoppt"
  fi
  rm -f "$1"
}

cmd_up() {
  ensure_env
  install_deps
  start_infra
  migrate
  echo "== Backend :4200"
  start_bg backend backend npm run start:dev
  wait_for backend http://127.0.0.1:4200/health
  echo "== Frontend :4201"
  start_bg frontend frontend npm run dev -- -p 4201
  wait_for frontend http://127.0.0.1:4201/
  echo
  echo "Fertig: http://localhost:4201"
}

cmd_down() {
  stop_pid "$STATE/frontend.pid" Frontend
  stop_pid "$STATE/backend.pid" Backend
  # `|| true`: down soll auch dann sauber enden, wenn die Container gar nicht laufen.
  docker stop "$REDIS" "$DB" > /dev/null 2>&1 || true
  echo "   Container gestoppt (Daten bleiben in $VOLUME)"
}

cmd_reset() {
  cmd_down
  docker rm "$DB" > /dev/null 2>&1 || true
  docker volume rm "$VOLUME" > /dev/null 2>&1 || true
  echo "   Datenbank gelöscht, ./dev.sh up setzt alles neu auf"
}

cmd_status() {
  local n
  for n in backend frontend; do
    if running "$STATE/$n.pid"; then echo "$n: läuft"; else echo "$n: aus"; fi
  done
  docker ps --filter name=myapp_dev_ --format '{{.Names}}: {{.Status}}'
}

# Hilfe = die Zeilen 4 bis 12 dieses Kopfkommentars, ohne das führende "# ". Die Beschreibung steht
# damit nur einmal. Fallstrick: verschiebt man den Kopf, muss der Zeilenbereich mit.
usage() { sed -n '4,12p' "$0" | sed 's/^# \{0,1\}//'; }

cmd_selftest() {
  local script=$ROOT/$(basename "$0") tmp port=47811
  tmp=$(mktemp -d)
  # Doppelte Anführungszeichen: $tmp wird JETZT eingesetzt. Der Trap läuft erst beim Skriptende,
  # dann gibt es die lokale Variable nicht mehr (unter `set -u` ein Fehler).
  trap "stop_pid '$tmp/.dev/api.pid' api > /dev/null 2>&1; rm -rf '$tmp'" EXIT
  cd "$tmp"
  STATE=$tmp/.dev

  # ensure_env: leere Secrets werden gefüllt, vorhandene Werte und ein zweiter Lauf ändern nichts
  mkdir backend
  printf 'PORT=4200\nJWT_SECRET=\nENCRYPTION_KEY=\nOTHER_SECRET=keep\n' > backend/.env.example
  ensure_env > /dev/null
  grep -qE '^JWT_SECRET=[0-9a-f]{64}$' backend/.env || die "selftest: JWT_SECRET nicht gesetzt"
  grep -qx 'OTHER_SECRET=keep' backend/.env || die "selftest: fremde Zeile verändert"
  [[ $(stat -c %a backend/.env) == 600 ]] || die "selftest: backend/.env nicht 600"
  [[ $(grep '^JWT_SECRET' backend/.env) != $(grep '^ENCRYPTION_KEY' backend/.env | sed 's/ENCRYPTION_KEY/JWT_SECRET/') ]] \
    || die "selftest: beide Secrets gleich"
  local before; before=$(cat backend/.env)
  ensure_env > /dev/null
  [[ $before == "$(cat backend/.env)" ]] || die "selftest: zweiter Lauf hat .env überschrieben"

  # start_bg + wait_for: Server mit einem Kindprozess, wie ein Watcher
  start_bg api . bash -c "sleep 300 & exec python3 -m http.server $port --bind 127.0.0.1"
  wait_for api "http://127.0.0.1:$port/"
  local pid; pid=$(cat "$STATE/api.pid")
  [[ $(ps -o pgid= -p "$pid" | tr -d ' ') == "$pid" ]] || die "selftest: PID ist nicht Gruppenführer"
  [[ $(pgrep -g "$pid" | wc -l) -eq 2 ]] || die "selftest: erwartet Server + Kind in der Gruppe"
  [[ $(start_bg api . true) == *"läuft schon"* ]] || die "selftest: doppelter Start nicht erkannt"

  # stop_pid: die ganze Gruppe ist weg, auch das Kind
  stop_pid "$STATE/api.pid" api > /dev/null
  sleep 0.3
  # Beendete Prozesse bleiben als Zombie (Zustand Z) in der Liste, bis ihr Elternprozess sie abholt;
  # im Test ist das dieses Skript selbst. Deshalb nur nach noch lebenden Zuständen fragen.
  [[ -z $(pgrep -g "$pid" --runstates R,S,D,T || true) ]] || die "selftest: Prozessgruppe lebt noch"
  [[ ! -f $STATE/api.pid ]] || die "selftest: PID-Datei nicht entfernt"

  # wait_for bricht früh ab, wenn der Prozess stirbt (Subshell, weil die den Skriptlauf beendet)
  start_bg broken . bash -c 'echo boom >&2; exit 1'
  local start=$SECONDS out
  out=$( (wait_for broken "http://127.0.0.1:$port/") 2>&1) && die "selftest: wait_for hätte scheitern müssen"
  [[ $out == *"abgestürzt"* && $((SECONDS - start)) -lt 5 ]] || die "selftest: kein früher Abbruch ($out)"
  grep -q boom "$STATE/broken.log" || die "selftest: Log fehlt"

  # Hilfe-Text kommt aus dem Kopfkommentar
  [[ $(bash "$script" 2> /dev/null | head -1) == "  ./dev.sh up "* ]] || die "selftest: Hilfe-Text passt nicht"
  [[ $(bash "$script" 2> /dev/null | wc -l) -eq 9 ]] || die "selftest: Hilfe-Text hat falsche Länge"
  echo "selftest ok"
}

case "${1:-}" in
  up)       cmd_up ;;
  down)     cmd_down ;;
  reset)    cmd_reset ;;
  logs)     tail -n 30 -F "$STATE"/backend.log "$STATE"/frontend.log ;;
  status)   cmd_status ;;
  selftest) cmd_selftest ;;
  # Unbekannter oder fehlender Unterbefehl: Hilfe zeigen und mit Fehler enden.
  *)        usage; exit 1 ;;
esac
