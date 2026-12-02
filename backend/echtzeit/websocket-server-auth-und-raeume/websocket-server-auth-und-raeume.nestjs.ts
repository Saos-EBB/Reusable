/*
 * WebSocket-Server mit Auth im Handshake und Zustellung pro User (Variante NestJS / Socket.IO)
 *
 * Wozu:      Ein Gateway für Chat und Benachrichtigungen. Wer sich verbindet, weist sich mit einem JWT im
 *            Handshake aus. Danach entscheidet allein der Server, in welchen Räumen der Socket sitzt; andere
 *            Module stellen gezielt zu ("an User 7", "an alle Admins"), ohne Sockets zu kennen.
 * Ablauf:    1. handleConnection: Token aus handshake.auth prüfen, dann "gibt es den User, ist er
 *               gesperrt, welche Rolle hat er?" (dieselbe Prüfung wie der HTTP-Guard), sonst trennen.
 *               Die Rolle für den Admin-Raum kommt aus Cache/DB, nicht aus dem Token.
 *            2. Räume betreten (`user:<id>`, jede eigene Unterhaltung, `admin` für Admins), danach
 *               User-ID, Token-Ablauf und Rate-Limit-Bucket am Socket ablegen (client.data).
 *            3. Bei jedem Client-Ereignis: Payload prüfen, Token-Ablauf prüfen, Token-Bucket pro Socket,
 *               User-ID vom Socket nehmen und die Mitgliedschaft neu prüfen.
 *            4. Senden: server.to(room) = alle im Raum, client.to(room) = alle außer dem Absender.
 *            5. Andere Module rufen emitToUser()/emitToAdmins() (im Original über @OnEvent vom Event-Bus),
 *               bei Bann/Rollenwechsel disconnectUser(), beim Entfernen aus einer Unterhaltung removeMember().
 * Herkunft:  YourBrand: backend/src/modules/core/chat/chat.gateway.ts,
 *            backend/src/modules/(intern)/(intern) (gleiches Muster im Namespace /hidden-(intern))
 * Braucht:   @nestjs/common, core, websockets, platform-socket.io, platform-express, jwt (12.x), socket.io 4.8,
 *            reflect-metadata, rxjs; für die Demo socket.io-client. Decorators: tsc mit experimentalDecorators.
 * Starten:   tsc --experimentalDecorators --emitDecoratorMetadata --target es2022 --module commonjs --esModuleInterop
 *              --skipLibCheck --outDir out websocket-server-auth-und-raeume.nestjs.ts
 *              && JWT_SECRET=$(openssl rand -hex 32) node out/websocket-server-auth-und-raeume.nestjs.js
 *            (`node datei.ts` geht hier nicht: Node entfernt nur Typen und kennt keine Decorators.)
 * Geprüft:   ja, am 2026-11-22 mit dem Befehl unter "Starten" (NestJS 11.2, socket.io 4.8, Node 22);
 *            Bann, Trennen, Raum verlassen, Rate-Limit und Token-Ablauf laufen in der Demo mit.
 *            Rolle aus dem Store statt aus dem Token und maxHttpBufferSize (2026-12-02) nur gelesen
 *            (Quelle: myWebLib skeletons/s3-shop/.../shop-alerts.gateway.ts, s4-community/.../chat.gateway.ts).
 */
import 'reflect-metadata'
import assert from 'node:assert/strict'
import { Injectable, Module } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { JwtModule, JwtService } from '@nestjs/jwt'
import {
  ConnectedSocket, MessageBody, OnGatewayConnection, SubscribeMessage, WebSocketGateway, WebSocketServer,
} from '@nestjs/websockets'
import { Server, Socket } from 'socket.io'
import { io as connect } from 'socket.io-client'

type TokenPayload = { sub: string; role?: 'user' | 'admin'; exp?: number }
type UserStatus = 'ok' | 'missing' | 'banned'

/** Steht für die Datenbank: wer gehört zu welcher Unterhaltung. */
@Injectable()
export class ConversationStore {
  private members = new Map<string, Set<string>>([['c1', new Set(['alice', 'bob'])]])
  idsOf(userId: string): string[] {
    return [...this.members].filter(([, users]) => users.has(userId)).map(([id]) => id)
  }
  isMember(conversationId: string, userId: string): boolean {
    return this.members.get(conversationId)?.has(userId) ?? false
  }
  remove(conversationId: string, userId: string): void {
    this.members.get(conversationId)?.delete(userId)
  }
}

