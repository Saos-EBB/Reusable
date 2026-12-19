/*
 * fetch-Wrapper mit Timeout, Browser-Headern und finaler URL
 *
 * Wozu:      Rohes fetch() hat kein Timeout, wirft bei Netzwerkfehlern und verrät nur auf Nachfrage, wo
 *            man nach Weiterleitungen gelandet ist. Dieser Wrapper liefert immer dieselbe Form
 *            { ok, status, html, finalUrl } und wirft nie. Aufrufer brauchen kein try/catch.
 * Ablauf:    1. AbortController anlegen, Timer startet, der nach x ms abort() ruft.
 *            2. fetch mit dem Signal und Headern, die wie ein Browser aussehen.
 *            3. Body nur lesen, wenn res.ok. finalUrl = res.url (die URL NACH allen Weiterleitungen).
 *            4. Jeder Fehler vor der Antwort (Timeout, DNS, Verbindung): { ok: false, status: 0, finalUrl: url }.
 *            5. Timer im finally löschen.
 * Herkunft:  eigenes Projekt (privat): lib/fetch-page.ts (gleiche Datei in eigenes Projekt (privat)/tools/scrape-to-mail)
 * Braucht:   nichts (Node 18+, eingebautes fetch)
 * Starten:   node fetch-mit-timeout-und-final-url.ts
 * Geprüft:   ja, am 2026-11-15 mit node fetch-mit-timeout-und-final-url.ts (Node 22.23) und tsc --noEmit --strict
 *
 * Fallstricke:
 * - Wozu finalUrl: manche Portale beantworten ein abgelaufenes Inserat nicht mit 404, sondern leiten mit
 *   200 auf eine Suchseite um. Am Statuscode ist das nicht zu erkennen, nur am Vergleich der URLs.
 * - Ohne clearTimeout im finally hält der Timer den Prozess bis zum Ablauf am Leben.
 * - Der Timer muss auch das Lesen des Bodys abdecken (res.text() steht im try). Ein Server, der die
 *   Header sofort und den Body nie schickt, hängt sonst trotzdem.
 * - status 0 heißt "nichts gemessen" (keine Antwort). Das ist etwas anderes als 404 und darf beim
 *   Aufrufer nicht als "Seite gibt es nicht" gelten.
 * - Der Wrapper ist für eigene Werkzeuge mit kleinem Abrufvolumen gedacht. Pausen zwischen Abrufen und
 *   die Nutzungsbedingungen der Gegenseite sind Sache des Aufrufers.
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';

export interface PageResult {
  ok: boolean;
  status: number;   // 0 = keine Antwort bekommen
  html: string;     // leer, wenn nicht ok
  finalUrl: string; // URL nach Weiterleitungen; ohne Antwort die angefragte URL
}

export async function fetchPage(url: string, timeoutMs = 15_000): Promise<PageResult> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: {
        'User-Agent': USER_AGENT,
        'Accept-Language': 'de-AT,de;q=0.9',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    });
    const html = res.ok ? await res.text() : '';
    return { ok: res.ok, status: res.status, html, finalUrl: res.url };
  } catch {
    return { ok: false, status: 0, html: '', finalUrl: url };
  } finally {
    clearTimeout(timer);
  }
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// --- Demo gegen einen lokalen Server -----------------------------------------------------------

const server = createServer((req, res) => {
  if (req.url === '/jobs/123') {
    res.writeHead(200, { 'Content-Type': 'text/html' }).end(`<h1>Inserat 123</h1><p>${req.headers['user-agent']}</p>`);
  } else if (req.url === '/jobs/999') {
    res.writeHead(302, { Location: '/jobs/search' }).end(); // abgelaufen: Weiterleitung statt 404
  } else if (req.url === '/jobs/search') {
    res.writeHead(200, { 'Content-Type': 'text/html' }).end('<h1>Suche</h1>');
  } else if (req.url === '/slow') {
    setTimeout(() => res.writeHead(200).end('zu spät'), 500);
  } else if (req.url === '/slow-body') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.write('<h1>Anfang'); // Header und erster Teil sofort, der Rest kommt nie
  } else {
    res.writeHead(404).end('gibt es nicht');
  }
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const port = (server.address() as AddressInfo).port;
const base = `http://127.0.0.1:${port}`;

const live = await fetchPage(`${base}/jobs/123`);
assert.equal(live.ok, true);
assert.equal(live.finalUrl, `${base}/jobs/123`);
assert.match(live.html, /Mozilla\/5\.0/, 'Browser-Header wurden gesendet');

const expired = await fetchPage(`${base}/jobs/999`);
assert.equal(expired.status, 200, 'am Status ist das tote Inserat nicht zu erkennen');
assert.equal(expired.finalUrl, `${base}/jobs/search`, 'an der finalen URL schon');

const missing = await fetchPage(`${base}/nope`);
assert.deepEqual(missing, { ok: false, status: 404, html: '', finalUrl: `${base}/nope` });

const t0 = Date.now();
const slow = await fetchPage(`${base}/slow`, 100);
assert.deepEqual(slow, { ok: false, status: 0, html: '', finalUrl: `${base}/slow` });
assert.ok(Date.now() - t0 < 400, 'Timeout greift, statt auf den Server zu warten');

const slowBody = await fetchPage(`${base}/slow-body`, 100);
assert.equal(slowBody.status, 0, 'Timeout deckt auch einen hängenden Body ab');

server.close();
server.closeAllConnections();
const dead = await fetchPage(`${base}/jobs/123`, 500); // Server ist weg: Verbindungsfehler
assert.deepEqual(dead, { ok: false, status: 0, html: '', finalUrl: `${base}/jobs/123` });

console.log('ok: gleiche Ergebnisform bei Erfolg, Weiterleitung, 404, Timeout und Verbindungsfehler');
