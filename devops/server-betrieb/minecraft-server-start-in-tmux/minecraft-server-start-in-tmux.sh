#!/bin/bash
# Spielserver per Skript in tmux starten, Konfig vorher anpassen
#
#   server.sh                     Server starten, falls er nicht läuft
#   server.sh newworld <name> [seed]   neue Welt vorbereiten (nur bei gestopptem Server)
#   server.sh demo                Selbsttest in einem Temp-Ordner mit Attrappen-Server
#
# Wozu:      Ein Java-Spielserver (hier Minecraft) soll per Doppelklick starten, ohne dass ein Terminal
#            offen bleiben muss, und trotzdem eine erreichbare Konsole haben. Vor dem Start müssen
#            Werte in server.properties stimmen, die sich ändern: die eigene IP im WLAN und die
#            Prüfsumme des Resource-Packs.
# Ablauf:    1. In den Skriptordner wechseln (auch wenn das Skript über einen Symlink gestartet wird).
#            2. Läuft der Server schon (pgrep)? Dann nichts tun.
#            3. Backup-Skript aufrufen, falls vorhanden.
#            4. Resource-Pack aus mehreren Zips zusammenführen (erster Eintrag gewinnt).
#            5. URL mit aktueller IP und SHA1 per sed in server.properties eintragen.
#            6. Java in einer abgekoppelten tmux-Sitzung starten.
# Herkunft:  eigenes Projekt (privat): pvtMine.sh, newworld.sh, anleitungen/0 Server - Anleitung.txt
# Braucht:   bash, tmux, java, python3, sed, sha1sum, iproute2 (ip), pgrep
# Starten:   als server.sh in den Serverordner legen (oder dorthin verlinken), dann ./server.sh
#            Konsole öffnen: tmux attach -t mc   ·   verlassen: Strg+B, dann D (Server läuft weiter)
#            Stoppen: in der Konsole `stop` tippen (speichert sauber), nicht die Sitzung töten.
# Geprüft:   ja, am 2026-11-15 mit `bash minecraft-server-start-in-tmux.sh demo` (echte tmux-Sitzung,
#            Attrappe statt java, feste SERVER_IP, weil `ip` in der Prüfumgebung fehlt). Nicht mit einem
#            echten Minecraft-Server geprüft.
set -euo pipefail

# readlink -f löst Symlinks auf: Liegt auf dem Desktop nur ein Link auf das Skript, zeigt
# dirname "$0" auf den Desktop, dirname "$(readlink -f "$0")" auf den echten Serverordner.
cd "${SERVER_DIR:-$(dirname "$(readlink -f "$0")")}"
# Ohne nullglob bleibt ein Muster ohne Treffer wörtlich stehen: `packs/*.zip` würde bei leerem
# Ordner als Dateiname "packs/*.zip" an Python übergeben.
shopt -s nullglob

SESSION=${SESSION:-mc}
JAR=${JAR:-server.jar}
PACK_PORT=${PACK_PORT:-8080}       # Port des Webservers, der web/ ausliefert (z. B. ein Karten-Plugin)
MERGED=web/pack.zip

# Erkennung über die Kommandozeile des Prozesses, nicht über tmux: so fällt auch ein Server auf, der
# von Hand außerhalb von tmux gestartet wurde. Zwei Server auf derselben Welt zerstören sie.
is_running() { pgrep -f "java .*$JAR" > /dev/null; }

local_ip() {
  # Fragt den Kernel nur, über welche Schnittstelle er 1.1.1.1 erreichen WÜRDE, und liest die
  # Absenderadresse ab. Es wird nichts gesendet. Zuverlässiger als `hostname -I`, das bei mehreren
  # Schnittstellen (Docker, VPN) irgendeine zuerst nennt.
  ip -4 route get 1.1.1.1 2> /dev/null | grep -oP 'src \K\S+' || true
}

