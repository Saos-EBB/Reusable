/*
 * JWT-Guard mit Redis-Cache für Rolle und Sitzungsstand, sofort wirkender Sperrliste und DB-Rückfall
 *
 * Wozu:      Ein JWT ist bis zu seinem Ablauf gültig, auch wenn der User inzwischen gelöscht, gesperrt,
 *            herabgestuft wurde oder sein Passwort geändert hat. Bei jedem Request in der DB nachzusehen macht
 *            den Vorteil des JWT zunichte. Kompromiss: Rolle und Sitzungsstand kommen aus einem kurzen
 *            Redis-Cache (Rückfall: DB), NIE aus dem Token; eine Sperre schreibt einen eigenen Redis-Eintrag,
 *            den der Guard im selben Roundtrip mitliest.
 * Ablauf:    1. Token prüfen (Signatur, Ablauf). Das Token trägt sub und sv (session_version beim Login).
 *            2. MGET user:state:<id> user:banned:<id>  (ein Roundtrip). user:state = "rolle|sv" oder "" (gibt es nicht).
 *            3. Sperr-Eintrag da → 403. Cache-Treffer → weiter bei 4. Cache-Miss → EINE DB-Abfrage liefert Rolle,
 *               session_version und ob ein Bann gilt. Der Bann kommt so auch bei Redis-Ausfall aus der DB.
 *            4. sv im Token ≠ session_version → 401 (Passwort geändert, "überall abmelden").
 *            5. request.user = { sub, role aus Cache/DB }. Die Rolle im Token ist nur noch Anzeige fürs Frontend.
 *            6. Rollenwechsel, Passwortwechsel, Löschen: Cache-Eintrag löschen (invalidate), dann wirkt es sofort.
 *            7. Der WebSocket-Handshake ruft dieselbe verifySession() auf, nicht eine eigene Prüfung.
 * Herkunft:  YourBrand: backend/src/common/guards/jwt-verify.helper.ts, jwt.guard.ts, optional-jwt.guard.ts,
 *            backend/src/common/redis/ban-list.service.ts; Begründung in backend/docs/architecture.md.
 *            myWebLib: skeletons/s4-community/backend/src/common/guards/jwt-verify.helper.ts (Rolle aus dem
 *            Cache, Bann-Rückfall in der DB), .../common/redis/ban-list.service.ts (invalidateRole),
 *            skeletons/s3-shop/backend/src/common/guards/jwt-verify.helper.ts + migrations/015_session_version.sql
 *            (session_version), .../modules/shop-alerts/shop-alerts.gateway.ts (verifySession im Handshake),
 *            skeletons/s4-community/backend/src/modules/core/chat/chat.gateway.ts (maxHttpBufferSize)
 * Braucht:   ioredis 5+ und einen Redis-Server 7. Im Projekt zusätzlich @nestjs/jwt und TypeORM; hier sind
 *            Token-Prüfung und DB-Abfrage als Funktionen hereingereicht, die Guards sind einfache Klassen
 *            (in NestJS: @Injectable() und canActivate(context: ExecutionContext)).
 *            Spalten: users.role, users.session_version int NOT NULL DEFAULT 0, users.is_banned,
 *            users.ban_expires_at, users.deleted_at.
 * Starten:   redis-server --port 6390 --save '' --daemonize yes
 *            npm i ioredis && REDIS_URL=redis://127.0.0.1:6390 node jwt-guard-redis-user-cache-banliste.ts
 * Geprüft:   teilweise: die Fassung ohne Rolle/session_version am 2026-11-15 mit dem Befehl oben (redis-server 7.0,
 *            ioredis) und tsc --strict. Die erweiterte Fassung (Rolle aus Cache/DB, session_version, Bann-Rückfall,
 *            WebSocket) am 2026-12-02 nur mit tsc --noEmit --strict (ioredis 5), ohne Redis-Lauf.
 *
 * Bewusste Kompromisse:
 * - Cache-TTL 60 s: ein GELÖSCHTER oder herabgestufter User, dessen Cache nicht invalidiert wurde (z. B. direkt per
 *   SQL geändert), behält seine Rechte höchstens so lange. Längere TTL = weniger DB-Last, längere Lücke.
 * - Redis-Ausfall: der Guard fragt bei jedem Request die DB (Last!), aber Bann, Rolle und session_version
 *   stimmen. Nur ein Bann, der in der DB schon abgelaufen ist, aber noch in Redis steht, entfällt dann; das ist
 *   gewollt. Wer die DB-Last bei Ausfall fürchtet, kombiniert das mit einem Lastabwurf.
 * - Abmelden einzelner Tokens (Logout auf einem Gerät) deckt session_version nicht ab, sie wirft ALLE Sitzungen
 *   raus. Dafür eine Sperrliste je Token-Hash (siehe refresh-token-rotation-cookie).
 */
