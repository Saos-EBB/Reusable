#!/bin/sh
# Git-Hooks in .githooks/: Geheimnisse und private Dateien blocken, Commit-Nachricht prüfen
#
# Wozu:      Ein Geheimnis, das einmal in der Historie steht, bleibt dort. Die Hooks halten es mechanisch
#            vor dem Commit auf: pre-commit prüft gestagte Dateien und den Zuwachs, commit-msg die Nachricht.
#            Die Hooks liegen im Repo (.githooks/), nicht in .git/hooks, und gelten so für jeden Klon.
# Ablauf:    pre-commit:
#            1. Gestagte Dateien auflisten (nur hinzugefügt/geändert/umbenannt).
#            2. Jede Datei: Ist sie laut .gitignore ignoriert, kam sie per `git add -f` herein -> melden.
#            3. Die teuersten Fälle (.env, data/, echte Konfig) zusätzlich beim Namen prüfen.
#            4. Nur die hinzugefügten Zeilen (`git diff --cached --unified=0`, Zeilen mit +, Dateiköpfe per awk abgetrennt) auf
#               Schlüsselmuster und Zuweisungen an Schlüssel-Variablen prüfen.
#            5. Alle Fehler sammeln, am Ende einmal mit Status 1 abbrechen.
#            commit-msg:
#            1. Kommentarzeilen entfernen. 2. Form von Abbindern/Adressen prüfen. 3. Sammeln, abbrechen.
# Herkunft:  eigenes Projekt (privat): .githooks/pre-commit, .githooks/commit-msg (dort zwei Dateien; hier eine Datei,
#            die am Namen erkennt, als welcher Hook sie aufgerufen wurde)
# Braucht:   git (geprüft mit 2.43), POSIX-sh, grep
# Starten:   sh git-hooks-gegen-geheimnisse.sh install   (im Ziel-Repo: legt .githooks/ an und setzt
#                                                        `git config core.hooksPath .githooks`)
#            sh git-hooks-gegen-geheimnisse.sh demo      (Selbsttest in einem Wegwerf-Repo)
# Geprüft:   ja, am 2026-11-22 mit `sh git-hooks-gegen-geheimnisse.sh demo`
#
# Wird ein Hook ausgelöst, ist der Commit falsch, nicht der Hook: nicht mit --no-verify umgehen.
# Grenze: Hooks laufen nur lokal und nur, wenn core.hooksPath gesetzt ist (pro Klon einmal nötig).

set -eu

errors=0
# Sammeln statt beim ersten Fund abbrechen: man sieht alle Probleme in einem Durchgang.
report() {
  echo "$hook: $1" >&2
  errors=1
}

