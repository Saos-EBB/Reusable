/*
 * Refresh-Token-Rotation mit gehashtem Token und httpOnly-Cookie
 *
 * Wozu:      Ein kurzes Access-Token (15 min) begrenzt den Schaden, wenn es abhandenkommt, zwingt aber nicht
 *            alle 15 Minuten zum Login: ein langlebiges Refresh-Token holt ein neues. Damit das Refresh-Token
 *            selbst nicht zum Dauerschlüssel wird, gilt jedes nur EINMAL (Rotation), in der DB liegt nur sein
 *            Hash, und es reist ausschließlich im httpOnly-Cookie.
 * Ablauf:    1. Login: Access-Token (JWT, 15 min) in den Body, Refresh-Token (64 Zufallsbytes) ins Cookie,
 *               SHA-256 davon mit Ablaufdatum in die Tabelle.
 *            2. POST /auth/refresh: Cookie lesen → hashen → Zeile "nicht widerrufen" suchen und im selben
 *               Schritt widerrufen → User neu prüfen (gelöscht? gesperrt?) → neues Paar ausstellen.
 *            3. Schlägt der Refresh fehl: Cookie löschen, 401.
 *            4. Logout: Zeile widerrufen, Cookie löschen. Konto gelöscht/gesperrt: alle Tokens des Users widerrufen.
 * Herkunft:  YourBrand: backend/src/modules/core/auth/auth.service.ts (login, refresh, logout),
 *            backend/src/modules/core/auth/auth.controller.ts, entities/refresh-token.entity.ts
 * Braucht:   nichts (node:crypto, geprüft mit Node 22.23). Im Projekt: @nestjs/jwt, cookie-parser, TypeORM.
 *            Die Tabelle ist hier eine Map, die passenden SQL-Zeilen stehen im Kommentar.
 * Starten:   node refresh-token-rotation-cookie.ts
 * Geprüft:   ja, am 2026-11-15 mit `node refresh-token-rotation-cookie.ts` und
 *            `tsc --noEmit --strict --target es2022 --module nodenext --skipLibCheck --types node`
 *
 * Gegenüber dem Original richtig gemacht:
 * - Suchen und Widerrufen ist EIN Schritt (dort: SELECT, später UPDATE). Zwei gleichzeitige Refreshes mit
 *   demselben Token bekamen sonst beide ein neues Paar.
 * - Wird ein schon widerrufenes Token noch einmal vorgelegt, werden alle Tokens des Users widerrufen:
 *   entweder wurde es gestohlen oder der Dieb war schneller. (Fehlte im Original.)
 * Grenze: Es gibt kein Gnadenfenster. Zwei fast gleichzeitige Refresh-Aufrufe mit demselben Cookie (zwei Tabs,
 * Doppelaufruf im React-Strict-Mode) lassen den zweiten wie eine Wiederverwendung aussehen und sperren ALLE
 * Sitzungen des Users. Abhilfe: Refresh im Client bündeln (ein Aufruf zugleich) oder serverseitig dem eben
 * verbrauchten Token eine kurze Toleranz geben (z. B. 10 s: gleiches Paar noch einmal herausgeben statt sperren).
 * - Widerrufene Zeilen NICHT löschen (weder beim Refresh noch im Aufräum-Job), solange sie nicht abgelaufen
 *   sind: nur an ihnen erkennt der Server die Wiederverwendung. Aufräumen: DELETE … WHERE expires_at < now().
 */