import { Redis } from 'ioredis';
import assert from 'node:assert/strict';

const USER_STATE_TTL_S = 60;
const ACCESS_TOKEN_MAX_S = 15 * 60; // längste Laufzeit, mit der je ein Access-Token ausgestellt wird

const stateKey = (userId: string) => `user:state:${userId}`;
const bannedKey = (userId: string) => `user:banned:${userId}`;

/** Redis ist hier nur Cache: jeder Fehler (Verbindung weg, Timeout) ergibt den Ersatzwert statt eines 500. */
async function redisOr<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
    try {
        return await fn();
    } catch {
        return fallback;
    }
}

/** Eine Zeile aus der DB, null = gibt es nicht (oder gelöscht). */
export type UserRow = { role: string; sessionVersion: number; banned: boolean };
/**
 * SELECT role, session_version,
 *        (is_banned AND (ban_expires_at IS NULL OR ban_expires_at > now())) AS banned
 *   FROM users WHERE id = $1 AND deleted_at IS NULL
 */
export type LoadUser = (userId: string) => Promise<UserRow | null>;

export type UserState =
    | { status: 'ok'; role: string; sessionVersion: number }
    | { status: 'missing' | 'banned' };

export async function userStateCached(userId: string, redis: Redis, loadUser: LoadUser): Promise<UserState> {
    // Beide Schlüssel in EINEM Roundtrip. Der Guard sitzt vor praktisch jeder Route.
    const [cached, banned] = await redisOr(() => redis.mget(stateKey(userId), bannedKey(userId)), [null, null]);
    if (banned !== null) return { status: 'banned' }; // Sperre schlägt den Cache
    if (cached === '') return { status: 'missing' };
    if (cached) {
        const [role, sv] = cached.split('|');
        return { status: 'ok', role: role!, sessionVersion: Number(sv) };
    }

    const row = await loadUser(userId);
    // Redis weg oder Eintrag abgelaufen: der Bann kommt aus der DB. Gesperrte NICHT cachen, sonst überlebt der
    // Bann ein unban() um die TTL (der Sperrlisten-Eintrag regelt das schnelle Entsperren).
    if (row?.banned) return { status: 'banned' };
    // Auch "gibt es nicht" cachen (''), sonst trifft jedes Token eines gelöschten Users wieder die DB.
    await redisOr(() => redis.set(stateKey(userId), row ? `${row.role}|${row.sessionVersion}` : '', 'EX', USER_STATE_TTL_S), null);
    return row ? { status: 'ok', role: row.role, sessionVersion: row.sessionVersion } : { status: 'missing' };
}

export class UserCache {
    private readonly redis: Redis;
    constructor(redis: Redis) {
        this.redis = redis;
    }

    /** Aufrufen, NACHDEM der Bann in der DB steht. until = Ende eines Zeit-Banns, null = unbefristet. */
    async ban(userId: string, until: Date | null): Promise<void> {
        const untilS = until ? Math.ceil((until.getTime() - Date.now()) / 1000) : ACCESS_TOKEN_MAX_S;
        const ttl = Math.min(ACCESS_TOKEN_MAX_S, untilS);
        if (ttl <= 0) return; // Bann schon vorbei; SET … EX 0 wäre außerdem ein Redis-Fehler
        // Scheitert das Schreiben, greift der DB-Rückfall, sobald der Cache-Eintrag abläuft (≤ 60 s). Loggen, nicht werfen.
        await this.redis.set(bannedKey(userId), '1', 'EX', ttl).catch((err: Error) => console.warn(`ban list not written: ${err.message}`));
        await this.invalidate(userId);
    }

