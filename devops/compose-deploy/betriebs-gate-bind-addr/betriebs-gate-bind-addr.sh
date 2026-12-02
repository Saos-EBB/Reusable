#!/usr/bin/env bash
# Deploy-Skript mit Betriebs-Gate: erst .env prüfen, dann BIND_ADDR=0.0.0.0 nur für diesen Aufruf setzen
#
# Wozu:      Gegenstück zur .yml daneben. Der Stack wird erst öffentlich, wenn die .env für den Betrieb taugt:
#            echte Domain, https-Adresse, Mail-Zugang, keine Platzhalter- oder Test-Schlüssel, Standard-Ports.
#            Fehlt etwas, kommt eine Liste ALLER Mängel und nichts startet.
# Ablauf:    1. .env lesen (nur KEY=VALUE-Zeilen, Kommentare überspringen), ohne sie zu sourcen (kein Code aus der Datei).
#            2. ready(): jede Regel hängt bei Verstoß eine Zeile an die Fehlerliste.
#            3. Liste nicht leer → alle Zeilen ausgeben, Exit 1.
#            4. Sonst: BIND_ADDR=0.0.0.0 nur in der Umgebung von `docker compose up` (nicht exportiert, nicht in der .env).
# Herkunft:  myWebLib: bin/mylib.mjs (deploy, ready(), isDomain), skeletons/s3-shop/deploy/compose.yml
# Braucht:   bash 4+, Docker Compose v2.
# Starten:   ./betriebs-gate-bind-addr.sh pfad/zur/.env          (prüft und startet)
#            ./betriebs-gate-bind-addr.sh --check pfad/zur/.env  (nur prüfen)
#            ./betriebs-gate-bind-addr.sh --demo                 (Prüfregeln gegen Beispiel-Dateien)
# Geprüft:   ja, am 2026-12-02 mit `./betriebs-gate-bind-addr.sh --demo` (bash 5.3); der Compose-Aufruf selbst nicht.
set -euo pipefail

declare -A ENV

read_env() {
  ENV=()
  local line key
  while IFS= read -r line || [[ -n $line ]]; do
    [[ $line == \#* || $line != *=* ]] && continue
    key=${line%%=*}
    ENV[$key]=${line#*=}
  done <"$1"
}

# Gibt je Mangel eine Zeile aus, nichts = bereit.
ready() {
  local site=${ENV[SITE_ADDRESS]:-} url=${ENV[PUBLIC_URL]:-} key=${ENV[STRIPE_SECRET_KEY]:-}
  # Domain statt ":80" (Caddy-Schreibweise für "nur Port, kein TLS")
  if [[ -z $site || $site == :* ]]; then
    echo "SITE_ADDRESS = Domain (z. B. shop.example.com)"
    site="<Domain>"
  fi
  [[ $url != "https://$site" ]] && echo "PUBLIC_URL muss https://$site sein"
  [[ -z ${ENV[RESEND_API_KEY]:-} || -z ${ENV[MAIL_FROM]:-} ]] && echo "RESEND_API_KEY und MAIL_FROM"
  if [[ -z $key || $key == sk_test_platzhalter* ]]; then
    echo "STRIPE_SECRET_KEY (echter Key, nicht der Platzhalter)"
  elif [[ $key == sk_test_* && ${ENV[STRIPE_TEST_MODE]:-} != true ]]; then
    echo "Stripe-Testschlüssel im Betrieb: Live-Key oder bewusst STRIPE_TEST_MODE=true"
  fi
  [[ ${ENV[HTTP_PORT]:-} != 80 || ${ENV[HTTPS_PORT]:-} != 443 ]] && echo "HTTP_PORT=80 und HTTPS_PORT=443"
  [[ -n ${ENV[BIND_ADDR]:-} ]] && echo "BIND_ADDR gehört nicht in die .env (setzt nur dieses Skript)"
  return 0
}

check() {
  read_env "$1"
  local errs
  errs=$(ready)
  if [[ -n $errs ]]; then
    printf '%s ist nicht bereit für den Betrieb:\n' "$1" >&2
    sed 's/^/  /' <<<"$errs" >&2
    return 1
  fi
}

demo() {
  local d
  d=$(mktemp -d)
  trap 'rm -rf "$d"' RETURN
  printf '%s\n' '# lokal' 'SITE_ADDRESS=:80' 'PUBLIC_URL=http://localhost:8080' 'HTTP_PORT=8080' 'HTTPS_PORT=9080' \
    'STRIPE_SECRET_KEY=sk_test_platzhalter_nur_lokal' >"$d/local.env"
  printf '%s\n' 'SITE_ADDRESS=shop.example.com' 'PUBLIC_URL=https://shop.example.com' 'HTTP_PORT=80' 'HTTPS_PORT=443' \
    'RESEND_API_KEY=re_x' 'MAIL_FROM=Shop <shop@example.com>' 'STRIPE_SECRET_KEY=sk_live_x' >"$d/prod.env"
  cp "$d/prod.env" "$d/test.env"; echo 'STRIPE_SECRET_KEY=sk_test_abc' >>"$d/test.env"
  cp "$d/prod.env" "$d/bind.env"; echo 'BIND_ADDR=0.0.0.0' >>"$d/bind.env"

  local out
  out=$(check "$d/local.env" 2>&1) && { echo "FEHLER: lokal hätte scheitern müssen"; return 1; }
  [[ $(grep -c '^  ' <<<"$out") -eq 5 ]] || { echo "FEHLER: erwartet 5 Mängel, bekam:"; echo "$out"; return 1; }
  check "$d/prod.env" || { echo "FEHLER: prod hätte durchgehen müssen"; return 1; }
  check "$d/test.env" 2>/dev/null && { echo "FEHLER: Testkey hätte scheitern müssen"; return 1; }
  check "$d/bind.env" 2>/dev/null && { echo "FEHLER: BIND_ADDR in .env hätte scheitern müssen"; return 1; }
  echo "ok: lokal 5 Mängel auf einmal, Betrieb bereit, Testkey und BIND_ADDR in .env abgelehnt"
}

case ${1:-} in
  --demo) demo ;;
  --check) check "${2:?Pfad zur .env}" && echo "bereit" ;;
  "") echo "Aufruf: $0 [--check|--demo] <.env>" >&2; exit 2 ;;
  *)
    check "$1"
    # Nur für diesen einen Prozess. Ein späteres `docker compose up` von Hand bindet wieder an 127.0.0.1.
    BIND_ADDR=0.0.0.0 docker compose --env-file "$1" up -d --build --wait
    ;;
esac
