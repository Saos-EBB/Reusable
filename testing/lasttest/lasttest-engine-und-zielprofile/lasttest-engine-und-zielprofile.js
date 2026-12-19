#!/usr/bin/env node
// Live-Dashboard für Lasttest-Skripte: startet das Skript, liest dessen CSV-Zeilen mit, schickt Zwischenstände per SSE
//
// Wozu:      Die Lasttest-Skripte (Bash/curl) schreiben pro Worker eine CSV-Datei und zeigen erst am Ende
//            eine Zusammenfassung. Dieses kleine Dashboard startet einen Lauf auf Knopfdruck, liest die
//            wachsenden CSVs mit und zeigt im Browser laufend Durchsatz, p95 und Fehler je Endpunkt.
//            Es fasst die Skripte nicht an: es liest nur ihre Dateien und startet sie als Kindprozess.
// Ablauf:    1. POST /api/start startet das Lauf-Skript als Anführer einer eigenen Prozessgruppe.
//            2. Das Skript nennt auf stdout seinen Log-Ordner („Logs: <pfad>"); ab da wird mitgelesen.
//            3. Jede Sekunde: neue Dateien öffnen, aus jeder nur die seit dem letzten Mal angehängten
//               Bytes lesen (Dateideskriptor + Offset merken), Zeilen in den Aggregator geben.
//            4. Zwischenstand an alle verbundenen Browser schicken (Server-Sent Events).
//            5. Endet das Skript, ein letztes Mal lesen und das Endergebnis schicken.
//            6. POST /api/stop beendet die ganze Prozessgruppe (Skript, Subshells, curl).
// Herkunft:  YourBrand: backend/scripts/eigenes Projekt (privat)/dashboard/server.js, dashboard/lib/tailer.js,
//            dashboard/lib/aggregator.js, dashboard/lib/runner.js, dashboard/lib/dockerStats.js
// Braucht:   node ≥ 18 (ohne Pakete), bash für das Lauf-Skript. Geprüft mit node v22.
// Starten:   node lasttest-engine-und-zielprofile.js            (Demo mit Assertions, beendet sich selbst)
//            node lasttest-engine-und-zielprofile.js serve ./run.sh   (Dashboard auf http://127.0.0.1:4300)
//            Das Lauf-Skript bekommt <worker> <sekunden> als Argumente, muss „Logs: <ordner>" ausgeben
//            und dort Dateien user_<n>.csv mit Zeilen `zeit,methode,pfad,status,dauer_ms` schreiben.
// Geprüft:   ja, am 2026-11-16 mit node lasttest-engine-und-zielprofile.js
//
// Das Dashboard ist ein Werkzeug für die eigene Anwendung auf dem eigenen Rechner. Es bindet nur an
// 127.0.0.1: es kann Prozesse starten und hat keine Anmeldung, darf also nie im Netz erreichbar sein.
'use strict';

const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { spawn, execFile } = require('child_process');
const { EventEmitter } = require('events');

// ---------------------------------------------------------------- Auswertung
function parseRow(line) {
  const parts = line.split(',');
  if (parts.length !== 5) return null;            // Kopfzeile, halbe oder fremde Zeile: überspringen
  const durationMs = Number(parts[4]);
  if (!Number.isFinite(durationMs)) return null;
  return { method: parts[1], path: parts[2], status: parts[3], durationMs };
}

// Bei einem Lasttest sind 4xx erwartet (doppelte Anfrage, fehlendes Recht, Limit erreicht). Als Fehler
// zählen nur 5xx und „000" (keine Verbindung/Timeout). Sonst sieht jede Fehlerquote schlimmer aus, als sie ist.
function categorize(status) {
  const n = Number(status);
  if (n >= 200 && n < 400) return 'success';
  if (n >= 400 && n < 500) return 'expectedReject';
  return 'error';
}

