/*
 * socket.io-Verbindung als Modul-Singleton mit Token im Handshake
 *
 * Wozu:      Die ganze App soll genau EINE Socket-Verbindung teilen, egal wie viele Komponenten sie brauchen.
 *            Dafür reicht eine Variable im Modul: ES-Module werden nur einmal ausgewertet, also gibt es die
 *            Variable nur einmal. Ein React-Context ist nicht nötig.
 * Ablauf:    1. `connect()` gibt die bestehende, verbundene Instanz zurück.
 *            2. Gibt es eine Instanz, die aber getrennt ist, wird sie erst geschlossen, dann neu gebaut.
 *            3. Beim Bauen wird das Token gelesen und im Handshake (`auth: { token }`) mitgeschickt.
 *            4. `disconnect()` schließt und vergisst die Instanz, `reconnect()` macht beides nacheinander.
 *            5. Ein zweiter Socket für einen Namespace entsteht aus derselben Fabrik.
 * Herkunft:  YourBrand: frontend/lib/socket.ts
 * Braucht:   socket.io-client 4.8; für die Demo zusätzlich socket.io 4.8 (Server), Node 22.
 * Starten:   npm i socket.io socket.io-client && node socket-singleton.ts
 * Geprüft:   ja, am 2026-11-15 mit `node socket-singleton.ts` (Node 22.23, socket.io 4.8.4) und
 *            tsc --noEmit --strict
 */
import { io, type Socket } from 'socket.io-client'

// Woher das Token kommt, entscheidet die App (im Original: `useAuthStore.getState().accessToken`).
// Wichtig ist nur: Es wird bei JEDEM Verbindungsaufbau frisch gelesen, nicht beim Laden des Moduls.
let readToken: () => string | null = () => null
export function setTokenSource(fn: () => string | null): void {
  readToken = fn
}

function baseUrl(): string {
  // Im Next.js-Projekt: process.env.NEXT_PUBLIC_WS_URL. Nie die Adresse fest in den Code schreiben,
  // sonst zeigt der Produktions-Build auf localhost.
  return process.env.WS_URL ?? 'http://localhost:3000'
}

function socketSingleton(namespace = '') {
  let socket: Socket | null = null

  function disconnect(): void {
    socket?.disconnect()
    socket = null
  }

  function connect(): Socket {
    if (socket?.connected) return socket
    // Vorhanden, aber nicht verbunden (Netz weg, Server hat abgelehnt): nicht wiederverwenden.
    // Die alte Instanz trägt noch das alte Token und würde im Hintergrund weiter Verbindungsversuche
    // machen. Erst schließen, dann neu bauen.
    disconnect()
    socket = io(baseUrl() + namespace, { auth: { token: readToken() } })
    return socket
  }

  // Nach Login, Logout oder Token-Erneuerung nötig: Das Token steckt nur im Handshake, eine laufende
  // Verbindung behält das alte, bis sie neu aufgebaut wird.
  function reconnect(): Socket {
    disconnect()
    return connect()
  }

  return { connect, disconnect, reconnect, current: () => socket }
}

export const mainSocket = socketSingleton()
export const gameSocket = socketSingleton('/game') // eigener Namespace, eigene Instanz, gleiches Muster

// ---------------------------------------------------------------------------------------------------
// Demo: kleiner Server auf einem freien Port, der das Token im Handshake prüft.
if (import.meta.main) {
  // Typ ausdrücklich angeben: TypeScript verlangt das für Assertion-Funktionen (TS2775).
  const assert: typeof import('node:assert/strict') = (await import('node:assert/strict')).default
  const { Server } = await import('socket.io')
  const connected = (s: Socket) => new Promise<void>((resolve) => s.once('connect', () => resolve()))

  const server = new Server(0)
  const seen: string[] = []
  for (const nsp of [server.of('/'), server.of('/game')]) {
    nsp.use((s, next) => {
      const token = s.handshake.auth.token
      seen.push(`${nsp.name}:${token}`)
      next(token ? undefined : new Error('unauthorized'))
    })
  }
  const address = server.httpServer.address()
  if (address === null || typeof address === 'string') throw new Error('kein Port')
  process.env.WS_URL = `http://localhost:${address.port}`

  let token: string | null = 'token-1'
  setTokenSource(() => token)

  const first = mainSocket.connect()
  await connected(first)
  assert.equal(mainSocket.connect(), first, 'verbunden: dieselbe Instanz kommt zurück')

  token = 'token-2'
  assert.equal(mainSocket.connect(), first, 'ein neues Token allein ändert nichts')
  const second = mainSocket.reconnect()
  await connected(second)
  assert.notEqual(second, first)
  assert.equal(first.connected, false, 'die alte Instanz wurde geschlossen')

  const game = gameSocket.connect()
  await connected(game)
  assert.notEqual(game, second, 'Namespace hat seine eigene Instanz')

  mainSocket.disconnect()
  gameSocket.disconnect()
  assert.equal(mainSocket.current(), null)
  assert.deepEqual(seen, ['/:token-1', '/:token-2', '/game:token-2'])

  await server.close()
  console.log('ok: eine Instanz pro Namespace, Token wird bei jedem Aufbau neu gelesen')
}
