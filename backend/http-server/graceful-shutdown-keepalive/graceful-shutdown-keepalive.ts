/*
 * Sauberes Herunterfahren und Keep-Alive-Zeiten hinter einem Proxy
 *
 * Wozu:      Bei einem Deploy (`docker stop` schickt SIGTERM) sollen laufende Requests fertig werden und
 *            keine neuen mehr ankommen. Zwei Dinge gehen ohne Zutun schief: (1) Node als PID 1 im Container
 *            reagiert ohne eigenen Handler gar nicht auf SIGTERM und wird nach 10 s hart beendet.
 *            (2) Der Proxy davor hält Keep-Alive-Verbindungen offen und schickt darüber weiter Requests;
 *            server.close() wartet dann, bis die letzte Verbindung von selbst zugeht.
 *            Dazu kommt im Normalbetrieb: Schließt Node eine Leerlauf-Verbindung in dem Moment, in dem der
 *            Proxy sie für den nächsten Request nimmt, sieht der Nutzer eine 502.
 * Ablauf:    1. keepAliveTimeout von Node GRÖSSER als das des Proxys (Node 65 s; nginx-Upstream kürzer),
 *               damit immer der Proxy die Verbindung schließt. headersTimeout > keepAliveTimeout.
 *            2. SIGTERM-Handler: Flag setzen, server.close() aufrufen (keine neuen Verbindungen, Leerlauf zu).
 *            3. Ab dem Flag bekommt jede Antwort `Connection: close` (auch die der gerade laufenden Requests): Node schließt die Verbindung nach
 *               dieser Antwort, der Proxy nimmt für den nächsten Request eine andere Instanz.
 *            4. Sind alle Verbindungen zu, aufräumen (DB-Pool, Queues) und beenden. Notbremse per Timer.
 * Herkunft:  YourBrand: backend/src/main.ts (SIGTERM, Connection: close, keepAliveTimeout),
 *            Gegenstück backend/scripts/eigenes Projekt (privat)/nginx-lb.conf (`keepalive_timeout 4s` im upstream-Block)
 * Braucht:   nichts (node:http). Im Original NestJS auf Express, siehe Block "In NestJS" unten.
 * Starten:   node graceful-shutdown-keepalive.ts
 * Geprüft:   ja, am 2026-11-15 mit node graceful-shutdown-keepalive.ts (Node 22.23)
 */
