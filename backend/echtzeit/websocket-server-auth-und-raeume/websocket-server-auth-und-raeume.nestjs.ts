/*
 * WebSocket-Server mit Auth im Handshake und Zustellung pro User (Variante NestJS / Socket.IO)
 *
 * Wozu:      Ein Gateway für Chat und Benachrichtigungen. Wer sich verbindet, weist sich mit einem JWT im
 *            Handshake aus. Danach entscheidet allein der Server, in welchen Räumen der Socket sitzt; andere
 *            Module stellen gezielt zu ("an User 7", "an alle Admins"), ohne Sockets zu kennen.
 * Ablauf:    1. handleConnection: Token aus handshake.auth prüfen, sonst trennen.
 *            2. User-ID und Rolle am Socket ablegen (client.data), Räume betreten:
 *               `user:<id>`, jede eigene Unterhaltung, `admin` für Admins.
 *            3. Bei jedem Client-Ereignis: User-ID vom Socket nehmen und die Mitgliedschaft neu prüfen.
 *            4. Senden: server.to(room) = alle im Raum, client.to(room) = alle außer dem Absender.
 *            5. Andere Module rufen emitToUser()/emitToAdmins() (im Original über @OnEvent vom Event-Bus).
 * Herkunft:  YourBrand: backend/src/modules/core/chat/chat.gateway.ts,
 *            backend/src/modules/(intern)/(intern) (gleiches Muster im Namespace /hidden-(intern))
 * Braucht:   @nestjs/common, core, websockets, platform-socket.io, platform-express, jwt (12.x), socket.io 4.8,
 *            reflect-metadata, rxjs; für die Demo socket.io-client. Decorators: tsc mit experimentalDecorators.
 * Starten:   tsc --experimentalDecorators --emitDecoratorMetadata --target es2022 --module commonjs --esModuleInterop
 *              --skipLibCheck --outDir out websocket-server-auth-und-raeume.nestjs.ts
 *              && node out/websocket-server-auth-und-raeume.nestjs.js
 *            (`node datei.ts` geht hier nicht: Node entfernt nur Typen und kennt keine Decorators.)
 * Geprüft:   ja, am 2026-11-15 mit dem Befehl unter "Starten" (NestJS 12.5, socket.io 4.8, Node 22)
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

type TokenPayload = { sub: string; role?: 'user' | 'admin' }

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

@WebSocketGateway({ cors: { origin: ['http://localhost:3001'], credentials: true } })
export class ChatGateway implements OnGatewayConnection {
  @WebSocketServer() server!: Server

  /** Das Gateway bleibt immer geladen (Benachrichtigungen, Sperren). Ist nur das Chat-Modul
   *  abgeschaltet, werden die Chat-Ereignisse gesperrt, nicht die Verbindung. */
  chatEnabled = true

  constructor(private readonly jwt: JwtService, private readonly conversations: ConversationStore) {}

  async handleConnection(client: Socket): Promise<void> {
    let payload: TokenPayload
    try {
      // Token nur aus handshake.auth. Aus der Query-String-Variante landet es in Proxy-Logs.
      payload = this.jwt.verify<TokenPayload>(String(client.handshake.auth?.token))
    } catch {
      client.disconnect()
      return
    }
    // Hier gehört noch die Frage an die DB hin, ob es den User noch gibt (gelöscht/gesperrt).
    client.data.userId = payload.sub
    if (payload.role === 'admin') await client.join('admin')
    for (const id of this.conversations.idsOf(payload.sub)) await client.join(`conversation:${id}`)
    // Präfixe trennen die Namensräume: eine Unterhaltung mit der ID "admin" wäre sonst der Admin-Raum.
    await client.join(`user:${payload.sub}`)
  }

  /**
   * User-ID IMMER vom Socket, nie aus dem Payload (sonst schreibt jeder im Namen anderer).
   * Fallstrick: Nest wartet nicht auf handleConnection. Ein Ereignis kann eintreffen, bevor
   * client.data.userId gesetzt ist; dann gilt der Socket als unbekannt und das Ereignis verfällt.
   */
  private sender(client: Socket, conversationId: unknown): string | null {
    const userId = client.data.userId as string | undefined
    if (!userId || !this.chatEnabled || typeof conversationId !== 'string') return null
    // Mitgliedschaft bei jedem Ereignis neu prüfen: Der Raum-Beitritt beim Verbinden ist Stunden alt,
    // der User kann die Unterhaltung inzwischen verlassen haben oder blockiert worden sein.
    return this.conversations.isMember(conversationId, userId) ? userId : null
  }

  @SubscribeMessage('send_message')
  handleSendMessage(@ConnectedSocket() client: Socket, @MessageBody() data: { conversationId: string; content: string }) {
    const userId = this.sender(client, data?.conversationId)
    if (!userId) return
    // server.to: auch der Absender bekommt die Nachricht (mit Server-Zeit/ID, auch auf seinen anderen Geräten).
    this.server.to(`conversation:${data.conversationId}`).emit('new_message', {
      conversationId: data.conversationId, senderId: userId, content: String(data.content).slice(0, 2000),
    })
  }

  @SubscribeMessage('typing')
  handleTyping(@ConnectedSocket() client: Socket, @MessageBody() conversationId: string) {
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
}

@Module({
  imports: [JwtModule.register({ secret: 'demo-secret-nur-fuer-das-beispiel', signOptions: { expiresIn: '15m' } })],
  providers: [ChatGateway, ConversationStore],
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
  const alice = await open('alice'), bob = await open('bob'), mallory = await open('mallory'), admin = await open('root', 'admin')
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

  // Mitgliedschaft entzogen: Der Socket sitzt noch im Raum, darf aber nichts mehr senden.
  app.get(ConversationStore).remove('c1', 'alice')
  alice.client.emit('send_message', { conversationId: 'c1', content: 'noch da?' })
  // Chat-Modul aus: Verbindung und Benachrichtigungen laufen weiter.
  gateway.chatEnabled = false
  bob.client.emit('send_message', { conversationId: 'c1', content: 'geht nicht' })
  gateway.emitToUser('bob', 'notification', { text: 'geht' })
  await settle()
  assert.equal(bob.log.filter(([e]) => e === 'new_message').length, 1)
  assert.equal(bob.log.filter(([e]) => e === 'notification').length, 2)

  // Ungültiges Token: Der Server trennt.
  const bad = connect(url, { auth: { token: 'falsch' }, transports: ['websocket'], reconnection: false })
  await new Promise<void>((res) => bad.on('disconnect', () => res()))

  for (const c of [alice, bob, mallory, admin]) c.client.close()
  await app.close()
  console.log('ok: Räume pro User, Unterhaltung und Rolle')
}

demo().catch((e) => { console.error(e); process.exit(1) })