    async unban(userId: string): Promise<void> {
        await this.redis.del(bannedKey(userId)).catch((err: Error) => console.warn(`ban list not cleared: ${err.message}`));
    }

    /**
     * Nach Rollenwechsel, Passwortwechsel (session_version + 1 in derselben Transaktion), Konto löschen:
     * der nächste Request liest die DB. Ohne diesen Aufruf wirkt die Änderung erst nach der TTL.
     */
    async invalidate(userId: string): Promise<void> {
        await this.redis.del(stateKey(userId)).catch((err: Error) => console.warn(`user cache not cleared: ${err.message}`));
    }
}

// ---- Eine Prüfung für HTTP und WebSocket ------------------------------------------------------------------
type Payload = { sub: string; sv?: number; role?: string };
type Verify = (token: string) => Payload; // jwtService.verify: wirft bei falscher Signatur oder Ablauf
export type SessionUser = { sub: string; role: string };

export class HttpError extends Error {
    readonly status: number;
    constructor(status: number, message: string) {
        super(message);
        this.status = status;
    }
}

/**
 * Gültige Sitzung → { sub, role }. Wirft 401/403. Die Rolle kommt aus Cache/DB, nie aus payload.role.
 * Alte Tokens ohne sv zählen als Stand 0 (passt zum DEFAULT der Spalte), so überlebt die Einführung bestehende Logins.
 */
export async function verifySession(token: string, verify: Verify, redis: Redis, loadUser: LoadUser): Promise<SessionUser> {
    let payload: Payload;
    try {
        payload = verify(token);
    } catch {
        throw new HttpError(401, 'Token ungültig oder abgelaufen');
    }
    const state = await userStateCached(payload.sub, redis, loadUser);
    if (state.status !== 'ok') {
        throw state.status === 'banned' ? new HttpError(403, 'Ihr Account ist gesperrt') : new HttpError(401, 'User nicht gefunden');
    }
    if ((payload.sv ?? 0) !== state.sessionVersion) throw new HttpError(401, 'Sitzung beendet, bitte neu anmelden');
    return { sub: payload.sub, role: state.role };
}

type Request = { headers: { authorization?: string }; user?: SessionUser };

function extractToken(request: Request): string | null {
    const auth = request.headers.authorization;
    return auth?.startsWith('Bearer ') ? auth.slice(7) : null;
}

export class JwtGuard {
    private readonly verify: Verify;
    private readonly redis: Redis;
    private readonly loadUser: LoadUser;
    constructor(verify: Verify, redis: Redis, loadUser: LoadUser) {
        this.verify = verify;
        this.redis = redis;
        this.loadUser = loadUser;
    }

