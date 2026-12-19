/*
 * Extern ausgelöste Erstattungen mit dem eigenen Protokoll abgleichen
 *
 * Wozu:      Erstattungen entstehen über die eigene Anwendung und direkt im Dashboard des Zahlungsanbieters.
 *            Der Webhook (`charge.refunded`) meldet danach ALLE Erstattungen der Zahlung, auch die selbst
 *            ausgelösten. `applyExternal` verbucht davon nur die, die das eigene Protokoll noch nicht kennt.
 * Ablauf:    Eigene Erstattung (`refund`):
 *            1. Bestellung `FOR UPDATE` sperren, Rest prüfen.
 *            2. Anbieter aufrufen (Sperre bleibt gehalten), Refund-ID kommt zurück.
 *            3. Betrag buchen und Event `refunded` mit `refund_id` anhängen, Commit.
 *            Webhook (`applyExternal`):
 *            4. Bestellung `FOR UPDATE` sperren: wartet, falls Schritt 1-3 gerade läuft.
 *            5. Bekannte IDs aus dem Protokoll lesen (`data->>'refund_id'`), unbekannte herausfiltern.
 *            6. Jeden Betrag auf den offenen Rest kappen, buchen, je ein Event anhängen.
 *            7. Nach dem Commit je neuer Erstattung eine Stornorechnung in Auftrag geben.
 * Herkunft:  eigenes Projekt (privat): backend/src/modules/core/shop/shop-refund.service.ts (refund, applyExternal),
 *            backend/src/modules/core/payment/payment-events.ts (Zweig charge.refunded)
 * Braucht:   PostgreSQL (geprüft mit 16), pg 8 (`npm i pg`), Node 22. Im Original zusätzlich stripe, NestJS, TypeORM.
 * Starten:   createdb ref_demo && npm i pg && PGHOST=/var/run/postgresql PGUSER=$USER PGDATABASE=ref_demo \
 *            node externe-erstattungen-abgleichen.ts ; dropdb ref_demo
 * Geprüft:   ja, am 2026-11-15 mit node externe-erstattungen-abgleichen.ts gegen PostgreSQL 16 (eigene Datenbank,
 *            pg 8 im Temp-Ordner) und tsc --noEmit --strict; der Zahlungsanbieter ist eine Attrappe
 *
 * Woher die Liste kommt (Übersetzung des Stripe-Events, sinngemäß):
 *   case 'charge.refunded':
 *     const refunds = await stripe.refunds.list({ payment_intent: pi, limit: 100 });
 *     refunds.data.filter(r => r.status === 'succeeded' || r.status === 'pending')
 *                 .map(r => ({ id: r.id, amountCents: r.amount }))
 *   Das Event selbst trägt nur die Charge; die vollständige Liste wird nachgeschlagen. Fehlgeschlagene und
 *   abgebrochene Erstattungen zählen nicht.
 */

import assert from "node:assert/strict";
import pg from "pg";

type Tx = { query: pg.ClientBase["query"] };

