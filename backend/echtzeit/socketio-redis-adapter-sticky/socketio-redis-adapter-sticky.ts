/*
 * Socket.IO über mehrere Instanzen: Redis-Adapter (Server-Teil)
 *
 * Wozu:      Läuft das Backend in mehreren Instanzen, hängt jeder Client an genau einer. `io.to("user:7").emit(...)`
 *            erreicht ohne Zutun nur Clients der Instanz, die das Ereignis auslöst. Der Redis-Adapter verteilt
 *            Ereignisse an Räume über Redis Pub/Sub an alle Instanzen. Der zweite Teil des Musters (der Proxy muss
 *            einen Client immer zur selben Instanz schicken) steht in socketio-redis-adapter-sticky.conf.
 * Ablauf:    1. Zwei Redis-Verbindungen öffnen: eine zum Veröffentlichen, eine Kopie zum Abonnieren.
 *            2. createAdapter(pub, sub, { key }) erzeugen und dem Socket.IO-Server geben.
 *            3. io.use() prüft das JWT aus handshake.auth.token und legt die User-ID in socket.data ab.
 *            4. Sockets treten Räumen bei (ID nur aus socket.data); emit an einen Raum geht lokal UND über Redis hinaus.
 *            5. In NestJS: Unterklasse von IoAdapter, die den Adapter in createIOServer anhängt (siehe unten).
 * Herkunft:  YourBrand: backend/src/common/realtime/redis-io.adapter.ts, backend/src/main.ts (useWebSocketAdapter)
 * Braucht:   socket.io 4.8, socket.io-client 4.8 (nur Demo), @socket.io/redis-adapter 8.3, ioredis 6.0, jsonwebtoken 9,
 *            Redis 7 (npm i socket.io socket.io-client @socket.io/redis-adapter ioredis jsonwebtoken)
 * Starten:   REDIS_URL=redis://127.0.0.1:6379 node socketio-redis-adapter-sticky.ts
 * Geprüft:   ja, am 2026-11-15 mit dem Befehl oben (zwei Instanzen in einem Prozess gegen redis-server 7).
 *            Der NestJS-Ausschnitt im Kommentar wurde nicht ausgeführt. Die JWT-Prüfung (2026-11-22) ist ohne
 *            Am 2026-11-25 mit echtem Redis 7 (Wegwerf-Container) erneut gelaufen, auch die JWT-Prüfung: grün.
 */
import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Server } from "socket.io";
import { createAdapter } from "@socket.io/redis-adapter";
import { Redis } from "ioredis";
import { io as connectClient } from "socket.io-client";
import jwt from "jsonwebtoken";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

export interface Instance { io: Server; http: HttpServer; port: number; close(): Promise<void> }

export async function startInstance(redisUrl: string, channelPrefix: string, jwtSecret: string): Promise<Instance> {
  // Zwei Verbindungen sind Pflicht: Eine Redis-Verbindung im Subscribe-Modus nimmt keine anderen Befehle
  // mehr an, also auch kein PUBLISH. duplicate() übernimmt Host, Port und Optionen.
  const pub = new Redis(redisUrl);
  const sub = pub.duplicate();

  const http = createServer();
  const io = new Server(http, {
    // key = Präfix der Pub/Sub-Kanäle (Standard "socket.io"). Teilen sich mehrere Anwendungen oder Mandanten
    // ein Redis, MUSS er sich unterscheiden: Pub/Sub kennt weder Datenbanknummern noch ioredis-keyPrefix,
    // sonst landen Ereignisse von Mandant A in gleichnamigen Räumen von Mandant B.
    adapter: createAdapter(pub, sub, { key: `${channelPrefix}socket.io` }),
  });

  // Handshake-Middleware: ohne gültiges Token kein Socket. Eine User-ID, die der Client selbst schickt,
  // wäre ein Freifahrtschein in den Raum jedes anderen Users.
  io.use((socket, next) => {
    try {
      const payload = jwt.verify(String(socket.handshake.auth?.token), jwtSecret, { algorithms: ["HS256"] });
      if (typeof payload === "string" || typeof payload.sub !== "string") throw new Error("sub fehlt");
      socket.data.userId = payload.sub;
      next();
    } catch {
      next(new Error("unauthorized")); // Client bekommt connect_error
    }
  });

  io.on("connection", (socket) => {
    void socket.join(`user:${socket.data.userId as string}`);
  });

  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  return {
    io, http,
    port: (http.address() as AddressInfo).port,
    async close() {
      await io.close();
      // Der Adapter schließt die Redis-Verbindungen nicht; ohne das beendet sich der Prozess nicht.
      pub.disconnect();
      sub.disconnect();
    },
  };
}

