/*
 * Raum-Nachricht pro Empfänger zuschneiden (verdeckte Spielzüge)
 *
 * Wozu:      Bei einem Spiel mit verdeckten Informationen (z. B. Mastermind zu zweit mit Zuschauern) darf
 *            eine Nachricht an den Raum nicht für alle gleich sein: Jeder Spieler sieht nur die eigenen Züge,
 *            Zuschauer während des Spiels nur den Fortschritt (sonst sagen sie einem Spieler vor), alles erst
 *            nach Spielende. Was der Server einmal sendet, kann der Client im Netzwerk-Tab lesen;
 *            "im Client ausblenden" schützt also nichts.
 * Ablauf:    1. Beim Verbinden das Token prüfen und die User-ID am Socket ablegen (socket.data.userId).
 *            2. join_game: Raum nur nach Prüfung canJoin(gameId, userId) betreten (Spieler oder öffentliches Spiel).
 *            3. Statt server.to(room).emit(...) die Sockets des Raums holen: server.in(room).fetchSockets().
 *            4. Für jeden Socket aus der geprüften User-ID die Rolle bestimmen (Spieler A, Spieler B, Zuschauer).
 *            5. Eine reine Funktion viewFor(board, viewerId) baut die Fassung für genau diesen Empfänger.
 *            6. Jedem Socket seine Fassung einzeln schicken.
 * Herkunft:  YourBrand: backend/src/modules/(intern)/(intern) (onGameBoardUpdate)
 * Braucht:   socket.io 4.8, socket.io-client 4.8 (nur für die Demo), jsonwebtoken 9, Node 22
 * Starten:   npm i socket.io socket.io-client jsonwebtoken && node websocket-nachricht-pro-empfaenger-schwaerzen.ts
 * Geprüft:   ja, am 2026-11-22 mit node websocket-nachricht-pro-empfaenger-schwaerzen.ts (Node 22, Demo mit 4 Clients)
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { randomBytes } from 'node:crypto'
import jwt from 'jsonwebtoken'
import { Server } from 'socket.io'
import { io as connect } from 'socket.io-client'

type PlayerBoard = { guesses: string[]; attempts: number; solved: boolean; redacted?: true }
type Board = { playerA: string; playerB: string; status: 'running' | 'finished'; boards: Record<string, PlayerBoard> }
/** Darf dieser User den Raum des Spiels betreten? Im Projekt: DB-Abfrage (Spieler, öffentliches Spiel). */
export type CanJoin = (gameId: string, userId: string) => boolean | Promise<boolean>

const GAME_ID = /^[A-Za-z0-9_-]{1,64}$/

/**
 * Reine Funktion, ohne Socket: so lässt sich das Schwärzen ohne Server testen.
 * Zähler (attempts, solved) bleiben sichtbar, damit der Gegner den Fortschritt sieht; nur der Inhalt fehlt.
 * `redacted: true` sagt dem Client ausdrücklich "hier fehlt etwas", sonst hält er die leere Liste für echt.
 */
export function viewFor(board: Board, viewerId: string | undefined): Board {
  if (board.status === 'finished') return board // nach Spielende: alles für alle
  // Läuft das Spiel, sehen Zuschauer (auch ohne ID) nur Zähler: sonst sagt ein zweites Konto vor.
  const boards: Record<string, PlayerBoard> = {}
  for (const [owner, b] of Object.entries(board.boards)) {
    boards[owner] = owner === viewerId ? b : { guesses: [], attempts: b.attempts, solved: b.solved, redacted: true }
  }
  return { ...board, boards }
}

