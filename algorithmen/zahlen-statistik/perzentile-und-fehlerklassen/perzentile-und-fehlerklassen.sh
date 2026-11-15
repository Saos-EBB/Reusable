#!/usr/bin/env bash
#
# Perzentile und Fehlerklassen für Lasttests, in mehreren Sprachen deckungsgleich (Bash/awk-Fassung)
#
# Wozu:      Messwerte eines Lasttests (eine CSV-Zeile "status,dauer_ms" pro Request) ohne weitere
#            Werkzeuge auswerten, mit genau denselben Zahlen wie die JS- und C++-Fassung.
# Ablauf:    1. Zeilen numerisch nach Dauer sortieren (sort), awk bekommt sie schon sortiert.
#            2. Status klassifizieren: 2xx = Erfolg, 4xx = erwartete Ablehnung, alles andere = Fehler
#               (5xx, 000 = keine Verbindung/Timeout, nicht-numerisch).
#            3. Perzentil p: Element bei Index int(n * p / 100), geklemmt auf n - 1. Keine Zeilen -> 0.
#            4. Mittelwert kaufmännisch gerundet; Fehlerquote = Fehler / alle (4xx zählen nicht).
# Herkunft:  loadtest: engine/login-capacity.sh (aggregate_step), awk-Block in loadtest.sh; Gegenstücke
#            engine/dashboard/lib/aggregator.js und engine/cpp/src/summary.cpp
# Braucht:   bash, sort, awk (nur POSIX-awk; geprüft mit bash 5 und mawk 1.3.4).
# Starten:   bash perzentile-und-fehlerklassen.sh                  (Demo mit Prüfung)
#            bash perzentile-und-fehlerklassen.sh messwerte.csv    (Datei auswerten, "-" liest von stdin)
# Geprüft:   ja, am 2026-11-15 mit bash perzentile-und-fehlerklassen.sh
set -euo pipefail

# Liest "status,dauer_ms" von stdin und schreibt eine Summary-Zeile.
summarize() {
  # Das Original sortierte in awk mit zwei verschachtelten Schleifen (O(n²), bei 100000 Zeilen spürbar).
  # sort ist dafür gebaut. LC_ALL=C: feste Sortierung und Punkt als Dezimaltrenner, egal welche
  # Sprache das System hat (mit de_DE würde awk sonst "15,0" ausgeben).
  LC_ALL=C sort -t, -k2,2n | LC_ALL=C awk -F',' '
    {
      n++
      dur[n - 1] = $2 + 0          # Index ab 0, damit die Formel dieselbe ist wie in den anderen Sprachen
      sum += $2
      # $1 + 0 erzwingt eine Zahl: "000" wird 0, "FAIL" wird 0, beides landet bei den Fehlern.
      # Der Regex davor verhindert, dass "2xx" oder "200abc" als 200 durchgeht.
      status = ($1 ~ /^[0-9]+$/) ? $1 + 0 : 0
      if (status >= 200 && status < 300) ok++
      else if (status >= 400 && status < 500) rejected++
      else errors++
    }
    # int() schneidet ab (wie floor für positive Zahlen). n * p / 100 mit ganzen Prozent, nicht n * 0.95.
    function percentile(p,    idx) {
      if (n == 0) return 0
      idx = int(n * p / 100)
      if (idx >= n) idx = n - 1
      return dur[idx]
    }
    END {
      # printf "%.0f" rundet 10.5 auf 10 (zur geraden Zahl), JavaScript macht 11 daraus.
      # int(x + 0.5) rundet wie Math.round und hält die Fassungen deckungsgleich.
      avg = (n > 0) ? int(sum / n + 0.5) : 0
      rate = (n > 0) ? errors * 100 / n : 0
      # "+ 0" macht aus nie gesetzten Variablen eine 0 statt eines leeren Textes.
      printf "n=%d ok=%d rejected=%d errors=%d error_rate=%.1f avg=%d p50=%d p95=%d max=%d\n",
        n + 0, ok + 0, rejected + 0, errors + 0, rate, avg, percentile(50), percentile(95), (n > 0) ? dur[n - 1] : 0
    }'
}

# Dieselben 20 Messwerte wie in allen anderen Sprachfassungen.
sample_rows() {
  local i status
  for (( i = 1; i <= 20; i++ )); do
    status=200
    if (( i % 10 == 0 )); then status=500
    elif (( i == 7 )); then status=000
    elif (( i % 4 == 1 )); then status=404
    fi
    echo "${status},$(( i * 7 % 20 + 1 ))"
  done
}

expect() {
  if [[ "$1" != "$2" ]]; then
    echo "FEHLER: erwartet '$2', bekommen '$1'" >&2
    exit 1
  fi
}

# Mit Argument: diese Datei auswerten ("-" = stdin). Ohne Argument: Demo.
# Bewusst KEIN automatisches "kommt etwas über stdin?" ([[ -t 0 ]]): unter cron, CI oder in einer
# Pipeline ist stdin kein Terminal, und das Skript würde dort endlos auf Eingabe warten.
if (( $# > 0 )); then
  if [[ "$1" == "-" ]]; then summarize; else summarize < "$1"; fi
  exit 0
fi

line=$(sample_rows | summarize)
echo "$line"
expect "$line" "n=20 ok=12 rejected=5 errors=3 error_rate=15.0 avg=11 p50=11 p95=20 max=20"
# Keine Zeilen: nichts wird durch 0 geteilt, alle Werte sind 0.
expect "$(summarize < /dev/null)" "n=0 ok=0 rejected=0 errors=0 error_rate=0.0 avg=0 p50=0 p95=0 max=0"
expect "$(printf 'FAIL,5\n302,7\n429,9\n' | summarize)" "n=3 ok=0 rejected=1 errors=2 error_rate=66.7 avg=7 p50=7 p95=9 max=9"
echo "ok"
