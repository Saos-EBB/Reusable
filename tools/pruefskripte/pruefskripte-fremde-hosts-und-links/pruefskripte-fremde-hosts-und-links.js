/*
 * Prüfskripte: keine Ressource von fremden Hosts, alle Projektlinks erreichbar
 *
 * Wozu:      Zwei Zusagen einer Website, die ohne Prüfung unbemerkt brechen:
 *            (a) "Diese Seite lädt nichts von Dritten" (Datenschutzerklärung): Ein nachträglich
 *                eingefügter Webfont- oder CDN-Link widerlegt das, und niemand merkt es.
 *            (b) "Die verlinkten Projekte gibt es": Repos werden umbenannt oder privat gestellt.
 * Ablauf:    hosts: 1. Quelltext-Dateien einsammeln, bewusst ausgenommene Ordner überspringen.
 *                   2. Nur Stellen suchen, an denen wirklich GELADEN wird: src=, url(), fetch(),
 *                      import(), <link href>. Ein <a href> lädt nichts, solange niemand klickt.
 *                   3. Jeder Treffer mit fremdem Host ist ein Fehler -> Exit 1. Gehört in den Build.
 *            links: 1. Alle http(s)-Adressen aus den Inhaltsdateien ziehen.
 *                   2. Jede mit HEAD abrufen; antwortet der Server mit 405/403, mit GET nachfragen.
 *                   3. Nicht erreichbare auflisten -> Exit 1. Läuft gegen das Netz und gehört
 *                      deshalb NICHT in den Build (ein fremder Ausfall bräche das eigene Deployment),
 *                      sondern in einen geplanten Lauf oder vor ein Release.
 * Herkunft:  eigenes Projekt (privat): frontend/b2b-cv/scripts/check-external-hosts.mjs, frontend/b2b-cv/scripts/check-links.mjs
 * Braucht:   Node >= 18 (eingebautes fetch), nichts sonst.
 * Starten:   node pruefskripte-fremde-hosts-und-links.js --demo                  (nur localhost)
 *            node pruefskripte-fremde-hosts-und-links.js hosts <projektordner> <ordner...>
 *            node pruefskripte-fremde-hosts-und-links.js links <datei...>
 * Geprüft:   ja, am 2026-11-16 mit `node pruefskripte-fremde-hosts-und-links.js --demo` (Node 22):
 *            Beispielprojekt im Temp-Ordner und ein lokaler HTTP-Server auf 127.0.0.1 als Linkziel.
 */
'use strict';
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

// ================================ (a) fremde Hosts ================================

const SOURCE_EXT = new Set(['.ts', '.tsx', '.js', '.jsx', '.css', '.html']);

// Ordner mit absichtlich fremdem Code. Jede Ausnahme mit Grund, sonst wird die Liste zum Schlupfloch.
const SKIP = [
  'node_modules',
  'public/vendor', // gespiegelte Fremdbibliothek, wird selbst ausgeliefert
  'lib/dev',       // nur im Entwicklungsmodus eingebunden
];