import { createHash, randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';

const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;

// ---- Cookie-Optionen ------------------------------------------------------------------------------------
type CookieOptions = { httpOnly: boolean; secure: boolean; sameSite: 'lax' | 'strict' | 'none'; path: string; maxAge?: number };

export function refreshCookieOptions(env: Record<string, string | undefined>): { set: CookieOptions; clear: CookieOptions } {
    // lax reicht, solange Frontend und Backend auf derselben Site liegen (auch localhost:3001 → localhost:3000).
    // Liegen sie auf verschiedenen Domains, ist jeder Request cross-site: der Browser hängt ein Lax-Cookie
    // dann nicht an, /auth/refresh kommt ohne Token an und jede Sitzung stirbt nach 15 Minuten. Dann: none.
    const sameSite = (env.COOKIE_SAMESITE ?? 'lax') as CookieOptions['sameSite'];
    const set: CookieOptions = {
        httpOnly: true,
        // SameSite=None nimmt der Browser NUR zusammen mit Secure an, sonst verwirft er das Cookie kommentarlos.
        secure: sameSite === 'none' || env.NODE_ENV === 'production',
        sameSite,
        path: '/', // enger ginge '/auth'; dann schickt der Browser es nur an die Auth-Routen
        maxAge: REFRESH_TTL_MS, // express: Millisekunden
    };
    // Löschen mit denselben Attributen, nur ohne maxAge. Der Browser nimmt auch das Lösch-Cookie nur an,
    // wenn SameSite/Secure passen; sonst bleibt das Refresh-Token nach dem Logout im Browser stehen.
    const { maxAge: _maxAge, ...clear } = set;
    return { set, clear };
}

// ---- Tabelle --------------------------------------------------------------------------------------------
// CREATE TABLE refresh_tokens (
//   token_hash char(64) PRIMARY KEY, user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
//   is_revoked boolean NOT NULL DEFAULT false, expires_at timestamptz NOT NULL, created_at timestamptz DEFAULT now());
type TokenRow = { userId: string; revoked: boolean; expiresAt: number };
type User = { id: string; role: string; deleted: boolean; banned: boolean };

export class AuthError extends Error {
    readonly status: 401 | 403;
    constructor(message: string, status: 401 | 403 = 401) {
        super(message);
        this.status = status;
    }
}

// Nur der Hash liegt in der DB: wer die Tabelle liest (Dump, SQL-Injection), kann damit keine Sitzung
// übernehmen. Ein schneller Hash ohne Salt genügt, weil das Token 512 Bit Zufall hat (kein Passwort).
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export class AuthService {
    readonly tokens = new Map<string, TokenRow>();
    private readonly users: Map<string, User>;
    private readonly signAccessToken: (payload: { sub: string; role: string }) => string; // jwt.sign(payload, { expiresIn: '15m' })
    private readonly now: () => number;

    // Felder von Hand zugewiesen statt `constructor(private readonly …)`: Node führt .ts nur durch
    // Entfernen der Typen aus und kann Parameter-Properties nicht.
    constructor(users: Map<string, User>, signAccessToken: (payload: { sub: string; role: string }) => string, now: () => number = Date.now) {
        this.users = users;
        this.signAccessToken = signAccessToken;
        this.now = now;
    }

    private issue(user: User): { accessToken: string; rawRefreshToken: string } {
        const rawRefreshToken = randomBytes(64).toString('hex');
        // INSERT INTO refresh_tokens (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '30 days')
        this.tokens.set(hashToken(rawRefreshToken), { userId: user.id, revoked: false, expiresAt: this.now() + REFRESH_TTL_MS });
        return { accessToken: this.signAccessToken({ sub: user.id, role: user.role }), rawRefreshToken };
    }

    /** Nach geprüftem Passwort. */
    login(user: User) {
        return this.issue(user);
    }

    refresh(rawToken: string) {
        const row = this.tokens.get(hashToken(rawToken));
        if (!row) throw new AuthError('Ungültiger Token');
        if (row.revoked) {
            // Wiederverwendung eines verbrauchten Tokens → ganze Familie sperren.
            this.revokeAllForUser(row.userId);
            throw new AuthError('Ungültiger Token');
        }
        // In SQL sind Prüfen und Widerrufen EINE Anweisung, sonst gewinnen zwei parallele Requests beide:
        //   UPDATE refresh_tokens SET is_revoked = true
        //    WHERE token_hash = $1 AND NOT is_revoked RETURNING user_id, expires_at
        // 0 Zeilen zurück → unbekannt ODER schon verbraucht. Das UPDATE allein unterscheidet das nicht,
        // darum dann ein zweites SELECT für die Wiederverwendungs-Erkennung (der if-Zweig oben):
        //   SELECT user_id FROM refresh_tokens WHERE token_hash = $1 AND is_revoked
        //   → Treffer: UPDATE refresh_tokens SET is_revoked = true WHERE user_id = $2, dann 401.
        row.revoked = true;
        if (row.expiresAt < this.now()) throw new AuthError('Token abgelaufen');

        // Der Refresh ist die Stelle, an der Sperre und Löschung wirksam werden: das Access-Token wird
        // unterwegs nicht mehr gegen die DB geprüft. Ohne diese Prüfung bleibt ein Gesperrter 30 Tage drin.
        const user = this.users.get(row.userId);
        if (!user || user.deleted) throw new AuthError('User nicht gefunden');
        if (user.banned) throw new AuthError('Ihr Account ist gesperrt', 403);

        return this.issue(user);
    }

    logout(rawToken: string): void {
        // UPDATE refresh_tokens SET is_revoked = true WHERE token_hash = $1
        const row = this.tokens.get(hashToken(rawToken));
        if (row) row.revoked = true; // unbekanntes Token: still nichts tun, Logout scheitert nie
    }

    /** Bei Konto löschen, Sperre, Passwort ändern: UPDATE … SET is_revoked = true WHERE user_id = $1 */
    revokeAllForUser(userId: string): void {
        for (const row of this.tokens.values()) if (row.userId === userId) row.revoked = true;
    }
}

// ---- Controller (Form wie bei express/NestJS mit @Res({ passthrough: true })) ---------------------------
type Res = { cookie(name: string, value: string, options: CookieOptions): void; clearCookie(name: string, options: CookieOptions): void };
type Req = { cookies?: Record<string, string | undefined> }; // gefüllt von cookie-parser

const COOKIE = 'refreshToken';
const cookieOptions = refreshCookieOptions(process.env);

export function loginRoute(auth: AuthService, user: User, res: Res) {
    const { accessToken, rawRefreshToken } = auth.login(user);
    res.cookie(COOKIE, rawRefreshToken, cookieOptions.set);
    return { accessToken }; // das Refresh-Token steht NIE im Body: JavaScript soll es nicht sehen können
}

export function refreshRoute(auth: AuthService, req: Req, res: Res) {
    const token = req.cookies?.[COOKIE];
    if (!token) throw new AuthError('Kein Refresh-Token vorhanden');
    try {
        const { accessToken, rawRefreshToken } = auth.refresh(token);
        res.cookie(COOKIE, rawRefreshToken, cookieOptions.set);
        return { accessToken };
    } catch (err) {
        res.clearCookie(COOKIE, cookieOptions.clear); // totes Token nicht bei jedem Request weiter mitschicken
        throw err;
    }
}

export function logoutRoute(auth: AuthService, req: Req, res: Res) {
    const token = req.cookies?.[COOKIE];
    if (token) auth.logout(token);
    res.clearCookie(COOKIE, cookieOptions.clear);
}

// ---- Demo -----------------------------------------------------------------------------------------------
let clock = 1_800_000_000_000;
const anna: User = { id: 'anna', role: 'user', deleted: false, banned: false };
const auth = new AuthService(new Map([[anna.id, anna]]), (p) => `access(${p.sub},${p.role})`, () => clock);

// Ein "Browser": merkt sich das Cookie, das der Server setzt oder löscht.
const jar: Record<string, string | undefined> = {};
const res: Res = {
    cookie: (name, value) => void (jar[name] = value),
    clearCookie: (name) => void delete jar[name],
};

// Login: Access-Token im Body, Refresh-Token nur im Cookie, in der "DB" nur der Hash.
assert.deepEqual(loginRoute(auth, anna, res), { accessToken: 'access(anna,user)' });
const first = jar[COOKIE]!;
assert.equal(first.length, 128);
assert.ok(!auth.tokens.has(first) && auth.tokens.has(hashToken(first)));

// Refresh: neues Paar, altes Token verbraucht.
assert.deepEqual(refreshRoute(auth, { cookies: jar }, res), { accessToken: 'access(anna,user)' });
const second = jar[COOKIE]!;
assert.notEqual(second, first);

// Altes Token noch einmal (gestohlen?) → abgelehnt, Cookie weg UND auch das neue Token ist jetzt tot.
assert.throws(() => refreshRoute(auth, { cookies: { [COOKIE]: first } }, res), AuthError);
assert.equal(jar[COOKIE], undefined);
assert.throws(() => auth.refresh(second), AuthError);

// Abgelaufen nach 30 Tagen.
loginRoute(auth, anna, res);
clock += REFRESH_TTL_MS + 1;
assert.throws(() => refreshRoute(auth, { cookies: jar }, res), /abgelaufen/);
clock = 1_800_000_000_000;

// Sperre greift beim nächsten Refresh, obwohl das Token selbst gültig ist.
loginRoute(auth, anna, res);
anna.banned = true;
assert.throws(() => refreshRoute(auth, { cookies: jar }, res), (e: AuthError) => e.status === 403);
anna.banned = false;

// Logout widerruft und löscht; ohne Cookie gibt es 401 statt Absturz.
loginRoute(auth, anna, res);
const beforeLogout = jar[COOKIE]!;
logoutRoute(auth, { cookies: jar }, res);
assert.equal(jar[COOKIE], undefined);
assert.throws(() => auth.refresh(beforeLogout), AuthError);
assert.throws(() => refreshRoute(auth, { cookies: {} }, res), /Kein Refresh-Token/);

// Cookie-Optionen: none erzwingt Secure, clear hat alles außer maxAge.
const crossSite = refreshCookieOptions({ COOKIE_SAMESITE: 'none' });
assert.deepEqual(crossSite.set, { httpOnly: true, secure: true, sameSite: 'none', path: '/', maxAge: REFRESH_TTL_MS });
assert.deepEqual(crossSite.clear, { httpOnly: true, secure: true, sameSite: 'none', path: '/' });
assert.equal(refreshCookieOptions({}).set.secure, false);
assert.equal(refreshCookieOptions({ NODE_ENV: 'production' }).set.secure, true);

console.log('ok: Rotation, Wiederverwendung erkannt, Ablauf, Sperre, Logout, Cookie-Optionen');