pre_commit() {
  hook=pre-commit
  # --diff-filter=ACMR: gelöschte Dateien interessieren nicht. core.quotepath=off, damit Umlaute im
  # Dateinamen nicht als "\303\244" in Anführungszeichen ankommen und die Muster unten verfehlen.
  staged=$(git -c core.quotepath=off diff --cached --name-only --diff-filter=ACMR)
  [ -n "$staged" ] || return 0

  # Zeilenweise per Here-Doc lesen. `for f in $staged` (so im Original) zerreißt Dateinamen mit
  # Leerzeichen; `git diff | while read` liefe in einer Subshell und `errors` ginge verloren.
  while IFS= read -r file; do
    # Was ignoriert ist, kann nur über `git add -f` im Index gelandet sein. Das deckt .env, data/ und
    # jede lokale Arbeitsdatei ab, ohne dass der Hook sie aufzählen (und damit im Repo nennen) muss.
    # --no-index ist nötig: ohne es gilt eine Datei, die schon im Index steht, nie als ignoriert,
    # und genau der Fall "ignoriert, aber per -f hinzugefügt" rutschte durch.
    if git check-ignore -q --no-index -- "$file"; then
      report "$file ist als ignoriert geführt und gehört nicht in den Index"
      continue
    fi
    # Zweites Netz für die teuren Fälle, falls die .gitignore einmal verrutscht.
    case "$file" in
      .env.example | *.example.json) ;;
      .env | .env.*) report "$file enthält Zugangsdaten" ;;
      data/*) report "$file liegt unter data/ (private Daten)" ;;
      config/*.json) report "$file ist eine echte Konfiguration, committet wird nur *.example.json" ;;
    esac
  done <<LIST
$staged
LIST

  # Nur der Zuwachs: --unified=0 lässt Kontextzeilen weg, `^+` nimmt die neuen Zeilen. Die Dateiköpfe
  # (`--- a/..`, `+++ b/..`) trennt awk über den Aufbau ab: von `diff --git` bis zum ersten `@@` ist
  # Kopf, danach Inhalt. Ein `grep -v '^+++'` verwürfe auch echte Inhaltszeilen, die selbst mit `++`
  # beginnen (im Diff `+++ …`), und ein Schlüssel dahinter würde nicht gefunden.
  # Alte Funde in der Historie blockieren so nicht jeden späteren Commit.
  # Nur das Hook-Skript selbst ist ausgenommen (seine Muster würden es blockieren), nicht ganz .githooks/.
  added=$(git diff --cached --unified=0 --diff-filter=ACMR -- . ':(exclude).githooks/hooks.sh' \
    | awk '/^diff --git /{h=1; next} h && /^@@/{h=0; next} h{next} /^\+/{print}')

  if [ -n "$added" ]; then
    # Bekannte Präfixe gängiger Anbieter plus PEM-Kopf. Liste bei Bedarf erweitern.
    # sk-/AIza/ghp_/github_pat_/xox: OpenAI, Google, GitHub, Slack. sk_/rk_ (live UND test: auch ein
    # Testschlüssel liest alle Testdaten) und whsec_: Stripe. AKIA: AWS-Zugangsschlüssel.
    keys='sk-[A-Za-z0-9_-]{16,}|AIza[A-Za-z0-9_-]{30,}|ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}'
    keys="$keys|(sk|rk)_(live|test)_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----"
    # `--` vor dem Muster: es beginnt teils mit "-" und würde sonst als Option gelesen.
    if printf '%s\n' "$added" | grep -qE -- "$keys"; then
      report "der Zuwachs sieht nach einem API-Schlüssel oder privaten Schlüssel aus"
    fi
    # Zuweisung eines nicht-leeren, langen Werts an eine Schlüssel-Variable. Die Mindestlänge 12
    # lässt Platzhalter wie PASSWORD=changeme durch.
    if printf '%s\n' "$added" | grep -qE "(API_KEY|SECRET|TOKEN|PASSWORD)[[:space:]]*[:=][[:space:]]*[\"']?[A-Za-z0-9_/+-]{12,}"; then
      report "der Zuwachs weist einer Schlüssel-Variablen einen Wert zu (gehört in .env)"
    fi
  fi

  if [ "$errors" -ne 0 ]; then
    echo "pre-commit: abgebrochen. Aus dem Index nehmen: git restore --staged <datei>" >&2
    exit 1
  fi
}

commit_msg() {
  hook=commit-msg
  # Git übergibt den Pfad der Nachrichtendatei. Zeilen mit # sind Editor-Hinweise, kein Inhalt.
  message=$(grep -v '^#' "$1" || true)

  # Geprüft wird die FORM eines Abbinders, keine Liste von Werkzeugnamen: eine Namensliste veraltet
  # und nennt im Repo genau das, was dort nicht stehen soll.
  if printf '%s\n' "$message" | grep -qiE '^[[:space:]]*co-authored-by:'; then
    report "Mitautoren-Abbinder gehört nicht in dieses Repo"
  fi
  if printf '%s\n' "$message" | grep -qiE '^[[:space:]]*(generated (with|by)|[a-z-]+-session:)'; then
    report "Werkzeug- oder Sitzungs-Abbinder in der Nachricht"
  fi
  if printf '%s\n' "$message" | grep -qiE 'no-?reply@'; then
    report "noreply-Adresse in der Nachricht"
  fi
  # Private Mailanbieter: der Autor steht im Autorfeld, nicht im Text.
  if printf '%s\n' "$message" | grep -qE '[A-Za-z0-9._%+-]+@(gmail|gmx|web|outlook|hotmail|yahoo)\.[A-Za-z]{2,}'; then
    report "private E-Mail-Adresse in der Nachricht"
  fi

  if [ "$errors" -ne 0 ]; then
    echo "commit-msg: abgebrochen. Nachricht bereinigen und erneut committen." >&2
    exit 1
  fi
}

install() {
  # Eine Datei, zwei Namen: Git ruft den Hook unter seinem Namen auf, das Skript verzweigt unten per
  # basename. Symlinks werden von Git mitversioniert (unter Windows ohne Symlink-Recht stattdessen kopieren).
  mkdir -p .githooks
  cp "$0" .githooks/hooks.sh
  chmod +x .githooks/hooks.sh
  ln -sf hooks.sh .githooks/pre-commit
  ln -sf hooks.sh .githooks/commit-msg
  # Steht in .git/config, also pro Klon einmal ausführen (z. B. aus einem Setup-Skript).
  git config core.hooksPath .githooks
}

demo() {
  script=$(cd "$(dirname "$0")" && pwd)/$(basename "$0")
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  cd "$tmp"
  # Eigene globale Konfig ausblenden, damit die Demo nicht von der des Benutzers abhängt.
  export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
  git init -q .
  git config user.name demo
  git config user.email demo@example.com
  sh "$script" install
  printf '.env\ndata/\n' > .gitignore

  ok() { "$@" > /dev/null 2>&1 || { echo "FEHLER: sollte durchgehen: $*" >&2; exit 1; }; }
  blocked() {
    if "$@" > /dev/null 2>&1; then echo "FEHLER: sollte blockiert werden: $*" >&2; exit 1; fi
    git reset -q # Index leeren, damit der nächste Fall für sich steht
  }

  echo 'hello' > "read me.txt" # Leerzeichen im Namen: muss als EINE Datei geprüft werden
  git add .
  ok git commit -m "first commit"

  echo 'X=1' > .env
  git add -f .env # -f umgeht .gitignore, der Hook fängt es
  blocked git commit -m "env"

  mkdir -p config
  echo '{}' > config/app.json
  echo '{}' > config/app.example.json
  git add config/app.example.json
  ok git commit -m "example config"
  git add config/app.json
  blocked git commit -m "real config"

  # Testschlüssel erst zur Laufzeit zusammensetzen, damit in dieser Datei selbst kein Muster steht.
  fake="ghp_$(printf '%030d' 0)"
  echo "token: $fake" > notes.txt
  git add notes.txt
  blocked git commit -m "key"

  fake="sk_live_$(printf '%024d' 0)"
  echo "stripe: $fake" > notes.txt
  git add notes.txt
  blocked git commit -m "stripe key"

  fake="AKIA$(printf '%016d' 0)"
  echo "aws: $fake" > notes.txt
  git add notes.txt
  blocked git commit -m "aws key"

  echo 'API_KEY = "abcdefghijkl1234"' > settings.txt
  git add settings.txt
  blocked git commit -m "assignment"

  # Zeile, die selbst mit ++ beginnt (im Diff +++): früher als Dateikopf verworfen und nicht geprüft.
  fake="++ghp_$(printf '%030d' 0)"
  echo "$fake" > plus.txt
  git add plus.txt
  blocked git commit -m "plus plus key"
  # Auch unter .githooks/ wird gescannt (nur hooks.sh ist ausgenommen).
  fake="ghp_$(printf '%030d' 0)"
  echo "$fake" > .githooks/x.txt
  git add .githooks/x.txt
  blocked git commit -m "key in githooks"

  echo 'PASSWORD=changeme' > settings.txt # kurzer Platzhalter ist erlaubt
  git add settings.txt
  ok git commit -m "placeholder"

  echo 2 >> settings.txt
  git add settings.txt
  blocked git commit -m "change" -m "Co-authored-by: Someone <someone@example.com>"
  git add settings.txt
  blocked git commit -m "write to me at someone@gmail.com"
  git add settings.txt
  ok git commit -m "clean message"

  [ "$(git rev-list --count HEAD)" = 4 ] || { echo "FEHLER: erwartet 4 Commits" >&2; exit 1; }
  echo "demo ok: 4 Commits angenommen, 10 blockiert"
}

# Verzweigung nach Aufrufname: als Hook heißt die Datei (über den Symlink) pre-commit bzw. commit-msg.
case "$(basename "$0")" in
  pre-commit) pre_commit ;;
  commit-msg) commit_msg "$1" ;;
  *)
    case "${1:-}" in
      install) install ;;
      demo) demo ;;
      *) echo "Aufruf: sh $0 install|demo" >&2; exit 2 ;;
    esac
    ;;
esac