/*
 * NestJS: derselbe Adapter als IoAdapter-Unterklasse (nicht Teil der Demo).
 *
 *   export class RedisIoAdapter extends IoAdapter {
 *     private adapterConstructor?: ReturnType<typeof createAdapter>;
 *
 *     connectToRedis(): void {
 *       const pub = new Redis({ host: process.env.REDIS_HOST, port: Number(process.env.REDIS_PORT) });
 *       this.adapterConstructor = createAdapter(pub, pub.duplicate(), { key: `${TENANT_PREFIX}socket.io` });
 *     }
 *
 *     createIOServer(port: number, options?: ServerOptions) {
 *       const server = super.createIOServer(port, options);
 *       if (this.adapterConstructor) server.adapter(this.adapterConstructor);
 *       return server;
 *     }
 *   }
 *
 *   // main.ts, vor app.listen():
 *   const ioAdapter = new RedisIoAdapter(app);
 *   ioAdapter.connectToRedis();
 *   app.useWebSocketAdapter(ioAdapter);
 *
 * Gateways bleiben unverändert: `this.server.to(room).emit(...)` geht danach über alle Instanzen.
 */

// ---------- Demo: zwei Instanzen, Client hängt an B, Ereignis kommt von A ----------

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function demo(): Promise<void> {
  const redisUrl = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";
  const secret = randomBytes(32).toString("hex"); // nur Demo; im Projekt aus der Umgebung, Pflicht
  const a = await startInstance(redisUrl, "tenant-one:", secret);
  const b = await startInstance(redisUrl, "tenant-one:", secret);
  const other = await startInstance(redisUrl, "tenant-two:", secret); // gleiches Redis, anderer Mandant

  // transports: ["websocket"] überspringt den Polling-Handshake. Nur deshalb braucht die Demo keinen
  // Sticky-Proxy. Browser-Clients starten standardmäßig mit Polling (mehrere HTTP-Requests je Sitzung),
  // und die müssen alle bei derselben Instanz ankommen, siehe die .conf-Datei.
  const client = (port: number) =>
    connectClient(`http://127.0.0.1:${port}`, {
      auth: { token: jwt.sign({ sub: "7" }, secret, { expiresIn: "5m" }) }, transports: ["websocket"],
    });
  const onB = client(b.port);
  const onOther = client(other.port);
  const received: string[] = [];
  onB.on("message", (text: string) => received.push(`b:${text}`));
  onOther.on("message", (text: string) => received.push(`other:${text}`));
  await Promise.all([onB, onOther].map((s) => new Promise<void>((resolve) => s.on("connect", () => resolve()))));
  await sleep(200); // Raumbeitritt und Redis-Abos sind asynchron; in der Demo kurz warten

  // Nur eine behauptete ID, kein Token: abgelehnt.
  const forged = connectClient(`http://127.0.0.1:${b.port}`, { auth: { userId: 7 }, transports: ["websocket"], reconnection: false });
  const error = await new Promise<Error>((resolve) => forged.on("connect_error", resolve));
  assert.equal(error.message, "unauthorized");

  // Instanz A hat keinen einzigen Client, löst aber das Ereignis aus.
  assert.equal(a.io.engine.clientsCount, 0);
  a.io.to("user:7").emit("message", "hello from a");
  await sleep(200);

  // Angekommen beim Client auf B; nicht beim gleichnamigen Raum des anderen Mandanten.
  assert.deepEqual(received, ["b:hello from a"]);

  // Fallstrick: Abfragen über alle Instanzen sind eigene, asynchrone Aufrufe. fetchSockets() fragt die
  // anderen Instanzen über Redis, während io.sockets.sockets nur die lokalen kennt.
  assert.equal((await a.io.in("user:7").fetchSockets()).length, 1);
  assert.equal(a.io.sockets.sockets.size, 0);

  onB.disconnect();
  onOther.disconnect();
  await Promise.all([a.close(), b.close(), other.close()]);
  console.log("ok");
}

demo();
