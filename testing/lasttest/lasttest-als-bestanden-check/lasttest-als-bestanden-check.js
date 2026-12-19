'use strict';
/*
 * Lasttest als Regel: fester Lauf, Grenzwerte aus dem Profil, Exit-Code (Auswertung)
 *
 * Wozu:      Macht aus „wir haben mal einen Lasttest gemacht" eine wiederholbare Prüfung der eigenen
 *            Anwendung: immer dieselbe Rate und Dauer, feste Grenzwerte, am Ende bestanden oder nicht.
 *            Über den Exit-Code lässt sich das vor jeder größeren Änderung oder in der CI laufen lassen.
 * Ablauf:    1. Grenzwerte und Routenklassen aus Umgebungsvariablen CHECK_* lesen; fehlt eine: Exit 2.
 *            2. Lastgenerator als Kindprozess mit fester Rate und Dauer starten (spawnSync).
 *            3. Den neuesten Log-Ordner nehmen und alle CSV-Zeilen (zeit,methode,pfad,status,ms) lesen.
 *            4. Jede Zeile einer Routenklasse zuordnen (auth / heavy / fast) und Statuscodes zählen.
 *            5. p95 je Klasse, Anteil 503, Anzahl 5xx und Timeouts mit den Grenzwerten vergleichen.
 *            6. Exit 0 = bestanden, 1 = nicht bestanden, 2 = Lauf nicht möglich.
 * Herkunft:  eigenes Projekt (privat): engine/cpp/check.js, README.md (Abschnitt „Lasttest als Regel"),
 *            Grenzwerte CHECK_* aus targets/yourbrand/target.sh
 * Braucht:   Node ≥ 22 (fetch, AbortSignal.timeout), keine Pakete. Im Original erzeugt ein eigener
 *            C++-Generator die Last; hier steckt ein kleiner Generator in derselben Datei
 *            (Aufruf mit --generate), damit das Beispiel für sich läuft.
 * Starten:   ./lasttest-als-bestanden-check.sh   (setzt die CHECK_*-Variablen, startet einen
 *            Testserver auf 127.0.0.1 und ruft dann `node lasttest-als-bestanden-check.js` auf)
 * Geprüft:   ja, am 2026-11-16 mit ./lasttest-als-bestanden-check.sh (Exit 0, 1 und 2 durchgespielt)
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const env = process.env;

// Sicherung: Lasttests gehören nur auf eigene Systeme. Hier sind nur lokale Adressen erlaubt;
// für einen eigenen Staging-Stack die Liste bewusst erweitern.
function localBaseUrl() {
  const url = new URL(env.BASE_URL || '');
  if (!['localhost', '127.0.0.1'].includes(url.hostname)) {
    throw new Error(`BASE_URL ${url.hostname} ist kein lokales Ziel`);
  }
  return url.origin;
}

// ------------------------------------------------------------ Lastgenerator
// Kindprozess: `node <datei> --generate <logDir>`. Schickt RATE Requests pro Sekunde im festen
// Takt, unabhängig davon, wie schnell die Antworten kommen („open loop"). Nur so zeigt sich
// Rückstau: ein Generator, der erst nach der Antwort den nächsten Request schickt, bremst mit.
async function generate(logDir) {
  const base = localBaseUrl();
  const rate = Number(env.CHECK_RATE), duration = Number(env.CHECK_DURATION);
  const paths = str('CHECK_PATHS').split(',');
  const lines = [];
  const pending = [];
  const total = rate * duration;
  await new Promise((resolve) => {
    let sent = 0;
    const timer = setInterval(() => {
      const p = paths[sent % paths.length];
      const start = performance.now();
      pending.push(
        fetch(base + p, { signal: AbortSignal.timeout(5000) })
          .then((res) => res.arrayBuffer().then(() => String(res.status)))
          .catch(() => '000') // Timeout oder keine Verbindung
          .then((status) => lines.push(`${new Date().toISOString()},GET,${p},${status},${Math.round(performance.now() - start)}`)),
      );
      if (++sent >= total) { clearInterval(timer); resolve(); }
    }, 1000 / rate);
  });
  await Promise.all(pending); // Nachlauf: offene Antworten noch einsammeln
  fs.mkdirSync(logDir, { recursive: true });
  fs.writeFileSync(path.join(logDir, 'worker-1.csv'), lines.join('\n') + '\n');
}

// --------------------------------------------------------------- Auswertung

// Textwert aus dem Profil, ebenfalls Pflicht (CHECK_PATHS): sonst käme ein TypeError statt "fehlt im Profil".
function str(name) {
  if (!env[name]) {
    console.error(`Fehler: ${name} fehlt im Profil`);
    process.exit(2);
  }
  return env[name];
}

// Pflichtwert aus dem Profil. Bewusst kein Default: ein Check, der mit stillen Standardwerten
// „besteht", prüft nichts. Fehlt etwas, endet der Lauf mit Exit 2 und sagt, was fehlt.
function num(name) {
  const v = Number(env[name]);
  if (!env[name] || !Number.isFinite(v)) {
    console.error(`Fehler: ${name} fehlt im Profil`);
    process.exit(2);
  }
  return v;
}

// p95 nach der Rangmethode: der Wert, unter dem 95 % der Messungen liegen. Kein Mittelwert,
// weil wenige sehr langsame Antworten darin untergehen würden.
function p95(values) {
  const s = [...values].sort((a, b) => a - b); // ohne Vergleichsfunktion sortiert JS als Text
  return s.length ? s[Math.min(s.length - 1, Math.ceil(s.length * 0.95) - 1)] : 0;
}

// Reine Funktion: CSV-Zeilen + Grenzwerte → Urteil. Getrennt vom Starten, damit sie testbar ist.
function evaluate(lines, limits) {
  const classes = { fast: [], heavy: [], auth: [] };
  const counts = { total: 0, s000: 0, s503: 0, s5xx: 0 };
  for (const line of lines) {
    const [, , p, status, ms] = line.split(',');
    if (!ms) continue; // Leerzeile oder abgeschnittene letzte Zeile
    counts.total++;
    // Reihenfolge zählt: auth vor heavy, alles Übrige ist fast.
    const cls = limits.authRe.test(p) ? 'auth' : limits.heavyRe.test(p) ? 'heavy' : 'fast';
    classes[cls].push(Number(ms));
    if (status === '000') counts.s000++;
    else if (status === '503') counts.s503++; // 503 = „überlastet, später wieder": begrenzt erlaubt
    else if (status[0] === '5') counts.s5xx++; // jedes andere 5xx ist ein Fehler der App
  }
  const failures = [];
  const pct503 = counts.total ? (100 * counts.s503) / counts.total : 0;
  // Ein Lauf ohne Requests darf nicht als bestanden gelten (Generator kaputt, falscher Ordner).
  if (counts.total === 0) failures.push('keine Requests im Log');
  if (counts.s000) failures.push(`${counts.s000} × 000/Timeout`);
  if (counts.s5xx) failures.push(`${counts.s5xx} × 5xx (ohne 503)`);
  if (pct503 > limits.max503) failures.push(`503 ${pct503.toFixed(2)} % > ${limits.max503} %`);
  const rows = [], warnings = [];
  for (const [cls, values] of Object.entries(classes)) {
    const v = p95(values), ok = v <= limits.budget[cls];
    rows.push(`${cls.padEnd(6)} ${String(values.length).padStart(6)} Requests  p95 ${String(v).padStart(5)} ms  Budget ${limits.budget[cls]} ms  ${ok ? 'ok' : 'ÜBER BUDGET'}`);
    // Leere Klasse besteht sonst still (p95 0 <= Budget), z. B. bei Tippfehler in CHECK_HEAVY_RE: warnen.
    if (values.length === 0) warnings.push(`Klasse ${cls} ohne Requests (Pfade/Regex im Profil prüfen)`);
    if (!ok) failures.push(`${cls} p95 ${v} ms > ${limits.budget[cls]} ms`);
  }
  return { counts, pct503, rows, warnings, failures };
}

function main() {
  str('CHECK_PATHS'); // früh prüfen: der Generator läuft als Kindprozess, ein Fehler dort wäre schwerer zu lesen
  const rate = num('CHECK_RATE'), duration = num('CHECK_DURATION');
  const limits = {
    max503: num('CHECK_MAX_503_PCT'),
    budget: { fast: num('CHECK_P95_MS_FAST'), heavy: num('CHECK_P95_MS_HEAVY'), auth: num('CHECK_P95_MS_AUTH') },
    // Fehlt eine Regex, passt '^$' auf keinen Pfad: die Klasse bleibt leer.
    heavyRe: new RegExp(env.CHECK_HEAVY_RE || '^$'),
    authRe: new RegExp(env.CHECK_AUTH_RE || '^$'),
  };
  const logsRoot = env.CHECK_LOGS_ROOT || path.join(process.cwd(), 'check-logs');
  fs.mkdirSync(logsRoot, { recursive: true });

  console.log(`Lauf: ${rate} req/s, ${duration} s gegen ${localBaseUrl()} …`);
  // spawnSync blockiert, bis der Generator fertig ist. Das ist hier gewollt: erst messen,
  // dann auswerten. Der Generator erbt die Umgebung und damit das Profil.
  const runName = new Date().toISOString().replace(/[:.]/g, '-');
  const gen = spawnSync(process.execPath, [__filename, '--generate', path.join(logsRoot, runName)], { encoding: 'utf8' });
  if (gen.status !== 0) {
    console.error(gen.stderr || gen.stdout);
    process.exit(2);
  }

  // Der Generator legt pro Lauf einen Ordner an. Statt den Namen zu erraten: der mit der
  // jüngsten Änderungszeit ist der Lauf von eben.
  const runDir = fs.readdirSync(logsRoot).map((d) => path.join(logsRoot, d))
    .filter((d) => fs.statSync(d).isDirectory())
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
  const lines = fs.readdirSync(runDir).flatMap((f) => fs.readFileSync(path.join(runDir, f), 'utf8').split('\n'));

  const { counts, pct503, rows, warnings, failures } = evaluate(lines, limits);
  console.log(`== Check (${counts.total} Requests) ==`);
  console.log(`000/Timeout ${counts.s000} · 5xx ohne 503 ${counts.s5xx} · 503 ${counts.s503} (${pct503.toFixed(2)} %, erlaubt ${limits.max503} %)`);
  for (const row of rows) console.log(row);
  for (const w of warnings) console.log(`Warnung: ${w}`);
  console.log(failures.length ? `NICHT BESTANDEN: ${failures.join('; ')}` : 'BESTANDEN');
  process.exit(failures.length ? 1 : 0);
}

if (process.argv[2] === '--generate') {
  generate(process.argv[3]).catch((e) => { console.error('Fehler:', e.message); process.exit(2); });
} else {
  try { main(); } catch (e) { console.error('Fehler:', e.message); process.exit(2); }
}
