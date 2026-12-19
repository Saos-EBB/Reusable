/*
 * JWT im httpOnly-Cookie, ohne cookie-parser
 *
 * Wozu:      Liegt das Login-Token im localStorage, kann jedes eingeschleuste Script es lesen und wegschicken (XSS).
 *            Im httpOnly-Cookie kommt kein Script heran; der Browser schickt es von selbst mit. Das Frontend
 *            bekommt nur Anzeige-Daten ({ id, role, name }) und fragt beim Laden `/auth/me`, ob das Cookie noch gilt.
 * Ablauf:    1. POST /auth/login prüft die Zugangsdaten, setzt das Token als Cookie
 *               (HttpOnly, SameSite=Lax, Secure standardmäßig; nur COOKIE_INSECURE_DEV=1 lässt es für lokales http weg) und antwortet nur mit { user }.
 *            2. Jeder geschützte Request: Token aus `Authorization: Bearer …` (Skripte, Tests) ODER aus dem Cookie.
 *            3. GET /auth/me → { user } oder 401; das Frontend räumt bei 401 seinen gemerkten User weg.
 *            4. POST /auth/logout löscht das Cookie mit DENSELBEN Optionen wie beim Setzen.
 *            5. Öffentliche Routen mit Extras für Eingeloggte: ungültiges Token zählt wie "kein Login".
 * Herkunft:  eigenes Projekt (privat): backend/src/common/auth/session-cookie.ts, backend/src/modules/auth/auth.controller.ts,
 *            backend/src/common/guards/jwt-verify.helper.ts, jwt.guard.ts, optional-jwt.guard.ts,
 *            backend/src/modules/shop-alerts/shop-alerts.gateway.ts, session-cookie.spec.ts, docs/deploy.md
 * Braucht:   nichts (node:http, node:crypto; geprüft mit Node 22.23). Im Projekt: express (res.cookie) und
 *            @nestjs/jwt. Hier baut serializeCookie() den Header selbst und ein kleines HS256-Token ersetzt
 *            die JWT-Bibliothek, damit die Datei allein läuft. In echt eine JWT-Bibliothek nehmen.
 * Starten:   node httponly-session-cookie.ts
 * Geprüft:   ja, am 2026-11-22 mit `node httponly-session-cookie.ts` (echter HTTP-Server auf localhost) und
 *            `tsc --noEmit --strict --target es2022 --module esnext --moduleResolution bundler --skipLibCheck --types node` (Befehl am 2026-12-03 korrigiert: mit nodenext scheitert await auf oberster Ebene, TS1309)
 *
 * Was außerhalb dieser Datei stimmen muss:
 * - API und Frontend müssen same-site sein (shop.example.com + api.example.com ist ok, verschiedene
 *   Domains nicht). Sonst schickt der Browser ein Lax-Cookie bei fetch() nicht mit.
 * - CORS: `credentials: true` und eine konkrete Origin (kein `*`); im Frontend `fetch(url, { credentials: 'include' })`.
 * - SameSite=Lax ist der CSRF-Schutz: fremde Seiten können keine POSTs mit dem Cookie auslösen.
 *   Deshalb dürfen GET-Routen nichts verändern.
 * - WebSocket: der Handshake trägt dasselbe Cookie. socket.io: readCookie(client.handshake.headers.cookie).
 * - Logout löscht nur das Cookie; ein kopiertes Token gilt bis exp weiter (hier 7 Tage). Für Sperren,
 *   gelöschte Konten und "überall abmelden" im Guard zusätzlich die Banliste prüfen
 *   (backend/auth/jwt-guard-redis-user-cache-banliste) oder kurze Tokens mit Refresh-Rotation nehmen.
 * - JWT_SECRET ist Pflicht (mindestens 32 Zeichen); fehlt es, wirft die erste Signatur statt still mit
 *   leerem Schlüssel zu signieren.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import assert from 'node:assert/strict';

export const SESSION_COOKIE = 'app_session';
export const SESSION_MAX_AGE_S = 7 * 24 * 3600; // gleich lang wie die Laufzeit des Tokens

// ---- Cookie setzen und löschen --------------------------------------------------------------------------

/** Secure ist STANDARD. Nur wer ausdrücklich COOKIE_INSECURE_DEV=1 setzt (lokale Entwicklung über http), bekommt
 *  das Cookie ohne Secure. Früher hing es an APP_URL: fehlte die Variable oder war sie vertippt, ging das
 *  Session-Cookie in Produktion ohne Secure raus, ohne Warnung. (Chrome und Firefox nehmen Secure-Cookies
 *  auch auf http://localhost an; für andere Browser oder eine Dev-Domain über http den Schalter setzen.) */
