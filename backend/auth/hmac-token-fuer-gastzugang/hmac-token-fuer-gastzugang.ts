/*
 * Signierter Link-Token für Zugriff ohne Konto
 *
 * Wozu:      Gäste (Bestellung ohne Konto) sollen genau EINE Ressource wieder aufrufen können, z. B. ihre
 *            Bestellung aus dem Link in der Bestätigungsmail. Statt ein Zufalls-Token pro Bestellung zu
 *            speichern, ist das Token ein HMAC der ID: der Server kann es jederzeit nachrechnen.
 * Ablauf:    1. token = "<ablauf>.<mac>", mac = HMAC-SHA256(key, "<zweck>:<id>:<ablauf>"), base64url, gekürzt.
 *               Der Ablauf (Unix-Sekunden, base36) steht im Token selbst, gespeichert wird weiterhin nichts.
 *            2. Der Link in Mail und Rückleitung enthält `?token=…`; das Frontend schickt ihn bei API-Aufrufen
 *               im Header `X-Order-Token`.
 *            3. assertAccess(id, userId, token): Token passt ODER die Ressource gehört dem eingeloggten User.
 *               Sonst 404 (nicht 403).
 * Herkunft:  eigenes Projekt (privat): backend/src/modules/core/shop/shop-order-token.ts, shop-orders.service.ts (assertAccess),
 *            shop.controller.ts, backend/src/main.ts (CORS allowedHeaders), shop-order-token.spec.ts
 * Braucht:   nichts (node:crypto, geprüft mit Node 22.23).
 * Starten:   node hmac-token-fuer-gastzugang.ts
 * Geprüft:   ja, am 2026-11-22 mit `node hmac-token-fuer-gastzugang.ts` und
 *            `tsc --noEmit --strict --target es2022 --module nodenext --skipLibCheck --types node`
 *
 * Bewusste Eigenschaften:
 * - Ablauf nach TOKEN_DAYS (90 Tage), danach geht es nur noch mit Konto oder neuem Link. Kein Widerruf
 *   einzelner Links: das ginge nur für alle zugleich (Schlüssel wechseln). Für Passwort-Reset u. ä. ein
 *   kurzes, gespeichertes Einmal-Token nehmen.
 * - Die ID muss schwer zu raten sein (UUID), sonst hilft das 404 unten wenig.
 * - Das Token steht in der URL: Browser-Verlauf, Proxy-Logs und der Referer-Header an fremde Ressourcen
 *   (Bilder, Analytics) auf der Bestellseite. Darum: die Seite mit `Referrer-Policy: no-referrer` ausliefern,
 *   das Frontend liest das Token einmal, merkt es sich (sessionStorage) und entfernt es per
 *   history.replaceState aus der Adresszeile; Server-Logs ohne Query-String schreiben.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import assert from 'node:assert/strict';

export const TOKEN_DAYS = 90;

function key(): string {
    const value = process.env.LINK_TOKEN_KEY;
    if (!value || value.length < 32) throw new Error('LINK_TOKEN_KEY fehlt oder ist kürzer als 32 Zeichen');
    return value;
}

function mac(orderId: string, exp: number): string {
    // Zweck-Präfix: Benutzt man denselben Schlüssel später für "invoice:<id>" oder "unsubscribe:<id>",
    // ergibt dieselbe ID dort ein anderes Token. Ohne Präfix wäre ein Bestell-Token auch dort gültig.
    // Der Ablauf gehört in den MAC, sonst verlängert jeder seinen Link durch Ändern der Zahl.
    // 32 base64url-Zeichen = 192 Bit, mehr als genug und der Link bleibt kurz.
    return createHmac('sha256', key()).update(`shop-order:${orderId}:${exp}`).digest('base64url').slice(0, 32);
}

export function orderToken(orderId: string, now = Date.now()): string {
    const exp = Math.floor(now / 1000) + TOKEN_DAYS * 86400;
    return `${exp.toString(36)}.${mac(orderId, exp)}`;
}

export function isOrderToken(orderId: string, token: string | null | undefined, now = Date.now()): boolean {
    const match = /^([0-9a-z]{1,10})\.(.+)$/.exec(token ?? '');
    if (!match) return false;
    const exp = parseInt(match[1], 36);
    if (exp * 1000 < now) return false; // abgelaufen
    const expected = Buffer.from(mac(orderId, exp));
    const given = Buffer.from(match[2]);
    // timingSafeEqual WIRFT bei ungleicher Länge, deshalb zuerst die Länge. Die Länge ist kein Geheimnis
    // (immer 32). Ein normales === würde über die Antwortzeit verraten, wie viele Zeichen schon stimmen.
    return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Link für Mails und für die Rückleitung nach der Zahlung. */