function durationStats(durations) {
  const sorted = [...durations].sort((a, b) => a - b);
  const n = sorted.length;
  if (n === 0) return { n: 0, avg: 0, p95: 0, max: 0 };
  // Dieselbe p95-Formel wie in der awk-Auswertung der Skripte verwenden (Rangmethode: ceil(n*0.95)-ter Wert,
  // 1-basiert, also Index ceil(n*0.95)-1), sonst zeigen Live-Ansicht und Abschlussbericht verschiedene Zahlen.
  const p95 = sorted[Math.min(Math.ceil(n * 0.95), n) - 1];
  return { n, avg: Math.round(sorted.reduce((a, b) => a + b, 0) / n), p95, max: sorted[n - 1] };
}

class Aggregator {
  constructor() {
    this.byPath = new Map();          // "GET /items" -> { durations, success, expectedReject, error }
    this.recent = [];                 // Ankunftszeiten für den gleitenden Durchsatz
  }

  add(row) {
    const key = `${row.method} ${row.path}`;
    let bucket = this.byPath.get(key);
    if (!bucket) this.byPath.set(key, (bucket = { durations: [], success: 0, expectedReject: 0, error: 0 }));
    bucket.durations.push(row.durationMs);
    bucket[categorize(row.status)]++;
    this.recent.push(Date.now());
  }

  snapshot(windowMs = 10_000) {
    const now = Date.now();
    while (this.recent.length && now - this.recent[0] > windowMs) this.recent.shift();
    const perPath = {};
    let total = 0;
    let errors = 0;
    for (const [key, b] of this.byPath) {
      perPath[key] = { ...durationStats(b.durations), success: b.success, expectedReject: b.expectedReject, error: b.error };
      total += b.durations.length;
      errors += b.error;
    }
    return { total, errors, throughput: this.recent.length / (windowMs / 1000), perPath };
  }
}

// ---------------------------------------------------------------- Mitlesen
// Merkt sich pro Datei Deskriptor und Offset. Jeder Durchgang liest nur die neuen Bytes; nie eine Datei
// von vorn. Bei tausenden Dateien bleibt readdir() der Kostenpunkt: dann das Poll-Intervall vergrößern.
class Tailer {
  constructor(fileRe = /^user_\d+\.csv$/) {
    this.fileRe = fileRe;
    this.files = new Map();           // name -> { fd, offset, leftover }
  }

  async poll(dir) {
    for (const name of await fsp.readdir(dir).catch(() => [])) {
      if (!this.fileRe.test(name) || this.files.has(name)) continue;
      try {
        this.files.set(name, { fd: await fsp.open(path.join(dir, name), 'r'), offset: 0, leftover: '' });
      } catch { /* zwischen readdir und open verschwunden: nächster Durchgang */ }
    }
    const rows = [];
    for (const entry of this.files.values()) await this.#readNew(entry, rows);
    return rows;
  }

  async #readNew(entry, rows) {
    const buf = Buffer.alloc(64 * 1024);
    for (;;) {
      const { bytesRead } = await entry.fd.read(buf, 0, buf.length, entry.offset).catch(() => ({ bytesRead: 0 }));
      if (bytesRead === 0) return;
      entry.offset += bytesRead;
      // Der Schreiber kann mitten in einer Zeile sein. Das letzte, unvollständige Stück aufheben und
      // erst mit dem nächsten Lesen verarbeiten, sonst entstehen halbe Zeilen mit falscher Dauer.
      // (Ein Multibyte-Zeichen an der Blockgrenze wäre hier ein Problem; die CSV ist reines ASCII.)
      const lines = (entry.leftover + buf.toString('utf8', 0, bytesRead)).split('\n');
      entry.leftover = lines.pop();
      for (const line of lines) {
        const row = parseRow(line);
        if (row) rows.push(row);
      }
      if (bytesRead < buf.length) return;
    }
  }

  async close() {
    for (const entry of this.files.values()) await entry.fd.close().catch(() => {});
    this.files.clear();
  }
}

// ---------------------------------------------------------------- Lauf starten und stoppen
class Runner extends EventEmitter {
  constructor(script) {
    super();
    this.script = script;
    this.child = null;
  }

  isActive() { return this.child !== null; }

