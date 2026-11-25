#!/usr/bin/env bash
# Docker Compose: geteilte Infrastruktur plus ein Compose-Projekt pro Mandant (Steuerskript)
#
# Wozu:      Niemand soll `docker compose` für einen Mandanten von Hand aufrufen müssen: Projektname, zwei
#            Env-Dateien, freie Ports und eigene Secrets sind zu viele Stellen für Tippfehler. Das Skript
#            macht daraus `up <slug>`, `down <slug>`, `ls`.
# Ablauf:    1. Slug prüfen (Ordner tenants/<slug>/ muss existieren, "default" ist der Standard-Stack).
#            2. Beim ersten `up`: tenants/<slug>/.env anlegen: nächstes freies Portpaar und frisch erzeugte
#               Secrets. Existiert die Datei, bleibt sie unangetastet.
#            3. Geteilte Infra mit `up -d --wait` sicherstellen, den Einmal-Container getrennt ohne `--wait`.
#            4. Mandanten-Stack starten: `docker compose -f compose.tenant.yml --env-file .env
#               --env-file tenants/<slug>/.env up -d --build`.
# Herkunft:  YourBrand: scripts/tenant.sh (dazu scripts/demo.sh, tenants/README.md)
# Braucht:   bash, openssl, Docker Compose v2; die beiden Compose-Dateien aus der gleichnamigen .yml
# Starten:   ./compose-geteilte-infra-plus-mandanten-stacks.sh up acme      (down acme | ls | selftest)
# Geprüft:   ja, am 2026-11-15 mit `bash compose-geteilte-infra-plus-mandanten-stacks.sh selftest`
#            (Portvergabe, Secrets, kein Überschreiben, Slug-Prüfung); `bash -n` ist sauber. Die Compose-Dateien,
#            die `up`/`down` aufrufen, liefen am 2026-11-25 echt (siehe .yml).
#
# Fallstricke:
#   - Einmal erzeugte Schlüssel nie überschreiben. Hängen Daten daran (verschlüsselte Felder, gehashte
#     Mailadressen mit Salt), sind sie nach einem neuen Schlüssel nicht mehr lesbar. Darum: Datei da → nichts tun.
#   - Mehrere `--env-file` gelten nur für die ${…}-Ersetzung in der Compose-Datei; die spätere Datei gewinnt.
#     In den Container kommen die Werte nur über `environment:` oder einen Mount.
#   - `set -e` und Befehlsersetzung: `x=$(func) || exit 1` schreiben. Ein `exit` in der Funktion beendet
#     nur die Subshell der Ersetzung, nicht das Skript.
#   - `grep` ohne Treffer endet mit 1; unter `set -o pipefail` reißt das die Zuweisung und mit `set -e`
#     das Skript ab. Darum `|| true` in env_value.
#   - Der Slug landet in Pfaden und im Projektnamen: nur Kleinbuchstaben, Ziffern, Bindestrich zulassen.
#   - Portvergabe über "höchster vergebener Port + 10" ist nicht nebenläufig sicher und prüft nicht, ob der
#     Port auf dem Rechner frei ist. Für ein lokales Werkzeug reicht das.
set -euo pipefail

ROOT=${TENANT_ROOT:-$(cd "$(dirname "$0")" && pwd)} # Ordner mit compose.yml, .env und tenants/
INFRA_SERVICES=(db redis minio)

die() { echo "Fehler: $*" >&2; exit 1; }

# env_value <datei> <schlüssel>: Wert aus einer KEY=VALUE-Datei, leer wenn nicht vorhanden.
env_value() { grep -E "^$2=" "$1" | cut -d= -f2- || true; }

check_slug() {
  [[ "${1:-}" =~ ^[a-z0-9][a-z0-9-]*$ ]] || die "Slug angeben (Kleinbuchstaben, Ziffern, Bindestrich)"
  [[ "$1" != default ]] || die "'default' ist der Standard-Stack: docker compose up"
  [[ -d "$ROOT/tenants/$1" ]] || die "tenants/$1/ fehlt"
}

