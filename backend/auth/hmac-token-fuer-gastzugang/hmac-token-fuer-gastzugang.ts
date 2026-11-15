/*
 * Signierter Link-Token für Zugriff ohne Konto
 *
 * Wozu:      Gäste (Bestellung ohne Konto) sollen genau EINE Ressource wieder aufrufen können, z. B. ihre
 *            Bestellung aus dem Link in der Bestätigungsmail. Statt ein Zufalls-Token pro Bestellung zu
 *            speichern, ist das Token ein HMAC der ID: der Server kann es jederzeit nachrechnen.
 * Ablauf:    1. token = HMAC-SHA256(key, "<zweck>:<id>"), base64url, gekürzt.
 *            2. Der Link in Mail und Rückleitung enthält `?token=…`; das Frontend schickt ihn bei API-Aufrufen
 *               im Header `X-Order-Token`.
 *            3. assertAccess(id, userId, token): Token passt ODER die Ressource gehört dem eingeloggten User.
 *               Sonst 404 (nicht 403).
 * Herkunft:  shop00: backend/src/modules/core/shop/shop-order-token.ts, shop-orders.service.ts (assertAccess),
 *            shop.controller.ts, backend/src/main.ts (CORS allowedHeaders), shop-order-token.spec.ts
 * Braucht:   nichts (node:crypto, geprüft mit Node 22.23).
 * Starten:   node hmac-token-fuer-gastzugang.ts
 * Geprüft:   ja, am 2026-11-15 mit `node hmac-token-fuer-gastzugang.ts` und
 *            `tsc --noEmit --strict --target es2022 --module nodenext --skipLibCheck --types node`
 *
 * Bewusste Eigenschaften:
 * - Kein Ablauf und kein Widerruf: wer den Link hat, sieht diese eine Bestellung, wie bei einer Mail mit der
 *   Bestellbestätigung. Widerruf ginge nur für alle zugleich (Schlüssel wechseln). Für Dinge, die ablaufen
 *   müssen (Passwort-Reset), ein Token mit Zeitstempel nehmen.
 * - Die ID muss schwer zu raten sein (UUID), sonst hilft das 404 unten wenig.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import assert from 'node:assert/strict';

function key(): string {
    const value = process.env.LINK_TOKEN_KEY;
    if (!value) throw new Error('LINK_TOKEN_KEY not set');
    return value;
}

export function orderToken(orderId: string): string {
    // Zweck-Präfix: Benutzt man denselben Schlüssel später für "invoice:<id>" oder "unsubscribe:<id>",
    // ergibt dieselbe ID dort ein anderes Token. Ohne Präfix wäre ein Bestell-Token auch dort gültig.
    // 32 base64url-Zeichen = 192 Bit, mehr als genug und der Link bleibt kurz.
    return createHmac('sha256', key()).update(`shop-order:${orderId}`).digest('base64url').slice(0, 32);
}

export function isOrderToken(orderId: string, token: string | null | undefined): boolean {
    if (!token) return false;
    const expected = Buffer.from(orderToken(orderId));
    const given = Buffer.from(token);
    // timingSafeEqual WIRFT bei ungleicher Länge, deshalb zuerst die Länge. Die Länge ist kein Geheimnis
    // (immer 32). Ein normales === würde über die Antwortzeit verraten, wie viele Zeichen schon stimmen.
    return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Link für Mails und für die Rückleitung nach der Zahlung. */
export function orderLink(orderId: string, baseUrl = 'http://localhost:3000'): string {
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
process.env.LINK_TOKEN_KEY = 'demo-key-not-for-production-0123456789';

const guestOrder = 'a3f1c2d4-0000-4000-8000-000000000001';
const annasOrder = 'a3f1c2d4-0000-4000-8000-000000000002';
const orders = new Map<string, Order>([
    [guestOrder, { id: guestOrder, userId: null, total: 2500 }],
    [annasOrder, { id: annasOrder, userId: 'anna', total: 990 }],
]);

const token = orderToken(guestOrder);
assert.equal(token.length, 32);
assert.equal(token, orderToken(guestOrder), 'gleiches Ergebnis bei jedem Aufruf, nichts gespeichert');
assert.ok(orderLink(guestOrder).endsWith(`/orders/${guestOrder}?token=${token}`));

// Gast mit Token sieht seine Bestellung, aber keine andere.
assert.equal(getOrder(orders, guestOrder, { 'x-order-token': token }, null).total, 2500);
assert.throws(() => getOrder(orders, annasOrder, { 'x-order-token': token }, null), NotFound);

// Ohne Token, falsches Token, zu kurzes Token (darf nicht werfen, nur ablehnen).
assert.throws(() => getOrder(orders, guestOrder, {}, null), NotFound);
assert.equal(isOrderToken(guestOrder, token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A')), false);
assert.equal(isOrderToken(guestOrder, 'short'), false);
assert.equal(isOrderToken(guestOrder, ''), false);

// Eingeloggt: eigene Bestellung ohne Token, fremde nicht. Unbekannte ID sieht genauso aus wie fremde.
assert.equal(getOrder(orders, annasOrder, {}, 'anna').total, 990);
assert.throws(() => getOrder(orders, annasOrder, {}, 'ben'), NotFound);
assert.throws(() => getOrder(orders, 'does-not-exist', {}, 'ben'), NotFound);

// Anderer Schlüssel → alle alten Links sind tot.
process.env.LINK_TOKEN_KEY = 'another-key';
assert.equal(isOrderToken(guestOrder, token), false);

console.log('ok: Token nachgerechnet, 404 für alles Fremde');