  start(workers, seconds) {
    if (this.isActive()) throw new Error('es läuft schon ein Lauf');
    // Eingaben landen als Argumente in einem Prozess: nur positive Ganzzahlen durchlassen.
    for (const n of [workers, seconds]) {
      if (!Number.isInteger(n) || n < 1 || n > 100_000) throw new Error('workers/seconds müssen positive Ganzzahlen sein');
    }
    // detached: true macht das Kind zum Anführer einer eigenen Prozessgruppe. Alle Nachkommen
    // (Subshells, jedes curl) erben die Gruppe; nur so lässt sich später alles auf einmal beenden.
    // Kein `shell: true`: die Argumente gehen als Liste an exec, nichts wird von einer Shell gedeutet.
    const child = spawn(this.script, [String(workers), String(seconds)], {
      cwd: path.dirname(this.script), detached: true, stdio: ['ignore', 'pipe', 'inherit'],
    });
    this.child = child;
    let logDir = null;
    let buffered = '';
    child.stdout.on('data', (chunk) => {
      if (logDir) return;                         // danach interessiert stdout nicht mehr
      // Zeilenweise puffern: ein Chunk kann mitten in „Logs: …" enden.
      buffered += chunk.toString('utf8');
      const lines = buffered.split('\n');
      buffered = lines.pop();
      for (const line of lines) {
        const match = line.match(/^Logs:\s+(\S+)/);
        if (match) {
          logDir = path.resolve(path.dirname(this.script), match[1]);
          this.emit('logdir', logDir);
          return;
        }
      }
    });
    child.on('error', () => { this.child = null; this.emit('exit', { code: -1, hadLogDir: false }); });
    child.on('exit', (code) => {
      if (this.child !== child) return;
      this.child = null;
      this.emit('exit', { code, hadLogDir: logDir !== null });
    });
    return child.pid;
  }

  stop(graceMs = 3000) {
    if (!this.isActive()) return false;
    const pid = this.child.pid;
    // Negative PID = ganze Prozessgruppe. Erst SIGTERM, nach der Schonfrist SIGKILL für alles, was
    // noch lebt (curl mitten im Request reagiert manchmal träge). kill(…, 0) prüft nur die Existenz.
    try { process.kill(-pid, 'SIGTERM'); } catch { return false; }
    setTimeout(() => {
      try { process.kill(-pid, 0); process.kill(-pid, 'SIGKILL'); } catch { /* Gruppe ist schon weg */ }
    }, graceMs).unref();
    return true;
  }
}

// ---------------------------------------------------------------- CPU/Speicher der Container (optional)
// `filters` sind Namensteile. Erst `docker ps --filter name=` (mehrere Filter = ODER), dann `docker stats`
// mit den gefundenen Namen: so tauchen skalierte Replikas von selbst auf, und ein fehlender Container
// lässt nicht den ganzen stats-Aufruf scheitern. Ausgabe als JSON pro Zeile lesen, nie die Tabelle zerlegen.
function pollDockerStats(filters) {
  const run = (args) => new Promise((resolve) => {
    execFile('docker', args, { timeout: 5000 }, (err, stdout) => resolve(err ? [] : stdout.trim().split('\n').filter(Boolean)));
  });
  return run(['ps', '--format', '{{.Names}}', ...filters.flatMap((f) => ['--filter', `name=${f}`])]).then(async (names) => {
    if (names.length === 0) return [];
    const lines = await run(['stats', '--no-stream', '--format', '{{json .}}', ...names]);
    return lines.flatMap((line) => {
      try { const s = JSON.parse(line); return [{ name: s.Name, cpu: s.CPUPerc, mem: s.MemUsage }]; } catch { return []; }
    });
  });
}

