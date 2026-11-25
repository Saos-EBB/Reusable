/*
 * JWT-Guard mit Redis-Cache für "User existiert" und sofort wirkender Sperrliste
 *
 * Wozu:      Ein JWT ist bis zu seinem Ablauf gültig, auch wenn der User inzwischen gelöscht oder gesperrt wurde.
 *            Bei jedem Request in der DB nachzusehen macht den Vorteil des JWT zunichte. Kompromiss: die Frage
 *            "gibt es den User noch?" wird 15 Minuten in Redis gecacht, und eine Sperre schreibt einen eigenen
 *            Redis-Eintrag, den der Guard im selben Roundtrip mitliest. So wirkt ein Bann sofort (solange Redis läuft, s. Grenze unten), ohne
 *            `token_version`-Spalte und ohne DB-Abfrage pro Request.
 * Ablauf:    1. Token aus dem Header lesen und prüfen (Signatur, Ablauf).
 *            2. MGET user:exists:<id> user:banned:<id>  (ein Roundtrip).
 *            3. Sperr-Eintrag da → 403. Cache-Treffer → fertig. Cache-Miss → SELECT EXISTS in der DB, Ergebnis
 *               mit TTL 15 min cachen.
 *            4. Sperren: SET user:banned:<id> mit TTL = min(längste Token-Laufzeit, Rest des Zeit-Banns).
 *               Länger braucht es nicht: danach gibt es kein Token mehr, das vor dem Bann ausgestellt wurde,
 *               und Login/Refresh prüfen den Bann ohnehin in der DB.
 * Herkunft:  YourBrand: backend/src/common/guards/jwt-verify.helper.ts, jwt.guard.ts, optional-jwt.guard.ts,
 *            backend/src/common/redis/ban-list.service.ts; Begründung in backend/docs/architecture.md
 * Braucht:   ioredis 6 und einen Redis-Server 7 (geprüft mit Node 22.23). Im Projekt zusätzlich @nestjs/jwt
 *            und TypeORM; hier sind Token-Prüfung und DB-Abfrage als Funktionen hereingereicht, die Guards
 *            sind einfache Klassen (in NestJS: @Injectable() und canActivate(context: ExecutionContext)).
 * Starten:   redis-server --port 6390 --save '' --daemonize yes
 *            npm i ioredis && REDIS_URL=redis://127.0.0.1:6390 node jwt-guard-redis-user-cache-banliste.ts
 * Geprüft:   ja, am 2026-11-15 mit dem Befehl oben (redis-server 7.0, ioredis 6.0) und
 *            `tsc --noEmit --strict --target es2022 --module nodenext --skipLibCheck --types node`
 *
 * Bewusste Kompromisse:
 * - Ein GELÖSCHTER User gilt bis zu 15 Minuten weiter (Cache). Wer das nicht will, löscht beim Löschen
 *   des Kontos den Cache-Eintrag (DEL user:exists:<id>) oder setzt ebenfalls einen Sperr-Eintrag.
 * - GRENZE, fail-open: Fällt Redis aus (oder scheitert das Schreiben des Sperr-Eintrags in ban(), das nur warnt),
 *   liest der Guard keinen Bann. Die DB-Ersatzabfrage prüft nur "User existiert", nicht "gesperrt": ein
 *   Gesperrter kommt mit seinem noch gültigen Token durch, bis es abläuft (höchstens 15 Minuten), danach
 *   greifen Refresh und Login (prüfen den Bann in der DB). "Bann wirkt sofort" gilt also nur bei laufendem
 *   Redis. Wer für Rollen mit hohem Risiko (Admin) keine Lücke will, lässt den Guard bei Redis-Fehler mit
 *   503 ablehnen (fail-closed) oder die DB-Abfrage auch auf die Sperre prüfen.
 */
import { Redis } from 'ioredis';
import assert from 'node:assert/strict';

const USER_EXISTS_TTL_S = 15 * 60;
const ACCESS_TOKEN_MAX_S = 15 * 60; // längste Laufzeit, mit der je ein Access-Token ausgestellt wird

const existsKey = (userId: string) => `user:exists:${userId}`;
const bannedKey = (userId: string) => `user:banned:${userId}`;

