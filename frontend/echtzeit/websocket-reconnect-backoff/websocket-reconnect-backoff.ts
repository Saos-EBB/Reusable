/*
 * Eigener WebSocket-Client: Listener je Ereignistyp, Ping, Reconnect mit wachsendem Abstand
 *
 * Wozu:      Ein nativer WebSocket verbindet sich nach einem Abbruch nicht von selbst neu und kennt keine
 *            benannten Ereignisse. Diese Klasse liefert beides ohne Bibliothek (kein socket.io).
 * Ablauf:    1. `start()` merkt sich „ich will verbunden sein“ (`wanted`) und öffnet den Socket.
 *            2. Nachrichten sind JSON `{ type, data }` und gehen an die Listener ihres Typs und an `'*'`.
 *            3. Schließt der Socket und `wanted` ist noch gesetzt, wird nach 1 s, 2 s, 4 s … (höchstens 30 s)
 *               neu verbunden.
 *            4. Nach erfolgreichem Verbinden: Abstand zurück auf 1 s, alle Abos erneut senden, Ping starten.
 *            5. `stop()` löscht `wanted`, den Wartetimer und schließt den Socket.
 * Herkunft:  eigenes Projekt (privat): frontend/src/live.ts, frontend/src/live.test.ts
 * Braucht:   nichts (Browser oder Node 22, beide haben `WebSocket` eingebaut).
 * Starten:   node websocket-reconnect-backoff.ts
 * Geprüft:   ja, am 2026-11-15 mit `node websocket-reconnect-backoff.ts` (Node 22.23, Fake-Socket und
 *            Fake-Timer aus node:test) und tsc --noEmit --strict
 */

export type LiveEvent = { type: string; data: Record<string, unknown> }
type Listener = (event: LiveEvent) => void

// Nur der Teil von WebSocket, den die Klasse benutzt. So passt auch ein Fake-Socket im Test.
export type SocketLike = Pick<WebSocket, 'readyState' | 'send' | 'close' | 'onopen' | 'onmessage' | 'onclose'>
type SocketFactory = (url: string) => SocketLike

export const BACKOFF_START_MS = 1000
export const BACKOFF_MAX_MS = 30_000
// Proxys und Load Balancer trennen stille Verbindungen oft nach 30-60 s. Der Ping hält sie offen.
const PING_MS = 25_000
const OPEN = 1 // WebSocket.OPEN; als Zahl, weil ein Fake-Socket die Konstante nicht hat

export class LiveClient {
  private readonly url: string
  private readonly factory: SocketFactory
  private socket: SocketLike | null = null
  private readonly listeners = new Map<string, Set<Listener>>()
  private readonly topics = new Set<string>()
  private delay = BACKOFF_START_MS
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private pingTimer: ReturnType<typeof setInterval> | null = null
  // Trennt gewolltes Schließen vom Abbruch: `onclose` feuert in beiden Fällen und kann sie sonst
  // nicht unterscheiden. Ohne das Flag würde `stop()` sofort wieder einen Reconnect auslösen.
  private wanted = false

  // Die Fabrik als Parameter ist der Hebel für Tests: dort kommt ein Fake-Socket hinein.
  constructor(url: string, factory: SocketFactory = (u) => new WebSocket(u)) {
    this.url = url
    this.factory = factory
  }

  /** Auf einen Ereignistyp hören ('*' = alle). Gibt die Abmelde-Funktion zurück. */
  on(type: string, listener: Listener): () => void {
    const set = this.listeners.get(type) ?? new Set<Listener>()
    set.add(listener)
    this.listeners.set(type, set)
    return () => void set.delete(listener)
  }

  start(): void {
    this.wanted = true
    // Läuft gerade ein Wartetimer, würde er später einen zweiten Socket öffnen. Im Original fehlte das.
    this.clearRetry()
    if (!this.socket) this.open()
  }

  stop(): void {
    this.wanted = false
    this.clearRetry()
    this.delay = BACKOFF_START_MS
    this.socket?.close()
  }

  /** Abo, das der Server pro Verbindung vergisst; wird deshalb nach jedem Reconnect neu gesendet. */
  subscribe(topic: string): () => void {
    this.topics.add(topic)
    this.send({ subscribe: topic })
    return () => void this.topics.delete(topic)
  }

  get nextDelay(): number {
    return this.delay
  }

  private send(message: unknown): void {
    // Vor `open` wirft `send()` einen Fehler. Still verwerfen ist hier richtig: Abos kommen in `onopen`
    // ohnehin noch einmal, und ein verlorener Ping schadet nicht.
    if (this.socket?.readyState === OPEN) this.socket.send(JSON.stringify(message))
  }

  private clearRetry(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = null
  }

