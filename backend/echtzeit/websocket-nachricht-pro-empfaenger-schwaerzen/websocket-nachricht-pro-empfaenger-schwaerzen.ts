/*
 * Raum-Nachricht pro Empfänger zuschneiden (verdeckte Spielzüge)
 *
 * Wozu:      Bei einem Spiel mit verdeckten Informationen (z. B. Mastermind zu zweit mit Zuschauern) darf
 *            eine Nachricht an den Raum nicht für alle gleich sein: Jeder Spieler sieht nur die eigenen Züge,
 *            Zuschauer sehen alles. Was der Server einmal sendet, kann der Client im Netzwerk-Tab lesen;
 *            "im Client ausblenden" schützt also nichts.
 * Ablauf:    1. Beim Verbinden das Token prüfen und die User-ID am Socket ablegen (socket.data.userId).
 *            2. Statt server.to(room).emit(...) die Sockets des Raums holen: server.in(room).fetchSockets().
 *            3. Für jeden Socket aus der geprüften User-ID die Rolle bestimmen (Spieler A, Spieler B, Zuschauer).
 *            4. Eine reine Funktion viewFor(board, viewerId) baut die Fassung für genau diesen Empfänger.
 *            5. Jedem Socket seine Fassung einzeln schicken.
 * Herkunft:  YourBrand: backend/src/modules/(intern)/(intern) (onGameBoardUpdate)
 * Braucht:   socket.io 4.8, socket.io-client 4.8 (nur für die Demo), jsonwebtoken 9, Node 22
 * Starten:   npm i socket.io socket.io-client jsonwebtoken && node websocket-nachricht-pro-empfaenger-schwaerzen.ts
 * Geprüft:   ja, am 2026-11-15 mit node websocket-nachricht-pro-empfaenger-schwaerzen.ts (Node 22, Demo mit 3 Clients)
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import jwt from 'jsonwebtoken'
import { Server } from 'socket.io'
import { io as connect } from 'socket.io-client'

const JWT_SECRET = 'demo-secret-nur-fuer-das-beispiel' // echt: aus der Umgebung

type PlayerBoard = { guesses: string[]; attempts: number; solved: boolean; redacted?: true }
type Board = { playerA: string; playerB: string; boards: Record<string, PlayerBoard> }

/**
 * Reine Funktion, ohne Socket: so lässt sich das Schwärzen ohne Server testen.
 * Zähler (attempts, solved) bleiben sichtbar, damit der Gegner den Fortschritt sieht; nur der Inhalt fehlt.
 * `redacted: true` sagt dem Client ausdrücklich "hier fehlt etwas", sonst hält er die leere Liste für echt.
 */
export function viewFor(board: Board, viewerId: string | undefined): Board {
  const isPlayer = viewerId === board.playerA || viewerId === board.playerB
  if (!isPlayer) return board // Zuschauer (auch ohne ID): alles
  const boards: Record<string, PlayerBoard> = {}
  for (const [owner, b] of Object.entries(board.boards)) {
    boards[owner] = owner === viewerId ? b : { guesses: [], attempts: b.attempts, solved: b.solved, redacted: true }
  }
  return { ...board, boards }
}

export function createGameServer(io: Server) {
  // Die Rolle hängt an der User-ID aus dem GEPRÜFTEN Token. Nie eine ID aus dem Payload nehmen:
  // sonst behauptet ein Spieler einfach, der Gegner zu sein, und bekommt dessen Fassung.
  io.use((socket, next) => {
    try {
      const payload = jwt.verify(String(socket.handshake.auth?.token), JWT_SECRET) as { sub: string }
      socket.data.userId = payload.sub
      next()
    } catch {
      next(new Error('unauthorized'))
    }
  })

  io.on('connection', (socket) => {
    socket.on('join_game', (gameId: string, ack?: () => void) => {
      void socket.join(`game:${gameId}`)
      ack?.()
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
  const game = createGameServer(io)
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`

  const join = async (userId: string) => {
    const client = connect(url, { auth: { token: jwt.sign({ sub: userId }, JWT_SECRET) }, transports: ['websocket'] })
    await new Promise<void>((res, rej) => { client.on('connect', res); client.on('connect_error', rej) })
    await client.emitWithAck('join_game', 'g1')
    const next = () => new Promise<Board>((res) => client.once('board_update', res))
    return { client, next }
  }
  const [alice, bob, watcher] = await Promise.all([join('alice'), join('bob'), join('watcher')])

  const board: Board = {
    playerA: 'alice',
    playerB: 'bob',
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
  assert.deepEqual(forWatcher, board) // Zuschauer sieht alles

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