// ---------------------------------------------------------------- HTTP-Server mit SSE
const PAGE = `<!doctype html><meta charset="utf-8"><title>Lasttest</title>
<style>body{font:15px system-ui;margin:2rem;max-width:60rem}td,th{padding:.2rem .8rem;text-align:right}td:first-child,th:first-child{text-align:left}</style>
<h1>Lasttest</h1>
<p><input id="w" type="number" value="4" min="1"> Worker <input id="s" type="number" value="10" min="1"> Sekunden
<button id="go">Start</button> <button id="stop">Stopp</button> <span id="phase"></span></p>
<p id="sum"></p><table id="t"></table><p id="docker"></p>
<script>
const $ = (id) => document.getElementById(id);
const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
$('go').onclick = () => post('/api/start', { workers: +$('w').value, seconds: +$('s').value });
$('stop').onclick = () => post('/api/stop');
function show(phase, d) {
  $('phase').textContent = phase;
  $('sum').textContent = d.total + ' Requests, ' + d.errors + ' Fehler, ' + d.throughput.toFixed(1) + ' req/s';
  const t = $('t'); t.replaceChildren();
  // textContent statt innerHTML: Pfade kommen aus Dateien, nicht aus eigenem Code.
  const row = (cells, tag) => { const tr = t.insertRow(); for (const c of cells) { const td = document.createElement(tag); td.textContent = c; tr.append(td); } };
  row(['Endpunkt', 'n', 'avg', 'p95', 'max', '4xx', 'Fehler'], 'th');
  for (const [k, v] of Object.entries(d.perPath).sort()) row([k, v.n, v.avg, v.p95, v.max, v.expectedReject, v.error], 'td');
  $('docker').textContent = (d.docker || []).map((c) => c.name + ' ' + c.cpu + ' ' + c.mem).join(' | ');
}
// EventSource verbindet sich nach einem Abbruch von selbst neu.
const es = new EventSource('/api/events');
es.addEventListener('started', () => { $('phase').textContent = 'läuft'; });
es.addEventListener('tick', (e) => show('läuft', JSON.parse(e.data)));
es.addEventListener('finished', (e) => show('fertig', JSON.parse(e.data)));
es.addEventListener('run-error', (e) => { $('phase').textContent = JSON.parse(e.data).message; });
</script>`;

function createDashboard({ script, pollMs = 1000, containers = [] }) {
  const runner = new Runner(script);
  const clients = new Set();
  let run = null;                     // { logDir, tailer, aggregator } solange mitgelesen wird
  let dockerStats = [];

  const broadcast = (event, data) => {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of clients) res.write(payload);
  };

  // Nur ein Leser gleichzeitig: Timer und Abschluss dürfen sich nicht überholen, sonst liest der eine
  // Durchgang Bytes, die der andere gerade verarbeitet, und Zeilen zählen doppelt.
  let reading = Promise.resolve();
  const readNew = () => (reading = reading.then(async () => {
    if (!run) return null;
    for (const row of await run.tailer.poll(run.logDir)) run.aggregator.add(row);
    return { ...run.aggregator.snapshot(), docker: dockerStats };
  }));

  const timers = [setInterval(async () => {
    const tick = await readNew();
    if (tick) broadcast('tick', tick);
  }, pollMs)];
  if (containers.length) timers.push(setInterval(async () => { dockerStats = await pollDockerStats(containers); }, 2000));

  runner.on('logdir', (logDir) => {
    run = { logDir, tailer: new Tailer(), aggregator: new Aggregator() };
    broadcast('started', { logDir });
  });
  runner.on('exit', async ({ code, hadLogDir }) => {
    if (!hadLogDir) {
      // Ohne diese Meldung bliebe die Seite stumm, wenn das Skript schon bei der Vorbereitung scheitert.
      broadcast('run-error', { message: `Skript endete mit Code ${code}, bevor es einen Log-Ordner nannte` });
      return;
    }
    const final = await readNew();      // letzte Zeilen holen, die nach dem letzten Tick kamen
    await run.tailer.close();           // Deskriptoren freigeben, sonst sammeln sie sich über viele Läufe
    run = null;
    broadcast('finished', { ...final, code });
  });

  const sendJson = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const readJson = (req) => new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => { data += chunk; if (data.length > 1e5) req.destroy(); });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch (err) { reject(err); } });
    req.on('error', reject);
  });

  const server = http.createServer(async (req, res) => {
    // Host-Header prüfen: Bindung an 127.0.0.1 allein wehrt DNS-Rebinding nicht ab (fremde Domain, die auf 127.0.0.1 zeigt).
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host ?? '')) return sendJson(res, 403, { error: 'nur lokal' });
    const route = `${req.method} ${req.url}`;
    if (route === 'GET /') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(PAGE);
    }
    if (route === 'GET /api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(':ok\n\n');             // Kommentarzeile: schickt die Header sofort los
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (route === 'GET /api/state') return sendJson(res, 200, { active: runner.isActive() });
    // Die POST-Routen verlangen JSON. Eine fremde Webseite kann per Formular nur „einfache" Requests
    // ohne diesen Content-Type an localhost schicken; so löst sie hier keinen Lauf aus.
    if (req.method === 'POST' && !String(req.headers['content-type']).startsWith('application/json')) {
      return sendJson(res, 415, { error: 'Content-Type application/json erwartet' });
    }
    if (route === 'POST /api/start') {
      let body;
      try { body = await readJson(req); } catch { return sendJson(res, 400, { error: 'kein gültiges JSON' }); }
      try {
        return sendJson(res, 202, { started: true, pid: runner.start(body.workers, body.seconds) });
      } catch (err) {
        return sendJson(res, 409, { error: err.message });
      }
    }
    if (route === 'POST /api/stop') {
      const stopped = runner.stop();
      return sendJson(res, stopped ? 202 : 409, { stopped });
    }
    sendJson(res, 404, { error: 'unbekannt' });
  });

  const close = async () => {
    timers.forEach(clearInterval);
    runner.stop(200);
    for (const res of clients) res.end();
    await new Promise((resolve) => server.close(resolve));
  };
  return { server, runner, close };
}

