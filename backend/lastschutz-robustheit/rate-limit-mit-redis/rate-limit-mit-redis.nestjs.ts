/*
 * Rate-Limiting mit Redis, das den Redis-Ausfall einplant (NestJS-Throttler, fail-open)
 *
 * Wozu:      Zählt der Throttler im Speicher, gilt das Limit pro Instanz (3 Instanzen = dreifaches Limit).
 *            Zählen in Redis löst das, macht Redis aber zur Pflicht für JEDEN Request. Der Wrapper hier lässt
 *            Requests durch, wenn Redis nicht antwortet: ein paar Sekunden ohne Limit sind billiger als eine
 *            API, die bei jedem Request hängt.
 * Ablauf:    1. ioredis-Client mit kurzem commandTimeout und wenigen Wiederholungen.
 *            2. Throttler-Speicher in Redis (ein Lua-Skript: INCR + PEXPIRE beim ersten Treffer).
 *            3. FailOpenStorage umhüllt den Speicher: Fehler -> "0 Treffer, nicht blockiert".
 *            4. redisOr() merkt sich den Fehler prozessweit und überspringt Redis danach 5 s lang,
 *               sonst kostet jeder Request während des Ausfalls einen vollen Timeout.
 *            5. Warnung höchstens alle 10 s loggen.
 *            6. Ausnahme fail-closed: Routen mit @AuthRoute() zählen zusätzlich im Throttler "auth". Für ihn
 *               sperrt der Wrapper bei Redis-Ausfall (429), statt durchzulassen.
 *            7. Mittelweg fail-local (ohne Konfiguration): jedes strenge Limit (≤ 5 Treffer in ≤ 60 s) zählt bei
 *               Redis-Ausfall in einer Map im Prozess weiter. Brute-Force bleibt gebremst (höchstens N Instanzen
 *               × Limit), aber echte Nutzer werden nicht wie bei fail-closed alle ausgesperrt.
 * Herkunft:  YourBrand: backend/src/common/redis/fail-open-throttler-storage.ts, redis-fail-open.ts,
 *            redis.module.ts, backend/src/app.module.ts (ThrottlerModule.forRootAsync);
 *            myWebLib: skeletons/s4-community/backend/src/common/redis/fail-open-throttler-storage.ts (fail-local)
 * Braucht:   @nestjs/common + core + platform-express 12.5, @nestjs/throttler 6.7, ioredis 6, reflect-metadata, rxjs;
 *            redis-server 7 im PATH (die Demo startet einen eigenen auf Port 6391 und beendet ihn wieder).
 *            Im Projekt kam der Redis-Speicher fertig aus @nest-lab/throttler-storage-redis; hier steht eine
 *            Minimalfassung, damit die Datei für sich läuft.
 * Starten:   tsc --experimentalDecorators --emitDecoratorMetadata --target es2022 --module commonjs --esModuleInterop --skipLibCheck --outDir out rate-limit-mit-redis.nestjs.ts
 *            node out/rate-limit-mit-redis.nestjs.js
 * Geprüft:   ja, am 2026-11-15 mit diesen Befehlen (tsc zusätzlich mit --strict). Der fail-closed-Teil
 *            (2026-11-22) und der fail-local-Teil (2026-12-02) nur mit tsc, kein redis-server in der Prüfumgebung.
 *
 * Wann NICHT fail-open: Login, Registrierung, Passwort-Reset, 2FA. Dort öffnet "ohne Limit" das Durchprobieren
 * von Passwörtern, sobald jemand Redis lahmlegt. Zwei Antworten: @AuthRoute() + fail-closed (sicher, sperrt
 * aber bei Redis-Ausfall JEDEN Login), oder fail-local für strenge Limits (Schritt 7, Login geht weiter, nur
 * gebremst). Die Django-Fassung daneben wählt je Route.
 */
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { Controller, Get, Logger, Module, SetMetadata } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import type { ThrottlerStorage } from '@nestjs/throttler';
import { Redis } from 'ioredis';

// Der Record-Typ wird vom Paket nicht an der Wurzel exportiert; so kommt man ohne Import aus dist/ aus.
type StorageRecord = Awaited<ReturnType<ThrottlerStorage['increment']>>;

// ---- 1. Fail-open-Helfer für alles, was in Redis nur Cache oder Zähler ist -------------------------
const SKIP_MS = 5000;
let skipUntil = 0; // Modulvariable = prozessweit, gilt für alle Aufrufer gemeinsam

export async function redisOr<T>(op: () => Promise<T>, fallback: T): Promise<T> {
    if (Date.now() < skipUntil) return fallback; // Redis gilt gerade als kaputt: gar nicht erst fragen
    try {
        return await op();
    } catch {
        skipUntil = Date.now() + SKIP_MS;
        return fallback;
    }
}

