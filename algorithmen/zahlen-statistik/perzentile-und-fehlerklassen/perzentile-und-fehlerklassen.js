/*
 * Perzentile und Fehlerklassen für Lasttests, in mehreren Sprachen deckungsgleich (JavaScript-Fassung)
 *
 * Wozu:      Ein Lasttest wird an mehreren Stellen ausgewertet (Live-Ansicht in JS, Abschlussbericht in
 *            C++, Nachauswertung per awk). Zeigen die drei verschiedene p95-Werte oder Fehlerquoten,
 *            glaubt man keiner Zahl mehr. Deshalb: EINE schriftlich festgelegte Rechenregel, die in
 *            jeder Sprache genau so umgesetzt wird.
 * Ablauf:    1. Status klassifizieren: 2xx = Erfolg, 4xx = erwartete Ablehnung, alles andere = Fehler
 *               (5xx, "000" = keine Verbindung/Timeout, nicht-numerisch).
 *            2. Dauern aufsteigend sortieren (numerisch!).
 *            3. Perzentil p: Element bei Index floor(n * p / 100), geklemmt auf n - 1. Leere Liste -> 0.
 *            4. Mittelwert: Summe / n, kaufmännisch auf ganze ms gerundet. Leere Liste -> 0.
 *            5. Fehlerquote = Fehler / alle Requests. 4xx zählen NICHT als Fehler.
 * Herkunft:  eigenes Projekt (privat): engine/dashboard/lib/aggregator.js, engine/cpp/src/summary.cpp, engine/cpp/src/summary.hpp,
 *            engine/login-capacity.sh (aggregate_step), engine/cpp/check.js (p95 mit anderer Formel)
 * Braucht:   nichts (geprüft mit Node 22).
 * Starten:   node perzentile-und-fehlerklassen.js
 * Geprüft:   ja, am 2026-11-15 mit node perzentile-und-fehlerklassen.js
 */
'use strict';

// Warum 4xx kein Fehler ist: Ein Lasttest feuert blind. "Schon vorhanden" (409), "nicht erlaubt" (403)
// oder "zu viele Anfragen" (429) sind richtige Antworten eines gesunden Servers. Echte Fehler sind nur
// 5xx und Requests ohne Antwort. Würde man 4xx mitzählen, wäre die Fehlerquote wertlos.
function classifyStatus(status) {
  // Nur genau drei Ziffern gelten als Status: Number() liest auch "2e2" (200), "0x10" oder " 7 ". "000" -> 0 und "FAIL" -> NaN landen unten bei 'error'.
  const n = /^[0-9]{3}$/.test(String(status)) ? Number(status) : NaN;
  if (n >= 200 && n < 300) return 'success';
  if (n >= 400 && n < 500) return 'rejected';
  return 'error';
}

// Die Indexformel ist Teil der Festlegung. Mit GANZEN Prozent rechnen (95 statt 0.95): n * 0.57 ergibt
// für n = 100 in Gleitkomma 56.99999999999999 und damit Index 56 statt 57. Für 0.95 passiert das
// zufällig nicht, aber darauf sollte keine Portierung bauen.
function percentile(sorted, percent) {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length * percent) / 100))];
}

// Es gibt mehrere gültige Perzentil-Definitionen. Diese hier ("nearest rank": ceil(n * p / 100) - 1)
// stand im selben Projekt in einem zweiten Skript. Bei 20 Werten liefert sie den 19. Wert, die Formel
// oben den 20. (das Maximum). Beides ist vertretbar; falsch ist nur, beide nebeneinander zu benutzen.
function percentileNearestRank(sorted, percent) {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((sorted.length * percent) / 100) - 1))];
}

function summarize(rows) {
  const counts = { success: 0, rejected: 0, error: 0 };
  for (const row of rows) counts[classifyStatus(row.status)]++;

  // sort() ohne Vergleichsfunktion sortiert als TEXT: [5, 10, 100] würde zu [10, 100, 5].
  const sorted = rows.map((r) => r.durationMs).sort((a, b) => a - b);
  const n = sorted.length;
  const sum = sorted.reduce((a, b) => a + b, 0);
  return {
    n,
    ...counts,
    errorRate: n === 0 ? 0 : counts.error / n,
    // Math.round rundet .5 auf (10.5 -> 11). awk mit printf "%.0f" und Python mit round() machen
    // daraus 10. Auch die Rundung gehört deshalb in die Festlegung: "halb aufrunden".
    avg: n === 0 ? 0 : Math.round(sum / n),
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    max: n === 0 ? 0 : sorted[n - 1],
  };
}

// Fehlerquote ganzzahlig in Promille, halb aufrunden (6,25 % -> 6.3), dann als Prozent mit einer Stelle.
// toFixed/%.1f/F1/String.format runden je Sprache verschieden (6.25 -> 6.3 oder 6.2)
// und machen die Summary-Zeilen unvergleichbar.
function percentText(errors, n) {
  const tenths = n === 0 ? 0 : Math.floor((2 * errors * 1000 + n) / (2 * n));
  return `${Math.floor(tenths / 10)}.${tenths % 10}`;
}

// Eine Zeile in festem Format: so lassen sich die Ausgaben aller Sprachfassungen per diff vergleichen.
function formatSummary(s) {
  return `n=${s.n} ok=${s.success} rejected=${s.rejected} errors=${s.error} ` +
    `error_rate=${percentText(s.error, s.n)} avg=${s.avg} p50=${s.p50} p95=${s.p95} max=${s.max}`;
}

// --- Demo: dieselben 20 Messwerte wie in allen anderen Sprachfassungen ---
function sampleRows() {
  const rows = [];
  for (let i = 1; i <= 20; i++) {
    let status = '200';
    if (i % 10 === 0) status = '500';
    else if (i === 7) status = '000'; // curl schreibt 000, wenn keine Antwort kam
    else if (i % 4 === 1) status = '404';
    rows.push({ status, durationMs: ((i * 7) % 20) + 1 }); // 1..20 in gemischter Reihenfolge
  }
  return rows;
}

const assert = (ok, what) => { if (!ok) throw new Error(`Prüfung fehlgeschlagen: ${what}`); };

const line = formatSummary(summarize(sampleRows()));
console.log(line);
assert(line === 'n=20 ok=12 rejected=5 errors=3 error_rate=15.0 avg=11 p50=11 p95=20 max=20', 'Summary-Zeile');
assert(formatSummary(summarize([])) === 'n=0 ok=0 rejected=0 errors=0 error_rate=0.0 avg=0 p50=0 p95=0 max=0', 'leere Liste');
assert(formatSummary(summarize([...Array(15)].map(() => ({ status: '200', durationMs: 10 })).concat({ status: '500', durationMs: 10 }))).includes('error_rate=6.3 '), '6,25 Prozent -> 6.3 wie in allen Fassungen');
assert(classifyStatus('2e2') === 'error' && classifyStatus('0x10') === 'error' && classifyStatus('200') === 'success', 'nur drei Ziffern');
assert(classifyStatus('FAIL') === 'error' && classifyStatus(302) === 'error' && classifyStatus('429') === 'rejected', 'Klassen');

const oneToTwenty = Array.from({ length: 20 }, (_, i) => i + 1);
assert(percentile(oneToTwenty, 95) === 20 && percentileNearestRank(oneToTwenty, 95) === 19, 'zwei Formeln, zwei Ergebnisse');
assert(percentile([42], 95) === 42, 'ein Wert: Index wird geklemmt');
assert(Math.floor(100 * 0.57) === 56 && Math.floor((100 * 57) / 100) === 57, 'Gleitkomma-Falle');
console.log('ok');
