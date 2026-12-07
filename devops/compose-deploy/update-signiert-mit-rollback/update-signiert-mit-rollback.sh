#!/usr/bin/env bash
# Update in Wellen: Signatur prüfen, Mandant für Mandant umstellen, Smoke-Test, bei Rot zurück und Halt
#
# Wozu:      Ein Fix in der Lib soll an alle Mandanten gehen, aber nie ungeprüft und nie bei allen zugleich
#            kaputt. Das Skript nimmt ein Image (per Digest, nicht per Tag), prüft dessen Signatur mit cosign
#            und stellt die genannten Mandanten nacheinander um. Ist der Smoke-Test eines Mandanten rot,
#            kommt bei ihm das alte Image zurück, es geht ein Alarm raus und die Welle stoppt.
# Ablauf:    1. CI baut das Image, signiert es: cosign sign --key cosign.key <registry>/<image>@sha256:…
#            2. Auf dem Server: ./update-signiert-mit-rollback.sh <image>@sha256:… demo1 demo2   (Welle 1)
#               danach mit den übrigen Mandanten (Welle 2).
#            3. Pro Mandant: altes Image aus clients/<slug>/.env merken, APP_IMAGE ersetzen, app neu starten,
#               Smoke-Test mit Wiederholungen. Rot → altes APP_IMAGE zurück, neu starten, Alarm, Exit 1.
#            4. Ein Lock verhindert zwei Updates gleichzeitig.
# Herkunft:  cosign (sigstore/cosign, Apache-2.0), README: sign/verify --key mit Digest, verify liefert 0,
#            wenn eine passende Signatur da ist. ntfy-Meldung wie devops/betrieb-monitoring/alarm-aufs-handy-ntfy.
#            Ersetzt Watchtower (archiviert am 17.12.2025). Eigene Datei.
# Braucht:   bash 4+, flock (util-linux), docker compose v2, cosign, curl; pro Mandant clients/<slug>/.env mit
#            APP_IMAGE=… und SMOKE_URL=…, Compose-Datei nutzt image: ${APP_IMAGE}
# Starten:   COSIGN_PUB=/etc/mylib/cosign.pub NTFY_URL=… NTFY_TOKEN=… ./update-signiert-mit-rollback.sh IMAGE@DIGEST SLUG…
# Geprüft:   ja, am 2026-12-07 mit bash 5 und Attrappen für docker/cosign/curl im PATH (Selbsttest
#            update-signiert-mit-rollback.test.sh: Erfolg, Rollback mit Halt der Welle, falsche Signatur,
#            Tag statt Digest). Nicht mit echtem cosign, Registry oder Docker-Daemon.
#
# Fallstricke:
#   - Rollback tauscht nur das App-Image. Migrationen sind dann schon gelaufen: jede Migration muss mit dem
#     ALTEN Code noch funktionieren (erst Spalte dazu, Code umstellen, Spalte erst im nächsten Release weg).
#   - Immer per Digest (@sha256:…) aktualisieren. Ein Tag kann sich zwischen Prüfen und Ziehen ändern.
#   - Signieren mit Schlüssel legt standardmäßig einen Eintrag im öffentlichen Rekor-Log an (Image-Digest
#     wird sichtbar, kein Inhalt). Wer das nicht will: eigene Rekor-Instanz oder offline prüfen (cosign-Doku).
#   - Der private Schlüssel bleibt in der CI (Secret), auf den Servern liegt nur cosign.pub.

set -euo pipefail

BASIS="${MYLIB_CLIENTS:-/srv/mylib/clients}"
COSIGN_PUB="${COSIGN_PUB:-/etc/mylib/cosign.pub}"
SMOKE_VERSUCHE="${SMOKE_VERSUCHE:-10}"
SMOKE_PAUSE="${SMOKE_PAUSE:-3}"

melde() { # $1 = Mandant, $2 = Art; kein Inhalt, nur Mandant + Art
  [ -n "${NTFY_URL:-}" ] || return 0
  curl -fsS -m 5 -H "Authorization: Bearer ${NTFY_TOKEN:-}" -H "X-Title: $1: $2" -H "X-Priority: 4" \
    -d "$2 bei $1 um $(date -u +%FT%TZ)" "${NTFY_URL%/}/alarme" >/dev/null || echo "Alarm nicht zugestellt" >&2
}

setze_image() { # $1 = .env-Datei, $2 = Image; schreibt atomar (temp + mv)
  local tmp; tmp="$(mktemp "$1.XXXX")"
  grep -v '^APP_IMAGE=' "$1" > "$tmp" || true
  printf 'APP_IMAGE=%s\n' "$2" >> "$tmp"
  mv "$tmp" "$1"
}

smoke() { # $1 = URL
  local i
  for ((i = 1; i <= SMOKE_VERSUCHE; i++)); do
    curl -fsS -m 10 -o /dev/null "$1" && return 0
    sleep "$SMOKE_PAUSE"
  done
  return 1
}

main() {
  local image="${1:?Image mit Digest fehlt}"; shift
  [ $# -gt 0 ] || { echo "Keine Mandanten angegeben" >&2; exit 2; }
  [[ "$image" =~ @sha256:[0-9a-f]{64}$ ]] || { echo "Nur per Digest (@sha256:…), kein Tag: $image" >&2; exit 2; }

  exec 9>"${TMPDIR:-/tmp}/mylib-update.lock"
  flock -n 9 || { echo "Es läuft schon ein Update" >&2; exit 3; }

  cosign verify --key "$COSIGN_PUB" "$image" >/dev/null \
    || { echo "Signatur ungültig: $image" >&2; melde "alle" "Signatur ungueltig"; exit 4; }

  local slug dir alt url
  for slug in "$@"; do
    [[ "$slug" =~ ^[a-z0-9-]+$ ]] || { echo "Slug ungültig: $slug" >&2; exit 2; }
    dir="$BASIS/$slug"
    alt="$(grep -m1 '^APP_IMAGE=' "$dir/.env" | cut -d= -f2-)"
    url="$(grep -m1 '^SMOKE_URL=' "$dir/.env" | cut -d= -f2-)"
    [ -n "$url" ] || { echo "$slug: SMOKE_URL fehlt in .env" >&2; exit 2; }
    if [ "$alt" = "$image" ]; then echo "$slug: schon aktuell"; continue; fi

    echo "$slug: $alt → $image"
    setze_image "$dir/.env" "$image"
    (cd "$dir" && docker compose up -d --no-deps app) # Compose liest dort compose.yml und .env

    if smoke "$url"; then
      echo "$slug: grün"
    else
      echo "$slug: Smoke rot, zurück auf $alt" >&2
      setze_image "$dir/.env" "$alt"
      (cd "$dir" && docker compose up -d --no-deps app) # Compose liest dort compose.yml und .env
      melde "$slug" "Update zurueckgerollt"
      exit 1 # Welle stoppt: die übrigen Mandanten bleiben auf dem alten Stand
    fi
  done
}

main "$@"