// ---- 2. Throttler-Speicher in Redis (festes Fenster) -----------------------------------------------
// INCR und PEXPIRE in EINEM Skript: zwischen zwei getrennten Befehlen könnte der Prozess sterben und der
// Schlüssel bliebe ohne Ablaufzeit für immer stehen (= dauerhaft gesperrt).
const HIT_SCRIPT = `
local hits = redis.call('INCR', KEYS[1])
if hits == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return { hits, redis.call('PTTL', KEYS[1]) }`;

export class RedisThrottlerStorage implements ThrottlerStorage {
    constructor(private readonly redis: Redis) { }

    async increment(key: string, ttl: number, limit: number, _blockDuration: number, throttlerName: string): Promise<StorageRecord> {
        const [hits, pttl] = await this.redis.eval(HIT_SCRIPT, 1, `throttle:${throttlerName}:${key}`, ttl) as [number, number];
        const seconds = Math.ceil(pttl / 1000);
        return { totalHits: hits, timeToExpire: seconds, isBlocked: hits > limit, timeToBlockExpire: seconds };
    }
}

// ---- 3. Wrapper: ohne Redis kein Totalausfall ------------------------------------------------------
const PASS: StorageRecord = { totalHits: 0, timeToExpire: 0, isBlocked: false, timeToBlockExpire: 0 };
// fail-closed: blockiert, Retry-After = so lange, wie Redis übersprungen wird.
const BLOCK: StorageRecord = { totalHits: 0, timeToExpire: SKIP_MS / 1000, isBlocked: true, timeToBlockExpire: SKIP_MS / 1000 };

export class FailOpenThrottlerStorage implements ThrottlerStorage {
    private readonly logger = new Logger('Throttler');
    private lastWarn = 0;

    /** failClosed: Namen der Throttler, die bei Redis-Ausfall sperren statt durchlassen. */
    constructor(private readonly inner: ThrottlerStorage, private readonly failClosed: string[] = []) { }

    async increment(key: string, ttl: number, limit: number, blockDuration: number, throttlerName: string): Promise<StorageRecord> {
        const record = await redisOr<StorageRecord | null>(() => this.inner.increment(key, ttl, limit, blockDuration, throttlerName), null);
        if (record) return record;
        if (this.failClosed.includes(throttlerName)) return BLOCK;
        // Nicht pro Request warnen: bei 1000 req/s wäre das Log sonst das nächste Problem.
        if (Date.now() - this.lastWarn > 10_000) {
            this.lastWarn = Date.now();
            this.logger.warn('rate limit storage unreachable, requests pass without limit');
        }
        // Mittelweg fail-local: strenge Limits (Login, Reset, 2FA) zählen im Prozess weiter. Bei N Instanzen
        // gilt dann höchstens N × limit, aber Durchprobieren bleibt gebremst und niemand wird ausgesperrt.
        if (limit <= STRICT_LIMIT && ttl <= STRICT_MAX_TTL_MS) return this.incrementLocal(key, throttlerName, ttl, limit);
        return PASS;
    }

    private readonly local = new Map<string, { hits: number; expiresAt: number }>();

    private incrementLocal(key: string, name: string, ttl: number, limit: number): StorageRecord {
        const now = Date.now();
        // Speicher begrenzen: ein Angreifer mit vielen IPs füllt sonst die Map. Abgelaufene erst bei Bedarf räumen.
        if (this.local.size > 10_000) {
            for (const [k, v] of this.local) if (v.expiresAt <= now) this.local.delete(k);
        }
        const id = `${name}:${key}`;
        let entry = this.local.get(id);
        if (!entry || entry.expiresAt <= now) {
            entry = { hits: 0, expiresAt: now + ttl };
            this.local.set(id, entry);
        }
        entry.hits += 1;
        const seconds = Math.ceil((entry.expiresAt - now) / 1000);
        const isBlocked = entry.hits > limit;
        return { totalHits: entry.hits, timeToExpire: seconds, isBlocked, timeToBlockExpire: isBlocked ? seconds : 0 };
    }
}

/** Ab hier gilt ein Limit als "streng" und zählt bei Redis-Ausfall lokal weiter statt durchzulassen. */
const STRICT_LIMIT = 5;
const STRICT_MAX_TTL_MS = 60_000;

// ---- 4. Verdrahtung --------------------------------------------------------------------------------
const REDIS_CLIENT = 'REDIS_CLIENT';