function secure(): boolean {
    return process.env.COOKIE_INSECURE_DEV !== '1';
}

function serializeCookie(value: string, maxAgeS: number): string {
    // Entspricht express: res.cookie(name, value, { httpOnly: true, secure, sameSite: 'lax', path: '/', maxAge })
    // Achtung Einheit: express rechnet maxAge in MILLIsekunden, der Header Max-Age in Sekunden.
    return `${SESSION_COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeS}${secure() ? '; Secure' : ''}`;
}

export function setSessionCookie(res: ServerResponse, token: string): void {
    res.setHeader('Set-Cookie', serializeCookie(token, SESSION_MAX_AGE_S));
}

/** Löschen = dasselbe Cookie mit Max-Age=0. Name, Path (und Domain) müssen exakt passen, sonst legt der
 *  Browser ein zweites Cookie an und das alte bleibt. Bei express: clearCookie mit denselben Optionen. */
export function clearSessionCookie(res: ServerResponse): void {
    res.setHeader('Set-Cookie', serializeCookie('', 0));
}

// ---- Cookie lesen ---------------------------------------------------------------------------------------

/** Ein Cookie aus dem Header lesen, ohne cookie-parser als Abhängigkeit. */
export function readCookie(header: string | undefined, name: string = SESSION_COOKIE): string | null {
    if (!header) return null;
    for (const part of header.split(';')) {
        const i = part.indexOf('='); // nur am ersten '=' trennen, der Wert darf '=' enthalten (base64)
        // Name EXAKT vergleichen. Mit includes()/endsWith() würde "xapp_session=…" oder
        // "app_session_old=…" als unser Cookie durchgehen.
        if (i > 0 && part.slice(0, i).trim() === name) {
            try {
                return decodeURIComponent(part.slice(i + 1).trim());
            } catch {
                return null; // kaputte %-Kodierung: wie kein Cookie, nicht 500
            }
        }
    }
    return null;
}

/** Bearer-Header zuerst (curl, Tests, andere Dienste), sonst das Cookie (Browser). */
export function tokenFromRequest(req: IncomingMessage): string | null {
    const auth = req.headers.authorization;
    if (auth?.startsWith('Bearer ')) return auth.slice(7);
    return readCookie(req.headers.cookie);
}

// ---- Token (Platzhalter für die JWT-Bibliothek) ---------------------------------------------------------
type Payload = { sub: string; role: string; exp: number };
const b64 = (v: string) => Buffer.from(v).toString('base64url');
function jwtSecret(): string {
    const secret = process.env.JWT_SECRET;
    // Mit leerem Secret kann jeder gültige Tokens bauen. Darum kein Ersatzwert, sondern Abbruch.
    if (!secret || secret.length < 32) throw new Error('JWT_SECRET fehlt oder ist kürzer als 32 Zeichen');
    return secret;
}
const mac = (data: string) => createHmac('sha256', jwtSecret()).update(data).digest('base64url');

function signToken(claims: { sub: string; role: string }): string {
    const body = `${b64('{"alg":"HS256","typ":"JWT"}')}.${b64(JSON.stringify({ ...claims, exp: Math.floor(Date.now() / 1000) + SESSION_MAX_AGE_S }))}`;
    return `${body}.${mac(body)}`;
}

