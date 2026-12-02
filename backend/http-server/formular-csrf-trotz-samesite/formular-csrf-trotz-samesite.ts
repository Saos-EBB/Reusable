/*
 * Formular-CSRF trotz SameSite=Lax schließen: nur JSON-Parser, Origin/Sec-Fetch-Site prüfen, Sitzungsschlüssel am Passwort
 * Wozu:      SameSite=Lax schützt nur vor fremden SITES. Eine Nachbar-Subdomain (shop.example.com neben
 *            blog.example.com, oder ein gehackter Kunden-Bereich unter derselben Domain) gilt als dieselbe Site:
 *            ein <form method=post> von dort schickt das Cookie mit. Drei kleine Riegel schließen das:
 *            - Nur der JSON-Parser ist global aktiv. Ein HTML-Formular kann kein application/json senden;
 *              JSON per fetch von fremdem Origin braucht einen CORS-Preflight, den der Server ablehnt.
 *            - Schreibende Requests mit fremdem Origin bzw. Sec-Fetch-Site ≠ same-origin werden mit 403 abgewiesen.
 *              Ohne beide Header (curl, Webhooks) ist es kein Browser, also auch kein CSRF.
 *            - Der Schlüssel, der das Admin-Cookie signiert, enthält das Admin-Passwort: Passwort ändern beendet
 *              alle Sitzungen, ohne Sitzungstabelle.
 * Ablauf:    1. App ohne globalen Body-Parser starten, nur express.json() global; urlencoded nur auf der einen
 *               Route, die wirklich ein Formular bekommt (hier: eine Test-Kasse).
 *            2. Middleware originGate(): GET/HEAD/OPTIONS durch; sonst Sec-Fetch-Site prüfen (same-origin oder none),
 *               fehlt der Header, den Origin gegen die Liste prüfen; fehlt auch der, durchlassen.
 *            3. x-powered-by aus (verrät Framework und lädt zu gezielten Scans ein).
 *            4. Admin-Login: Cookie = "<ablauf>.<HMAC(secret + passwort, ablauf)>".
 * Herkunft:  myWebLib: skeletons/s3-shop/backend/src/main.ts (bodyParser: false, Origin-Middleware),
 *            skeletons/s2-product/api/src/main.ts (useBodyParser('json'), urlencoded nur auf einer Route,
 *            x-powered-by), skeletons/s2-product/api/src/admin.controller.ts (Sec-Fetch-Site, Schlüssel am Passwort)
 * Braucht:   Node 22, npm-Paket express 4 oder 5 (+ @types/express für tsc). In NestJS dasselbe mit
 *            NestFactory.create(AppModule, { bodyParser: false }) und app.useBodyParser('json').
 * Starten:   npm i express && node formular-csrf-trotz-samesite.ts
 * Geprüft:   ja, am 2026-12-02 mit `node formular-csrf-trotz-samesite.ts` (Node 22.23, express 5) und
 *            tsc --noEmit --strict.
 *
 * Grenzen:
 * - Ersetzt kein CSRF-Token, wenn alte Browser ohne Sec-Fetch-Site UND ohne Origin bei POST unterstützt werden
 *   müssen (sehr alte Browser). Aktuelle Browser senden bei POST immer Origin.
 * - multipart/form-data (Upload) kann ein Formular senden. Routen mit eigenem Upload-Parser (multer) brauchen
 *   die Origin-Prüfung, der fehlende urlencoded-Parser schützt sie nicht.
 */
import assert from 'node:assert/strict';
import { createHmac, timingSafeEqual } from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';

const PUBLIC_ORIGIN = 'http://localhost:4200';            // im Projekt aus der Umgebung (PUBLIC_URL)
const ALLOWED_ORIGINS = new Set([PUBLIC_ORIGIN]);
const SESSION_SECRET = 'demo-secret-at-least-32-characters!!';   // aus der Umgebung
let adminPassword = 'correct horse battery staple';            // aus der Umgebung

/** Schreibende Requests nur von der eigenen Seite. Clients ohne Sec-Fetch-Site und Origin sind keine Browser. */
export function originGate(req: Request, res: Response, next: NextFunction): void {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const site = req.headers['sec-fetch-site'];
    const origin = req.headers.origin;
    // Sec-Fetch-Site setzt der Browser selbst, Seiten können ihn nicht fälschen. 'none' = Adresszeile/Lesezeichen.
    const ok = site !== undefined
        ? site === 'same-origin' || site === 'none'
        : origin === undefined || ALLOWED_ORIGINS.has(origin);
    if (!ok) {
        res.status(403).json({ statusCode: 403, message: 'Origin nicht erlaubt' });
        return;
    }
    next();
}

