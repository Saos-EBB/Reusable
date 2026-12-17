// Tests zu reflexion-kontext-canary.ts: feste HTML-Antworten pro Kontext und ein lokaler Echo-Server.
// Starten: node --test --test-reporter spec reflexion-kontext-canary.test.ts

import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import {
  ENTSCHEIDUNG,
  TESTZEICHEN,
  ausbrechbar,
  canary,
  classifyReflection,
  pruefeGespeichert,
  pruefeReflektiert,
  type Kontext,
} from './reflexion-kontext-canary.ts';

// ---- Kodierer, wie sie in Templates vorkommen (richtig und halb richtig) -----------------------------

const htmlVoll = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
const htmlNurText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const htmlOhneApos = (s: string) => htmlNurText(s).replace(/"/g, '&quot;');
const jsonInScript = (s: string) => JSON.stringify(s).slice(1, -1).replace(/</g, '\\u003c');
const jsonRoh = (s: string) => JSON.stringify(s).slice(1, -1);
const nurAnfuehrung = (s: string) => s.replace(/"/g, '\\"').replace(/</g, '\\u003c');
const jsHex = (s: string) => s.replace(/[^a-zA-Z0-9]/g, (c) => '\\x' + c.charCodeAt(0).toString(16).padStart(2, '0'));

const M = 'rk0123456789';
const C = canary(M);

type Fall = { name: string; html: string; kontext: Kontext; ja: boolean; rohEnthaelt?: string[] };

const FAELLE: Fall[] = [
  { name: 'body roh', html: `<p>${C}</p>`, kontext: 'body', ja: true },
  { name: 'body kodiert, Anführungszeichen roh (egal)', html: `<p>${htmlNurText(C)}</p>`, kontext: 'body', ja: false, rohEnthaelt: ['"', "'"] },
  { name: 'attr_dq roh', html: `<input value="${C}">`, kontext: 'attr_dq', ja: true },
  { name: 'attr_dq kodiert', html: `<input value="${htmlVoll(C)}">`, kontext: 'attr_dq', ja: false },
  { name: "attr_sq, Kodierer vergisst '", html: `<input value='${htmlOhneApos(C)}'>`, kontext: 'attr_sq', ja: true },
  { name: 'attr_sq kodiert', html: `<input value='${htmlVoll(C)}'>`, kontext: 'attr_sq', ja: false },
  { name: 'attr_unq trotz Kodierung', html: `<input value=${htmlVoll(C)}>`, kontext: 'attr_unq', ja: true },
  { name: 'js_string "" mit JSON + <-Escape', html: `<script>var s = "${jsonInScript(C)}";</script>`, kontext: 'js_string', ja: false },
  { name: 'js_string "" roh', html: `<script>var s = "${C}";</script>`, kontext: 'js_string', ja: true },
  { name: 'js_string "" nur " escaped, \\ nicht', html: `<script>var s = "${nurAnfuehrung(C)}";</script>`, kontext: 'js_string', ja: true, rohEnthaelt: ['\\'] },
  { name: "js_string '' mit JSON (kodiert ' nicht)", html: `<script>var s = '${jsonInScript(C)}';</script>`, kontext: 'js_string', ja: true, rohEnthaelt: ["'"] },
  { name: 'js_string JSON ohne <-Escape (</script>)', html: `<script>var s = "${jsonRoh(C)}";</script>`, kontext: 'js_string', ja: true, rohEnthaelt: ['<', '/'] },
  { name: 'js_template trotz Hex-Escape', html: '<script>var t = `' + jsHex(C) + '`;</script>', kontext: 'js_template', ja: true },
  { name: 'js_code', html: `<script>var n = ${jsHex(C)};</script>`, kontext: 'js_code', ja: true },
  { name: 'url_attr am Wertanfang', html: `<a href="${htmlVoll(C)}">x</a>`, kontext: 'url_attr', ja: true },
  { name: 'href mit festem Pfad davor', html: `<a href="/suche?q=${encodeURIComponent(C)}">x</a>`, kontext: 'attr_dq', ja: false },
  { name: 'comment kodiert (inert)', html: `<!-- ${htmlVoll(C)} -->`, kontext: 'comment', ja: false },
  { name: 'comment roh', html: `<!-- ${C} -->`, kontext: 'comment', ja: true },
  { name: 'textarea, nur < > & kodiert (inert, " roh)', html: `<textarea>${htmlNurText(C)}</textarea>`, kontext: 'textarea_title', ja: false, rohEnthaelt: ['"', "'"] },
  { name: 'title roh', html: `<title>${C}</title>`, kontext: 'textarea_title', ja: true },
  { name: 'onclick: Entities helfen nicht', html: `<button onclick="suche('${htmlVoll(C)}')">x</button>`, kontext: 'js_string', ja: true, rohEnthaelt: ["'"] },
  { name: 'onclick: JS-Hex, dann HTML', html: `<button onclick="suche('${htmlVoll(jsHex(C))}')">x</button>`, kontext: 'js_string', ja: false },
  { name: 'body nach geschlossenem Skript', html: `<script>var a = "x";</script><p>${htmlNurText(C)}</p>`, kontext: 'body', ja: false },
];

for (const f of FAELLE) {
  test(`Kontext: ${f.name}`, () => {
    const funde = classifyReflection(`<!doctype html><html><body>${f.html}</body></html>`, M);
    assert.equal(funde.length, 1);
    const [fund] = funde;
    assert.equal(fund.kontext, f.kontext);
    assert.equal(fund.ausbrechbar, f.ja, `${fund.weg ?? 'kein Weg'}; roh: ${fund.rohe.join(' ')}`);
    assert.ok(fund.vollstaendig);
    for (const z of f.rohEnthaelt ?? []) assert.ok(fund.rohe.includes(z), `${z} sollte roh sein`);
  });
}

test('Kontext: roher Canary meldet alle Testzeichen, HTML-kodierter nur ` \\ / ;, JS-Hex keines', () => {
  assert.deepEqual(classifyReflection(`<p>${C}</p>`, M)[0].rohe, [...TESTZEICHEN]);
  assert.deepEqual(classifyReflection(`<p>${htmlVoll(C)}</p>`, M)[0].rohe, ['`', '\\', '/', ';']);
  assert.deepEqual(classifyReflection(`<script>x="${jsHex(C)}"</script>`, M)[0].rohe, []);
});

test('Kontext: mehrere Fundstellen in einer Antwort, fremder Marker zählt nicht', () => {
  const html = `<h1>${htmlNurText(C)}</h1><input value="${C}"><p>${canary('rkanders0000')}</p>`;
  const funde = classifyReflection(html, M);
  assert.deepEqual(funde.map((f) => [f.kontext, f.ausbrechbar]), [['body', false], ['attr_dq', true]]);
});

test('Kontext: abgeschnittener Canary (kein End-Marker) wird als unvollständig markiert', () => {
  const [fund] = classifyReflection(`<p>${C.slice(0, 20)}</p>`, M);
  assert.equal(fund.vollstaendig, false);
  assert.equal(fund.kontext, 'body');
});

// ---- Entscheidungstabelle -----------------------------------------------------------------------------

test('Tabelle: jede Zeile mit allen Zeichen roh → ja, ohne rohe Zeichen → nur die „immer“-Zeilen', () => {
  const immer = new Set(['attr_unq', 'js_template', 'js_code', 'url_attr']);
  for (const k of Object.keys(ENTSCHEIDUNG) as Kontext[]) {
    assert.equal(ausbrechbar(k, TESTZEICHEN, { anfuehrung: '"', imScript: true }).ja, true, k);
    assert.equal(ausbrechbar(k, [], { anfuehrung: '"', imScript: true }).ja, immer.has(k), k);
  }
});

test('Tabelle: einzelne Wege', () => {
  assert.equal(ausbrechbar('body', ['>', '"', "'"]).ja, false);
  assert.equal(ausbrechbar('attr_dq', ["'"]).ja, false);
  assert.equal(ausbrechbar('attr_sq', ["'"]).ja, true);
  assert.equal(ausbrechbar('comment', ['<', '"', "'"]).ja, false);
  assert.equal(ausbrechbar('comment', ['>']).ja, true);
  assert.equal(ausbrechbar('textarea_title', ['"', "'", '>', '<']).ja, false);
  assert.equal(ausbrechbar('textarea_title', ['<', '/']).ja, true);
  assert.equal(ausbrechbar('js_string', ['"'], { anfuehrung: "'" }).ja, false);
  assert.equal(ausbrechbar('js_string', ["'"], { anfuehrung: "'" }).ja, true);
  assert.equal(ausbrechbar('js_string', ['\\'], { anfuehrung: '"' }).ja, true);
  assert.equal(ausbrechbar('js_string', ['<', '/'], { anfuehrung: '"' }).ja, false); // Event-Handler: kein </script>
  assert.equal(ausbrechbar('js_string', ['<', '/'], { anfuehrung: '"', imScript: true }).ja, true);
});

// ---- Lokaler Mini-Server: ungeschütztes und geschütztes Echo --------------------------------------------

async function lesen(req: IncomingMessage): Promise<URLSearchParams> {
  let s = '';
  for await (const teil of req) s += teil;
  return new URLSearchParams(s);
}

async function miniServer(t: TestContext) {
  const anfragen: URLSearchParams[] = [];
  const gb = { unsicher: [] as string[], sicher: [] as string[] };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const html = (s: string) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<!doctype html><html><body>${s}</body></html>`);
    if (req.method === 'GET') anfragen.push(url.searchParams);
    const q = url.searchParams.get('q') ?? '';
    const seite = url.searchParams.get('seite') ?? '';
    switch (`${req.method} ${url.pathname}`) {
      case 'GET /unsicher':
        return html(`<p>Suche: ${q}</p><input name="q" value="${q}"><a href="?seite=${htmlVoll(seite)}">weiter</a>`);
      case 'GET /sicher':
        return html(`<p>Suche: ${htmlVoll(q)}</p><input name="q" value="${htmlVoll(q)}"><a href="?seite=${htmlVoll(seite)}">weiter</a>`);
      case 'GET /json':
        return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ q }));
      case 'POST /gb/unsicher':
      case 'POST /gb/sicher': {
        const name = (await lesen(req)).get('name') ?? '';
        gb[url.pathname.endsWith('unsicher') ? 'unsicher' : 'sicher'].push(name);
        return res.writeHead(303, { location: url.pathname }).end();
      }
      case 'GET /gb/unsicher':
        return html(`<ul>${gb.unsicher.map((n) => `<li>${n}</li>`).join('')}</ul>`);
      case 'GET /gb/sicher':
        return html(`<ul>${gb.sicher.map((n) => `<li>${htmlVoll(n)}</li>`).join('')}</ul>`);
    }
    res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { basis: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, anfragen };
}

test('Server reflected: von ungeschütztem und geschütztem Echo wird genau eines gemeldet', async (t) => {
  const { basis, anfragen } = await miniServer(t);
  const berichte = [
    ...(await pruefeReflektiert({ url: `${basis}/unsicher`, parameter: ['q', 'seite'], basis: { q: 'x', seite: '1' } })),
    ...(await pruefeReflektiert({ url: `${basis}/sicher`, parameter: ['q', 'seite'], basis: { q: 'x', seite: '1' } })),
  ];
  const gemeldet = berichte.filter((b) => b.gemeldet);
  assert.equal(gemeldet.length, 1);
  assert.match(gemeldet[0].url, /\/unsicher\?/);
  assert.equal(gemeldet[0].parameter, 'q');
  assert.deepEqual(gemeldet[0].fundstellen.map((f) => f.kontext), ['body', 'attr_dq']);

  // Ein Marker pro Parameter und Request, jeder Request trägt genau einen Canary.
  const marker = berichte.map((b) => b.marker);
  assert.equal(new Set(marker).size, 4);
  assert.equal(anfragen.length, 4);
  for (const a of anfragen) assert.equal([...a.values()].filter((v) => /^rk[0-9a-f]{10}a/.test(v)).length, 1);
});

test('Server reflected: JSON-Echo wird klassifiziert, aber nicht gemeldet (kein text/html)', async (t) => {
  const { basis } = await miniServer(t);
  const [b] = await pruefeReflektiert({ url: `${basis}/json`, parameter: ['q'] });
  assert.equal(b.html, false);
  assert.equal(b.fundstellen.length, 1);
  assert.equal(b.gemeldet, false);
});

test('Server stored: schreiben, dann Folgeseite lesen; genau eines gemeldet', async (t) => {
  const { basis } = await miniServer(t);
  const berichte = [
    ...(await pruefeGespeichert({ schreiben: { url: `${basis}/gb/unsicher`, parameter: 'name' }, lesen: [`${basis}/gb/unsicher`] })),
    ...(await pruefeGespeichert({ schreiben: { url: `${basis}/gb/sicher`, parameter: 'name' }, lesen: [`${basis}/gb/sicher`] })),
  ];
  assert.deepEqual(berichte.map((b) => [new URL(b.url).pathname, b.fundstellen.length, b.gemeldet]), [
    ['/gb/unsicher', 1, true],
    ['/gb/sicher', 1, false],
  ]);
});

test('Fremde Ziele werden abgelehnt, bevor ein Request rausgeht', async () => {
  await assert.rejects(pruefeReflektiert({ url: 'https://example.org/suche', parameter: ['q'] }), /nicht freigegeben/);
  await assert.rejects(
    pruefeGespeichert({ schreiben: { url: 'http://127.0.0.1:9/x', parameter: 'n' }, lesen: ['https://example.org/'] }),
    /nicht freigegeben/,
  );
});

async function umleitungsServer(t: TestContext) {
  const fremd = { treffer: 0, methoden: [] as string[] };
  const ziel = createServer((req, res) => {
    fremd.treffer++;
    fremd.methoden.push(req.method ?? '');
    res.writeHead(200, { 'content-type': 'text/html' }).end('<p>fremd</p>');
  });
  ziel.listen(0, '127.0.0.1');
  await once(ziel, 'listening');
  const fremdPort = (ziel.address() as AddressInfo).port;
  const start = createServer((req, res) => {
    const pfad = new URL(req.url ?? '/', 'http://x').pathname;
    if (pfad === '/zu-fremd') return void res.writeHead(302, { location: `http://localhost:${fremdPort}/` }).end();
    if (pfad === '/post-zu-fremd') return void res.writeHead(307, { location: `http://localhost:${fremdPort}/` }).end();
    if (pfad === '/intern') return void res.writeHead(303, { location: '/ziel' }).end();
    if (pfad === '/ziel') return void res.writeHead(200, { 'content-type': 'text/html' }).end(`<p>${new URL(req.url ?? '/', 'http://x').search}</p>`);
    res.writeHead(404).end();
  });
  start.listen(0, '127.0.0.1');
  await once(start, 'listening');
  t.after(() => {
    for (const s of [ziel, start]) {
      s.closeAllConnections();
      s.close();
    }
  });
  return { basis: `http://127.0.0.1:${(start.address() as AddressInfo).port}`, fremd };
}

