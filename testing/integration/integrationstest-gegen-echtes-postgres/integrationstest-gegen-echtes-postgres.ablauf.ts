/*
 * Integrationstest gegen echtes Postgres, Variante: ganzer Ablauf mit echten Services
 *
 * Wozu:      Services, die SQL direkt absetzen, lassen sich mit gemockter DB nicht sinnvoll prüfen:
 *            Tippfehler im SQL, verletzte CHECK-Constraints und falsche Statusübergänge fallen erst
 *            an einer echten Datenbank auf. Dieser Test verdrahtet die echten Services von Hand und
 *            spielt einen Bestellweg durch. Ersetzt wird nur, was die Anwendung verlässt
 *            (Zahlungsanbieter, Mail).
 * Ablauf:    1. Schalter: ohne IT_DB wird die ganze Suite übersprungen, der normale Testlauf bleibt grün.
 *            2. before: Verbindung öffnen, Services mit echten Abhängigkeiten und Attrappen für
 *               die Außengrenzen bauen, Stammdaten anlegen.
 *            3. Tests rufen die Services wie die Anwendung auf und prüfen danach die Tabellen
 *               und die gemerkten Aufrufe der Attrappen.
 *            4. after: Verbindung schließen (sonst beendet sich der Prozess nicht).
 * Herkunft:  eigenes Projekt (privat): backend/src/modules/core/shop/shop.integration.spec.ts (dort mit Jest und TypeORM-DataSource)
 * Braucht:   PostgreSQL (geprüft mit 16), pg 8.23, Node 22. Das Schema legt das Skript
 *            integrationstest-gegen-echtes-postgres.sh im selben Ordner an.
 * Starten:   ./integrationstest-gegen-echtes-postgres.sh
 *            (einzeln: IT_DB=<frische DB mit Schema> node --test integrationstest-gegen-echtes-postgres.ablauf.ts)
 * Geprüft:   ja, am 2026-11-16 mit ./integrationstest-gegen-echtes-postgres.sh; ohne IT_DB: übersprungen
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

const DB = process.env.IT_DB;
// Der Schalter. Bei Jest: `const run = DB ? describe : describe.skip; run('…', () => {…})`.
// Wichtig ist, dass ohne DB auch `before` nicht läuft, also kein Verbindungsversuch.
const run = DB ? describe : describe.skip;

// ------------------------------------------------ echte Services (gekürzt)

interface PaymentGateway {
  capture(ref: string): Promise<void>;
  cancel(ref: string): Promise<void>;
}
interface Mailer {
  orderConfirmed(to: string, orderId: number): Promise<void>;
}

class OrderService {
  // Felder ausgeschrieben statt `constructor(private db …)`: Node führt .ts nur aus, wenn sich
  // die Typen einfach wegstreichen lassen, und Parameter-Properties erzeugen Code.
  private db: pg.Pool;
  private payments: PaymentGateway;
  private mailer: Mailer;
  constructor(db: pg.Pool, payments: PaymentGateway, mailer: Mailer) {
    this.db = db;
    this.payments = payments;
    this.mailer = mailer;
  }

  async checkout(productId: number, buyerEmail: string): Promise<number> {
    const { rows } = await this.db.query(
      `INSERT INTO orders (product_id, buyer_email) VALUES ($1, $2) RETURNING id`, [productId, buyerEmail]);
    await this.event(rows[0].id, 'created');
    return rows[0].id;
  }

  // Kommt vom Webhook des Zahlungsanbieters. Der stellt auch doppelt zu.
  async onPaymentAuthorized(orderId: number, paymentRef: string): Promise<void> {
    const client = await this.db.connect();
    try {
      await client.query('BEGIN');
      // Übergang im SQL bewacht: nur wer die Zeile noch als 'pending' vorfindet, macht weiter.
      const claimed = await client.query(
        `UPDATE orders SET status = 'approved', payment_ref = $2
          WHERE id = $1 AND status = 'pending' RETURNING product_id, buyer_email`, [orderId, paymentRef]);
      if (claimed.rowCount === 0) { await client.query('ROLLBACK'); return; } // Duplikat: nichts tun
      const { product_id, buyer_email } = claimed.rows[0];
      const stock = await client.query(
        `UPDATE products SET stock = stock - 1
          WHERE id = $1 AND (stock IS NULL OR stock > 0) RETURNING id`, [product_id]);
      if (stock.rowCount === 0) {
        await client.query(
          `UPDATE orders SET status = 'rejected', reject_reason = 'out_of_stock' WHERE id = $1`, [orderId]);
        await client.query(`INSERT INTO order_events (order_id, type) VALUES ($1, 'rejected')`, [orderId]);
        await client.query('COMMIT');
        await this.payments.cancel(paymentRef);
        return;
      }
      await client.query(`INSERT INTO order_events (order_id, type) VALUES ($1, 'approved')`, [orderId]);
      await client.query('COMMIT');
      await this.payments.capture(paymentRef);
      await this.mailer.orderConfirmed(buyer_email, orderId);
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }

  async reject(orderId: number, reason: string | null): Promise<void> {
    await this.db.query(
      `UPDATE orders SET status = 'rejected', reject_reason = $2 WHERE id = $1 AND status = 'pending'`,
      [orderId, reason]);
  }

  private event(orderId: number, type: string) {
    return this.db.query(`INSERT INTO order_events (order_id, type) VALUES ($1, $2)`, [orderId, type]);
  }
}

// ----------------------------------------------------------------------- Test

run('order flow (real Postgres)', () => {
  let db: pg.Pool;
  let orders: OrderService;
  const products: Record<string, number> = {};

  // Attrappen für die Außengrenzen. Sie merken sich Aufrufe als lesbare Strings: das ergibt
  // Assertions wie `deepEqual(calls, ['capture pay_1'])`, die auch die Reihenfolge prüfen.
  const payments = {
    calls: [] as string[],
    capture: async (ref: string) => { payments.calls.push(`capture ${ref}`); },
    cancel: async (ref: string) => { payments.calls.push(`cancel ${ref}`); },
  };
  const mailer = {
    sent: [] as string[],
    orderConfirmed: async (to: string, orderId: number) => { mailer.sent.push(`${to} #${orderId}`); },
  };

  const order = async (id: number) => (await db.query('SELECT * FROM orders WHERE id = $1', [id])).rows[0];
  const eventTypes = async (id: number) =>
    (await db.query('SELECT type FROM order_events WHERE order_id = $1 ORDER BY id', [id])).rows.map((r) => r.type);
  const stockOf = async (id: number) => (await db.query('SELECT stock FROM products WHERE id = $1', [id])).rows[0].stock;

  before(async () => {
    db = new pg.Pool({ database: DB }); // Host, Port, Benutzer kommen aus den PG*-Variablen
    orders = new OrderService(db, payments, mailer); // Verdrahtung von Hand, kein DI-Container nötig
    for (const [key, title, stock] of [['hat', 'Hat', null], ['scarf', 'Scarf', 1]] as const) {
      const { rows } = await db.query(
        'INSERT INTO products (title, stock) VALUES ($1, $2) RETURNING id', [title, stock]);
      products[key] = rows[0].id;
    }
  });
  after(async () => { await db?.end(); });

  // Die Tests bauen aufeinander auf (gleiche DB, Bestand sinkt). Das ist hier Absicht: geprüft wird
  // ein Ablauf. Dafür müssen sie in dieser Reihenfolge und nicht parallel laufen.
  it('approves a paid order once, even if the event arrives twice', async () => {
    const id = await orders.checkout(products.scarf!, 'kim@example.com');
    assert.equal((await order(id)).status, 'pending');

    await orders.onPaymentAuthorized(id, 'pay_1');
    await orders.onPaymentAuthorized(id, 'pay_1'); // doppelte Zustellung

    assert.equal((await order(id)).status, 'approved');
    assert.equal(await stockOf(products.scarf!), 0);
    assert.deepEqual(payments.calls, ['capture pay_1']);
    assert.deepEqual(await eventTypes(id), ['created', 'approved']);
    assert.deepEqual(mailer.sent, [`kim@example.com #${id}`]);
  });

  it('rejects and releases the payment when stock is gone', async () => {
    const id = await orders.checkout(products.scarf!, 'alex@example.com');
    await orders.onPaymentAuthorized(id, 'pay_2');

    const o = await order(id);
    assert.deepEqual([o.status, o.reject_reason], ['rejected', 'out_of_stock']);
    assert.equal(await stockOf(products.scarf!), 0); // nicht unter 0
    assert.equal(payments.calls.at(-1), 'cancel pay_2');
    assert.equal(mailer.sent.length, 1); // keine Bestätigung
  });

  it('lets the database enforce "reject needs a reason"', async () => {
    const id = await orders.checkout(products.hat!, 'kim@example.com');
    // Genau solche Fehler findet nur dieser Test: mit gemockter DB wäre der Aufruf „erfolgreich".
    await assert.rejects(orders.reject(id, null), /reject_needs_reason/);
    assert.equal((await order(id)).status, 'pending');
  });
});