// Schlüssel = Secret + Passwort: Passwort ändern macht alle bisherigen Cookies ungültig.
const sign = (data: string) => createHmac('sha256', `${SESSION_SECRET}\n${adminPassword}`).update(data).digest('base64url');
const same = (a: string, b: string) => {
    // Beide Seiten auf gleiche Länge hashen, dann zeitkonstant vergleichen.
    const h = (s: string) => createHmac('sha256', 'cmp').update(s).digest();
    return timingSafeEqual(h(a), h(b));
};

function adminOnly(req: Request, res: Response, next: NextFunction): void {
    const raw = /(?:^|;\s*)admin=([^;]+)/.exec(req.headers.cookie ?? '')?.[1] ?? '';
    const [exp, sig] = raw.split('.');
    if (!exp || !sig || !same(sig, sign(exp)) || Number(exp) < Date.now()) {
        res.status(401).end();
        return;
    }
    next();
}

export function createApp() {
    const app = express();
    app.disable('x-powered-by');
    app.use(express.json({ limit: '100kb' }));          // NUR JSON global
    app.use(originGate);

    app.post('/api/admin/login', (req, res) => {
        if (typeof req.body?.password !== 'string' || !same(req.body.password, adminPassword)) {
            res.status(401).end();
            return;
        }
        const exp = String(Date.now() + 12 * 3600_000);
        res.cookie('admin', `${exp}.${sign(exp)}`, { httpOnly: true, sameSite: 'strict', path: '/api/admin' }).status(204).end();
    });
    app.post('/api/admin/orders/:id/ship', adminOnly, (req, res) => {
        // req.body ist hier nur befüllt, wenn der Request JSON war. Ein Formular kommt mit leerem Body an.
        res.json({ shipped: req.params.id, note: req.body?.note ?? null });
    });
    // Die eine Route mit Formular bekommt ihren eigenen Parser.
    app.post('/api/payment/fake', express.urlencoded({ extended: false }), (req, res) => {
        res.json({ form: req.body });
    });
    return app;
}

// ---- Demo -----------------------------------------------------------------------------------------------
if (import.meta.url === `file://${process.argv[1]}`) {
    const server = createApp().listen(0);
    await new Promise((r) => server.once('listening', r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const post = (path: string, headers: Record<string, string>, body?: string) =>
        fetch(base + path, { method: 'POST', headers, body });
    const json = { 'content-type': 'application/json' };

    // Login (gleicher Origin), Cookie mitnehmen.
    const login = await post('/api/admin/login', { ...json, 'sec-fetch-site': 'same-origin' }, JSON.stringify({ password: adminPassword }));
    assert.equal(login.status, 204);
    assert.equal(login.headers.get('x-powered-by'), null);
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;

    // Eigene Seite: geht.
    let r = await post('/api/admin/orders/7/ship', { ...json, cookie, 'sec-fetch-site': 'same-origin', origin: PUBLIC_ORIGIN }, '{"note":"ok"}');
    assert.deepEqual(await r.json(), { shipped: '7', note: 'ok' });

    // Formular von der Nachbar-Subdomain (same-site, Cookie wäre bei Lax dabei): 403.
    r = await post('/api/admin/orders/7/ship', { cookie, 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-site', origin: 'http://blog.localhost:4200' }, 'note=evil');
    assert.equal(r.status, 403);
    // Älterer Browser ohne Sec-Fetch-Site, aber mit fremdem Origin: 403.
    r = await post('/api/admin/orders/7/ship', { cookie, 'content-type': 'application/x-www-form-urlencoded', origin: 'http://blog.localhost:4200' }, 'note=evil');
    assert.equal(r.status, 403);
    // Kein Browser (curl, Webhook): durch die Origin-Prüfung, aber ein Formular-Body wird global nicht geparst.
    r = await post('/api/admin/orders/7/ship', { cookie, 'content-type': 'application/x-www-form-urlencoded' }, 'note=evil');
    assert.deepEqual(await r.json(), { shipped: '7', note: null });
    // Die eine Formular-Route parst urlencoded.
    r = await post('/api/payment/fake', { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin' }, 'session=abc');
    assert.deepEqual(await r.json(), { form: { session: 'abc' } });

    // Passwort ändern: das alte Cookie ist sofort tot.
    adminPassword = 'a new and different passphrase';
    r = await post('/api/admin/orders/7/ship', { ...json, cookie, 'sec-fetch-site': 'same-origin' }, '{}');
    assert.equal(r.status, 401);

    server.close();
    console.log('ok: fremde Formulare abgewiesen, nur JSON global, Passwortwechsel beendet Sitzungen');
}
