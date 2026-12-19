#!/bin/bash
# Backup eines laufenden Servers: Speichern pausieren, tar, die neuesten N behalten
#
# Wozu:      Ein Server (hier: Spielserver in einer tmux-Sitzung) schreibt laufend in seine Datendateien.
#            Ein tar mitten im Schreiben ergibt ein kaputtes Archiv. Das Skript pausiert das automatische
#            Speichern über die Server-Konsole, packt, schaltet es garantiert wieder ein und räumt alte Archive weg.
# Ablauf:    1. Prüfen, ob die tmux-Sitzung des Servers existiert (läuft er nicht, einfach packen).
#            2. Zeilenzahl des Logs merken, dann `save-off` und `save-all flush` in die Konsole tippen.
#            3. `trap ... EXIT` setzt `save-on`, egal wie das Skript endet.
#            4. Im Log NUR in den neuen Zeilen auf die Bestätigung warten, höchstens WAIT_SECONDS.
#            5. Daten und Konfiguration mit tar packen (Caches und Programmdateien ausschließen).
#            6. Rotation: alle Archive bis auf die neuesten KEEP löschen.
# Herkunft:  eigenes Projekt (privat): backup.sh
# Braucht:   bash, tmux (geprüft mit 3.4), GNU tar, GNU coreutils (readlink -f, xargs -r).
# Starten:   ./backup-mit-save-off-und-rotation.sh               (immer sichern)
#            ./backup-mit-save-off-und-rotation.sh --if-running  (nur wenn der Server läuft; für Timer/cron)
#            ./backup-mit-save-off-und-rotation.sh --demo        (Selbsttest mit Attrappen-Server in tmux)
# Geprüft:   ja, am 2026-11-15 mit `bash backup-mit-save-off-und-rotation.sh --demo`

set -u
# Archive enthalten server.properties (kann rcon.password enthalten): nur für den Besitzer lesbar (600).
umask 077
# Kein `set -e`: tar meldet Status 1, wenn sich eine Datei während des Lesens ändert. Das Skript soll dann
# trotzdem weiterlaufen und aufräumen. Fehler werden unten gezielt ausgewertet.

# Alles über Umgebungsvariablen einstellbar, damit dasselbe Skript für mehrere Server taugt.
SESSION="${SESSION:-server}"                       # Name der tmux-Sitzung, in der die Server-Konsole läuft
SERVER_DIR="${SERVER_DIR:-$(dirname "$(readlink -f "$0")")}"   # readlink -f: auch richtig, wenn per Symlink aufgerufen
DEST="${DEST:-$HOME/backups/auto}"
KEEP="${KEEP:-14}"                                 # so viele Archive bleiben liegen
LOG_FILE="${LOG_FILE:-logs/latest.log}"            # relativ zu SERVER_DIR
SAVED_MARKER="${SAVED_MARKER:-Saved the game}"     # Log-Zeile, mit der der Server das fertige Speichern meldet
WAIT_SECONDS="${WAIT_SECONDS:-60}"
PREFIX="${PREFIX:-world}"
# Was gesichert wird (relativ zu SERVER_DIR). Fehlende Einträge werden übersprungen.
INCLUDE=(${INCLUDE:-world plugins config server.properties})
# Caches und Programmdateien gehören nicht ins Backup: groß, und jederzeit neu erzeugbar bzw. neu ladbar.
EXCLUDE=(--exclude='plugins/*/cache' --exclude='plugins/*.jar')

backup() {
    cd "$SERVER_DIR" || return 1
    mkdir -p "$DEST"

    local running=false
    tmux has-session -t "$SESSION" 2>/dev/null && running=true

    # Der Timer ruft mit --if-running auf: steht der Server, hat sich nichts geändert, also kein neues Archiv.
    # (Sonst verdrängen identische Archive nach KEEP Tagen das letzte mit echtem Inhalt.)
    if [ "${1:-}" = "--if-running" ] && ! $running; then return 0; fi

    if $running; then
        # Zeilenzahl VOR dem Befehl merken. Ohne das träfe grep eine alte Bestätigung von vorhin
        # und das Skript würde packen, bevor der Server fertig geschrieben hat.
        local lines
        lines=$(wc -l < "$LOG_FILE")
        # Der trap steht VOR dem save-off: Bricht das Skript danach ab (Strg+C, Fehler, Platte voll),
        # bleibt das automatische Speichern sonst für immer aus und beim nächsten Absturz fehlt alles seither.
        trap 'tmux send-keys -t "$SESSION" "save-on" Enter' EXIT
        # send-keys tippt in die Konsole, als säße jemand davor. `flush` = synchron auf Platte schreiben.
        tmux send-keys -t "$SESSION" "save-off" Enter "save-all flush" Enter
        local saved=false
        for _ in $(seq 1 "$WAIT_SECONDS"); do
            # tail -n +N beginnt bei Zeile N: also nur das, was nach dem Befehl dazukam.
            if tail -n +"$((lines + 1))" "$LOG_FILE" | grep -q "$SAVED_MARKER"; then saved=true; break; fi
            sleep 1
        done
        # Obergrenze statt Endlosschleife: Hängt der Server, lieber ein vielleicht unsauberes Backup als keins.
        $saved || echo "Warnung: keine Speicher-Bestätigung nach ${WAIT_SECONDS}s, sichere trotzdem" >&2
    fi

    local existing=() item
    for item in "${INCLUDE[@]}"; do [ -e "$item" ] && existing+=("$item"); done
    if [ "${#existing[@]}" -eq 0 ]; then echo "Nichts zu sichern in $SERVER_DIR" >&2; return 1; fi

    # Sekunden im Namen, damit zwei Läufe in derselben Minute sich nicht überschreiben.
    local file="$DEST/$PREFIX-$(date +%F_%H-%M-%S).tar.gz"
    tar czf "$file" "${EXCLUDE[@]}" "${existing[@]}"
    local status=$?
    # tar: 0 = gut, 1 = "Datei hat sich beim Lesen geändert" (Archiv brauchbar), >=2 = echter Fehler.
    if [ "$status" -ge 2 ]; then
        rm -f -- "$file"            # ein halbes Archiv darf kein gutes aus der Rotation drängen
        echo "tar fehlgeschlagen (Status $status)" >&2
        return 1
    fi
    echo "Backup: $file ($(du -h "$file" | cut -f1))"

    # Rotation: ls -1t sortiert neueste zuerst, tail -n +(KEEP+1) liefert alles ab dem (KEEP+1)-ten.
    # xargs -r ruft rm gar nicht erst auf, wenn nichts übrig ist; `--` schützt vor Namen, die mit - beginnen.
    # Fallstrick: geht nur, weil die Namen keine Leerzeichen/Zeilenumbrüche enthalten (PREFIX + Datum).
    ls -1t "$DEST/$PREFIX"-*.tar.gz | tail -n +"$((KEEP + 1))" | xargs -r rm --
}