// Stellen, an denen der Browser von sich aus eine Anfrage schickt.
const LOADERS = [
  /\bsrc\s*=\s*\{?\s*["'`]([^"'`]+)/g,         // <img src="…">, <script src=…>, JSX src={'…'}
  /url\(\s*["']?([^"')]+)/g,                    // CSS: Schriften, Hintergrundbilder
  /@import\s+["']([^"']+)/g,                    // CSS @import "…" (ohne url())
  /\bfetch\(\s*["'`]([^"'`]+)/g,
  /\bimport\(\s*["'`]([^"'`]+)/g,
  /<link[^>]+href\s*=\s*["'`]([^"'`]+)/g,      // Stylesheet, Preload, Icon
];

function walk(root, dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    const rel = path.relative(root, p).split(path.sep).join('/');
    if (SKIP.some((s) => rel === s || rel.startsWith(s + '/') || entry.name === s)) continue;
    if (entry.isDirectory()) walk(root, p, out);
    else if (SOURCE_EXT.has(path.extname(p))) out.push(p);
  }
  return out;
}

function findExternalLoads(root, dirs, ownHosts = []) {
  const findings = [];
  for (const dir of dirs) {
    for (const file of walk(root, path.join(root, dir))) {
      const src = fs.readFileSync(file, 'utf8');
      const lines = src.split('\n');
      for (const re of LOADERS) {
        for (const m of src.matchAll(re)) {
          const url = m[1];
          // Auch "//cdn.example.com/x" (ohne Protokoll) lädt von einem fremden Host.
          if (!/^(https?:)?\/\//.test(url)) continue;
          let host;
          try {
            host = new URL(url, 'https://placeholder.invalid').host;
          } catch {
            host = '(nicht lesbar)';
          }
          // Zusammengesetzte Adressen (`https://${host}/x`) lassen sich nicht auswerten. Als Fund
          // melden statt abzustürzen oder durchzuwinken: Ein Mensch soll hinsehen.
          if (url.includes('${')) host = '(zusammengesetzt, bitte prüfen)';
          if (ownHosts.includes(host)) continue;
          const line = src.slice(0, m.index).split('\n').length;
          findings.push({ file: path.relative(root, file).split(path.sep).join('/'), line, host, text: lines[line - 1].trim().slice(0, 100) });
        }
      }
    }
  }
  return findings;
}

// ================================ (b) Links erreichbar ================================

function collectUrls(files) {
  const urls = new Set();
  for (const file of files) {
    for (const m of fs.readFileSync(file, 'utf8').matchAll(/['"`](https?:\/\/[^'"`\s]+)['"`]/g)) urls.add(m[1]);
  }
  return [...urls].sort();
}

async function checkLink(url, timeoutMs = 10000) {
  // Ohne Zeitlimit hängt das Skript an einem Server, der die Verbindung annimmt und schweigt.
  const options = { redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) };
  try {
    // HEAD spart den Download. Manche Server kennen HEAD für bestimmte Pfade nicht (405) oder
    // lehnen es ab (403), obwohl die Seite da ist: dann mit GET nachfragen, bevor man "tot" meldet.
    let response = await fetch(url, { ...options, method: 'HEAD' });
    if (response.status === 405 || response.status === 403) {
      response = await fetch(url, { ...options, signal: AbortSignal.timeout(timeoutMs) });
      await response.body?.cancel(); // Inhalt interessiert nicht
    }
    return { url, ok: response.ok, status: response.status };
  } catch (error) {
    // DNS-Fehler, Verbindung abgelehnt, Zeitlimit: kein HTTP-Status vorhanden.
    return { url, ok: false, status: error.cause?.code ?? error.name };
  }
}

async function checkLinks(urls) {
  // Alle gleichzeitig: bei ein paar Dutzend Links unkritisch. Bei Hunderten auf denselben Host
  // in Gruppen abarbeiten, sonst antwortet er mit 429.
  return Promise.all(urls.map((url) => checkLink(url)));
}

// ================================ Demo ================================

async function demo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hosts-demo-'));
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };
  // Lokaler Server als Linkziel: /ok normal, /no-head lehnt HEAD ab, alles andere 404.
  const server = http.createServer((req, res) => {
    if (req.url === '/ok') res.writeHead(200).end('ok');
    else if (req.url === '/no-head') res.writeHead(req.method === 'HEAD' ? 405 : 200).end(req.method === 'HEAD' ? undefined : 'ok');
    else res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  // Ein Port, auf dem sicher niemand lauscht: kurz belegen, Nummer merken, wieder freigeben.
  const closed = http.createServer();
  await new Promise((resolve) => closed.listen(0, '127.0.0.1', resolve));
  const deadBase = `http://127.0.0.1:${closed.address().port}`;
  await new Promise((resolve) => closed.close(resolve));
  try {
    write('app/layout.tsx', [
      '<link rel="stylesheet" href="https://fonts.example.com/css?family=Inter" />',
      '<a href="https://example.com/profil">Profil</a>',             // nur ein Link: erlaubt
      '<img src="/bilder/logo.png" />',                               // eigener Host: erlaubt
      '<script src="//cdn.example.com/lib.js"></script>',
    ].join('\n'));
    write('app/data.ts', "const r = await fetch('https://api.example.com/v1');\nconst s = await fetch(`https://${host}/x`);\nconst own = await fetch('/api/items');\n");
    write('app/style.css', ".a { background: url(/img/a.png); }\n@font-face { src: url('https://static.example.com/f.woff2'); }\n");
    write('public/vendor/lib.js', "fetch('https://vendor.example.com/ping');\n");   // ausgenommen
    write('lib/dev/tools.ts', "import('https://dev.example.com/overlay.js');\n");   // ausgenommen
    write('lib/content.ts', `export const links = ['${base}/ok', '${base}/no-head', '${base}/weg', '${deadBase}/zu'];\n`);

    const findings = findExternalLoads(root, ['app', 'lib', 'public']);
    assert.deepEqual(findings.map((f) => `${f.file}:${f.line} ${f.host}`).sort(), [
      'app/data.ts:1 api.example.com',
      'app/data.ts:2 (zusammengesetzt, bitte prüfen)',
      'app/layout.tsx:1 fonts.example.com',
      'app/layout.tsx:4 cdn.example.com',
      'app/style.css:2 static.example.com',
    ]);
    // Eigene Zweit-Domain (z. B. Bild-Host) ausdrücklich erlauben:
    assert.equal(findExternalLoads(root, ['app'], ['static.example.com']).length, 4);

    const urls = collectUrls([path.join(root, 'lib/content.ts')]);
    assert.equal(urls.length, 4);
    const results = await checkLinks(urls);
    const byPath = Object.fromEntries(results.map((r) => [new URL(r.url).pathname, r]));
    assert.equal(byPath['/ok'].ok, true);
    assert.equal(byPath['/no-head'].ok, true, 'HEAD 405, aber GET 200: erreichbar');
    assert.deepEqual([byPath['/weg'].ok, byPath['/weg'].status], [false, 404]);
    assert.deepEqual([byPath['/zu'].ok, byPath['/zu'].status], [false, 'ECONNREFUSED']);
    console.log(`Demo ok: ${findings.length} fremde Ladestellen, ${results.filter((r) => !r.ok).length} tote Links gefunden`);
  } finally {
    server.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

// ================================ Aufruf ================================

async function main() {
  const [mode, ...rest] = process.argv.slice(2);
  if (mode === '--demo') return demo();
  if (mode === 'hosts' && rest.length >= 2) {
    const root = path.resolve(rest[0]);
    const findings = findExternalLoads(root, rest.slice(1));
    if (!findings.length) return console.log('Keine externen Ressourcen.');
    for (const f of findings) console.error(`${f.file}:${f.line}  (${f.host})\n    ${f.text}`);
    console.error('Selbst hosten, oder falls es nur ein Verweis ist, als <a href> schreiben.');
    process.exitCode = 1;
    return;
  }
  if (mode === 'links' && rest.length) {
    const urls = collectUrls(rest);
    // Null Links ist ein Fehler, kein Erfolg: Dann hat sich der Aufbau der Inhaltsdatei geändert
    // und das Skript prüft nichts mehr.
    if (!urls.length) {
      console.error('Keine Links gefunden: Stimmen die Dateien noch?');
      process.exitCode = 1;
      return;
    }
    const results = await checkLinks(urls);
    for (const r of results) console.log(`${r.ok ? ' ok ' : String(r.status).padStart(4)}  ${r.url}`);
    if (results.some((r) => !r.ok)) process.exitCode = 1;
    return;
  }
  console.error('Aufruf: --demo | hosts <projektordner> <ordner...> | links <datei...>');
  process.exitCode = 2;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