async function transaction<T>(pool: pg.Pool, fn: (tx: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export type Refund = { id: string; amountCents: number };
export interface RefundGateway {
  refund(paymentId: string, amountCents: number, idempotencyKey: string): Promise<{ refundId: string }>;
}

// Erstatten geht nur, wenn abgebucht wurde.
const REFUNDABLE = ["approved", "partially_refunded"];

/** Eigene Erstattung. Das Event mit der refund_id ist das, woran der Webhook sie später erkennt. */
export async function refund(pool: pg.Pool, gateway: RefundGateway, orderId: number, amountCents: number): Promise<Refund> {
  return transaction(pool, async (tx) => {
    const { rows: [order] } = await tx.query(
      "SELECT status, total_cents, refunded_cents, payment_id FROM orders WHERE id = $1 FOR UPDATE", [orderId]);
    if (!order || !REFUNDABLE.includes(order.status)) throw new Error("nicht erstattbar");
    const left = order.total_cents - order.refunded_cents;
    if (amountCents > left) throw new Error(`höchstens ${left} offen`);

    // Der Aufruf beim Anbieter liegt INNERHALB der Sperre. Das hält eine DB-Verbindung für die Dauer eines
    // HTTP-Aufrufs fest (Timeout setzen!), verhindert aber, dass zwei Admins gleichzeitig erstatten und
    // dass der Webhook dazwischenkommt. Schlüssel aus dem Stand vorher: siehe Eintrag idempotency-keys.
    const { refundId } = await gateway.refund(order.payment_id, amountCents, `refund-${orderId}-${order.refunded_cents}-${amountCents}`);

    await tx.query("UPDATE orders SET refunded_cents = refunded_cents + $2, status = $3 WHERE id = $1",
      [orderId, amountCents, amountCents === left ? "refunded" : "partially_refunded"]);
    await tx.query("INSERT INTO order_events (order_id, type, data) VALUES ($1, 'refunded', $2)",
      [orderId, JSON.stringify({ refund_id: refundId, amount_cents: amountCents })]);
    return { id: refundId, amountCents };
  });
}

/** Webhook: alle Erstattungen der Zahlung. Gibt die neu verbuchten zurück. */
export async function applyExternal(
  pool: pg.Pool, orderId: number, refunds: Refund[], onCreditNote: (r: Refund) => Promise<void>,
): Promise<Refund[]> {
  const created = await transaction(pool, async (tx: Tx) => {
    // Der Webhook trifft oft ein, BEVOR die eigene Erstattung committet hat (der Anbieter ist schneller als
    // unser UPDATE). Die Zeilensperre lässt ihn warten, bis das Event mit der refund_id sichtbar ist.
    // Ohne sie: Event noch nicht da -> "unbekannt" -> dieselbe Erstattung zweimal gezählt.
    const { rows: [order] } = await tx.query(
      "SELECT status, total_cents, refunded_cents FROM orders WHERE id = $1 FOR UPDATE", [orderId]);
    // Unbekannt oder nie abgebucht: still nichts tun. Werfen hieße: der Anbieter stellt tagelang neu zu.
    if (!order || ![...REFUNDABLE, "refunded"].includes(order.status)) return [];

    const { rows } = await tx.query(
      "SELECT data->>'refund_id' AS id FROM order_events WHERE order_id = $1 AND type = 'refunded'", [orderId]);
    const known = new Set(rows.map((r: { id: string }) => r.id));

    let refunded: number = order.refunded_cents;
    const fresh: Refund[] = [];
    for (const r of refunds) {
      if (known.has(r.id)) continue;
      // Kappen statt scheitern: lieber etwas zu wenig verbuchen (und im Protokoll sehen) als den CHECK
      // `refunded_cents <= total_cents` reißen und den Webhook dauerhaft fehlschlagen lassen.
      const amount = Math.min(r.amountCents, order.total_cents - refunded);
      if (amount <= 0) continue;
      refunded += amount;
      fresh.push({ id: r.id, amountCents: amount });
    }
    if (!fresh.length) return []; // zweite Zustellung: nichts zu schreiben

    await tx.query("UPDATE orders SET refunded_cents = $2, status = $3 WHERE id = $1",
      [orderId, refunded, refunded >= order.total_cents ? "refunded" : "partially_refunded"]);
    for (const r of fresh) {
      await tx.query("INSERT INTO order_events (order_id, type, data) VALUES ($1, 'refunded', $2)",
        [orderId, JSON.stringify({ refund_id: r.id, amount_cents: r.amountCents, external: true })]);
    }
    return fresh;
  });
  // Folgeaktionen erst nach dem Commit: ein Job, der vor dem Commit startet, findet die Erstattung nicht;
  // und bei einem Rollback gäbe es eine Stornorechnung ohne Erstattung. Die Refund-ID im Auftrag macht
  // die Rechnung ihrerseits idempotent (UNIQUE auf der Rechnungstabelle).
  for (const r of created) await onCreditNote(r);
  return created;
}

// ---------------------------------------------------------------- Demo
const SCHEMA = `
  DROP TABLE IF EXISTS order_events, orders;
  CREATE TABLE orders (
    id integer PRIMARY KEY, status text NOT NULL, payment_id text,
    total_cents integer NOT NULL, refunded_cents integer NOT NULL DEFAULT 0,
    CHECK (refunded_cents BETWEEN 0 AND total_cents));
  CREATE TABLE order_events (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, order_id integer NOT NULL REFERENCES orders (id),
    type text NOT NULL, data jsonb NOT NULL DEFAULT '{}');
  -- Netz unter dem Seil: dieselbe Refund-ID nie zweimal pro Bestellung (Näheres in der .sql-Fassung).
  CREATE UNIQUE INDEX order_events_refund_once ON order_events (order_id, (data->>'refund_id')) WHERE type = 'refunded';
  INSERT INTO orders (id, status, payment_id, total_cents) VALUES (1, 'approved', 'pi_1', 5000), (2, 'pending', NULL, 3000);`;

async function demo(): Promise<void> {
  const pool = new pg.Pool(); // liest PGHOST, PGUSER, PGDATABASE
  try {
    await pool.query(SCHEMA);
    const notes: Refund[] = [];
    const creditNote = async (r: Refund) => { notes.push(r); };
    const order = async () => (await pool.query("SELECT status, refunded_cents FROM orders WHERE id = 1")).rows[0];

    // Der Anbieter "braucht" 300 ms. In dieser Zeit ist die Erstattung bei ihm schon angelegt, bei uns aber
    // noch nicht committet. Genau dann trifft der Webhook ein.
    let gatewayReached!: () => void;
    const inGateway = new Promise<void>((r) => { gatewayReached = r; });
    const gateway: RefundGateway = {
      async refund() {
        gatewayReached();
        await new Promise((r) => setTimeout(r, 300));
        return { refundId: "re_own_1" };
      },
    };

    const own = refund(pool, gateway, 1, 1000);
    await inGateway;
    const started = Date.now();
    // Webhook: die eigene (noch nicht committete) und eine aus dem Dashboard.
    const created = await applyExternal(pool, 1, [{ id: "re_own_1", amountCents: 1000 }, { id: "re_dash_1", amountCents: 1500 }], creditNote);
    const waited = Date.now() - started;
    await own;

    assert(waited >= 200, `Webhook hat an der Sperre gewartet (${waited} ms)`);
    assert.deepEqual(created, [{ id: "re_dash_1", amountCents: 1500 }], "die eigene wurde erkannt");
    assert.deepEqual(await order(), { status: "partially_refunded", refunded_cents: 2500 }); // nicht 3500
    assert.deepEqual(notes, created, "Stornorechnung nur für die externe (die eigene beauftragt refund() selbst)");

    // Derselbe Webhook noch einmal.
    assert.deepEqual(await applyExternal(pool, 1, [{ id: "re_own_1", amountCents: 1000 }, { id: "re_dash_1", amountCents: 1500 }], creditNote), []);

    // Zu hoher Betrag wird gekappt; danach ist nichts mehr offen.
    assert.deepEqual(await applyExternal(pool, 1, [{ id: "re_dash_2", amountCents: 9999 }], creditNote), [{ id: "re_dash_2", amountCents: 2500 }]);
    assert.deepEqual(await order(), { status: "refunded", refunded_cents: 5000 });
    assert.deepEqual(await applyExternal(pool, 1, [{ id: "re_dash_3", amountCents: 1 }], creditNote), []);

    // Nie abgebucht bzw. unbekannt: still ignoriert.
    assert.deepEqual(await applyExternal(pool, 2, [{ id: "re_x", amountCents: 1 }], creditNote), []);
    assert.deepEqual(await applyExternal(pool, 999, [{ id: "re_x", amountCents: 1 }], creditNote), []);
    assert.equal(notes.length, 2);
    console.log(`ok: Webhook wartete ${waited} ms auf die eigene Erstattung, verbucht nur Unbekanntes, kappt, ist idempotent`);
  } finally {
    await pool.query("DROP TABLE IF EXISTS order_events, orders");
    await pool.end();
  }
}

if (process.argv[1]?.endsWith("externe-erstattungen-abgleichen.ts")) {
  demo().catch((e) => { console.error(e); process.exit(1); });
}