function verifyToken(token: string): Payload {
    const [head, body, signature] = token.split('.');
    const expected = Buffer.from(mac(`${head}.${body}`));
    const given = Buffer.from(signature ?? '');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new Error('bad signature');
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString()) as Payload;
    // typeof: ohne exp wäre `undefined < jetzt` false, das Token liefe nie ab.
    if (typeof payload.exp !== 'number' || payload.exp < Date.now() / 1000) throw new Error('expired');
    return payload;
}

// ---- Guards ---------------------------------------------------------------------------------------------
class Unauthorized extends Error {}

/** Wie JwtGuard: ohne gültiges Token kein Zutritt. */
function requireUser(req: IncomingMessage): Payload {
    const token = tokenFromRequest(req);
    if (!token) throw new Unauthorized('Kein Token vorhanden');
    try {
        return verifyToken(token);
    } catch {
        throw new Unauthorized('Token ungültig oder abgelaufen');
    }
}

/** Wie OptionalJwtGuard: für öffentliche Routen, die mit Login mehr zeigen. Ein abgelaufenes Cookie darf
 *  die öffentliche Seite nicht mit 401 kaputt machen, also zählt alles Ungültige wie "ohne Login". */
function optionalUser(req: IncomingMessage): Payload | null {
    try {
        return requireUser(req);
    } catch {
        return null;
    }
}

// ---- Routen ---------------------------------------------------------------------------------------------
const USERS = [{ id: 'u1', role: 'admin', name: 'Anna', email: 'anna@example.com', password: 'demo-password' }];

const MAX_JSON_BYTES = 1024 * 1024; // 1 MB wie readJsonBody im Schwestersnippet node-http-server-ohne-framework
class BodyTooLarge extends Error {}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
    // Als Bytes sammeln und erst am Ende dekodieren: `raw += chunk` zerreißt Umlaute an Chunk-Grenzen.
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
        size += (chunk as Buffer).length;
        if (size > MAX_JSON_BYTES) throw new BodyTooLarge('Body zu groß');
        chunks.push(chunk as Buffer);
    }
    const raw = Buffer.concat(chunks).toString('utf8');
    return raw ? JSON.parse(raw) : {};
}

const app = createServer(async (req, res) => {
    const send = (status: number, body?: unknown) => {
        res.statusCode = status;
        res.setHeader('Content-Type', 'application/json');
        res.end(body === undefined ? '' : JSON.stringify(body));
    };
    try {
        const route = `${req.method} ${req.url}`;
        if (route === 'POST /auth/login') {
            const { email, password } = await readJson(req);
            // (Passwortprüfung hier nur angedeutet; echt: Hash-Vergleich, siehe scrypt-/bcrypt-Eintrag.)
            const user = USERS.find((u) => u.email === email && u.password === password);
            if (!user) return send(401, { message: 'E-Mail oder Passwort stimmt nicht' });
            setSessionCookie(res, signToken({ sub: user.id, role: user.role }));
            // Das Token steht NICHT im Body. Das Frontend merkt sich nur das hier, zur Anzeige.
            return send(200, { user: { id: user.id, role: user.role, name: user.name } });
        }
        if (route === 'GET /auth/me') {
            const { sub } = requireUser(req);
            // User inzwischen gelöscht: wie kein Login (401), nicht 500. Hier gehört auch die Banliste hin.
            const user = USERS.find((u) => u.id === sub);
            if (!user) throw new Unauthorized('User existiert nicht mehr');
            return send(200, { user: { id: user.id, role: user.role, name: user.name } });
        }
        if (route === 'POST /auth/logout') {
            clearSessionCookie(res);
            return send(204);
        }
        if (route === 'GET /products') {
            const user = optionalUser(req);
            return send(200, { items: ['scarf'], canReview: user !== null });
        }
        send(404);
    } catch (err) {
        send(err instanceof Unauthorized ? 401 : err instanceof BodyTooLarge ? 413 : 500, { message: (err as Error).message });
    }
});