export function orderLink(orderId: string, baseUrl = 'http://localhost:3000'): string {
    // Die Seite dahinter mit `Referrer-Policy: no-referrer` ausliefern (siehe Kopf).
    return `${baseUrl}/orders/${orderId}?token=${orderToken(orderId)}`;
}

// ---- Zugriffsprüfung ------------------------------------------------------------------------------------
export class NotFound extends Error {
    readonly status = 404;
}

type Order = { id: string; userId: string | null; total: number }; // userId null = Gastbestellung

/**
 * Token aus dem Link ODER eigenes Konto. Sonst 404 statt 403: ein 403 würde bestätigen, dass es die
 * Bestellnummer gibt, und man könnte fremde IDs abklopfen.
 */
export function assertAccess(orders: Map<string, Order>, orderId: string, userId: string | null, token: string | null): void {
    if (isOrderToken(orderId, token)) return;
    // SQL im Projekt: SELECT 1 FROM shop_orders WHERE id = $1 AND user_id = $2
    if (userId && orders.get(orderId)?.userId === userId) return;
    throw new NotFound('Bestellung nicht gefunden');
}

/**
 * So sieht die Route aus (Controller). Die Prüfung sitzt HIER und nicht im Service darunter: der Service
 * lädt nur noch nach ID. Jede neue Käufer-Route muss assertAccess also selbst aufrufen.
 *
 * Zwei Dinge außerhalb dieser Datei, die man leicht vergisst:
 * - CORS: eigene Header müssen erlaubt sein, sonst scheitert schon der Preflight im Browser:
 *     app.enableCors({ origin, credentials: true, allowedHeaders: ['Content-Type', 'Authorization', 'X-Order-Token'] })
 * - Die Route braucht einen Guard, der ein Login ZULÄSST, aber nicht verlangt (OptionalJwtGuard).
 */
export function getOrder(orders: Map<string, Order>, orderId: string, headers: Record<string, string | undefined>, userId: string | null): Order {
    assertAccess(orders, orderId, userId, headers['x-order-token'] ?? null);
    const order = orders.get(orderId);
    if (!order) throw new NotFound('Bestellung nicht gefunden'); // gültiges Token für eine gelöschte Bestellung
    return order;
}

// ---- Demo -----------------------------------------------------------------------------------------------
process.env.LINK_TOKEN_KEY = randomBytes(32).toString('base64url'); // Demo; im Projekt aus der Umgebung

const guestOrder = 'a3f1c2d4-0000-4000-8000-000000000001';
const annasOrder = 'a3f1c2d4-0000-4000-8000-000000000002';
const orders = new Map<string, Order>([
    [guestOrder, { id: guestOrder, userId: null, total: 2500 }],
    [annasOrder, { id: annasOrder, userId: 'anna', total: 990 }],
]);

const now = Date.now();
const token = orderToken(guestOrder, now);
assert.equal(token, orderToken(guestOrder, now), 'gleiches Ergebnis bei gleicher Zeit, nichts gespeichert');
assert.ok(orderLink(guestOrder).endsWith(`/orders/${guestOrder}?token=${token}`));

// Gast mit Token sieht seine Bestellung, aber keine andere.
assert.equal(getOrder(orders, guestOrder, { 'x-order-token': token }, null).total, 2500);
assert.throws(() => getOrder(orders, annasOrder, { 'x-order-token': token }, null), NotFound);

// Ohne Token, falsches Token, zu kurzes Token (darf nicht werfen, nur ablehnen).
assert.throws(() => getOrder(orders, guestOrder, {}, null), NotFound);
assert.equal(isOrderToken(guestOrder, token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A')), false);
assert.equal(isOrderToken(guestOrder, 'short'), false);
assert.equal(isOrderToken(guestOrder, ''), false);

// Ablauf: nach TOKEN_DAYS ungültig; eine geänderte Ablaufzahl passt nicht mehr zum MAC.
assert.equal(isOrderToken(guestOrder, token, now + (TOKEN_DAYS + 1) * 86400_000), false);
const [exp, sig] = token.split('.');
assert.equal(isOrderToken(guestOrder, `${(parseInt(exp, 36) + 86400 * 365).toString(36)}.${sig}`), false);

// Eingeloggt: eigene Bestellung ohne Token, fremde nicht. Unbekannte ID sieht genauso aus wie fremde.
assert.equal(getOrder(orders, annasOrder, {}, 'anna').total, 990);
assert.throws(() => getOrder(orders, annasOrder, {}, 'ben'), NotFound);
assert.throws(() => getOrder(orders, 'does-not-exist', {}, 'ben'), NotFound);

// Anderer Schlüssel → alle alten Links sind tot.
process.env.LINK_TOKEN_KEY = randomBytes(32).toString('base64url');
assert.equal(isOrderToken(guestOrder, token), false);

console.log('ok: Token nachgerechnet, läuft ab, 404 für alles Fremde');