  private open(): void {
    const socket = this.factory(this.url)
    this.socket = socket

    socket.onopen = () => {
      // Erst HIER zurücksetzen, nicht beim Versuch: Sonst hämmert der Client im Sekundentakt auf
      // einen Server, der gerade nicht erreichbar ist.
      this.delay = BACKOFF_START_MS
      this.topics.forEach((topic) => this.send({ subscribe: topic }))
      this.pingTimer = setInterval(() => this.send({ type: 'ping' }), PING_MS)
    }

    socket.onmessage = (message: MessageEvent) => {
      let event: LiveEvent
      try {
        event = JSON.parse(String(message.data)) as LiveEvent
      } catch {
        return // kaputtes JSON darf den Client nicht umwerfen
      }
      this.listeners.get(event.type)?.forEach((listener) => listener(event))
      this.listeners.get('*')?.forEach((listener) => listener(event))
    }

    // Ein eigenes `onerror` ist nicht nötig: Der Browser feuert nach jedem Fehler auch `close`.
    socket.onclose = () => {
      // `close` kommt asynchron. Nach stop() + start() kann das der ALTE Socket sein; er darf den
      // neuen nicht abräumen. Im Original fehlte diese Prüfung.
      if (this.socket !== socket) return
      if (this.pingTimer) clearInterval(this.pingTimer)
      this.pingTimer = null
      this.socket = null
      if (!this.wanted) return
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null
        if (this.wanted) this.open()
      }, this.delay)
      // Verdoppeln bis zur Obergrenze. Bei sehr vielen Clients zusätzlich etwas Zufall aufschlagen
      // (Jitter), damit nach einem Server-Neustart nicht alle im selben Moment zurückkommen.
      this.delay = Math.min(this.delay * 2, BACKOFF_MAX_MS)
    }
  }
}

/** Gleicher Host wie die Seite, `wss` bei https. Im Dev-Server leitet ein Proxy `/ws` weiter. */
export function wsUrl(path = '/ws'): string {
  const { protocol, host } = globalThis.location ?? { protocol: 'http:', host: 'localhost' }
  return `${protocol === 'https:' ? 'wss' : 'ws'}://${host}${path}`
}

// Nutzung in der App: eine Instanz pro Tab, z. B. in einem Modul
//   export const live = new LiveClient(wsUrl())
//   live.on('message.new', (event) => store.bump('unread', 1))
//   live.start()   // nach dem Login;  live.stop() beim Logout

// ---------------------------------------------------------------------------------------------------
// Demo mit Fake-Socket und Fake-Timern: 30 s Backoff laufen in Millisekunden durch.
if (import.meta.main) {
  const assert: typeof import('node:assert/strict') = (await import('node:assert/strict')).default
  const { mock } = await import('node:test')
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })

  class FakeSocket implements SocketLike {
    readyState: SocketLike['readyState'] = 0
    sent: string[] = []
    onopen: SocketLike['onopen'] = null
    onmessage: SocketLike['onmessage'] = null
    onclose: SocketLike['onclose'] = null
    send(data: string): void {
      this.sent.push(data)
    }
    close(): void {
      this.drop()
    }
    // Testhelfer: Server nimmt an / Verbindung bricht ab / Server sendet
    accept(): void {
      this.readyState = 1
      this.onopen?.call(this as never, {} as Event)
    }
    drop(): void {
      this.readyState = 3
      this.onclose?.call(this as never, {} as CloseEvent)
    }
    receive(raw: string): void {
      this.onmessage?.call(this as never, { data: raw } as MessageEvent)
    }
  }

  const sockets: FakeSocket[] = []
  const last = () => sockets[sockets.length - 1]!
  const client = new LiveClient('ws://localhost/ws', () => {
    const socket = new FakeSocket()
    sockets.push(socket)
    return socket
  })

  // 1) Backoff 1 s, 2 s, 4 s … gedeckelt bei 30 s
  client.start()
  const waits: number[] = []
  for (let i = 0; i < 7; i++) {
    waits.push(client.nextDelay)
    last().drop()
    mock.timers.tick(waits[i]! - 1)
    assert.equal(sockets.length, i + 1, 'vor Ablauf des Abstands kein neuer Versuch')
    mock.timers.tick(1)
    assert.equal(sockets.length, i + 2)
  }
  assert.deepEqual(waits, [1000, 2000, 4000, 8000, 16000, 30000, 30000])

  // 2) Erfolg setzt den Abstand zurück, Abos werden neu gesendet, Ping läuft
  client.subscribe('room:7')
  last().accept()
  assert.equal(client.nextDelay, BACKOFF_START_MS)
  assert.deepEqual(last().sent, ['{"subscribe":"room:7"}'])
  mock.timers.tick(PING_MS)
  assert.equal(last().sent.at(-1), '{"type":"ping"}')

  // 3) Ereignisse nach Typ, '*' bekommt alles, kaputtes JSON wird verworfen
  const got: string[] = []
  const off = client.on('message.new', (event) => got.push(`typ:${String(event.data.id)}`))
  client.on('*', (event) => got.push(`alle:${event.type}`))
  last().receive('{"type":"message.new","data":{"id":5}}')
  last().receive('kein json')
  off()
  last().receive('{"type":"message.new","data":{"id":6}}')
  assert.deepEqual(got, ['typ:5', 'alle:message.new', 'alle:message.new'])

  // 4) stop() schließt, ohne neu zu verbinden
  const count = sockets.length
  client.stop()
  mock.timers.tick(BACKOFF_MAX_MS * 2)
  assert.equal(sockets.length, count)

  // 5) start() während eines Wartetimers öffnet genau einen Socket
  client.start()
  last().drop()
  client.start()
  mock.timers.tick(BACKOFF_MAX_MS)
  assert.equal(sockets.length, count + 2)

  client.stop()
  mock.timers.reset()
  console.log('ok: Backoff', waits.join(', '), '· Abos, Ping, Listener, stop()')
}