/** "Gibt es den User noch, ist er gesperrt, welche Rolle hat er JETZT?" Im Projekt: userStateCached() aus
 *  backend/auth/jwt-guard-redis-user-cache-banliste (MGET user:state:<id> user:banned:<id>, Rückfall DB).
 *  Die Rolle kommt von hier, nie aus dem Token: ein entzogenes Admin-Recht wirkt beim nächsten Verbinden. */
@Injectable()
export class UserStatusStore {
  banned = new Set<string>(['eve'])
  roles = new Map<string, 'user' | 'admin'>([['root', 'admin']])
  async status(userId: string): Promise<{ status: UserStatus; role: 'user' | 'admin' }> {
    return { status: this.banned.has(userId) ? 'banned' : 'ok', role: this.roles.get(userId) ?? 'user' }
  }
}

/** Secret nur aus der Umgebung; fehlt es oder ist es kurz, startet die App nicht. */
function jwtSecret(): string {
  const secret = process.env.JWT_SECRET
  if (!secret || secret.length < 32) throw new Error('JWT_SECRET fehlt oder ist kürzer als 32 Zeichen')
  return secret
}

const ID = /^[A-Za-z0-9_-]{1,64}$/
const BUCKET_SIZE = 10, REFILL_PER_S = 5 // pro Socket: 10 Ereignisse am Stück, dann 5 pro Sekunde

// maxHttpBufferSize: Default wäre 1 MB pro Paket. Größte echte Nachricht (hier 10.000 Zeichen) plus Rand reicht.
@WebSocketGateway({ maxHttpBufferSize: 16 * 1024, cors: { origin: ['http://localhost:3001'], credentials: true } })
export class ChatGateway implements OnGatewayConnection {
  @WebSocketServer() server!: Server

  /** Das Gateway bleibt immer geladen (Benachrichtigungen, Sperren). Ist nur das Chat-Modul
   *  abgeschaltet, werden die Chat-Ereignisse gesperrt, nicht die Verbindung. */
  chatEnabled = true

  constructor(
    private readonly jwt: JwtService,
    private readonly conversations: ConversationStore,
    private readonly users: UserStatusStore,
  ) {}

  async handleConnection(client: Socket): Promise<void> {
    let payload: TokenPayload
    try {
      // Token nur aus handshake.auth. Aus der Query-String-Variante landet es in Proxy-Logs.
      payload = this.jwt.verify<TokenPayload>(String(client.handshake.auth?.token))
    } catch {
      client.disconnect(true)
      return
    }
    // Gelöscht oder gesperrt: das Token ist noch gültig, der User aber nicht mehr.
    const user = await this.users.status(payload.sub)
    if (user.status !== 'ok') {
      client.disconnect(true)
      return
    }
    // payload.role ist nur Anzeige fürs Frontend; ein altes Token mit role=admin öffnet den Raum nicht.
    if (user.role === 'admin') await client.join('admin')
    for (const id of this.conversations.idsOf(payload.sub)) await client.join(`conversation:${id}`)
    // Präfixe trennen die Namensräume: eine Unterhaltung mit der ID "admin" wäre sonst der Admin-Raum.
    await client.join(`user:${payload.sub}`)
    client.data.exp = payload.exp ?? 0
    client.data.tokens = BUCKET_SIZE
    client.data.refilledAt = Date.now()
    client.data.userId = payload.sub // zuletzt: erst jetzt gilt der Socket als angemeldet
  }

