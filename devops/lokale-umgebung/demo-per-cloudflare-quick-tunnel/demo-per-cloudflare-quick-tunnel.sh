#!/usr/bin/env bash
# Lokale App vorübergehend öffentlich zeigen (Cloudflare Quick Tunnel)
#
#   ./demo.sh           Tunnel starten, App mit der Tunnel-URL als öffentliche Adresse starten
#   ./demo.sh stop      Tunnel und App beenden
#   ./demo.sh selftest  prüft den Ablauf mit einer cloudflared-Attrappe (kein Netzverkehr)
#
# Wozu:      Jemandem die lokal laufende App zeigen, ohne Server, Domain oder Konto. `cloudflared`
#            öffnet einen Tunnel und vergibt eine zufällige https-Adresse, die auf einen lokalen Port
#            zeigt. Die Adresse ist erst nach dem Start bekannt, die App braucht sie aber in ihrer
#            Konfiguration (Links in Mails, CORS, Secure-Cookies).
# Ablauf:    1. Alten Tunnel/alte App beenden (Skript ist wiederholbar).
#            2. Tunnel im Hintergrund starten, Ausgabe in eine Logdatei.
#            3. Logdatei pollen, bis die https-Adresse darin steht (grep -oE).
#            4. App starten und die Adresse NUR als Umgebungsvariable mitgeben; riskante
#               Dev-Schalter dabei ausdrücklich abschalten. Nichts in .env schreiben.
#            5. Warten, bis die App lokal antwortet, dann die Adresse ausgeben.
# Herkunft:  eigenes Projekt (privat): demo.sh (dort mit ./dev.sh up als Backend-Start und Next.js-Produktionsbuild)
# Braucht:   bash, cloudflared (Pfad über CLOUDFLARED=…), curl, setsid, pkill; für selftest python3.
# Starten:   als demo.sh in die Projektwurzel legen, APP_CMD anpassen, dann ./demo.sh
# Geprüft:   ja, am 2026-11-15 mit `bash demo-per-cloudflare-quick-tunnel.sh selftest` (Attrappe statt
#            cloudflared, App = python3 -m http.server auf 127.0.0.1). Ein echter Tunnel wurde nicht
#            geöffnet: kein cloudflared in der Prüfumgebung.
#
# Achtung: Die Adresse ist öffentlich und ohne Zugriffsschutz, solange das Skript läuft. Nur mit
# Testdaten und Testzahlung zeigen. Quick Tunnels sind zum Ausprobieren gedacht, nicht für Betrieb;
# bei jedem Start gibt es eine neue Adresse.
set -euo pipefail
cd "$(dirname "$0")"

CF=${CLOUDFLARED:-$HOME/.local/bin/cloudflared}
PORT=${PORT:-4202}
STATE=${STATE:-.dev}
# Womit die App auf $PORT startet. Im Original ein Produktionsbuild, kein Dev-Server: der Dev-Server
# ist über einen Tunnel zäh und verrät Interna (Quelltexte, Fehlerseiten).
APP_CMD=${APP_CMD:-npm run start -- -p $PORT}

stop() {
  # Klammer-Trick: Das Muster "[c]loudflared …" trifft den Text "cloudflared …", enthält ihn aber
  # selbst nicht. pkill -f durchsucht ganze Kommandozeilen; ohne die Klammer träfe es auch die
  # Shell, die dieses pkill gerade ausführt, und das Skript beendete sich selbst.
  # Port im Muster: ein Tunnel eines anderen Projekts auf anderem Port bleibt am Leben.
  pkill -f "[c]loudflared tunnel --no-autoupdate --url http://localhost:$PORT" 2> /dev/null || true
  if [[ -f $STATE/demo-app.pid ]]; then
    # Minus vor der PID: ganze Prozessgruppe (npm startet Kindprozesse), siehe setsid unten.
    kill -- -"$(cat "$STATE/demo-app.pid")" 2> /dev/null || true
    rm -f "$STATE/demo-app.pid"
  fi
}