// Markiert Login & Co.: dort zählt zusätzlich der Throttler "auth" (strenger, fail-closed).
const AUTH_ROUTE = 'rate-limit:auth-route';
export const AuthRoute = () => SetMetadata(AUTH_ROUTE, true);
const isAuthRoute = (ctx: ExecutionContext) => Reflect.getMetadata(AUTH_ROUTE, ctx.getHandler()) === true;
const REDIS_PORT = Number(process.env.REDIS_PORT) || 6391;

@Controller()
class DemoController {
    @Get('data')
    data() { return { ok: true }; }

    // Strengeres Limit (Throttler "auth") und fail-closed, gleicher Speicher.
    @AuthRoute()
    @Get('login')
    login() { return { ok: true }; }
}

@Module({
    imports: [
        ThrottlerModule.forRootAsync({
            useFactory: () => {
                const redis = new Redis({
                    host: '127.0.0.1',
                    port: REDIS_PORT,
                    // Ohne commandTimeout wartet jeder Request an einem hängenden Redis, bis TCP aufgibt.
                    commandTimeout: 500,
                    // Standard 20: so lange stünden Befehle in der Offline-Warteschlange.
                    maxRetriesPerRequest: 1,
                });
                // ioredis meldet Verbindungsfehler als 'error'-Event; ohne Listener beendet das den Prozess.
                redis.on('error', () => { });
                return {
                    throttlers: [{
                        name: 'default',
                        ttl: 60_000,
                        limit: 5, // im Projekt 100 pro Minute und IP; hier klein für die Demo
                        // Fallstrick: Bei der Array-Form ("throttlers: [...]") muss skipIf IM einzelnen
                        // Throttler stehen. Ein skipIf daneben wird stillschweigend ignoriert.
                        skipIf: (ctx) => ctx.switchToHttp().getRequest().path === '/health',
                    }, {
                        // Jeder Throttler gilt für JEDE Route; dieser überspringt alles ohne @AuthRoute().
                        name: 'auth',
                        ttl: 60_000,
                        limit: 2,
                        skipIf: (ctx) => !isAuthRoute(ctx),
                    }],
                    storage: new FailOpenThrottlerStorage(new RedisThrottlerStorage(redis), ['auth']),
                };
            },
        }),
    ],
    controllers: [DemoController],
    providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
class AppModule { }

// ---------------------------------------------------------------------------------------------
// Demo: eigener redis-server; erst greift das Limit, dann wird Redis beendet und alles geht durch.
// ---------------------------------------------------------------------------------------------
async function demo() {
    const redisServer = spawn('redis-server', ['--port', String(REDIS_PORT), '--save', '', '--appendonly', 'no'], { stdio: 'ignore' });
    await new Promise((r) => setTimeout(r, 500));
    const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['error'] });
    // Hinter nginx Pflicht, sonst ist jede Client-IP die des Proxys und alle teilen sich ein Limit.
    app.set('trust proxy', 1);
    await app.listen(0, '127.0.0.1');
    const base = await app.getUrl();
    const status = async (path: string) => (await fetch(base + path)).status;
    try {
        // Globales Limit 5: der sechste Request bekommt 429
        const codes: number[] = [];
        for (let i = 0; i < 6; i++) codes.push(await status('/data'));
        assert.deepEqual(codes, [200, 200, 200, 200, 200, 429]);
        // Routenlimit 2 zählt getrennt
        assert.deepEqual([await status('/login'), await status('/login'), await status('/login')], [200, 200, 429]);

        // Redis fällt aus: Requests gehen durch statt 500 oder Hänger
        redisServer.kill('SIGKILL');
        await new Promise((r) => setTimeout(r, 200));
        assert.equal(await status('/data'), 200);   // dieser eine zahlt den Fehler/Timeout
        const t0 = Date.now();
        for (let i = 0; i < 20; i++) assert.equal(await status('/data'), 200);
        const perRequest = (Date.now() - t0) / 20;
        assert.ok(perRequest < 50, `Redis wird übersprungen, kein Timeout pro Request (${perRequest} ms)`);
        // Login dagegen fail-closed: ohne Redis kein unbegrenztes Durchprobieren.
        assert.equal(await status('/login'), 429);
        console.log(`ok: Limit greift mit Redis; ohne Redis fail-open (Login fail-closed), ${perRequest.toFixed(1)} ms pro Request`);
    } finally {
        redisServer.kill('SIGKILL');
        await app.close();
    }
}

// process.exit: der ioredis-Client versucht sonst endlos, den (absichtlich beendeten) Redis wieder zu erreichen.
if (require.main === module) demo().then(() => process.exit(0), (err) => { console.error(err); process.exit(1); });