# Nächstes freies Portpaar: 3010/3011, 3020/3021, ... (3000/3001 gehören dem Standard-Stack)
next_port_base() {
  local max=3000 port file
  for file in "$ROOT"/tenants/*/.env; do
    [[ -f "$file" ]] || continue # kein Treffer: das Muster bleibt wörtlich stehen
    port=$(env_value "$file" BACKEND_PORT)
    if [[ "$port" =~ ^[0-9]+$ ]] && (( port > max )); then max=$port; fi
  done
  echo $(( (max / 10 + 1) * 10 ))
}

ensure_env() {
  local slug=$1 file="$ROOT/tenants/$1/.env" base
  [[ -f "$file" ]] && return 0 # nie überschreiben, siehe Fallstricke
  base=$(next_port_base)
  # umask: die Datei enthält Secrets und soll nur für den Besitzer lesbar sein.
  (
    umask 077
    cat > "$file" <<EOF
TENANT_SLUG=$slug
BACKEND_PORT=$base
FRONTEND_PORT=$((base + 1))
JWT_SECRET=$(openssl rand -hex 32)
APP_ENCRYPTION_KEY=$(openssl rand -hex 32)
TENANT_DB_PASSWORD=$(openssl rand -hex 24)
TENANT_S3_SECRET=$(openssl rand -hex 24)
EOF
  )
  echo "tenants/$slug/.env angelegt (Ports $base/$((base + 1)), eigene Secrets)"
}

# Alle compose-Aufrufe eines Mandanten gehen hier durch, damit Datei und Env-Dateien immer gleich sind.
# Der Projektname steht in der Compose-Datei selbst (name: tenant-${TENANT_SLUG}).
tenant_compose() {
  local slug=$1; shift
  docker compose --project-directory "$ROOT" -f "$ROOT/compose.tenant.yml" \
    --env-file "$ROOT/.env" --env-file "$ROOT/tenants/$slug/.env" "$@"
}

cmd_up() {
  check_slug "${1:-}"
  [[ -f "$ROOT/.env" ]] || die ".env mit den geteilten Zugangsdaten fehlt"
  # Dauerläufer: warten, bis sie gesund sind. Einmal-Container getrennt, weil --wait dessen Ende
  # (auch mit Exit-Code 0) als Fehlschlag wertet.
  docker compose --project-directory "$ROOT" up -d --wait "${INFRA_SERVICES[@]}"
  docker compose --project-directory "$ROOT" up -d minio-init
  ensure_env "$1"
  tenant_compose "$1" up -d --build
  cmd_ls
}

cmd_down() {
  check_slug "${1:-}"
  [[ -f "$ROOT/tenants/$1/.env" ]] || die "$1 wurde nie gestartet"
  tenant_compose "$1" down # ohne -v: die Daten liegen ohnehin in der geteilten Infra
}

cmd_ls() {
  local file slug
  printf '%-16s %-26s %s\n' MANDANT FRONTEND BACKEND
  for file in "$ROOT"/tenants/*/.env; do
    [[ -f "$file" ]] || continue
    slug=$(basename "$(dirname "$file")")
    printf '%-16s %-26s %s\n' "$slug" \
      "http://localhost:$(env_value "$file" FRONTEND_PORT)" "http://localhost:$(env_value "$file" BACKEND_PORT)"
  done
}

# Demo ohne Docker: prüft die Teile, die Schaden anrichten können (Ports, Secrets, Überschreiben).
cmd_selftest() {
  local tmp before
  tmp=$(mktemp -d)
  # Doppelte Anführungszeichen: den Pfad JETZT einsetzen. Beim EXIT ist die lokale Variable schon weg.
  trap "rm -rf '$tmp'" EXIT
  ROOT=$tmp
  mkdir -p "$tmp/tenants/acme" "$tmp/tenants/globex"

  ensure_env acme >/dev/null
  ensure_env globex >/dev/null
  [[ $(env_value "$tmp/tenants/acme/.env" BACKEND_PORT) == 3010 ]] || die "selftest: Port acme"
  [[ $(env_value "$tmp/tenants/globex/.env" FRONTEND_PORT) == 3021 ]] || die "selftest: Port globex"
  [[ $(env_value "$tmp/tenants/acme/.env" JWT_SECRET) =~ ^[0-9a-f]{64}$ ]] || die "selftest: Secret"
  [[ $(env_value "$tmp/tenants/acme/.env" JWT_SECRET) != $(env_value "$tmp/tenants/globex/.env" JWT_SECRET) ]] \
    || die "selftest: Secrets gleich"
  [[ $(stat -c %a "$tmp/tenants/acme/.env" 2>/dev/null || stat -f %Lp "$tmp/tenants/acme/.env") == 600 ]] \
    || die "selftest: Dateirechte"
  [[ -z $(env_value "$tmp/tenants/acme/.env" NOT_THERE) ]] || die "selftest: fehlender Schlüssel"

  before=$(cat "$tmp/tenants/acme/.env")
  ensure_env acme
  [[ "$before" == "$(cat "$tmp/tenants/acme/.env")" ]] || die "selftest: Datei wurde überschrieben"

  # die() beendet hier nur die Subshell; ihr Exit-Code zeigt, dass die Prüfung gegriffen hat.
  for bad in default "../etc" "Acme" missing ""; do
    if (check_slug "$bad") 2>/dev/null; then die "selftest: Slug '$bad' wurde akzeptiert"; fi
  done
  (check_slug acme) || die "selftest: gültiger Slug abgelehnt"

  cmd_ls
  echo "ok: Portvergabe, Secrets, kein Überschreiben, Slug-Prüfung"
}

case "${1:-}" in
  up)       cmd_up "${2:-}" ;;
  down)     cmd_down "${2:-}" ;;
  ls)       cmd_ls ;;
  selftest) cmd_selftest ;;
  *)        echo "Aufruf: $0 up <slug> | down <slug> | ls | selftest" >&2; exit 1 ;;
esac
