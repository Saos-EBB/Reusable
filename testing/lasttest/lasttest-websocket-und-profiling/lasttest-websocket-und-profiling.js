#!/usr/bin/env node
// WebSocket-Lasttest ohne Pakete: N Verbindungen mit Session-Cookie öffnen, halten, Aufbau- und Zustellzeit messen
//
// Wozu:      Prüfen, wie viele offene WebSockets die eigene Anwendung pro Prozess verträgt und wie schnell
//            Ereignisse dabei noch ankommen. HTTP-Lasttests sagen dazu nichts: hier zählt nicht die Rate,
//            sondern die Zahl gleichzeitig gehaltener Verbindungen.
// Ablauf:    1. Session-IDs aus einer CSV lesen (vorab erzeugt, kein Login pro Verbindung).
//            2. Handshakes in Stapeln öffnen; wer nach 10 s nicht offen ist, zählt als Fehlschlag.
//            3. „ready <offen> <fehlgeschlagen> <ms>" ausgeben: Signal für das Rampen-Skript.
//            4. Verbindungen halten. Jedes Ereignis trägt die Sendezeit des Servers; Zustellzeit =
//               Empfangszeit minus Sendezeit.
//            5. Nach der Haltezeit eine JSON-Zeile mit p50/p95/p99, Abbrüchen und Close-Codes ausgeben.
// Herkunft:  eigenes Projekt (privat): eigenes Projekt (privat)/ws-hold.js, eigenes Projekt (privat)/ws-push.py (fester Sendetakt), eigenes Projekt (privat)/ws-ramp.sh
// Braucht:   Node ≥ 22 (globales WebSocket; Cookie über die nicht standardisierte Option `headers`).
//            Geprüft mit node v22. Keine npm-Pakete.
// Starten:   node lasttest-websocket-und-profiling.js                       (Demo mit Assertions)
//            node lasttest-websocket-und-profiling.js server [port]         (lokaler Testserver)
//            node lasttest-websocket-und-profiling.js hold <sessions.csv> <N> <haltesekunden> [url]
// Geprüft:   ja, am 2026-11-16 mit node lasttest-websocket-und-profiling.js
//
// Nur für die eigene Anwendung auf dem eigenen Rechner: `hold` nimmt ausschließlich localhost-Ziele an.
// Die Zustellzeit stimmt nur, wenn Server und Messung dieselbe Uhr haben (derselbe Host). Über zwei
// Rechner misst man sonst vor allem den Uhrenunterschied.
'use strict';

const fs = require('fs');
const http = require('http');
const crypto = require('crypto');

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const percentile = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] : null);

