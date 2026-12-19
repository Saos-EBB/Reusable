/*
 * React-UI mit einem esbuild-Skript bündeln und vom eigenen Node-Server ausliefern
 *
 * Wozu:      Ein lokales Werkzeug braucht eine kleine React-Oberfläche, aber kein Vite, kein Next, keinen
 *            Dev-Server. Ein Aufruf von esbuild macht aus `ui/app.tsx` EINE Datei `app.js`; der ohnehin
 *            vorhandene Node-Server liefert sie zusammen mit einem Minimal-HTML aus.
 * Ablauf:    1. buildUi(): esbuild.build() mit Entry, bundle, outfile, jsx 'automatic', format 'esm', target.
 *            2. Server-Route `/`: ein HTML-Gerüst mit <div id="root"> und <script type="module" src="/app.js">.
 *            3. Server-Route `/app.js`: liest das Bundle von der Platte und schickt es als JavaScript.
 *            4. UI und Server teilen sich Antwort-TYPEN per `import type`; esbuild entfernt diese
 *               Importe restlos, Server-Code landet nicht im Bundle.
 * Herkunft:  eigenes Projekt (privat): scripts/build-ui.ts, scripts/ui-server.ts (Routen / und /app.js),
 *            ui/hooks/run-status-poll.ts (Kommentar zu import type)
 * Braucht:   esbuild 0.28, react 19, react-dom 19 im Projekt (`npm i esbuild react react-dom`),
 *            Node 22 (führt .ts direkt aus), `"type": "module"` in package.json (Top-Level-await).
 * Starten:   node esbuild-build-skript.ts           Demo: baut eine Mini-UI in einem Temp-Ordner, prüft
 *                                                   Bundle und Routen, räumt auf
 *            node esbuild-build-skript.ts --serve   dasselbe, lässt den Server aber laufen (Strg+C)
 *            Im echten Projekt bleiben nur buildUi() und createUiServer(), z. B. als
 *            `"build:ui": "node scripts/build-ui.ts"` in package.json.
 * Geprüft:   ja, am 2026-11-15 mit `node esbuild-build-skript.ts` (esbuild 0.28.2, react 19.3.1, Node 22.23)
 *            und mit `--serve` + Playwright 1.63 (headless Chromium): Seite rendert, Klick wirkt, keine
 *            Konsolenfehler; `tsc --noEmit --strict` mit @types/node.
 */
import assert from 'node:assert/strict'; // nur für die Demo am Dateiende
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// ---------- 1. Bauen ----------

export async function buildUi(entry: string, outfile: string): Promise<void> {
  await build({
    entryPoints: [entry],
    // Alles, was der Entry importiert (auch react aus node_modules), kommt in die eine Ausgabedatei.
    // Ohne bundle würde esbuild nur diese eine Datei übersetzen und der Browser fände `react` nicht.
    bundle: true,
    outfile,
    // 'automatic' = der neue JSX-Transform: kein `import React from 'react'` in jeder Datei nötig.
    jsx: 'automatic',
    // ES-Modul, passend zu <script type="module">. Module laufen im Strict Mode und erst, wenn das
    // HTML geparst ist; das Skript darf also im <head> oder am Ende stehen.
    format: 'esm',
    // Bestimmt, welche Syntax heruntergerechnet wird. Für ein lokales Werkzeug reicht ein aktueller Stand.
    target: 'es2022',
    // esbuild prüft KEINE Typen, es schneidet sie nur weg. Typfehler findet nur `tsc --noEmit`.
    // React wählt Entwicklungs- oder Produktionsfassung über diese Konstante; ohne sie bleibt
    // `process.env.NODE_ENV` im Bundle stehen und der Browser kennt `process` nicht.
    // (Bei platform 'browser' setzt esbuild sie von selbst: 'development', mit minify 'production'.
    // Ausgeschrieben, damit es nicht vom Zufall der Voreinstellung abhängt.)
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'warning',
  });
}

// ---------- 2. und 3. Ausliefern ----------

const INDEX_HTML =
  '<!doctype html><html lang="de"><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width, initial-scale=1"><title>Werkzeug</title></head>' +
  '<body><div id="root"></div><script type="module" src="/app.js"></script></body></html>';

// So sieht die Antwort von /api/status aus. Die UI importiert NUR diesen Typ (siehe unten).
export interface StatusResponse {
  running: boolean;
  // Werte, die die UI braucht, schickt der Server mit. Die UI darf sie nicht als Konstante aus
  // einem Server-Modul importieren: ein Werte-Import zieht das ganze Modul samt node:fs ins Bundle
  // und der Build scheitert (oder das Bundle im Browser).
  pollMs: number;
}

