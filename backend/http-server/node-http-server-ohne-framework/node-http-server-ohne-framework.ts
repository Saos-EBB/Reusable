/*
 * Reiner node:http-Server: Routenmodule als Handler-Kette, JSON-Helfer, Whitelist für statische Dateien
 *
 * Wozu:      Für ein lokales Werkzeug mit einem Dutzend JSON-Routen braucht es kein Express. Was man von
 *            einem Framework wirklich nutzt, sind drei Dinge: Routen nach Themen in Dateien aufteilen,
 *            JSON lesen/schreiben und ein paar statische Dateien ausliefern. Das sind hier rund 60 Zeilen.
 * Ablauf:    1. Ein Routenmodul ist eine Funktion (req, res, url, ctx) => Promise<boolean>. Sie prüft selbst
 *               Methode und Pfad und gibt true zurück, wenn sie geantwortet hat.
 *            2. Der Dispatcher probiert erst die statischen Routen, dann die Module der Reihe nach; das erste
 *               mit true gewinnt, sonst 404. Ein Register mit Pfad-Mustern gibt es nicht.
 *            3. `Ctx` trägt gemeinsame Abhängigkeiten (Speicher, Konfig) in jedes Modul; im Test tauschbar.
 *            4. respondJson/readJsonBody kapseln das, was sonst in jeder Route wiederholt würde.
 *            5. Statische Dateien: feste Map URL-Pfad → Datei + Content-Type. Nichts aus der URL wird je
 *               zu einem Dateipfad zusammengesetzt, also gibt es kein Verzeichnis-Traversal.
 * Herkunft:  eigenes Projekt (privat): scripts/ui-server.ts, scripts/routes/context.ts, scripts/routes/http.ts,
 *            scripts/routes/jobs.ts
 * Braucht:   nichts (node:http, Node 22)
 * Starten:   node node-http-server-ohne-framework.ts            (Demo mit Assertions, beendet sich)
 *            Im echten Einsatz: PORT per `--port 3000`, `--port=3000` oder Umgebungsvariable UI_PORT.
 * Geprüft:   ja, am 2026-11-15 mit node node-http-server-ohne-framework.ts (Node 22.23)
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// ---------------------------------------------------------------- Bausteine (im Projekt: routes/context.ts, routes/http.ts)
export interface Ctx {
  notes: Map<string, { id: string; text: string }>
}

/** true = Antwort ist geschrieben. false = "nicht meins", der Dispatcher fragt das nächste Modul. */
export type RouteHandler = (req: IncomingMessage, res: ServerResponse, url: URL, ctx: Ctx) => Promise<boolean>

export function respondJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}

/** Wirft bei ungültigem JSON (SyntaxError) und bei zu großem Body. Die Obergrenze fehlte im Original;
 *  ohne sie liest der Server beliebig viel in den Speicher. */
export async function readJsonBody<T>(req: IncomingMessage, maxBytes = 1_000_000): Promise<T> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) { // ein Request ist ein AsyncIterable aus Buffern
    size += (chunk as Buffer).length
    if (size > maxBytes) throw new RangeError('Body zu groß')
    chunks.push(chunk as Buffer)
  }
  // Erst am Ende dekodieren: `body += chunk` zerreißt Umlaute, die auf einer Chunk-Grenze liegen.
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as T
}

// ---------------------------------------------------------------- Ein Routenmodul (im Projekt: routes/notes.ts)
export const handleNotesRoutes: RouteHandler = async (req, res, url, ctx) => {
  if (req.method === 'GET' && url.pathname === '/api/notes') {
    respondJson(res, 200, [...ctx.notes.values()])
    return true
  }
  // Der Regex ist zugleich Eingabeprüfung: was nicht passt, erreicht den Speicher gar nicht.
  const one = url.pathname.match(/^\/api\/notes\/([a-z0-9]+)$/)
  if (one && req.method === 'GET') {
    const note = ctx.notes.get(one[1])
    if (!note) { respondJson(res, 404, { error: 'Notiz nicht gefunden' }); return true }
    respondJson(res, 200, note)
    return true
  }
  if (one && req.method === 'PUT') {
    let body: { text?: unknown }
    try { body = await readJsonBody(req) } catch { respondJson(res, 400, { error: 'Kein gültiges JSON' }); return true }
    if (typeof body?.text !== 'string') { respondJson(res, 422, { error: 'text fehlt' }); return true }
    ctx.notes.set(one[1], { id: one[1], text: body.text })
    respondJson(res, 200, ctx.notes.get(one[1]))
    return true
  }
  return false // andere Methode oder anderer Pfad
}

// ---------------------------------------------------------------- Dispatcher (im Projekt: server.ts)
export type StaticAssets = Map<string, { path: string; type: string; missingHint?: string }>