# ---------------------------------------------------------------------------------------------------------
# Demo: Attrappen-Server in einer tmux-Sitzung, der Konsolenbefehle liest und ins Log schreibt.
demo() {
    local tmp self session="backup-demo-$$"
    tmp=$(mktemp -d)
    self=$(readlink -f "$0")
    mkdir -p "$tmp/srv/logs" "$tmp/srv/world" "$tmp/srv/plugins/map/cache"
    echo "level" > "$tmp/srv/world/level.dat"
    echo "tile"  > "$tmp/srv/plugins/map/cache/tile.png"
    echo "jar"   > "$tmp/srv/plugins/tool.jar"
    echo "cfg"   > "$tmp/srv/plugins/tool.yml"
    # Eine ALTE Bestätigung im Log: daran darf das Warten nicht hängenbleiben.
    echo "[alt] Saved the game" > "$tmp/srv/logs/latest.log"
    cat > "$tmp/fake-server.sh" <<'SRV'
#!/bin/bash
while read -r cmd; do
    case "$cmd" in
        "save-all flush") sleep 1; echo "Saved the game" >> logs/latest.log ;;
        *) echo "cmd: $cmd" >> logs/latest.log ;;
    esac
done
SRV
    tmux new-session -d -s "$session" -c "$tmp/srv" "bash $tmp/fake-server.sh"
    cleanup() { tmux kill-session -t "$session" 2>/dev/null; rm -rf "$tmp"; }
    fail() { echo "FEHLER: $1" >&2; cleanup; exit 1; }
    export SESSION="$session" SERVER_DIR="$tmp/srv" DEST="$tmp/out" KEEP=2 WAIT_SECONDS=10

    # 1) Drei Läufe bei laufendem Server -> nur die neuesten 2 bleiben.
    local i
    for i in 1 2 3; do bash "$self" >/dev/null || fail "Lauf $i"; sleep 1; done
    [ "$(ls "$tmp/out" | wc -l)" -eq 2 ] || fail "Rotation: erwartet 2 Archive"

    # 2) Inhalt: Welt und Konfig drin, Cache und Jar draußen.
    local newest listing
    newest=$(ls -1t "$tmp/out"/*.tar.gz | head -n 1)
    listing=$(tar tzf "$newest")
    grep -q "world/level.dat"  <<<"$listing" || fail "Welt fehlt"
    grep -q "plugins/tool.yml" <<<"$listing" || fail "Konfig fehlt"
    grep -q "cache"            <<<"$listing" && fail "Cache im Archiv"
    grep -q "tool.jar"         <<<"$listing" && fail "Jar im Archiv"
    [ "$(stat -c %a "$newest")" = 600 ] || fail "Archiv nicht 600"

    # 3) Reihenfolge im Log: save-off kam, und als Letztes save-on (vom trap).
    sleep 1
    grep -q "cmd: save-off" "$tmp/srv/logs/latest.log" || fail "save-off kam nicht an"
    [ "$(tail -n 1 "$tmp/srv/logs/latest.log")" = "cmd: save-on" ] || fail "save-on fehlt am Ende"

    # 4) Server gestoppt: --if-running macht nichts, ohne Schalter wird trotzdem gesichert.
    tmux kill-session -t "$session"
    rm -f "$tmp/out"/*.tar.gz
    bash "$self" --if-running || fail "--if-running"
    [ -z "$(ls "$tmp/out")" ] || fail "--if-running hat trotz gestopptem Server gesichert"
    bash "$self" >/dev/null || fail "Lauf ohne Server"
    [ "$(ls "$tmp/out" | wc -l)" -eq 1 ] || fail "Backup ohne Server fehlt"

    cleanup
    echo "Demo ok"
}

if [ "${1:-}" = "--demo" ]; then demo; else backup "$@"; fi