// ---------------------------------------------------------------- Verbindungen halten und messen
async function hold({ sessions, n, holdMs, url, batch = 50, connectTimeoutMs = 10_000, onReady = () => {} }) {
  if (!LOCAL_HOSTS.has(new URL(url).hostname)) throw new Error(`nur lokale Ziele erlaubt, nicht ${url}`);
  const connectMs = [];
  const deliverMs = [];
  const closeCodes = {};
  const sockets = [];
  let open = 0, failed = 0, closedLater = 0, finishing = false;

  const connect = (i) => new Promise((resolve) => {
    const started = Date.now();
    // Der Browser schickt Cookies von selbst mit; in Node geht das nur über `headers` (Erweiterung von
    // Nodes WebSocket, nicht Teil des Standards). Weniger Sessions als Verbindungen: reihum wiederverwenden.
    // Dann hängen mehrere Sockets an einem Nutzer, und ein Ereignis wird mehrfach zugestellt.
    const ws = new WebSocket(url, { headers: { Cookie: `sessionid=${sessions[i % sessions.length]}`, Origin: new URL(url).origin.replace(/^ws/, 'http') } });
    // Genau ein Zustand pro Socket. Mit getrennten Zählern ohne Zustand zählt ein Timeout doppelt: erst als
    // Fehlschlag, dann löst das eigene close() noch einen „späteren Abbruch" aus.
    let state = 'pending';
    const settle = (next) => { state = next; clearTimeout(timer); resolve(); };
    const timer = setTimeout(() => { failed++; settle('failed'); ws.close(); }, connectTimeoutMs);
    ws.onopen = () => {
      if (state !== 'pending') return;
      open++;
      connectMs.push(Date.now() - started);
      settle('open');
    };
    ws.onmessage = (message) => {
      const event = JSON.parse(message.data);
      if (event.type === 'loadtest.ping') deliverMs.push(Date.now() - event.data.sent);
    };
    ws.onclose = (event) => {
      if (finishing) return;                       // das eigene Aufräumen am Ende ist kein Abbruch
      closeCodes[event.code] = (closeCodes[event.code] || 0) + 1;
      if (state === 'pending') { failed++; settle('failed'); }
      else if (state === 'open') closedLater++;    // der Server hat eine stehende Verbindung fallen lassen
    };
    ws.onerror = () => {};                         // Fehler führen immer auch zu onclose; dort wird gezählt
    sockets.push(ws);
  });

  // In Stapeln statt alle auf einmal: tausende gleichzeitige Handshakes messen den Rückstau der
  // Annahme-Warteschlange, nicht die Zahl haltbarer Verbindungen. Der nächste Stapel startet erst,
  // wenn der vorige entschieden ist.
  const started = Date.now();
  for (let i = 0; i < n; i += batch) {
    await Promise.all(Array.from({ length: Math.min(batch, n - i) }, (_, k) => connect(i + k)));
  }
  const openMs = Date.now() - started;
  onReady({ open, failed, openMs });

  await new Promise((resolve) => setTimeout(resolve, holdMs));
  finishing = true;
  for (const ws of sockets) ws.close();
  connectMs.sort((a, b) => a - b);
  deliverMs.sort((a, b) => a - b);
  return {
    n, open, failed, closed_later: closedLater, open_seconds: openMs / 1000,
    connect_p50: percentile(connectMs, 0.5), connect_p95: percentile(connectMs, 0.95),
    delivered: deliverMs.length, deliver_p50: percentile(deliverMs, 0.5), deliver_p95: percentile(deliverMs, 0.95),
    deliver_p99: percentile(deliverMs, 0.99), deliver_max: deliverMs.at(-1) ?? null, close_codes: closeCodes,
  };
}

// ---------------------------------------------------------------- Lokaler Testserver (steht für die eigene App)
// Kleinstmöglicher WebSocket-Server, damit Demo und Rampen-Skript ein Ziel auf 127.0.0.1 haben. Er kann nur,
// was der Test braucht: Handshake, Textnachrichten senden, Close beantworten. Kein Ersatz für eine Bibliothek.
//   GET  /ws                      Upgrade; verlangt Cookie sessionid=…, lehnt über maxConnections ab
//   POST /push?rate=R&seconds=S   schickt R Ereignisse/s an zufällige Verbindungen, antwortet „pushed <n>"
function createTestServer({ maxConnections = Infinity } = {}) {
  const clients = new Set();
  const textFrame = (text) => {
    const payload = Buffer.from(text);
    // Server-Frames sind unmaskiert: 0x81 = FIN + Text, dann Länge (bis 125 direkt, sonst 126 + 16 Bit).
    const header = payload.length < 126 ? Buffer.from([0x81, payload.length]) : Buffer.from([0x81, 126, payload.length >> 8, payload.length & 255]);
    return Buffer.concat([header, payload]);
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (req.method !== 'POST' || url.pathname !== '/push') { res.writeHead(200); return res.end('ok'); }
    const rate = Number(url.searchParams.get('rate') || 100);
    const seconds = Number(url.searchParams.get('seconds') || 1);
    // Fester Takt mit Aufholen: nicht „alle 1/rate Sekunden einmal senden" (jede Verzögerung ginge
    // verloren), sondern bei jedem Tick ausrechnen, wie viele bis jetzt fällig wären, und die Differenz senden.
    const started = Date.now();
    let sent = 0;
    const tick = setInterval(() => {
      const elapsed = Math.min((Date.now() - started) / 1000, seconds);
      const targets = [...clients];
      for (const due = Math.floor(elapsed * rate); sent < due && targets.length; sent++) {
        // Sendezeit in der Nachricht: daraus rechnet der Empfänger die Zustellzeit.
        targets[Math.floor(Math.random() * targets.length)].write(textFrame(JSON.stringify({ type: 'loadtest.ping', data: { sent: Date.now() } })));
      }
      if (elapsed >= seconds) { clearInterval(tick); res.end(`pushed ${sent}\n`); }
    }, 2);
  });

  server.on('upgrade', (req, socket) => {
    const authed = /(^|;\s*)sessionid=[\w-]+/.test(req.headers.cookie || '');
    if (req.url !== '/ws' || !authed || clients.size >= maxConnections) {
      socket.end(`HTTP/1.1 ${authed ? 503 : 403} Rejected\r\nConnection: close\r\n\r\n`);
      return;
    }
    // Der feste Wert steht in RFC 6455; der Client prüft damit, dass ein WebSocket-Server antwortet.
    const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    clients.add(socket);
    socket.on('data', (chunk) => {
      if ((chunk[0] & 0x0f) === 0x8) socket.end(Buffer.from([0x88, 0x00]));   // Close-Frame beantworten
    });
    socket.on('close', () => clients.delete(socket));
    socket.on('error', () => clients.delete(socket));
  });

  return { server, clients, dropOne: () => { const [first] = clients; first?.destroy(); } };
}