start() {
  [[ -x $CF ]] || { echo "cloudflared fehlt ($CF)" >&2; exit 1; }
  mkdir -p "$STATE"
  stop

  echo "== Tunnel"
  # Leeren, sonst fände die Schleife unten die Adresse vom letzten Mal, die nicht mehr gilt.
  : > "$STATE/tunnel.log"
  # --url startet einen Quick Tunnel ohne Anmeldung. setsid + nohup: läuft weiter, wenn das Skript
  # endet und das Terminal zugeht.
  (exec setsid nohup "$CF" tunnel --no-autoupdate --url "http://localhost:$PORT" > "$STATE/tunnel.log" 2>&1) &

  # cloudflared schreibt die Adresse irgendwann in seine Ausgabe, es gibt keinen Befehl zum Abfragen.
  # Also pollen. `|| true`: grep ohne Treffer endet mit 1 und würde unter set -e/pipefail abbrechen.
  local url=
  for _ in $(seq 1 40); do
    url=$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$STATE/tunnel.log" | head -1 || true)
    [[ -n $url ]] && break
    sleep 1
  done
  [[ -n $url ]] || { echo "Keine Tunnel-Adresse, siehe $STATE/tunnel.log" >&2; stop; exit 1; }
  echo "   $url"

  echo "== App"
  # Alles Abweichende nur für diesen einen Prozess setzen. Stünde es in .env, liefe nach der Demo
  # auch der normale Dev-Start mit einer toten Adresse.
  #   APP_URL / CORS_ORIGIN  Adresse, unter der der Browser die App sieht (Mail-Links, CORS,
  #                          Secure-Cookie nur bei https)
  #   DEV_LOGIN=false        Login ohne Passwort ist lokal bequem, öffentlich ein offenes Tor
  #   PUBLIC_API_URL=/api    relativ statt http://localhost:…: der Browser des Gastes kennt kein
  #                          localhost. Das Frontend reicht /api per Rewrite ans Backend weiter;
  #                          damit ist alles same-origin, Cookies und CORS machen keine Probleme.
  # $APP_CMD bewusst ohne Anführungszeichen: es soll in Befehl und Argumente zerfallen.
  # shellcheck disable=SC2086
  (APP_URL=$url CORS_ORIGIN=$url DEV_LOGIN=false PUBLIC_API_URL=/api \
    exec setsid nohup $APP_CMD > "$STATE/demo-app.log" 2>&1) &
  echo $! > "$STATE/demo-app.pid"

  local up=
  for _ in $(seq 1 30); do
    curl -sf -o /dev/null "http://localhost:$PORT/" && { up=1; break; }
    sleep 1
  done
  [[ -n $up ]] || { echo "App antwortet nicht, siehe $STATE/demo-app.log" >&2; stop; exit 1; }

  echo
  echo "Demo läuft: $url"
  echo "Stoppen: $0 stop"
}

# Fallstrick bei Next.js mit eigenem Build-Verzeichnis (distDir, damit der Demo-Build den Dev-Server
# nicht stört): `next build` schreibt dann next-env.d.ts und tsconfig.json um. Nach dem Build mit
# `git checkout -- next-env.d.ts tsconfig.json` zurücksetzen, sonst liegt Rauschen im Arbeitsbaum.

selftest() {
  local script tmp
  script=$(pwd)/$(basename "$0")
  tmp=$(mktemp -d)
  trap "STATE='$tmp/state' PORT=47812 bash '$script' stop; rm -rf '$tmp'" EXIT
  # Attrappe: verhält sich wie cloudflared, schreibt die Adresse verzögert auf stderr und bleibt laufen.
  cat > "$tmp/cloudflared" << 'FAKE'
#!/bin/sh
echo "INF Requesting new quick Tunnel" >&2
sleep 2
echo "INF |  https://calm-river-demo.trycloudflare.com  |" >&2
# kein exec: der Prozess muss weiter "cloudflared tunnel …" heißen, damit pkill ihn findet
sleep 300 &
trap 'kill $!' TERM
wait
FAKE
  chmod +x "$tmp/cloudflared"
  # Die "App" gibt aus, mit welcher Umgebung sie gestartet wurde, und lauscht dann auf dem Port.
  cat > "$tmp/app.sh" << 'APP'
#!/bin/sh
echo "$APP_URL $CORS_ORIGIN $DEV_LOGIN $PUBLIC_API_URL" > "$(dirname "$0")/app.env"
cd "$(dirname "$0")" && exec python3 -m http.server "$1" --bind 127.0.0.1
APP
  chmod +x "$tmp/app.sh"
  export CLOUDFLARED=$tmp/cloudflared STATE=$tmp/state PORT=47812 APP_CMD="$tmp/app.sh 47812"
  check() { "$@" || { echo "selftest FEHLER: $*" >&2; exit 1; }; }

  local out
  out=$(bash "$script")
  check grep -q 'Demo läuft: https://calm-river-demo.trycloudflare.com' <<< "$out"
  check [ "$(cat "$tmp/app.env")" = "https://calm-river-demo.trycloudflare.com https://calm-river-demo.trycloudflare.com false /api" ]
  check pgrep -f "[c]loudflared tunnel --no-autoupdate --url http://localhost:47812" > /dev/null
  check curl -sf -o /dev/null http://localhost:47812/

  # Zweiter Start ersetzt den ersten: genau ein Tunnel, nicht zwei
  bash "$script" > /dev/null
  check [ "$(pgrep -fc "[c]loudflared tunnel --no-autoupdate --url http://localhost:47812")" = 1 ]

  bash "$script" stop
  sleep 0.5
  check [ -z "$(pgrep -f "[c]loudflared tunnel --no-autoupdate --url http://localhost:47812" || true)" ]
  if curl -sf -o /dev/null http://localhost:47812/; then echo "selftest FEHLER: App läuft noch" >&2; exit 1; fi

  # Ohne cloudflared: klare Meldung statt eines halben Starts
  if CLOUDFLARED=$tmp/missing bash "$script" > /dev/null 2>&1; then echo "selftest FEHLER: fehlendes cloudflared" >&2; exit 1; fi
  echo "selftest ok"
}

case "${1:-}" in
  "") start ;;
  stop) stop; echo "Demo gestoppt." ;;
  selftest) selftest ;;
  *) sed -n '4,6p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