  /**
   * User-ID IMMER vom Socket, nie aus dem Payload (sonst schreibt jeder im Namen anderer).
   * Fallstrick: Nest wartet nicht auf handleConnection. Ein Ereignis kann eintreffen, bevor
   * client.data.userId gesetzt ist; dann gilt der Socket als unbekannt und das Ereignis verfällt.
   */
  private sender(client: Socket, conversationId: unknown): string | null {
    const userId = client.data.userId as string | undefined
    if (!userId || !this.chatEnabled || typeof conversationId !== 'string' || !ID.test(conversationId)) return null
    // Die Verbindung lebt länger als das Token: abgelaufen → trennen, der Client verbindet neu mit frischem.
    if (Date.now() >= client.data.exp * 1000) {
      client.disconnect(true)
      return null
    }
    // Token-Bucket pro Socket: ein Client kann sonst tausende Ereignisse pro Sekunde in die Räume pumpen.
    const now = Date.now()
    client.data.tokens = Math.min(BUCKET_SIZE, client.data.tokens + ((now - client.data.refilledAt) / 1000) * REFILL_PER_S)
    client.data.refilledAt = now
    if (client.data.tokens < 1) return null
    client.data.tokens -= 1
    // Mitgliedschaft bei jedem Ereignis neu prüfen: Der Raum-Beitritt beim Verbinden ist Stunden alt,
    // der User kann die Unterhaltung inzwischen verlassen haben oder blockiert worden sein.
    return this.conversations.isMember(conversationId, userId) ? userId : null
  }

  @SubscribeMessage('send_message')
  handleSendMessage(@ConnectedSocket() client: Socket, @MessageBody() data: unknown) {
    const { conversationId, content } = (data ?? {}) as { conversationId?: unknown; content?: unknown }
    // Payload prüfen statt umwandeln: falscher Typ oder leer → verwerfen.
    if (typeof content !== 'string' || content.length === 0 || content.length > 2000) return
    const userId = this.sender(client, conversationId)
    if (!userId) return
    // server.to: auch der Absender bekommt die Nachricht (mit Server-Zeit/ID, auch auf seinen anderen Geräten).
    this.server.to(`conversation:${conversationId}`).emit('new_message', { conversationId, senderId: userId, content })
  }

  @SubscribeMessage('typing')
  handleTyping(@ConnectedSocket() client: Socket, @MessageBody() conversationId: unknown) {
    const userId = this.sender(client, conversationId)
    if (!userId) return
    // client.to: alle im Raum AUSSER dem Absender; der weiß selbst, dass er tippt.
    client.to(`conversation:${conversationId}`).emit('user_typing', { userId, conversationId })
  }

  // --- Zustellung für andere Module. Im Original hängen diese Methoden mit @OnEvent('notification.created')
  //     am Event-Bus, damit kein Modul das Gateway importieren muss.
  emitToUser(userId: string, event: string, data: unknown): void {
    this.server.to(`user:${userId}`).emit(event, data) // erreicht alle Tabs/Geräte des Users
  }
  emitToAdmins(event: string, data: unknown): void {
    this.server.to('admin').emit(event, data)
  }

  // --- Rechte geändert: bestehende Sockets wissen davon nichts. Mit Redis-Adapter wirken beide
  //     Aufrufe auf allen Instanzen.
  /** Nach Bann, Löschung oder Rollenwechsel aufrufen: alle Sockets des Users trennen. Der Client
   *  verbindet neu und durchläuft handleConnection mit dem aktuellen Stand. */
  disconnectUser(userId: string): void {
    this.server.in(`user:${userId}`).disconnectSockets(true)
  }
  /** Mitglied entfernen: aus der DB UND aus dem Raum, sonst liest es weiter mit. */
  removeMember(conversationId: string, userId: string): void {
    this.conversations.remove(conversationId, userId)
    this.server.in(`user:${userId}`).socketsLeave(`conversation:${conversationId}`)
  }
}

@Module({
  imports: [JwtModule.registerAsync({ useFactory: () => ({ secret: jwtSecret(), signOptions: { expiresIn: '15m' } }) })],
  providers: [ChatGateway, ConversationStore, UserStatusStore],
})
class AppModule {}

