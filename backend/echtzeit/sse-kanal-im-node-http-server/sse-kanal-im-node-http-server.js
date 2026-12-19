/*
 * Server-Sent Events ohne Library: benannte Events, Poll-Timer, Browser-Client (JavaScript-Variante)
 *
 * Wozu:      Ein Dashboard zeigt Werte, die der Server regelmäßig misst. Statt dass jeder Browser pollt, misst
 *            der Server einmal pro Intervall und schickt das Ergebnis an alle offenen Streams. Verschiedene
 *            Arten von Nachrichten (laufende Werte, Start, Ende) bekommen eigene Event-Namen.
 * Ablauf:    1. /events: Header senden, zuerst den Kommentar ":ok" schreiben, Response ins Set eintragen.
 *            2. broadcast(name, data) schreibt "event: <name>\ndata: <json>\n\n" an alle.
 *            3. Ein setInterval misst und sendet "tick"; nichts Neues = nichts senden.
 *            4. Browser: new EventSource(url) und pro Event-Namen ein addEventListener.
 * Herkunft:  eigenes Projekt (privat): engine/dashboard/server.js (broadcast, handleEvents, Poll-Timer),
 *            engine/dashboard/public/app.js (EventSource mit addEventListener)
 *            Typisierte Grundform mit unbenannten Events: sse-kanal-im-node-http-server.ts (aus eigenes Projekt (privat))
 * Braucht:   nichts außer Node 22. Für den Blick im Browser: irgendein aktueller Browser.
 * Starten:   node sse-kanal-im-node-http-server.js          (Selbsttest, beendet sich)
 *            node sse-kanal-im-node-http-server.js serve    (bleibt offen: http://localhost:8787/ im Browser)
 * Geprüft:   ja, am 2026-11-15 mit node sse-kanal-im-node-http-server.js (Selbsttest) und die Seite im Modus
 *            "serve" mit Chromium über Playwright geladen (Events kamen an, keine Konsolenfehler)
 */
'use strict';
const http = require('node:http');
const assert = require('node:assert/strict');

const POLL_MS = 200;
const sseClients = new Set();

// Benannte Events: Ohne "event:"-Zeile landet alles in onmessage. Mit Namen ruft der Browser nur die
// Listener auf, die mit addEventListener(name) angemeldet wurden; onmessage bekommt sie dann NICHT.
function broadcast(event, data) {
  const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) res.write(frame);
}

function handleEvents(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  // Kommentarzeile als erstes: schickt die Header los, der Browser meldet sofort "open". Dieselbe Zeile
  // eignet sich als Herzschlag alle ~15 s, wenn ein Proxy stille Verbindungen kappt.
  res.write(':ok\n\n');
  sseClients.add(res);
  req.on('close', () => sseClients.delete(res));
}

// Die Messung. Gibt null zurück, wenn es nichts Neues gibt; dann wird auch nichts gesendet.
let counter = 0;
function pollTick() {
  counter += 1;
  return { n: counter, at: Date.now() };
}

// Die Seite mit dem Browser-Client. Inline, damit das Beispiel eine Datei bleibt.
const PAGE = `<!doctype html>
<meta charset="utf-8">
<title>SSE demo</title>
<p>Status: <span id="status">connecting</span>, tick: <span id="tick">-</span></p>
<script>
  const source = new EventSource('/events');
  source.onopen = () => { document.getElementById('status').textContent = 'open'; };
  // Pro Event-Name ein Listener. ev.data ist immer ein String.
  source.addEventListener('tick', (ev) => {
    document.getElementById('tick').textContent = JSON.parse(ev.data).n;
  });
  source.addEventListener('finished', () => {
    document.getElementById('status').textContent = 'finished';
    // Ohne close() verbindet sich EventSource nach dem Ende der Antwort nach ~3 s von selbst neu.
    source.close();
  });
  // onerror feuert bei jedem Abbruch; der Browser verbindet danach selbst neu. Hier nur anzeigen.
  source.onerror = () => {
    if (source.readyState !== EventSource.CLOSED) document.getElementById('status').textContent = 'reconnecting';
  };
</script>`;

function createApp() {
  const server = http.createServer((req, res) => {
    if (req.url === '/events') return handleEvents(req, res);
    if (req.url === '/') return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(PAGE);
    res.writeHead(404).end();
  });
  // Ein Timer für alle Clients: Die Messung läuft einmal, egal wie viele zusehen.
  const timer = setInterval(() => {
    if (sseClients.size === 0) return; // niemand da: nicht messen
    const tick = pollTick();
    if (tick) broadcast('tick', tick);
  }, POLL_MS);
  // Offene Streams halten server.close() auf; deshalb beim Herunterfahren selbst beenden.
  const stop = () => {
    clearInterval(timer);
    for (const res of sseClients) res.end();
    server.close();
  };
  return { server, stop };
}

// ---------- Selbsttest ----------

async function selfTest() {
  const { server, stop } = createApp();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  const response = await fetch(`${base}/events`);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let text = '';
  // Bis zwei Ticks da sind, dann das Ende ansagen und den Rest lesen.
  while ((text.match(/event: tick/g) ?? []).length < 2) text += (await reader.read()).value;
  broadcast('finished', { ok: true });
  stop();
  for (let part = await reader.read(); !part.done; part = await reader.read()) text += part.value;

  const frames = text.split('\n\n').filter(Boolean);
  assert.equal(frames[0], ':ok');                                        // der Kommentar kommt zuerst
  assert.match(frames[1], /^event: tick\ndata: \{"n":1,"at":\d+\}$/);    // Name und Daten in einem Frame
  assert.equal(frames.at(-1), 'event: finished\ndata: {"ok":true}');
  assert.equal(sseClients.size, 0);                                      // close hat den Client ausgetragen
  console.log('ok');
}

if (process.argv[2] === 'serve') {
  const { server } = createApp();
  server.listen(Number(process.env.PORT ?? 8787), '127.0.0.1', () =>
    console.log(`http://localhost:${server.address().port}/`));
} else {
  selfTest();
}