/** Redis ist hier nur Cache: jeder Fehler (Verbindung weg, Timeout) ergibt den Ersatzwert statt eines 500. */
async function redisOr<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
    try {
        return await fn();
    } catch {
        return fallback;
    }
}

type UserExists = (userId: string) => Promise<boolean>; // SELECT EXISTS (SELECT 1 FROM users WHERE id = $1 AND deleted_at IS NULL)

export async function userStatusCached(userId: string, redis: Redis, userExistsInDb: UserExists): Promise<'ok' | 'missing' | 'banned'> {
    // Beide Schlüssel in EINEM Roundtrip. Der Guard sitzt vor praktisch jeder Route, ein zweiter
    // Roundtrip wäre auf dem heißen Pfad messbar.
    const [cached, banned] = await redisOr(() => redis.mget(existsKey(userId), bannedKey(userId)), [null, null]);
    if (banned !== null) return 'banned'; // Sperre schlägt den Cache
    if (cached !== null) return cached === '1' ? 'ok' : 'missing';

    const exists = await userExistsInDb(userId);
    // Auch "gibt es nicht" cachen ('0'), sonst trifft jedes Token eines gelöschten Users wieder die DB.
    await redisOr(() => redis.set(existsKey(userId), exists ? '1' : '0', 'EX', USER_EXISTS_TTL_S), null);
    return exists ? 'ok' : 'missing';
}

export class BanList {
    private readonly redis: Redis;
    constructor(redis: Redis) {
        this.redis = redis;
    }

    /** Aufrufen, NACHDEM der Bann in der DB steht. until = Ende eines Zeit-Banns, null = unbefristet. */
    async ban(userId: string, until: Date | null): Promise<void> {
        const untilS = until ? Math.ceil((until.getTime() - Date.now()) / 1000) : ACCESS_TOKEN_MAX_S;
        const ttl = Math.min(ACCESS_TOKEN_MAX_S, untilS);
        if (ttl <= 0) return; // Bann schon vorbei; SET … EX 0 wäre außerdem ein Redis-Fehler
        // Scheitert das Schreiben, gilt der Bann trotzdem (DB), nur eben erst ab Token-Ablauf. Loggen, nicht werfen.
        await this.redis.set(bannedKey(userId), '1', 'EX', ttl).catch((err: Error) => console.warn(`ban list not written: ${err.message}`));
    }

    async unban(userId: string): Promise<void> {
        await this.redis.del(bannedKey(userId)).catch((err: Error) => console.warn(`ban list not cleared: ${err.message}`));
    }
}

// ---- Guards ---------------------------------------------------------------------------------------------
type Payload = { sub: string; role: string };
type Request = { headers: { authorization?: string }; user?: Payload };
type Verify = (token: string) => Payload; // jwtService.verify: wirft bei falscher Signatur oder Ablauf

export class HttpError extends Error {
    readonly status: number;
    constructor(status: number, message: string) {
        super(message);
        this.status = status;
    }
}

function extractToken(request: Request): string | null {
    const auth = request.headers.authorization;
    return auth?.startsWith('Bearer ') ? auth.slice(7) : null;
}

export class JwtGuard {
    private readonly verify: Verify;
    private readonly redis: Redis;
    private readonly userExistsInDb: UserExists;
    constructor(verify: Verify, redis: Redis, userExistsInDb: UserExists) {
        this.verify = verify;
        this.redis = redis;
        this.userExistsInDb = userExistsInDb;
    }

    async canActivate(request: Request): Promise<boolean> {
        const token = extractToken(request);
        if (!token) throw new HttpError(401, 'Kein Token vorhanden');
        let payload: Payload;
        try {
            payload = this.verify(token);
        } catch {
            throw new HttpError(401, 'Token ungültig oder abgelaufen');
        }
        const status = await userStatusCached(payload.sub, this.redis, this.userExistsInDb);
        if (status === 'missing') throw new HttpError(401, 'User nicht gefunden');
        if (status === 'banned') throw new HttpError(403, 'Ihr Account ist gesperrt');
        request.user = payload;
        return true;
    }
}

/** Für öffentliche Routen, die mit Login mehr zeigen: alles Ungültige (auch gesperrt) zählt als "nicht eingeloggt". */
export class OptionalJwtGuard {
    private readonly inner: JwtGuard;
    constructor(inner: JwtGuard) {
        this.inner = inner;
    }