import assert from 'node:assert/strict'
import { Agent, createServer, request } from 'node:http'
import type { IncomingMessage, RequestListener, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export type ShutdownOptions = {
  /** Nach dem Schließen des Servers: DB-Pool, Redis, Queues beenden. */
  onClosed?: () => void | Promise<void>
  /** Notbremse, kürzer als die Gnadenfrist des Orchestrators (docker stop: 10 s, Kubernetes: 30 s). */
  forceAfterMs?: number
}

export function createGracefulServer(handler: RequestListener, opts: ShutdownOptions = {}): Server {
  let shuttingDown = false
  const pending = new Set<ServerResponse>() // Antworten, die noch nicht fertig sind

  const server = createServer((req, res) => {
    // Vor dem Handler setzen, damit es für JEDE Antwort gilt, auch für Fehlerantworten.
    if (shuttingDown) res.setHeader('Connection', 'close')
    pending.add(res)
    res.on('close', () => pending.delete(res))
    handler(req, res)
  })

  // Länger als der Proxy seine Leerlauf-Verbindungen hält (nginx upstream keepalive_timeout,
  // Cloud-Loadbalancer meist 60 s). Der Default von Node ist 5 s und damit fast immer zu kurz.
  server.keepAliveTimeout = 65_000
  // Muss darüber liegen, sonst bricht headersTimeout eine wartende Keep-Alive-Verbindung zuerst ab.
  server.headersTimeout = 66_000

  // `once`: ein zweites SIGTERM fällt auf das Standardverhalten zurück und beendet sofort.
  process.once('SIGTERM', () => {
    shuttingDown = true
    // Requests, die beim Signal schon liefen, brauchen den Header auch: Sonst bleibt ihre Verbindung
    // nach der Antwort offen und der Proxy schickt weiter. (Das Original setzte ihn nur für Requests,
    // die nach dem Signal ankamen.) Sind die Header schon raus (Streaming), ist es dafür zu spät.
    for (const res of pending) if (!res.headersSent) res.setHeader('Connection', 'close')
    const force = setTimeout(() => process.exit(1), opts.forceAfterMs ?? 8_000)
    force.unref() // der Timer selbst soll den Prozess nicht am Leben halten
    // close(): nimmt keine neuen Verbindungen an und schließt Leerlauf-Verbindungen (seit Node 19).
    // Verbindungen mit laufendem Request bleiben, bis die Antwort raus ist.
    server.close(async () => {
      await opts.onClosed?.()
      clearTimeout(force)
      // Kein process.exit(): Ist alles geschlossen, endet der Prozess von selbst. Tut er es nicht,
      // hängt noch etwas (Timer, Socket), und das will man sehen statt überdecken.
    })
  })
  return server
}

/*
 * In NestJS (Express) dasselbe in main.ts:
 *
 *   let shuttingDown = false
 *   process.once('SIGTERM', () => { shuttingDown = true })
 *   app.use((_req, res, next) => { if (shuttingDown) res.setHeader('Connection', 'close'); next() })
 *   app.enableShutdownHooks()          // SIGTERM → app.close() → onModuleDestroy/onApplicationShutdown
 *   await app.listen(port)
 *   const server = app.getHttpServer() // erst NACH listen() setzen
 *   server.keepAliveTimeout = 65_000
 *   server.headersTimeout = 66_000
 *
 * Passend im nginx-upstream:  keepalive 128;  keepalive_timeout 4s;   (kürzer als die 65 s von Node)
 *
 * Nebenbei aus derselben main.ts: helmet setzt `Cross-Origin-Resource-Policy: same-origin`. Liegen Frontend
 * und Uploads auf verschiedenen Domains, bleiben Bilder leer, obwohl die Requests 200 liefern. Dann
 * `helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } })`. CORS regelt das nicht mit.
 */

// ---------------------------------------------------------------- Demo
async function demo() {
  let cleanedUp = false
  const server = createGracefulServer(
    (req, res) => {
      const delay = req.url === '/slow' ? 300 : 0
      setTimeout(() => res.end('ok'), delay)
    },
    { onClosed: () => { cleanedUp = true } },
  )
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as AddressInfo).port
  const closed = new Promise<void>((r) => server.on('close', r))

  // Der Agent spielt den Proxy: eine Keep-Alive-Verbindung, die wiederverwendet wird.
  const proxy = new Agent({ keepAlive: true, maxSockets: 1 })
  const get = (path: string) =>
    new Promise<IncomingMessage>((resolve, reject) => {
      request({ host: '127.0.0.1', port, path, agent: proxy }, (res) => { res.resume(); res.on('end', () => resolve(res)) })
        .on('error', reject)
        .end()
    })

  const before = await get('/')
  assert.equal(before.headers.connection, 'keep-alive') // Normalbetrieb: Verbindung bleibt offen

  const inFlight = get('/slow') // läuft noch, wenn das Signal kommt
  await new Promise((r) => setTimeout(r, 50))
  const signalAt = Date.now()
  process.kill(process.pid, 'SIGTERM')

  const during = await inFlight
  assert.equal(during.statusCode, 200) // laufender Request wird fertig
  assert.equal(during.headers.connection, 'close') // und nimmt die Verbindung mit

  await closed
  await new Promise((r) => setImmediate(r))
  // Ohne den Header bliebe die Verbindung nach der Antwort bis zu 65 s (keepAliveTimeout) offen und
  // nähme weiter Requests an (mit Node 22 nachgemessen); close() wäre erst danach fertig.
  assert.ok(Date.now() - signalAt < 2_000, 'Server muss kurz nach dem letzten Request zu sein')
  assert.equal(cleanedUp, true)
  await assert.rejects(get('/'), /ECONNREFUSED/) // neue Verbindungen werden nicht mehr angenommen

  proxy.destroy()
  console.log(`ok: nach SIGTERM in ${Date.now() - signalAt} ms sauber geschlossen`)
}

demo().catch((e) => { console.error(e); process.exit(1) })