// ---------------------------------------------------------------- Demo
async function demo() {
  const app = await NestFactory.create(AppModule, { logger: false })
  await app.listen(0, '127.0.0.1')
  const url = await app.getUrl()
  const jwt = app.get(JwtService)
  const gateway = app.get(ChatGateway)

  const open = async (sub: string, role: 'user' | 'admin' = 'user') => {
    const client = connect(url, { auth: { token: jwt.sign({ sub, role }) }, transports: ['websocket'] })
    const log: [string, any][] = []
    client.onAny((event, data) => log.push([event, data]))
    await new Promise<void>((res, rej) => { client.on('connect', () => res()); client.on('connect_error', rej) })
    return { client, log }
  }
  const settle = () => new Promise((r) => setTimeout(r, 150))
  // mallory hat ein (z. B. altes) Token mit role=admin, ist laut DB aber nur user: kein Admin-Raum.
  const alice = await open('alice'), bob = await open('bob'), mallory = await open('mallory', 'admin'), admin = await open('root')
  await settle() // Räume werden asynchron betreten

  alice.client.emit('send_message', { conversationId: 'c1', content: 'hi', senderId: 'bob' }) // senderId wird ignoriert
  alice.client.emit('typing', 'c1')
  mallory.client.emit('send_message', { conversationId: 'c1', content: 'spam' }) // kein Mitglied
  gateway.emitToUser('bob', 'notification', { text: 'neu' })
  gateway.emitToAdmins('ticket.new', {})
  await settle()

  assert.deepEqual(alice.log, [['new_message', { conversationId: 'c1', senderId: 'alice', content: 'hi' }]])
  assert.deepEqual(bob.log.map(([e]) => e).sort(), ['new_message', 'notification', 'user_typing'])
  assert.deepEqual(mallory.log, [])
  assert.deepEqual(admin.log, [['ticket.new', {}]])

  // Mitglied entfernt: Alice verlässt auch den Raum, darf nichts mehr senden und liest nicht mehr mit.
  gateway.removeMember('c1', 'alice')
  alice.client.emit('send_message', { conversationId: 'c1', content: 'noch da?' })
  bob.client.emit('send_message', { conversationId: 'c1', content: 'nur noch bob' })
  bob.client.emit('send_message', { conversationId: 'c1', content: 123 }) // falscher Typ: verworfen
  await settle()
  assert.equal(alice.log.filter(([e]) => e === 'new_message').length, 1)
  assert.equal(bob.log.filter(([e]) => e === 'new_message').length, 2)

  // Rate-Limit: von 30 Ereignissen am Stück kommen nur so viele an, wie der Bucket hergibt.
  for (let i = 0; i < 30; i++) bob.client.emit('send_message', { conversationId: 'c1', content: `flut ${i}` })
  await settle()
  const flooded = bob.log.filter(([e]) => e === 'new_message').length - 2
  assert.ok(flooded >= 8 && flooded <= 11, `flut: ${flooded}`)

  // Chat-Modul aus: Verbindung und Benachrichtigungen laufen weiter.
  gateway.chatEnabled = false
  gateway.emitToUser('bob', 'notification', { text: 'geht' })
  await settle()
  assert.equal(bob.log.filter(([e]) => e === 'notification').length, 2)
  gateway.chatEnabled = true

  // Gesperrt: Verbindung wird abgelehnt. Bann zur Laufzeit: disconnectUser trennt alle Sockets.
  const banned = connect(url, { auth: { token: jwt.sign({ sub: 'eve' }) }, transports: ['websocket'], reconnection: false })
  await new Promise<void>((res) => banned.on('disconnect', () => res()))
  const kicked = new Promise<void>((res) => mallory.client.on('disconnect', () => res()))
  gateway.disconnectUser('mallory')
  await kicked

  // Token läuft während der Verbindung ab: das nächste Ereignis trennt.
  const late = connect(url, { auth: { token: jwt.sign({ sub: 'bob' }, { expiresIn: 1 }) }, transports: ['websocket'], reconnection: false })
  await new Promise<void>((res) => late.on('connect', () => res()))
  await new Promise((r) => setTimeout(r, 1100))
  late.emit('typing', 'c1')
  await new Promise<void>((res) => late.on('disconnect', () => res()))

  // Ungültiges Token: Der Server trennt.
  const bad = connect(url, { auth: { token: 'falsch' }, transports: ['websocket'], reconnection: false })
  await new Promise<void>((res) => bad.on('disconnect', () => res()))

  for (const c of [alice, bob, mallory, admin]) c.client.close()
  await app.close()
  console.log('ok: Räume pro User, Unterhaltung und Rolle')
}

demo().catch((e) => { console.error(e); process.exit(1) })
