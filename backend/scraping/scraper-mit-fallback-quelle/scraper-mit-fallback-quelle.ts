/*
 * HTML-Scraper mit dokumentierten Selektor-Annahmen und Fallback-Quelle
 *
 * Wozu:      Dieselbe Information (hier: Patchnotizen) steht auf zwei Seiten: einer gut lesbaren
 *            Spiegelseite und der offiziellen, sperrigeren Seite. Der Scraper versucht zuerst den Spiegel
 *            und weicht aus, wenn der ausfällt oder eine Bot-Schutz-Seite liefert. Was er über URLs und
 *            HTML-Aufbau annimmt, steht als Block oben in der Datei, damit ein Bruch schnell zu finden ist.
 * Ablauf:    1. Primärquelle: Übersicht laden, Links einsammeln, je Link den Artikel laden.
 *            2. Jede Auffälligkeit wird zum Fehler: HTTP-Fehler, Bot-Schutz-Seite, null Links.
 *            3. Fehler in der Primärquelle → Fallback-Quelle mit eigenen Selektoren; dort mehrere
 *               Übersichts-URLs der Reihe nach.
 *            4. Scheitert auch der Fallback, wirft fetchLatest mit einer klaren Meldung.
 *
 * SELEKTOR-ANNAHMEN, Spiegel (primär):
 *   Übersicht : <mirror>/tracker
 *   Links     : <a href="/topic/..."> deren href oder Text auf /hotfix|patch|update/i passt
 *   Titel     : erstes <h1>, sonst erstes <h2>
 *   Text      : .detail-content p, ersatzweise alle <p>
 * SELEKTOR-ANNAHMEN, offizielle Seite (Fallback):
 *   Übersicht : <official>/update-notes, danach <official>/news
 *   Links     : <a href> passend auf /hotfix|patch|update/i, ohne /classic/i
 *   Titel     : erstes <h1>, sonst erstes <h2>
 *   Text      : alle <p>
 *
 * Herkunft:  eigenes Projekt (privat)/tools/discord-bot: src/commands/patchnotes/sources/wow.ts;
 *            fetchPage nach eigenes Projekt (privat) / scrape-to-mail: lib/fetch-page.ts
 * Braucht:   cheerio 1.x (npm i cheerio), Node 18+ (fetch); geprüft mit cheerio 1.2
 * Starten:   node scraper-mit-fallback-quelle.ts   (beide "Quellen" laufen in der Demo auf localhost)
 * Geprüft:   ja, am 2026-11-15 mit node scraper-mit-fallback-quelle.ts (Node 22.23, cheerio 1.2) und tsc --noEmit --strict
 *
 * Fallstricke:
 * - Eine Bot-Schutz-Seite (Cloudflare) kommt oft mit Status 200 oder 403 und ganz normalem HTML. Erkennen
 *   am Inhalt ("just a moment", "cf-browser-verification"), nicht am Statuscode.
 * - "0 Links gefunden" ist ein Fehler, kein leeres Ergebnis: entweder hat sich das HTML geändert oder
 *   die Seite rendert nur noch per JavaScript. Ohne diesen Fehler greift der Fallback nie.
 * - In cheerio bricht `return false` in .each() die Schleife ab. Jedes andere return macht weiter.
 * - fetchPage wirft nicht, sondern liefert { ok: false }. Timeout über AbortController, Timer im finally löschen.
 *   Das Original rief in dieser Datei rohes fetch() ohne Timeout auf; ein hängender Server hätte den Bot blockiert.
 * - Relative Links mit new URL(href, base) auflösen statt Strings zu verketten.
 * - Der Fallback kann andere (ältere, weniger) Einträge liefern als der Spiegel. Wer das unterscheiden
 *   muss, gibt die verwendete Quelle mit zurück (hier: Feld `via`).
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import * as cheerio from 'cheerio';

// --- Gemeinsamer Abruf ------------------------------------------------------------------------

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
  'Accept-Language': 'de-DE,de;q=0.9,en;q=0.8',
};

async function fetchPage(url: string, timeoutMs = 15_000): Promise<{ ok: boolean; status: number; html: string }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: HEADERS });
    // Body auch bei Fehlerstatus lesen: die Bot-Schutz-Seite kommt gern mit 403.
    return { ok: res.ok, status: res.status, html: await res.text() };
  } catch {
    return { ok: false, status: 0, html: '' };
  } finally {
    clearTimeout(timer);
  }
}

function isBotWall(html: string): boolean {
  return html.includes('cf-browser-verification') || html.toLowerCase().includes('just a moment');
}

// Lädt eine Seite oder wirft mit einem Grund, den man im Log versteht.
async function loadOrThrow(url: string): Promise<cheerio.CheerioAPI> {
  const page = await fetchPage(url);
  if (isBotWall(page.html)) throw new Error(`Bot-Schutz-Seite: ${url}`);
  if (!page.ok) throw new Error(`HTTP ${page.status}: ${url}`);
  return cheerio.load(page.html);
}

// --- Die beiden Quellen -----------------------------------------------------------------------

export interface Patch { title: string; url: string; text: string; via: 'mirror' | 'official' }

const PATCH_RE = /hotfix|patch|update/i;
const CLASSIC_RE = /classic/i;

function collectLinks($: cheerio.CheerioAPI, base: string, count: number, accept: (href: string, text: string) => boolean): string[] {
  const links: string[] = [];
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href') ?? '';
    if (!accept(href, $(el).text())) return;      // weiter mit dem nächsten Link
    const full = new URL(href, base).toString();
    if (!links.includes(full)) links.push(full);
    if (links.length >= count) return false;      // genug: Schleife abbrechen
  });
  return links;
}

function titleOf($: cheerio.CheerioAPI, fallback: string): string {
  return ($('h1').first().text() || $('h2').first().text()).trim() || fallback;
}

const paragraphs = ($: cheerio.CheerioAPI, scope: cheerio.Cheerio<any>) =>
  scope.map((_, el) => $(el).text().trim()).get().filter(Boolean).join('\n');

async function fetchFromMirror(base: string, count: number): Promise<Patch[]> {
  const $ = await loadOrThrow(`${base}/tracker`);
  const links = collectLinks($, base, count, (href, text) => href.includes('/topic/') && (PATCH_RE.test(href) || PATCH_RE.test(text)));
  if (links.length === 0) throw new Error('Spiegel: 0 Links gefunden (HTML geändert oder nur noch per JavaScript gerendert)');
  const patches: Patch[] = [];
  for (const url of links) {
    const $a = await loadOrThrow(url);
    const body = $a('.detail-content');
    patches.push({ title: titleOf($a, url), url, text: paragraphs($a, body.length ? body.find('p') : $a('p')), via: 'mirror' });
  }
  return patches;
}

async function fetchFromOfficial(base: string, count: number): Promise<Patch[]> {
  let links: string[] = [];
  for (const overview of [`${base}/update-notes`, `${base}/news`]) {
    try {
      const $ = await loadOrThrow(overview);
      links = collectLinks($, base, count, (href, text) =>
        !CLASSIC_RE.test(href + text) && (PATCH_RE.test(href) || PATCH_RE.test(text)));
      if (links.length > 0) break;
    } catch (err) {
      console.warn(`[official] ${(err as Error).message}`); // nächste Übersicht versuchen
    }
  }
  if (links.length === 0) throw new Error('Keine Patch-Links, weder über den Spiegel noch über die offizielle Seite');
  const patches: Patch[] = [];
  for (const url of links) {
    const $a = await loadOrThrow(url);
    patches.push({ title: titleOf($a, url), url, text: paragraphs($a, $a('p')), via: 'official' });
  }
  return patches;
}

export function createPatchSource(urls: { mirror: string; official: string }) {
  return {
    async fetchLatest(count: number): Promise<Patch[]> {
      try {
        return await fetchFromMirror(urls.mirror, count);
      } catch (err) {
        console.warn(`[mirror] fehlgeschlagen, weiche aus: ${(err as Error).message}`);
        return fetchFromOfficial(urls.official, count);
      }
    },
  };
}

// --- Demo: beide Quellen als lokaler Server ---------------------------------------------------

let mirrorMode: 'ok' | 'wall' | 'drift' | 'down' = 'ok';
let officialNotesBroken = false;
const WALL = '<html><head><title>Just a moment...</title></head><body><div id="cf-browser-verification"></div></body></html>';

const server = createServer((req, res) => {
  const send = (status: number, body: string) => res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' }).end(body);
  const url = req.url ?? '';
  if (url.startsWith('/mirror/')) {
    if (mirrorMode === 'down') return send(503, 'down');
    if (mirrorMode === 'wall') return send(200, WALL); // Status 200, trotzdem unbrauchbar
    if (url === '/mirror/tracker') {
      return send(200, mirrorMode === 'drift' ? '<div id="app"></div>' : `
        <a href="/mirror/topic/hotfixes-12">Hotfixes vom 12.</a> <a href="/mirror/topic/hotfixes-12">nochmal derselbe</a>
        <a href="/mirror/topic/community-news">Community News</a>
        <a href="/mirror/topic/patch-2">Patch 2 Notes</a> <a href="/mirror/topic/patch-1">Patch 1 Notes</a>`);
    }
    return send(200, `<h1> Notizen ${url.split('/').pop()} </h1><p>Navigation</p>
      <div class="detail-content"><p>Änderung A</p><p> </p><p>Änderung B</p></div>`);
  }
  if (url === '/official/update-notes') {
    return officialNotesBroken ? send(500, 'kaputt') : send(200, `
      <a href="/official/article/classic-hotfix">Classic Hotfix</a> <a href="/official/article/update-7">Content Update 7</a>`);
  }
  if (url === '/official/news') return send(200, '<a href="/official/article/patch-news">Patch-Vorschau</a>');
  if (url.startsWith('/official/article/')) return send(200, `<h2>Offiziell: ${url.split('/').pop()}</h2><p>Text 1</p><p>Text 2</p>`);
  send(404, 'nicht gefunden');
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const source = createPatchSource({ mirror: `${origin}/mirror`, official: `${origin}/official` });
const warn = console.warn;
console.warn = () => {}; // die erwarteten Ausweich-Meldungen nicht in die Demo-Ausgabe schreiben

// Normalfall: Spiegel. Dubletten und Nicht-Patch-Links fallen raus, nach `count` ist Schluss.
const fromMirror = await source.fetchLatest(2);
assert.deepEqual(fromMirror.map((p) => [p.via, p.title]), [['mirror', 'Notizen hotfixes-12'], ['mirror', 'Notizen patch-2']]);
assert.equal(fromMirror[0].text, 'Änderung A\nÄnderung B', 'nur der Inhaltsbereich, leere Absätze weg');

// Bot-Schutz mit Status 200, HTML umgebaut, Server weg: jedes Mal übernimmt die offizielle Seite.
for (const mode of ['wall', 'drift', 'down'] as const) {
  mirrorMode = mode;
  const patches = await source.fetchLatest(2);
  assert.deepEqual(patches.map((p) => [p.via, p.title]), [['official', 'Offiziell: update-7']], `Fallback bei "${mode}"`);
}

// Erste Übersicht der offiziellen Seite kaputt: die zweite wird versucht.
officialNotesBroken = true;
assert.equal((await source.fetchLatest(2))[0].title, 'Offiziell: patch-news');

// Beide Quellen weg: klarer Fehler statt leerer Liste.
server.close();
server.closeAllConnections();
await assert.rejects(() => source.fetchLatest(2), /Keine Patch-Links/);

console.warn = warn;
console.log('ok: Spiegel zuerst; Bot-Schutz, Selektor-Bruch und Ausfall führen zur offiziellen Seite');