export function portFromArgs(argv = process.argv, env = process.env, fallback = 3000): number {
  const i = argv.findIndex((a) => a === '--port' || a.startsWith('--port='))
  const raw = i < 0 ? env.UI_PORT : argv[i].includes('=') ? argv[i].split('=')[1] : argv[i + 1]
  return Number(raw ?? fallback)
}

export function createAppServer(ctx: Ctx, handlers: RouteHandler[], assets: StaticAssets): Server {
  return createServer(async (req, res) => {
    // req.url ist nur Pfad + Query; URL braucht eine Basis. Der Host darin ist egal.
    const url = new URL(req.url ?? '/', 'http://localhost')
    try {
      const asset = req.method === 'GET' ? assets.get(url.pathname) : undefined
      if (asset) {
        try {
          const data = await readFile(asset.path)
          res.writeHead(200, { 'Content-Type': asset.type }).end(data)
        } catch {
          // Fehlt z. B. das gebaute Bundle, sagt die Antwort gleich, wie man es baut.
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end(asset.missingHint ?? 'Not found')
        }
        return
      }
      for (const handle of handlers) {
        if (await handle(req, res, url, ctx)) return
      }
      res.writeHead(404).end('Not found')
    } catch (err) {
      // Ohne diesen Fang wird ein Fehler in einer Route zur unhandled rejection: Der Prozess endet
      // (Node-Standard) und der Client wartet ohne Antwort.
      console.error(err)
      if (!res.headersSent) respondJson(res, 500, { error: 'Interner Fehler' })
      else res.destroy()
    }
  })
}

// ---------------------------------------------------------------- Demo
async function demo() {
  assert.equal(portFromArgs(['node', 'x', '--port', '4000'], {}), 4000)
  assert.equal(portFromArgs(['node', 'x', '--port=4001'], {}), 4001)
  assert.equal(portFromArgs(['node', 'x'], { UI_PORT: '4002' }), 4002)
  assert.equal(portFromArgs(['node', 'x'], {}), 3000)

  const dir = await mkdtemp(join(tmpdir(), 'http-demo-'))
  await writeFile(join(dir, 'index.html'), '<!doctype html><title>Demo</title>')
  const assets: StaticAssets = new Map([
    ['/', { path: join(dir, 'index.html'), type: 'text/html; charset=utf-8' }],
    ['/app.js', { path: join(dir, 'dist', 'app.js'), type: 'text/javascript; charset=utf-8', missingHint: 'app.js nicht gebaut: npm run build:ui' }],
  ])
  const failing: RouteHandler = async (_req, _res, url) => {
    if (url.pathname === '/api/boom') throw new Error('kaputt')
    return false
  }
  const ctx: Ctx = { notes: new Map() }
  const server = createAppServer(ctx, [handleNotesRoutes, failing], assets)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const origError = console.error
  console.error = () => {} // die absichtliche 500 soll die Demo-Ausgabe nicht füllen

  try {
    let r = await fetch(`${base}/api/notes/a1`, { method: 'PUT', body: JSON.stringify({ text: 'Grüße' }) })
    assert.deepEqual(await r.json(), { id: 'a1', text: 'Grüße' })
    r = await fetch(`${base}/api/notes`)
    assert.deepEqual(await r.json(), [{ id: 'a1', text: 'Grüße' }])
    assert.equal((await fetch(`${base}/api/notes/zz`)).status, 404)
    assert.equal((await fetch(`${base}/api/notes/a1`, { method: 'PUT', body: '{kaputt' })).status, 400)
    assert.equal((await fetch(`${base}/api/notes/a1`, { method: 'DELETE' })).status, 404) // kein Modul zuständig

    r = await fetch(`${base}/`)
    assert.equal(r.headers.get('content-type'), 'text/html; charset=utf-8')
    r = await fetch(`${base}/app.js`)
    assert.equal(r.status, 404)
    assert.match(await r.text(), /npm run build:ui/)
    // Kein Weg aus der Whitelist: Der Pfad steht nicht in der Map, also gibt es keine Datei dazu.
    assert.equal((await fetch(`${base}/..%2F..%2Fetc%2Fpasswd`)).status, 404)
    assert.equal((await fetch(`${base}/index.html`)).status, 404)

    assert.equal((await fetch(`${base}/api/boom`)).status, 500) // Server lebt weiter
    assert.equal((await fetch(`${base}/api/notes`)).status, 200)
  } finally {
    console.error = origError
    server.close()
    server.closeAllConnections()
    await rm(dir, { recursive: true })
  }
  console.log('ok: Handler-Kette, JSON-Helfer, statische Whitelist')
}

demo().catch((e) => { console.error(e); process.exit(1) })
