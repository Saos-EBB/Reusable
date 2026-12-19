/*
 * FOR UPDATE über den externen Aufruf halten und Fehler außerhalb protokollieren
 * Wozu:      Zwei Admins erstatten gleichzeitig dieselbe Bestellung. Ohne Sperre lesen beide "30 € offen",
 *            beide rufen den Zahlungsdienst auf und zusammen fließt mehr zurück als bezahlt wurde.
 *            Die Zeilensperre bleibt deshalb über den externen Aufruf hinweg bestehen. Schlägt der Aufruf
 *            fehl, soll das trotzdem im Protokoll stehen, obwohl die Transaktion zurückrollt.
 * Ablauf:    1. BEGIN, Bestellzeile mit SELECT ... FOR UPDATE sperren (der zweite Admin wartet hier).
 *            2. Offenen Betrag prüfen (Fachfehler werfen, Transaktion rollt zurück, nichts passiert).
 *            3. Zahlungsdienst aufrufen, mit Idempotenz-Schlüssel aus dem Stand VOR der Erstattung.
 *               Fehler des Dienstes in eine eigene Fehlerklasse (PaymentFailed) verpacken.
 *            4. Neuen Stand und Protokollzeile schreiben, COMMIT.
 *            5. Im catch außerhalb: war es PaymentFailed, Fehlerzeile über eine EIGENE Verbindung schreiben.
 * Herkunft:  eigenes Projekt (privat): backend/src/modules/core/shop/shop-refund.service.ts (refund), Spec shop-refund.service.spec.ts
 * Braucht:   PostgreSQL (geprüft mit 16), Node 22, npm-Paket pg 8 (+ @types/pg für tsc). Der Zahlungsdienst
 *            ist hier eine Attrappe (im Original Stripe).
 * Starten:   npm i pg && createdb ref_demo && PGDATABASE=ref_demo node zeilensperre-ueber-externen-aufruf.ts
 * Geprüft:   ja, am 2026-11-15 mit node zeilensperre-ueber-externen-aufruf.ts (PostgreSQL 16, pg 8.23) und tsc --noEmit --strict
 *
 * Bewusster Kompromiss: Während des HTTP-Aufrufs ist eine DB-Verbindung belegt und die Zeile gesperrt.
 * Bei seltenen Admin-Aktionen ist das in Ordnung. Bei hohem Durchsatz oder langsamen Diensten lieber
 * "reservieren (Status pending) → commit → Aufruf → zweite Transaktion bestätigt". Auf jeden Fall dem
 * externen Aufruf ein Timeout geben, sonst hängt die Sperre so lange wie der Dienst.
 */
import assert from 'node:assert/strict';
import { Pool } from 'pg';

const pool = new Pool({ max: 5 });   // Verbindung über PG*-Umgebungsvariablen

/** Fachfehler: nichts wurde versucht, kein Protokolleintrag nötig. */
class RefundRejected extends Error {}

/**
 * Markiert "der externe Dienst hat abgelehnt". Nur daran erkennt der äußere catch, dass er
 * protokollieren muss. Ausgeschriebenes Feld statt `constructor(readonly cause)`: Node führt .ts nur
 * mit entfernten Typen aus und kennt keine Parameter-Properties.
 */
class PaymentFailed extends Error {
    readonly original: unknown;
    constructor(original: unknown) {
        super('payment failed');
        this.original = original;
    }
}

/** Schnittstelle zum Zahlungsdienst. Der Schlüssel macht eine Wiederholung beim Dienst wirkungslos. */
type RefundGateway = (paymentRef: string, amountCents: number, idempotencyKey: string) => Promise<{ refundId: string }>;

