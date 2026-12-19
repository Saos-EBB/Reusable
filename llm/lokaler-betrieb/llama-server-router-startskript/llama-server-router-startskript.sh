#!/usr/bin/env bash
# llama.cpp im Router-Modus starten (Presets, Modell-Limit, Leerlauf-Schlaf)
#
# Wozu:      EIN llama-server bedient mehrere Modelle: Welches geladen wird, bestimmt der
#            Modellname im Request (= Abschnittsname in der Preset-Datei). Das Skript sorgt
#            dafür, dass nie mehr Modelle zugleich im RAM liegen als erlaubt und dass ein
#            unbenutztes Modell den Speicher wieder freigibt.
# Ablauf:    1. In den Ordner des Skripts wechseln (Pfade stimmen dann von überall).
#            2. Pfade und Port aus Umgebungsvariablen lesen, mit Standardwerten.
#            3. Modell-Limit aus derselben JSON-Datei lesen wie der Anwendungscode.
#            4. Platzhalter {{MODELS_DIR}} in der Preset-Datei ersetzen und das Ergebnis in ein
#               Laufzeitverzeichnis schreiben ($XDG_RUNTIME_DIR, sonst ~/.cache/llama-router, Rechte 700).
#            5. llama-server per exec mit --models-preset, --models-max, --sleep-idle-seconds
#               starten.
# Herkunft:  eigenes Projekt (privat): scripts/llama-server.sh, config/llama-models.ini
# Braucht:   llama.cpp (llama-server mit Router-Modus), node (nur zum Lesen der JSON-Datei),
#            die Preset-Datei llama-server-router-startskript.conf im selben Ordner
# Starten:   ./llama-server-router-startskript.sh
#            Variablen: LLAMA_BIN, LLAMA_MODELS_DIR, LLAMA_PORT, LLAMA_SETTINGS
# Geprüft:   ja, am 2026-11-16 mit bash -n und einem Lauf mit LLAMA_BIN=<Attrappe, die ihre
#            Argumente ausgibt> (mit und ohne settings.json); kein llama-server in der
#            Prüfumgebung, die Flags selbst sind also nicht gegen llama.cpp geprüft.
#            Am 2026-11-25 erneut mit Attrappe, auch mit `&`, `\` und `#` im Modellpfad.

# -e: Abbruch beim ersten Fehler, -u: unbekannte Variable ist ein Fehler, pipefail: auch ein
# Fehler vorn in einer Pipe zählt. Ohne das startet der Server z. B. mit leerem Preset-Pfad.
set -euo pipefail
cd "$(dirname "$0")"

LLAMA_BIN="${LLAMA_BIN:-$HOME/.local/opt/llama.cpp/current/llama-server}"
MODELS_DIR="${LLAMA_MODELS_DIR:-$HOME/.local/share/llama-models}"
PORT="${LLAMA_PORT:-8089}"
SETTINGS="${LLAMA_SETTINGS:-./settings.json}"
# Die fertige Preset-Datei ist ein Erzeugnis, kein Quelltext: Sie gehört nicht ins Repo.
# Ablage im XDG_RUNTIME_DIR (nur für diesen Benutzer, Rechte 700). Fehlt es (Cron, Container), ein fester
# Ordner im eigenen Cache mit Rechten 700, nie ein fester Name in /tmp (den könnte ein anderer Benutzer vorher
# anlegen oder als Symlink unterschieben) und kein `mktemp -d`: nach dem `exec` unten läuft kein Aufräumen
# mehr, jeder Start ließe ein Verzeichnis liegen.
RUN_DIR="${XDG_RUNTIME_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/llama-router}"
mkdir -p "$RUN_DIR" && chmod 700 "$RUN_DIR"
PRESET="$RUN_DIR/llama-models.ini"

# Derselbe Wert, den auch der Anwendungscode liest (dort begrenzt ein Schalter die Aufrufe).
# Eine Quelle für beide, sonst erlaubt das Skript zwei Modelle, während der Code mit einem
# rechnet. Fehlt die Datei oder der Wert, gilt 1: der sichere Fall.
MAX_MODELS="$(node -e '
  try {
    const n = require(require("path").resolve(process.argv[1])).inference?.maxModels;
    console.log(Number.isInteger(n) && n > 0 ? n : 1);
  } catch { console.log(1); }
' "$SETTINGS")"

# Platzhalter wörtlich ersetzen (index/substr, Wert aus der Umgebung). Mit `sed "s#…#$MODELS_DIR#g"` würde ein
# `&`, `\` oder `#` im Pfad als Sonderzeichen gelten und die model-Zeilen zerstören.
MODELS_DIR="$MODELS_DIR" awk '
  BEGIN { dir = ENVIRON["MODELS_DIR"]; key = "{{MODELS_DIR}}" }
  { out = ""; rest = $0
    while ((i = index(rest, key)) > 0) { out = out substr(rest, 1, i - 1) dir; rest = substr(rest, i + length(key)) }
    print out rest }
' llama-server-router-startskript.conf > "$PRESET"

# exec ersetzt die Shell durch den Server: Signale (Strg+C, kill vom Aufrufer) treffen ihn
# direkt, und es bleibt kein wartender bash-Prozess übrig. Muss der letzte Befehl sein.
# --sleep-idle-seconds: nach 5 Minuten ohne Anfrage gibt die Modell-Instanz den Speicher frei.
# Threads, Kontextgröße und GPU-Offload stehen NICHT hier, sondern je Modell im Preset.
exec "$LLAMA_BIN" \
  --models-preset "$PRESET" \
  --models-max "$MAX_MODELS" \
  --sleep-idle-seconds 300 \
  --host 127.0.0.1 --port "$PORT"