export function createGameServer(io: Server, jwtSecret: string, canJoin: CanJoin) {
  if (jwtSecret.length < 32) throw new Error('JWT-Secret fehlt oder ist kürzer als 32 Zeichen')
  // Die Rolle hängt an der User-ID aus dem GEPRÜFTEN Token. Nie eine ID aus dem Payload nehmen:
  // sonst behauptet ein Spieler einfach, der Gegner zu sein, und bekommt dessen Fassung.
  io.use((socket, next) => {
    try {
      const payload = jwt.verify(String(socket.handshake.auth?.token), jwtSecret, { algorithms: ['HS256'] }) as { sub: string }
      socket.data.userId = payload.sub
      next()
    } catch {
      next(new Error('unauthorized'))
    }
  })

  io.on('connection', (socket) => {
    // Raum = Empfängerliste. Wer ungeprüft beitritt, bekommt jede Fassung, die für "Zuschauer" gedacht ist.
    socket.on('join_game', async (gameId: unknown, ack?: (ok: boolean) => void) => {
      const ok = typeof gameId === 'string' && GAME_ID.test(gameId) && (await canJoin(gameId, socket.data.userId))
      if (ok) await socket.join(`game:${gameId}`)
      if (typeof ack === 'function') ack(ok)
    })
  })

  return {
    /** Wird von der Spiellogik aufgerufen, sobald sich das Brett ändert. */
    async publishBoard(gameId: string, board: Board): Promise<void> {
      // fetchSockets() liefert auch Sockets anderer Server-Instanzen (Redis-Adapter); dort sind es
      // RemoteSocket-Objekte mit `data` und `emit`, aber ohne die übrigen Socket-Methoden.
      const sockets = await io.in(`game:${gameId}`).fetchSockets()
      for (const s of sockets) {
        s.emit('board_update', viewFor(board, s.data.userId as string | undefined))
      }
      // Fallstrick: Zwischen fetchSockets() und emit kann ein Socket den Raum verlassen haben.
      // Für Spielstände egal; für wirklich Vertrauliches die Mitgliedschaft im Raum nicht als Berechtigung nehmen.
    },
  }
}

// ---------------------------------------------------------------- Demo
async function demo() {
  const http = createServer()
  const io = new Server(http)
  const secret = process.env.JWT_SECRET ?? randomBytes(32).toString('hex') // Demo: Zufall, im Projekt Pflicht
  // g1 ist öffentlich (Zuschauer erlaubt), g2 privat: nur die beiden Spieler.
  const game = createGameServer(io, secret, (gameId, userId) => gameId === 'g1' || ['alice', 'bob'].includes(userId))
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`

  const join = async (userId: string) => {
    const client = connect(url, { auth: { token: jwt.sign({ sub: userId }, secret) }, transports: ['websocket'] })
    await new Promise<void>((res, rej) => { client.on('connect', res); client.on('connect_error', rej) })
    assert.equal(await client.emitWithAck('join_game', 'g1'), true)
    const next = () => new Promise<Board>((res) => client.once('board_update', res))
    return { client, next }
  }
  const [alice, bob, watcher] = await Promise.all([join('alice'), join('bob'), join('watcher')])

  const board: Board = {
    playerA: 'alice',
    playerB: 'bob',
    status: 'running',
    boards: {
      alice: { guesses: ['RGBY', 'RRGB'], attempts: 2, solved: false },
      bob: { guesses: ['YYYY'], attempts: 1, solved: false },
    },
  }
  const received = Promise.all([alice.next(), bob.next(), watcher.next()])
  await game.publishBoard('g1', board)
  const [forAlice, forBob, forWatcher] = await received

  assert.deepEqual(forAlice.boards.alice.guesses, ['RGBY', 'RRGB']) // eigene Züge
  assert.deepEqual(forAlice.boards.bob, { guesses: [], attempts: 1, solved: false, redacted: true })
  assert.deepEqual(forBob.boards.alice.guesses, [])
  assert.equal(forBob.boards.alice.attempts, 2) // Fortschritt bleibt sichtbar
  assert.deepEqual(forBob.boards.bob.guesses, ['YYYY'])
  assert.deepEqual(forWatcher.boards.alice, { guesses: [], attempts: 2, solved: false, redacted: true })
  assert.deepEqual(forWatcher.boards.bob.guesses, []) // Zuschauer: nur Fortschritt, solange es läuft

  const finished: Board = { ...board, status: 'finished' }
  const afterEnd = watcher.next()
  await game.publishBoard('g1', finished)
  assert.deepEqual(await afterEnd, finished) // nach Spielende alles

  // Privates Spiel: Zuschauer kommt nicht in den Raum.
  assert.equal(await watcher.client.emitWithAck('join_game', 'g2'), false)
  assert.equal(await watcher.client.emitWithAck('join_game', { $ne: 1 }), false) // falscher Typ

  // Ohne gültiges Token kommt keine Verbindung zustande.
  const bad = connect(url, { auth: { token: 'falsch' }, transports: ['websocket'], reconnection: false })
  const err = await new Promise<Error>((res) => bad.on('connect_error', res))
  assert.equal(err.message, 'unauthorized')

  for (const c of [alice, bob, watcher]) c.client.close()
  bad.close()
  await io.close()
  console.log('ok: jeder Empfänger hat seine eigene Fassung bekommen')
}

demo().catch((e) => { console.error(e); process.exit(1) })