    async canActivate(request: Request): Promise<boolean> {
        const token = extractToken(request);
        if (!token) throw new HttpError(401, 'Kein Token vorhanden');
        request.user = await verifySession(token, this.verify, this.redis, this.loadUser);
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

/*
 * WebSocket (NestJS/Socket.IO), dieselbe Prüfung im Handshake. Ein Rollenwechsel trifft offene Sockets erst beim
 * nächsten Verbinden; wer das sofort will, trennt sie in invalidate() (server.in(`user:${id}`).disconnectSockets()).
 *
 *   @WebSocketGateway({ maxHttpBufferSize: 16 * 1024 })   // Default 1 MB pro Paket; größte echte Nachricht + Rand
 *   export class AlertsGateway implements OnGatewayConnection {
 *       async handleConnection(client: Socket) {
 *           try {
 *               const token = client.handshake.auth?.token ?? readCookie(client.handshake.headers.cookie);
 *               const user = await verifySession(token, verify, redis, loadUser);
 *               client.data.user = user;
 *               if (user.role === 'admin' || user.role === 'owner') void client.join('admin');   // Rolle aus der DB
 *           } catch {
 *               client.disconnect();
 *           }
 *       }
 *   }
 */

// ---- Demo -----------------------------------------------------------------------------------------------
if (import.meta.url === `file://${process.argv[1]}`) {
    const redis = new Redis(process.env.REDIS_URL ?? 'redis://127.0.0.1:6379', { maxRetriesPerRequest: 1 });
    const ids = ['anna', 'ben', 'ghost'];
    await redis.del(...ids.flatMap((id) => [stateKey(id), bannedKey(id)]));

    const db = new Map<string, UserRow>([
        ['anna', { role: 'admin', sessionVersion: 0, banned: false }],
        ['ben', { role: 'user', sessionVersion: 0, banned: false }],
    ]);
    let dbQueries = 0;
    const loadUser: LoadUser = async (id) => (dbQueries++, db.get(id) ?? null);
    // Platzhalter für jwt.verify: Token "token:<id>:<sv>:<rolle>" ist gültig.
    const verify: Verify = (token) => {
        const [kind, sub, sv, role] = token.split(':');
        if (kind !== 'token' || !sub) throw new Error('bad token');
        return { sub, sv: Number(sv), role };
    };
    const guard = new JwtGuard(verify, redis, loadUser);
    const cache = new UserCache(redis);
    const request = (id: string, sv = 0, role = 'user'): Request => ({ headers: { authorization: `Bearer token:${id}:${sv}:${role}` } });
    const status = (p: Promise<unknown>) => p.then(() => 200, (e: HttpError) => e.status);

    // Erster Request fragt die DB, die nächsten nur Redis. Rolle kommt aus der DB, nicht aus dem Token.
    const first = request('anna', 0, 'user');
    await guard.canActivate(first);
    assert.deepEqual(first.user, { sub: 'anna', role: 'admin' });
    await guard.canActivate(request('anna'));
    assert.equal(dbQueries, 1);

    // Herabstufen + invalidate: das alte Token (role=admin darin) bekommt sofort nur noch "user".
    db.set('anna', { ...db.get('anna')!, role: 'user' });
    await cache.invalidate('anna');
    const demoted = request('anna', 0, 'admin');
    await guard.canActivate(demoted);
    assert.equal(demoted.user?.role, 'user');

    // Passwortwechsel: session_version + 1, alte Tokens → 401, neues Token (sv=1) geht.
    db.set('ben', { ...db.get('ben')!, sessionVersion: 1 });
    await cache.invalidate('ben');
    assert.equal(await status(guard.canActivate(request('ben', 0))), 401);
    assert.equal(await status(guard.canActivate(request('ben', 1))), 200);

    // Unbekannter User → 401, auch das wird gecacht.
    const before = dbQueries;
    assert.equal(await status(guard.canActivate(request('ghost'))), 401);
    assert.equal(await status(guard.canActivate(request('ghost'))), 401);
    assert.equal(dbQueries, before + 1);

    // Bann wirkt sofort; optionaler Guard lässt durch, aber ohne user.
    db.set('anna', { ...db.get('anna')!, banned: true });
    await cache.ban('anna', null);
    assert.equal(await status(guard.canActivate(request('anna'))), 403);
    const asGuest = request('anna');
    assert.equal(await new OptionalJwtGuard(guard).canActivate(asGuest), true);
    assert.equal(asGuest.user, undefined);

    // Redis weg: die DB entscheidet, auch über den Bann.
    const deadRedis = new Redis({ host: '127.0.0.1', port: 1, maxRetriesPerRequest: 0, enableOfflineQueue: false, retryStrategy: () => null });
    deadRedis.on('error', () => {});
    assert.equal((await userStateCached('anna', deadRedis, loadUser)).status, 'banned', 'Bann aus der DB');
    assert.equal((await userStateCached('ben', deadRedis, loadUser)).status, 'ok');
    deadRedis.disconnect();

    await redis.del(...ids.flatMap((id) => [stateKey(id), bannedKey(id)]));
    await redis.quit();
    console.log('ok: Rolle aus Cache/DB, session_version beendet alte Sitzungen, Bann auch ohne Redis');
}