// ---- Demo -----------------------------------------------------------------------------------------------
process.env.COOKIE_INSECURE_DEV = '1'; // nur für diese Demo über http; ohne den Schalter ist Secure immer an
// readCookie: exakter Name, erstes '=', kaputte Kodierung
assert.equal(readCookie('theme=dark; app_session=abc.def=; x=1'), 'abc.def=');
assert.equal(readCookie('xapp_session=evil; app_session_old=evil'), null);
assert.equal(readCookie('app_session=%E0%A4%A'), null);
assert.equal(readCookie(undefined), null);

delete process.env.JWT_SECRET;
assert.throws(() => signToken({ sub: 'u1', role: 'admin' }), /JWT_SECRET fehlt/);
process.env.JWT_SECRET = randomBytes(32).toString('hex'); // Demo; im Projekt aus der Umgebung
await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve));
const address = app.address();
assert.ok(address && typeof address === 'object');
const base = `http://127.0.0.1:${address.port}`;
const json = { 'Content-Type': 'application/json' };

assert.equal((await fetch(`${base}/auth/me`)).status, 401);

const bad = await fetch(`${base}/auth/login`, { method: 'POST', headers: json, body: JSON.stringify({ email: 'anna@example.com', password: 'x' }) });
assert.equal(bad.status, 401);
assert.equal(bad.headers.get('set-cookie'), null);

const login = await fetch(`${base}/auth/login`, { method: 'POST', headers: json, body: JSON.stringify({ email: 'anna@example.com', password: 'demo-password' }) });
const setCookie = login.headers.get('set-cookie')!;
assert.match(setCookie, /^app_session=[^;]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=604800$/); // ohne Secure: nur wegen COOKIE_INSECURE_DEV=1
assert.deepEqual(await login.json(), { user: { id: 'u1', role: 'admin', name: 'Anna' } }); // kein Token im Body
const cookie = setCookie.split(';')[0]; // das schickt der Browser zurück

// Cookie und Bearer führen zum selben Ergebnis.
assert.equal((await fetch(`${base}/auth/me`, { headers: { cookie } })).status, 200);
const token = decodeURIComponent(cookie.split('=')[1]);
assert.equal((await fetch(`${base}/auth/me`, { headers: { authorization: `Bearer ${token}` } })).status, 200);

// Öffentliche Route: mit Login mehr, mit kaputtem Cookie wie ohne Login (kein 401).
assert.equal((await (await fetch(`${base}/products`, { headers: { cookie } })).json()).canReview, true);
const broken = await fetch(`${base}/products`, { headers: { cookie: 'app_session=garbage' } });
assert.deepEqual([broken.status, (await broken.json()).canReview], [200, false]);
assert.equal((await fetch(`${base}/auth/me`, { headers: { cookie: 'app_session=garbage' } })).status, 401);

// Logout löscht mit denselben Attributen.
const logout = await fetch(`${base}/auth/logout`, { method: 'POST', headers: { cookie } });
assert.equal(logout.headers.get('set-cookie'), 'app_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');

// Ohne den Dev-Schalter ist Secure an, auch wenn APP_URL fehlt oder http ist (früher: kein Secure).
delete process.env.COOKIE_INSECURE_DEV;
delete process.env.APP_URL;
const https = await fetch(`${base}/auth/login`, { method: 'POST', headers: json, body: JSON.stringify({ email: 'anna@example.com', password: 'demo-password' }) });
assert.ok(https.headers.get('set-cookie')!.endsWith('; Secure'));

// Zu großer Body: 413 statt unbegrenztem Einlesen.
const huge = await fetch(`${base}/auth/login`, { method: 'POST', headers: json, body: '{"email":"' + 'x'.repeat(1024 * 1024 + 1) + '"}' });
assert.equal(huge.status, 413);

app.close();
console.log('ok: Login setzt httpOnly-Cookie, /auth/me, Bearer, optionaler Guard, Logout');