async function refund(orderId: number, adminId: number, amountCents: number, gateway: RefundGateway) {
    // Hinweis für die Fassung mit Transaktions-Callback (`dataSource.transaction(async (m) => ...)`):
    // Wer dort ein Ergebnis aus der Closure herausreichen will, nimmt ein Objekt (`const out = { refundId: null }`)
    // statt `let`. TypeScript verfolgt Zuweisungen in Closures nicht und hält die let-Variable danach für null.
    const tx = await pool.connect();
    try {
        await tx.query('BEGIN');
        // Die Sperre gilt bis COMMIT/ROLLBACK, also auch während des externen Aufrufs unten.
        const { rows: [order] } = await tx.query(
            'SELECT total_cents, refunded_cents, payment_ref FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
        if (!order) throw new RefundRejected('order not found');
        const left = order.total_cents - order.refunded_cents;
        if (amountCents <= 0 || amountCents > left) throw new RefundRejected(`at most ${left} cents are open`);

        let refundId: string;
        try {
            // Schlüssel hängt am Stand vorher: Stürzt der Prozess nach dem Aufruf, aber vor dem COMMIT ab,
            // trifft die Wiederholung denselben Schlüssel und der Dienst erstattet nicht noch einmal.
            ({ refundId } = await gateway(order.payment_ref, amountCents,
                `refund-${orderId}-${order.refunded_cents}-${amountCents}`));
        } catch (err) {
            throw new PaymentFailed(err);
        }

        const status = amountCents === left ? 'refunded' : 'partially_refunded';
        await tx.query('UPDATE orders SET refunded_cents = refunded_cents + $2, status = $3 WHERE id = $1',
            [orderId, amountCents, status]);
        await tx.query(`INSERT INTO order_events (order_id, actor_id, type, data) VALUES ($1, $2, 'refunded', $3)`,
            [orderId, adminId, JSON.stringify({ amount_cents: amountCents, refund_id: refundId })]);
        await tx.query('COMMIT');
        return { status, refundId };
    } catch (err) {
        await tx.query('ROLLBACK');
        if (!(err instanceof PaymentFailed)) throw err;
        const message = err.original instanceof Error ? err.original.message : 'unknown';
        // Über den Pool, nicht über tx: Ein Insert in der Transaktion wäre mit dem ROLLBACK verschwunden.
        // Genau die Fehler, die man später sucht, stünden dann nirgends.
        await pool.query(`INSERT INTO order_events (order_id, actor_id, type, data) VALUES ($1, $2, 'payment_error', $3)`,
            [orderId, adminId, JSON.stringify({ action: 'refund', message })]);
        throw new Error(`payment service: ${message} (nothing refunded)`);
    } finally {
        tx.release();
    }
}

// ---------------------------------------------------------------- Demo
async function main() {
    await pool.query(`
        DROP TABLE IF EXISTS order_events, orders;
        CREATE TABLE orders (
            id             int PRIMARY KEY,
            total_cents    int NOT NULL,
            refunded_cents int NOT NULL DEFAULT 0 CHECK (refunded_cents BETWEEN 0 AND total_cents),
            status         text NOT NULL DEFAULT 'paid',
            payment_ref    text NOT NULL
        );
        CREATE TABLE order_events (
            id bigserial PRIMARY KEY, order_id int NOT NULL REFERENCES orders, actor_id int,
            type text NOT NULL, data jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
        );
        INSERT INTO orders (id, total_cents, payment_ref) VALUES (1, 5000, 'pay_demo_1'), (2, 5000, 'pay_demo_2');
    `);

    // Attrappe: zählt Aufrufe und braucht etwas Zeit, damit sich die beiden Admins wirklich überlappen.
    const calls: string[] = [];
    const slowGateway: RefundGateway = async (_ref, _amount, key) => {
        await new Promise((r) => setTimeout(r, 150));
        calls.push(key);
        return { refundId: `re_${calls.length}` };
    };

    // 1. Zwei Admins erstatten gleichzeitig je 30 € von 50 €. Genau einer darf durchkommen.
    const results = await Promise.allSettled([refund(1, 10, 3000, slowGateway), refund(1, 11, 3000, slowGateway)]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    const loser = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    assert.ok(loser.reason instanceof RefundRejected);          // sah nach dem Warten nur noch 20 € offen
    assert.equal(calls.length, 1);                              // der Dienst wurde nur einmal aufgerufen
    assert.deepEqual(calls, ['refund-1-0-3000']);
    const { rows: [o1] } = await pool.query('SELECT refunded_cents, status FROM orders WHERE id = 1');
    assert.deepEqual(o1, { refunded_cents: 3000, status: 'partially_refunded' });

    // 2. Der Rest geht noch und schließt die Bestellung ab.
    assert.equal((await refund(1, 10, 2000, slowGateway)).status, 'refunded');

    // 3. Der Dienst lehnt ab: Stand unverändert, aber die Fehlerzeile hat den Rollback überlebt.
    const failing: RefundGateway = async () => { throw new Error('card network down'); };
    await assert.rejects(refund(2, 10, 1000, failing), /card network down/);
    const { rows: [o2] } = await pool.query('SELECT refunded_cents, status FROM orders WHERE id = 2');
    assert.deepEqual(o2, { refunded_cents: 0, status: 'paid' });
    const { rows: events } = await pool.query(`SELECT type, data->>'message' AS message FROM order_events WHERE order_id = 2`);
    assert.deepEqual(events, [{ type: 'payment_error', message: 'card network down' }]);

    console.log('zeilensperre: alle Prüfungen bestanden');
}

main().catch((err) => { console.error(err); process.exitCode = 1; }).finally(() => pool.end());