    async canActivate(request: Request): Promise<boolean> {
        await this.inner.canActivate(request).catch(() => undefined); // request.user bleibt dann leer
        return true;
    }
}

// ---- Demo -----------------------------------------------------------------------------------------------
const redis = new Redis(process.env.REDIS_URL ?? 'redis://127.0.0.1:6379', { maxRetriesPerRequest: 1 });
await redis.del(existsKey('anna'), bannedKey('anna'), existsKey('ghost'), existsKey('ben'), bannedKey('ben'));

const dbUsers = new Set(['anna', 'ben']);
let dbQueries = 0;
const userExistsInDb: UserExists = async (id) => (dbQueries++, dbUsers.has(id));
// Platzhalter für jwt.verify: Token "token:<id>" ist gültig.
const verify: Verify = (token) => {
    if (!token.startsWith('token:')) throw new Error('bad token');
    return { sub: token.slice(6), role: 'user' };
};
const guard = new JwtGuard(verify, redis, userExistsInDb);
const request = (id: string): Request => ({ headers: { authorization: `Bearer token:${id}` } });
const status = (p: Promise<unknown>) => p.then(() => 200, (e: HttpError) => e.status);

// Erster Request fragt die DB, die nächsten nur noch Redis.
const first = request('anna');
assert.equal(await guard.canActivate(first), true);
assert.deepEqual(first.user, { sub: 'anna', role: 'user' });
await guard.canActivate(request('anna'));
await guard.canActivate(request('anna'));
assert.equal(dbQueries, 1);
const ttl = await redis.ttl(existsKey('anna'));
assert.ok(ttl > 890 && ttl <= 900);

// Kein oder kaputtes Token → 401. Unbekannter User → 401, und auch das wird gecacht.
assert.equal(await status(guard.canActivate({ headers: {} })), 401);
assert.equal(await status(guard.canActivate({ headers: { authorization: 'Bearer nonsense' } })), 401);
assert.equal(await status(guard.canActivate(request('ghost'))), 401);
assert.equal(await status(guard.canActivate(request('ghost'))), 401);
assert.equal(dbQueries, 2);

// Bann wirkt sofort, obwohl Token gültig und "existiert" gecacht ist.
const bans = new BanList(redis);
await bans.ban('anna', null);
assert.equal(await status(guard.canActivate(request('anna'))), 403);
assert.equal(dbQueries, 2, 'kein DB-Zugriff für die Sperre');
const banTtl = await redis.ttl(bannedKey('anna'));
assert.ok(banTtl > 890 && banTtl <= 900, 'unbefristeter Bann: Eintrag lebt so lange wie das längste Token');

// Optionaler Guard: gesperrt → durchgelassen, aber ohne user.
const optional = new OptionalJwtGuard(guard);
const asGuest = request('anna');
assert.equal(await optional.canActivate(asGuest), true);
assert.equal(asGuest.user, undefined);

await bans.unban('anna');
assert.equal(await status(guard.canActivate(request('anna'))), 200);

// Kurzer Zeit-Bann: TTL = Rest des Banns. Abgelaufener Bann: kein Eintrag.
await bans.ban('ben', new Date(Date.now() + 60_000));
const shortTtl = await redis.ttl(bannedKey('ben'));
assert.ok(shortTtl > 55 && shortTtl <= 60);
await bans.unban('ben');
await bans.ban('ben', new Date(Date.now() - 1000));
assert.equal(await redis.exists(bannedKey('ben')), 0);

// Redis weg: die DB entscheidet, nichts wirft.
const deadRedis = new Redis({ host: '127.0.0.1', port: 1, maxRetriesPerRequest: 0, enableOfflineQueue: false, retryStrategy: () => null });
deadRedis.on('error', () => {}); // sonst "Unhandled error event" im Log
const before = dbQueries;
assert.equal(await userStatusCached('anna', deadRedis, userExistsInDb), 'ok');
assert.equal(await userStatusCached('ghost', deadRedis, userExistsInDb), 'missing');
assert.equal(dbQueries, before + 2);
deadRedis.disconnect();

await redis.del(existsKey('anna'), existsKey('ghost'), existsKey('ben'));
await redis.quit();
console.log('ok: Cache spart DB-Abfragen, Bann wirkt sofort, Redis-Ausfall fällt auf die DB zurück');