export function createUiServer(bundlePath: string): Server {
  return createServer(async (req, res) => {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;

    if (req.method === 'GET' && path === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(INDEX_HTML);
      return;
    }

    // Eine feste Route statt eines allgemeinen Datei-Handlers: Es gibt genau eine Datei, und so
    // kann kein Pfad wie /../../etc/passwd je bei readFile ankommen.
    if (req.method === 'GET' && path === '/app.js') {
      try {
        const js = await readFile(bundlePath, 'utf8');
        // Falscher Content-Type (text/plain) und der Browser weigert sich, das Modul auszuführen.
        // no-cache: nach einem neuen Build soll ein Neuladen reichen.
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' });
        res.end(js);
      } catch {
        // Häufigster Fehler: Server gestartet, aber nie gebaut. Dann sagen, was zu tun ist.
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('app.js nicht gebaut: npm run build:ui');
      }
      return;
    }

    if (req.method === 'GET' && path === '/api/status') {
      const body: StatusResponse = { running: false, pollMs: 1500 };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
      return;
    }

    res.writeHead(404).end();
  });
}

// ---------- Demo ----------

// Die UI-Quelle der Demo. Im echten Projekt liegt sie als ui/app.tsx im Repo.
const DEMO_APP_TSX = `
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
// 4. Nur der TYP kommt aus der Server-Datei. \`import type\` wird beim Bauen vollständig entfernt;
// die node:-Importe der Server-Datei gelangen nie in den Browser.
import type { StatusResponse } from './server.ts';

function App() {
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [count, setCount] = useState(0);
  useEffect(() => {
    fetch('/api/status').then((r) => r.json()).then(setStatus);
  }, []);
  return (
    <main>
      <h1>Werkzeug</h1>
      <p id="status">{status ? \`läuft: \${status.running}, Abfrage alle \${status.pollMs} ms\` : 'lädt …'}</p>
      <button onClick={() => setCount(count + 1)}>Klicks: {count}</button>
    </main>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
`;

// Stellvertreter für die Server-Datei: mit Node-Import und einem Text, der NICHT im Bundle landen darf.
const DEMO_SERVER_TS = `
import { readFileSync } from 'node:fs';
export const SERVER_ONLY = 'nur-auf-dem-server-' + readFileSync.name;
export interface StatusResponse { running: boolean; pollMs: number }
`;

async function demo(): Promise<void> {
  // Im aktuellen Ordner, nicht in /tmp: esbuild sucht react von der Quelldatei aus aufwärts in node_modules.
  const dir = join(process.cwd(), `.esbuild-demo-${process.pid}`);
  const outfile = join(dir, 'dist', 'app.js');
  await mkdir(join(dir, 'ui'), { recursive: true });
  await writeFile(join(dir, 'ui', 'app.tsx'), DEMO_APP_TSX);
  await writeFile(join(dir, 'ui', 'server.ts'), DEMO_SERVER_TS);

  const server = createUiServer(outfile);
  await new Promise<void>((resolve) => server.listen(Number(process.env.PORT ?? 0), '127.0.0.1', resolve));
  const address = server.address();
  const base = `http://localhost:${typeof address === 'object' && address ? address.port : 0}`;

  try {
    // Vor dem Build: verständliche Meldung statt leerer Seite.
    const missing = await fetch(`${base}/app.js`);
    assert.equal(missing.status, 404);
    assert.match(await missing.text(), /nicht gebaut/);

    await buildUi(join(dir, 'ui', 'app.tsx'), outfile);
    const bundle = await readFile(outfile, 'utf8');
    assert.ok(bundle.includes('createRoot'), 'react-dom ist eingebündelt');
    assert.ok(!bundle.includes('node:fs') && !bundle.includes('nur-auf-dem-server'), 'import type hinterlässt nichts im Bundle');
    assert.ok(!bundle.includes('process.env.NODE_ENV'), 'NODE_ENV wurde ersetzt');

    const index = await fetch(`${base}/`);
    assert.match(index.headers.get('content-type') ?? '', /text\/html/);
    assert.match(await index.text(), /<script type="module" src="\/app\.js">/);

    const app = await fetch(`${base}/app.js`);
    assert.match(app.headers.get('content-type') ?? '', /text\/javascript/);
    assert.equal(await app.text(), bundle);

    assert.equal((await fetch(`${base}/../package.json`)).status, 404, 'keine anderen Dateien erreichbar');
    console.log(`ok: gebaut (${Math.round(bundle.length / 1024)} kB), / und /app.js ausgeliefert, kein Server-Code im Bundle`);

    if (process.argv.includes('--serve')) {
      console.log(`Server läuft: ${base}  (Strg+C beendet und räumt auf)`);
      await new Promise<void>((resolve) => process.once('SIGINT', resolve).once('SIGTERM', resolve));
    }
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
}

await demo();