// ---------------------------------------------------------------- Einstieg
async function demo() {
  const assert = require('assert/strict');
  const { server, clients, dropOne } = createTestServer({ maxConnections: 30 });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const url = `ws://127.0.0.1:${port}/ws`;
  const sessions = Array.from({ length: 10 }, (_, i) => `s-${i}`);

  // 1) 20 Verbindungen, alle offen; währenddessen 200 Ereignisse/s für 1 s; eine Verbindung bricht ab.
  let ready = null;
  const first = await hold({
    sessions, n: 20, holdMs: 1500, url, batch: 8,
    onReady: async (info) => {
      ready = info;
      assert.equal(clients.size, 20);
      const pushed = await (await fetch(`http://127.0.0.1:${port}/push?rate=200&seconds=1`, { method: 'POST' })).text();
      assert.equal(pushed.trim(), 'pushed 200');
      dropOne();
    },
  });
  assert.deepEqual([ready.open, ready.failed], [20, 0]);
  assert.deepEqual([first.open, first.failed, first.closed_later], [20, 0, 1]);
  assert.equal(first.delivered, 200, 'jedes Ereignis kommt genau einmal an');
  assert.ok(first.deliver_p95 < 500, `Zustellung lokal schnell, war ${first.deliver_p95} ms`);
  assert.equal(first.close_codes[1006], 1, 'Abbruch ohne Close-Frame hat Code 1006');

  // 2) Über der Grenze des Servers: 30 offen, 10 abgelehnt. Abgelehnte zählen als Fehlschlag, nicht als Abbruch.
  await new Promise((resolve) => setTimeout(resolve, 200));
  const second = await hold({ sessions, n: 40, holdMs: 100, url });
  assert.deepEqual([second.open, second.failed, second.closed_later], [30, 10, 0]);

  // 3) Fremde Ziele werden abgelehnt, bevor eine Verbindung entsteht.
  await assert.rejects(hold({ sessions, n: 1, holdMs: 0, url: 'ws://example.com/ws' }), /nur lokale Ziele/);

  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  console.log('ok');
}

const [mode, ...args] = process.argv.slice(2);
if (mode === 'server') {
  // WS_MAX begrenzt die Verbindungen: damit lässt sich im Rampen-Skript eine Grenze vorführen.
  const { server } = createTestServer({ maxConnections: Number(process.env.WS_MAX || Infinity) });
  server.listen(Number(args[0] || 8001), '127.0.0.1', () => console.log(`listening ${server.address().port}`));
} else if (mode === 'hold') {
  const [file, n, holdSeconds, url = 'ws://localhost:8001/ws'] = args;
  // CSV-Zeilen `user_id,sessionid`: Sessions vorab direkt im Session-Speicher der App anlegen statt N-mal
  // einzuloggen. Ein Login kostet absichtlich viel CPU (Passwort-Hash) und würde den Test dominieren.
  const sessions = fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => line.split(',')[1]);
  hold({
    sessions, n: Number(n), holdMs: Number(holdSeconds) * 1000, url, batch: Number(process.env.WS_BATCH || 50),
    onReady: ({ open, failed, openMs }) => console.log(`ready ${open} ${failed} ${openMs}`),
  }).then((summary) => { console.log(JSON.stringify(summary)); process.exit(0); }, (err) => { console.error(err.message); process.exit(1); });
} else {
  demo().catch((err) => { console.error(err); process.exit(1); });
}