merge_packs() {
  # Eingebettetes Python, weil `zip` Archive nicht mit "erster gewinnt" zusammenführen kann.
  # -I (isolated): ignoriert PYTHON*-Variablen und das aktuelle Verzeichnis im Suchpfad; eine
  # zufällig hier liegende zipfile.py würde sonst statt der Standardbibliothek geladen.
  # Argumente kommen über sys.argv statt in den Quelltext eingesetzt: Dateinamen mit Leerzeichen
  # oder Anführungszeichen können so nichts kaputt machen.
  python3 -I -c '
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], "w", zipfile.ZIP_DEFLATED) as out:
    seen = set()
    for path in sys.argv[2:]:
        with zipfile.ZipFile(path) as src:
            for item in src.infolist():
                if item.filename not in seen:   # erster gewinnt: Reihenfolge der Argumente = Vorrang
                    seen.add(item.filename)
                    out.writestr(item, src.read(item))
' "$@"
}

update_properties() {
  local ip sha url escaped
  ip=${SERVER_IP:-$(local_ip)}
  [[ -f packs/main.zip && -n $ip ]] || return 0   # kein Pack oder kein Netz: Datei nicht anfassen
  mkdir -p web
  merge_packs "$MERGED" packs/main.zip packs/extra/*.zip
  sha=$(sha1sum "$MERGED" | cut -c1-40)
  url="http://$ip:$PACK_PORT/pack.zip"
  # Zwei Ebenen Escaping, deshalb in zwei Schritten statt als "\\\\:" im sed-Ausdruck:
  # 1. Java schreibt Doppelpunkte in .properties als "\:". So eintragen, wie der Server die Datei
  #    selbst speichert.
  escaped=${url//:/\\:}
  # 2. Im Ersetzungsteil von sed ist "\" selbst ein Sonderzeichen, also jeden noch einmal verdoppeln.
  escaped=${escaped//\\/\\\\}
  # "|" als Trenner, weil die URL "/" enthält. ^…=.* ersetzt die ganze Zeile, egal was vorher stand.
  # Die Schlüssel müssen in der Datei schon stehen (auch leer); sed fügt nichts hinzu.
  sed -i "s|^resource-pack=.*|resource-pack=$escaped|; s|^resource-pack-sha1=.*|resource-pack-sha1=$sha|" server.properties
}

start() {
  if is_running; then
    echo "Server läuft schon. Konsole: tmux attach -t $SESSION"
    return
  fi
  [[ -x ./backup.sh ]] && ./backup.sh
  update_properties
  # -d: abgekoppelt starten, das Skript kehrt sofort zurück. Der Server hängt an tmux, nicht am
  # Terminal oder Desktop-Starter, und seine Konsole (für `stop`, `whitelist add …`) bleibt erreichbar.
  # Endet der Befehl, endet die Sitzung: `tmux has-session` taugt danach als "läuft die Konsole noch".
  tmux new-session -d -s "$SESSION" "java -Xms2G -Xmx2G -jar $JAR nogui"
  echo "Server gestartet. Konsole: tmux attach -t $SESSION"
}

newworld() {
  local name=${1:-} seed=${2:-}
  [[ -n $name ]] || { echo "Aufruf: $0 newworld <name> [seed]" >&2; exit 1; }
  # Der Name landet in einem sed-Ausdruck und als Ordnername: nur harmlose Zeichen zulassen.
  [[ $name =~ ^[A-Za-z0-9_-]+$ && $seed =~ ^[A-Za-z0-9_-]*$ ]] || { echo "Nur Buchstaben, Ziffern, _ und - erlaubt." >&2; exit 1; }
  # Bei laufendem Server liest er server.properties nicht neu und überschreibt sie beim Stoppen.
  if is_running || tmux has-session -t "$SESSION" 2> /dev/null; then
    echo "Server läuft. Erst in der Konsole 'stop' tippen." >&2; exit 1
  fi
  # Nie eine vorhandene Welt anfassen.
  [[ ! -e $name ]] || { echo "Welt '$name' gibt es schon." >&2; exit 1; }
  mkdir -p "$name/datapacks"
  local packs=(worldgen-packs/*.zip)
  # Datapacks müssen VOR dem ersten Start im Weltordner liegen, sonst ist die Welt schon ohne sie erzeugt.
  ((${#packs[@]} == 0)) || cp "${packs[@]}" "$name/datapacks/"
  sed -i "s|^level-name=.*|level-name=$name|; s|^level-seed=.*|level-seed=$seed|" server.properties
  echo "Welt '$name' vorbereitet (Seed: ${seed:-zufällig}). Alte Welten bleiben; zurück per level-name."
}

demo() {
  local script tmp
  script=$(readlink -f "$0")
  tmp=$(mktemp -d)
  export SERVER_DIR=$tmp/srv SESSION=demo-mc-$$ JAR=demo-server-$$.jar SERVER_IP=192.0.2.10
  # `|| true`: Unter set -e bräche der Trap sonst beim ersten fehlschlagenden Befehl ab (Sitzung ist
  # am Ende schon weg) und rm liefe nie.
  trap "tmux kill-session -t '$SESSION' 2> /dev/null || true; rm -rf '$tmp'" EXIT
  mkdir -p "$SERVER_DIR"/{packs/extra,worldgen-packs} "$tmp/bin"
  cd "$SERVER_DIR"
  # Attrappe für java: bleibt unter dem Namen "java … <jar>" laufen, bis die Sitzung endet.
  printf '#!/bin/sh\nsleep 300 &\ntrap "kill $!" TERM HUP\nwait\n' > "$tmp/bin/java"
  chmod +x "$tmp/bin/java"
  export PATH=$tmp/bin:$PATH
  printf 'level-name=world\nlevel-seed=\nresource-pack=\nresource-pack-sha1=\nmotd=hi\n' > server.properties
  python3 -I -c '
import zipfile
for path, files in [("packs/main.zip", {"pack.mcmeta": "main", "a.txt": "main"}),
                    ("packs/extra/x.zip", {"pack.mcmeta": "extra", "b.txt": "extra"}),
                    ("worldgen-packs/terrain.zip", {"data": "x"})]:
    with zipfile.ZipFile(path, "w") as z:
        for name, text in files.items(): z.writestr(name, text)
'
  fail() { echo "demo FEHLER: $*" >&2; exit 1; }

  [[ $(bash "$script") == "Server gestartet."* ]] || fail "Start"
  tmux has-session -t "$SESSION" || fail "tmux-Sitzung fehlt"
  # Doppelpunkte müssen in der Datei als \: stehen
  grep -qxF 'resource-pack=http\://192.0.2.10\:8080/pack.zip' server.properties || fail "URL: $(grep ^resource-pack= server.properties)"
  grep -qxF "resource-pack-sha1=$(sha1sum web/pack.zip | cut -c1-40)" server.properties || fail "SHA1"
  grep -qxF 'motd=hi' server.properties || fail "fremde Zeile verändert"
  [[ $(unzip -p web/pack.zip pack.mcmeta) == main && $(unzip -p web/pack.zip b.txt) == extra ]] || fail "Zip-Zusammenführung"
  [[ $(unzip -Z1 web/pack.zip | wc -l) -eq 3 ]] || fail "Zip-Einträge"

  [[ $(bash "$script") == "Server läuft schon."* ]] || fail "zweiter Start nicht erkannt"
  [[ $(tmux list-sessions -F '#S' | grep -c "^$SESSION\$") -eq 1 ]] || fail "zweite Sitzung"
  bash "$script" newworld other 2> /dev/null && fail "newworld bei laufendem Server"

  tmux kill-session -t "$SESSION"
  sleep 0.5
  bash "$script" newworld 'bad name' 2> /dev/null && fail "ungültiger Name angenommen"
  bash "$script" newworld world2 12345 > /dev/null || fail "newworld"
  [[ -f world2/datapacks/terrain.zip ]] || fail "Datapack fehlt"
  grep -qx 'level-name=world2' server.properties && grep -qx 'level-seed=12345' server.properties || fail "level-name/seed"
  bash "$script" newworld world2 2> /dev/null && fail "vorhandene Welt überschrieben"
  echo "demo ok"
}

case "${1:-}" in
  "") start ;;
  newworld) newworld "${2:-}" "${3:-}" ;;
  demo) demo ;;
  *) sed -n '4,6p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