// ---------------------------------------------------------------- Einstieg
async function demo() {
  const assert = require('assert/strict');
  const os = require('os');
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'dashboard-demo-'));

  // Ersatz für das echte Lauf-Skript. Es erzeugt keinen Netzwerkverkehr, schreibt aber wie das Original:
  // „Logs: <ordner>" auf stdout, je Worker eine CSV, Zeilen einzeln angehängt. `sleep` als eigener
  // Prozess zeigt außerdem, dass Stopp auch Enkelprozesse erreicht.
  const script = path.join(dir, 'run.sh');
  await fsp.writeFile(script, `#!/usr/bin/env bash
workers="$1"; seconds="$2"
[ "$workers" = 99 ] && exit 3                      # Demo: Scheitern vor dem Log-Ordner
log_dir="logs/$(date +%s%N)"; mkdir -p "$log_dir"
echo "Vorbereitung fertig"; echo "Logs: $log_dir"
for (( w = 0; w < workers; w++ )); do
  (
    for (( i = 0; i < seconds * 10; i++ )); do
      status=200; (( i % 10 == 9 )) && status=409; (( i == 5 )) && status=503
      echo "2026-01-01T00:00:00+00:00,GET,/items,$status,$(( 10 + i ))" >> "$log_dir/user_$w.csv"
      sleep 0.1
    done
  ) &
done
wait
`, { mode: 0o755 });

  const dashboard = createDashboard({ script, pollMs: 200 });
  await new Promise((resolve) => dashboard.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${dashboard.server.address().port}`;
  const post = (url, body) => fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  // SSE als Client mitlesen (im Browser erledigt das EventSource).
  const events = [];
  const waiters = [];
  const abort = new AbortController();
  const stream = await fetch(`${base}/api/events`, { signal: abort.signal });
  (async () => {
    let buffered = '';
    for await (const chunk of stream.body.pipeThrough(new TextDecoderStream())) {
      buffered += chunk;
      const blocks = buffered.split('\n\n');
      buffered = blocks.pop();
      for (const block of blocks) {
        const m = block.match(/^event: (.+)\ndata: (.+)$/);
        if (!m) continue;
        events.push({ event: m[1], data: JSON.parse(m[2]) });
        waiters.splice(0).forEach((wake) => wake());
      }
    }
  })().catch(() => {});
  const waitFor = async (name, from = 0) => {
    for (;;) {
      const found = events.slice(from).find((e) => e.event === name);
      if (found) return found.data;
      await new Promise((resolve) => waiters.push(resolve));
    }
  };

  try {
    // 1) Ganzer Lauf: 3 Worker, 1 Sekunde = 30 Zeilen.
    assert.equal((await post('/api/start', { workers: 3, seconds: 1 })).status, 202);
    assert.equal((await post('/api/start', { workers: 3, seconds: 1 })).status, 409, 'zweiter Start wird abgelehnt');
    const final = await waitFor('finished');
    assert.ok(events.some((e) => e.event === 'tick'), 'Zwischenstände während des Laufs');
    assert.equal(final.total, 30, 'jede Zeile genau einmal gezählt');
    const items = final.perPath['GET /items'];
    assert.deepEqual([items.success, items.expectedReject, items.error], [24, 3, 3], '4xx zählt nicht als Fehler');
    assert.equal(final.errors, 3);
    assert.equal(items.max, 19);
    assert.equal(items.p95, 19);

    // 2) Stopp beendet die ganze Gruppe, auch die Subshells und ihre sleep-Prozesse.
    let mark = events.length;
    const { pid } = await (await post('/api/start', { workers: 2, seconds: 60 })).json();
    await waitFor('tick', mark);
    assert.equal((await post('/api/stop', {})).status, 202);
    const stopped = await waitFor('finished', mark);
    assert.ok(stopped.total < 100, 'Lauf wurde vorzeitig beendet');
    await new Promise((resolve) => setTimeout(resolve, 300));
    // Über /proc prüfen statt mit kill(-pid, 0): das träfe auch Zombies, die in einem Container ohne
    // aufräumenden Init-Prozess liegen bleiben. Feld 3 = Zustand, Feld 5 = Prozessgruppe (Linux).
    const alive = fs.readdirSync('/proc').filter((name) => /^\d+$/.test(name)).filter((name) => {
      try {
        const fields = fs.readFileSync(`/proc/${name}/stat`, 'utf8').replace(/^.*\) /, '').split(' ');
        return fields[0] !== 'Z' && Number(fields[2]) === pid;
      } catch { return false; }
    });
    assert.deepEqual(alive, [], 'kein Prozess der Gruppe lebt noch');

    // 3) Skript scheitert vor dem Log-Ordner; ungültige Eingaben; kein JSON-Content-Type.
    mark = events.length;
    await post('/api/start', { workers: 99, seconds: 1 });
    assert.match((await waitFor('run-error', mark)).message, /Code 3/);
    assert.equal((await post('/api/start', { workers: '4; rm -rf x', seconds: 1 })).status, 409);
    assert.equal((await fetch(`${base}/api/start`, { method: 'POST', body: 'workers=1' })).status, 415);
    assert.equal(dashboard.server.address().address, '127.0.0.1');
    // 4) Host-Header (DNS-Rebinding): fremder Host wird abgelehnt, ein lokaler nicht.
    const hostStatus = (host) => new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: dashboard.server.address().port, path: '/api/state', headers: { host } },
        (r) => { r.resume(); resolve(r.statusCode); }).on('error', reject);
    });
    assert.equal(await hostStatus('evil.example.com'), 403);
    assert.equal(await hostStatus(`localhost:${dashboard.server.address().port}`), 200);
    // 5) p95 mit Rangmethode wie awk: n=20 -> 19. Wert (Index 18), nicht das Maximum.
    assert.equal(durationStats(Array.from({ length: 20 }, (_, i) => i + 1)).p95, 19);
    assert.equal(durationStats([5]).p95, 5);
    console.log('ok');
  } finally {
    abort.abort();
    await dashboard.close();
    await fsp.rm(dir, { recursive: true, force: true });
  }
}

if (process.argv[2] === 'serve') {
  const script = path.resolve(process.argv[3] || './run.sh');
  // Namensteile der Container für die CPU/Speicher-Anzeige, z. B. DASHBOARD_CONTAINERS=backend_load,db_load
  const containers = (process.env.DASHBOARD_CONTAINERS || '').split(',').filter(Boolean);
  createDashboard({ script, containers }).server.listen(4300, '127.0.0.1', () => console.log('Dashboard: http://127.0.0.1:4300'));
} else {
  demo().catch((err) => { console.error(err); process.exitCode = 1; });
}