test('Umleitung auf fremden Host wird nicht verfolgt (reflected, GET und POST)', async (t) => {
  const { basis, fremd } = await umleitungsServer(t);
  await assert.rejects(pruefeReflektiert({ url: `${basis}/zu-fremd`, parameter: ['q'], erlaubteHosts: ['127.0.0.1'] }), /nicht freigegeben/);
  await assert.rejects(
    pruefeReflektiert({ url: `${basis}/post-zu-fremd`, methode: 'POST', parameter: ['q'], erlaubteHosts: ['127.0.0.1'] }),
    /nicht freigegeben/,
  );
  assert.equal(fremd.treffer, 0);
});

test('Umleitung auf fremden Host wird nicht verfolgt (stored, Schreiben und Lesen)', async (t) => {
  const { basis, fremd } = await umleitungsServer(t);
  await assert.rejects(
    pruefeGespeichert({ schreiben: { url: `${basis}/post-zu-fremd`, parameter: 'n' }, lesen: [`${basis}/intern`], erlaubteHosts: ['127.0.0.1'] }),
    /nicht freigegeben/,
  );
  await assert.rejects(
    pruefeGespeichert({ schreiben: { url: `${basis}/intern`, parameter: 'n' }, lesen: [`${basis}/zu-fremd`], erlaubteHosts: ['127.0.0.1'] }),
    /nicht freigegeben/,
  );
  assert.equal(fremd.treffer, 0);
});

test('Umleitung innerhalb erlaubter Hosts wird verfolgt', async (t) => {
  const { basis } = await umleitungsServer(t);
  const [b] = await pruefeReflektiert({ url: `${basis}/intern`, parameter: ['q'], erlaubteHosts: ['127.0.0.1'] });
  assert.equal(b.status, 200);
  assert.match(b.url, /\/ziel$/);
});
