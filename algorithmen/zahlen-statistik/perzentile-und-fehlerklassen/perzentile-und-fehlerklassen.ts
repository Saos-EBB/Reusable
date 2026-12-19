/*
 * Perzentile und Fehlerklassen für Lasttests, in mehreren Sprachen deckungsgleich (TypeScript-Fassung)
 *
 * Wozu:      Ein Lasttest wird an mehreren Stellen ausgewertet (Live-Ansicht, Abschlussbericht,
 *            Nachauswertung). Damit alle dieselben Zahlen zeigen, gibt es EINE festgelegte Rechenregel,
 *            die in jeder Sprache genau so umgesetzt wird.
 * Ablauf:    1. Status klassifizieren: 2xx = Erfolg, 4xx = erwartete Ablehnung, alles andere = Fehler
 *               (5xx, "000" = keine Verbindung/Timeout, nicht-numerisch).
 *            2. Dauern aufsteigend sortieren (numerisch!).
 *            3. Perzentil p: Element bei Index floor(n * p / 100), geklemmt auf n - 1. Leere Liste -> 0.
 *            4. Mittelwert: Summe / n, kaufmännisch auf ganze ms gerundet. Leere Liste -> 0.
 *            5. Fehlerquote = Fehler / alle Requests. 4xx zählen NICHT als Fehler.
 * Herkunft:  eigenes Projekt (privat): engine/dashboard/lib/aggregator.js, engine/cpp/src/summary.cpp, engine/login-capacity.sh
 * Braucht:   nichts (geprüft mit Node 22, tsc 6).
 * Starten:   node perzentile-und-fehlerklassen.ts
 * Geprüft:   ja, am 2026-11-15 mit node perzentile-und-fehlerklassen.ts und tsc --noEmit --strict
 */

type StatusClass = 'success' | 'rejected' | 'error';

interface Row {
  status: string | number; // wie gemessen: "200", "000" (keine Antwort), "FAIL"
  durationMs: number;
}

interface Summary {
  n: number;
  counts: Record<StatusClass, number>;
  errorRate: number; // 0..1
  avg: number;
  p50: number;
  p95: number;
  max: number;
}

// 4xx ist bei einem Lasttest eine richtige Antwort eines gesunden Servers (409, 403, 429) und kein
// Fehler. Echte Fehler sind nur 5xx und Requests ohne Antwort.
function classifyStatus(status: string | number): StatusClass {
  // Nur genau drei Ziffern gelten als Status: Number() liest auch "2e2" (200), "0x10" oder " 7 ". "000" -> 0 und "FAIL" -> NaN enden unten bei 'error'.
  const n = /^[0-9]{3}$/.test(String(status)) ? Number(status) : NaN;
  if (n >= 200 && n < 300) return 'success';
  if (n >= 400 && n < 500) return 'rejected';
  return 'error';
}

// Ganze Prozent statt 0.95: n * 0.57 ergibt für n = 100 in Gleitkomma 56.99999999999999 (Index 56 statt 57).
function percentile(sorted: readonly number[], percent: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.floor((sorted.length * percent) / 100));
  return sorted[index]!;
}

function summarize(rows: readonly Row[]): Summary {
  // Record<StatusClass, number> zwingt dazu, jede Klasse anzulegen: eine neue Klasse ohne Zähler
  // fällt schon beim Übersetzen auf.
  const counts: Record<StatusClass, number> = { success: 0, rejected: 0, error: 0 };
  for (const row of rows) counts[classifyStatus(row.status)]++;

  // sort() ohne Vergleichsfunktion sortiert als TEXT: [5, 10, 100] würde zu [10, 100, 5].
  const sorted = rows.map((r) => r.durationMs).sort((a, b) => a - b);
  const n = sorted.length;
  const sum = sorted.reduce((a, b) => a + b, 0);
  return {
    n,
    counts,
    errorRate: n === 0 ? 0 : counts.error / n,
    avg: n === 0 ? 0 : Math.round(sum / n), // .5 wird aufgerundet; in anderen Sprachen ausdrücklich nachbauen
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    max: sorted[n - 1] ?? 0,
  };
}

// Fehlerquote ganzzahlig in Promille, halb aufrunden (6,25 % -> 6.3), dann als Prozent mit einer Stelle.
// toFixed/%.1f/F1/String.format runden je Sprache verschieden (6.25 -> 6.3 oder 6.2)
// und machen die Summary-Zeilen unvergleichbar.
function percentText(errors: number, n: number): string {
  const tenths = n === 0 ? 0 : Math.floor((2 * errors * 1000 + n) / (2 * n));
  return `${Math.floor(tenths / 10)}.${tenths % 10}`;
}

// Eine Zeile in festem Format: so lassen sich die Ausgaben aller Sprachfassungen per diff vergleichen.
function formatSummary(s: Summary): string {
  return `n=${s.n} ok=${s.counts.success} rejected=${s.counts.rejected} errors=${s.counts.error} ` +
    `error_rate=${percentText(s.counts.error, s.n)} avg=${s.avg} p50=${s.p50} p95=${s.p95} max=${s.max}`;
}

// --- Demo: dieselben 20 Messwerte wie in allen anderen Sprachfassungen ---
function sampleRows(): Row[] {
  const rows: Row[] = [];
  for (let i = 1; i <= 20; i++) {
    let status = '200';
    if (i % 10 === 0) status = '500';
    else if (i === 7) status = '000';
    else if (i % 4 === 1) status = '404';
    rows.push({ status, durationMs: ((i * 7) % 20) + 1 }); // 1..20 in gemischter Reihenfolge
  }
  return rows;
}

function check(condition: boolean, what: string): void {
  if (!condition) throw new Error(`Prüfung fehlgeschlagen: ${what}`);
}

const line = formatSummary(summarize(sampleRows()));
console.log(line);
check(line === 'n=20 ok=12 rejected=5 errors=3 error_rate=15.0 avg=11 p50=11 p95=20 max=20', 'Summary-Zeile');
check(formatSummary(summarize([])) === 'n=0 ok=0 rejected=0 errors=0 error_rate=0.0 avg=0 p50=0 p95=0 max=0', 'leere Liste');
check(formatSummary(summarize([...Array(15)].map(() => ({ status: '200', durationMs: 10 })).concat({ status: '500', durationMs: 10 }))).includes('error_rate=6.3 '), '6,25 Prozent -> 6.3 wie in allen Fassungen');
check(classifyStatus('2e2') === 'error' && classifyStatus('0x10') === 'error' && classifyStatus('200') === 'success', 'nur drei Ziffern');
check(classifyStatus('FAIL') === 'error' && classifyStatus(302) === 'error' && classifyStatus('429') === 'rejected', 'Klassen');
check(percentile([42], 95) === 42, 'ein Wert: Index wird geklemmt');
console.log('ok');
