/*
 * Event-Handler, die doppelte und vertauschte Zustellung aushalten
 *
 * Wozu:      Ein Zahlungsanbieter stellt Webhooks "mindestens einmal" zu: nach einem Timeout oder Fehler noch
 *            einmal, manchmal gleichzeitig, und nicht in der Reihenfolge, in der die Dinge passiert sind. Der
 *            Handler darf deshalb nie annehmen, was vorher kam. Jeder Zweig sperrt die Bestellung, schaut auf
 *            ihren aktuellen Status und tut nur beim passenden Ausgangsstatus etwas. Beim zweiten Mal passiert nichts.
 * Ablauf:    1. Event ohne Bestell-ID oder mit unbekannter Bestellung: warnen und normal zurückkehren.
 *            2. Transaktion: `SELECT status … FOR UPDATE`, Status prüfen, ggf. ändern + Protokoll-Event schreiben.
 *               Die Transaktion gibt zurück, WAS passiert ist (alter Status bzw. null).
 *            3. Nach dem Commit: Mail/Alarm nur, wenn Schritt 2 einen echten Übergang gemeldet hat.
 *            3a. authorized: reservierter Betrag und Währung müssen zur Bestellung passen, sonst `held` + Alarm
 *               (manipulierter Checkout, Preisänderung zwischen Warenkorb und Kasse).
 *            4. Dinge mit eigener Anbieter-ID (Dispute): UNIQUE-Spalte + `ON CONFLICT DO NOTHING`.
 *            5. Nur bei technischen Fehlern werfen (DB weg): dann antwortet der Webhook 5xx und der Anbieter
 *               stellt später erneut zu.
 * Herkunft:  eigenes Projekt (privat): backend/src/modules/core/shop/shop-payment-events.service.ts,
 *            shop-intake.service.ts (onAuthorized), shop-cases.service.ts (openDispute)
 * Braucht:   PostgreSQL (geprüft mit 16), pg 8 (`npm i pg`), Node 22. Im Original zusätzlich NestJS, TypeORM, stripe.
 * Starten:   createdb ref_demo && npm i pg && PGHOST=/var/run/postgresql PGUSER=$USER PGDATABASE=ref_demo \
 *            node webhook-handler-duplikat-und-reihenfolge-tolerant.ts ; dropdb ref_demo
 * Geprüft:   ja, am 2026-11-15 mit node webhook-handler-duplikat-und-reihenfolge-tolerant.ts gegen PostgreSQL 16
 *            (eigene Datenbank, pg 8 im Temp-Ordner) und tsc --noEmit --strict. Der Betragsvergleich (2026-11-22)
 *            nur mit tsc, keine Datenbank in der Prüfumgebung.
 *
 * Die eine Unterscheidung, auf die es ankommt:
 *   werfen            = "konnte ich gerade nicht verarbeiten, bitte noch einmal schicken" (vorübergehend)
 *   still zurückkehren = "dazu gibt es dauerhaft nichts zu tun" (unbekannte Bestellung, schon erledigt, zu spät)
 *   Wer bei "unbekannt" wirft, bekommt dasselbe Event tagelang wieder, und der Anbieter schaltet den Endpunkt
 *   irgendwann ab. Wer bei "DB weg" still zurückkehrt, verliert das Event für immer.
 */

import assert from "node:assert/strict";
import pg from "pg";

export type PaymentEvent =
  // amount in der kleinsten Einheit (Cent), currency klein ("eur"), so wie der Anbieter sie meldet.
  | { type: "authorized"; orderId?: string; paymentId: string; amount: number; currency: string }
  | { type: "checkout_expired"; orderId?: string }
  | { type: "canceled"; orderId?: string }
  | { type: "dispute_opened"; orderId?: string; disputeId: string; reason: string };

/** Folgeaktionen außerhalb der Datenbank. Nicht rückholbar, deshalb erst nach dem Commit. */
export interface Notifier {
  mailReceived(orderId: string): Promise<void>;
  mailDeclined(orderId: string): Promise<void>;
  alert(kind: "dispute" | "amount_mismatch", orderId: string): Promise<void>;
}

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

export class PaymentEventHandler {
  private readonly pool: pg.Pool;
  private readonly notify: Notifier;
  private readonly warn: (message: string) => void;
  constructor(pool: pg.Pool, notify: Notifier, warn: (message: string) => void = console.warn) {
    this.pool = pool;
    this.notify = notify;
    this.warn = warn;
  }

  async handle(e: PaymentEvent): Promise<void> {
    if (!e.orderId) { this.warn(`Zahlungs-Event ${e.type} ohne orderId`); return; }
    switch (e.type) {
      case "authorized": {
        const moved = await this.authorize(e.orderId, e.paymentId, e.amount, e.currency);
        if (moved === "authorized") await this.notify.mailReceived(e.orderId);
        if (moved === "held") await this.notify.alert("amount_mismatch", e.orderId);
        return;
      }
      case "checkout_expired":
        // Kasse nie abgeschlossen. Nur `pending` schließen: kommt dieses Event verspätet zu einer Bestellung,
        // die inzwischen bezahlt ist, darf es nichts kaputtmachen.
        await this.close(e.orderId, ["pending"], "cancelled");
        return;
      case "canceled": {
        // Reservierung aufgehoben. Entweder haben wir das selbst ausgelöst (ablehnen: Status ist dann schon
        // `rejected` und steht nicht in der Liste -> nichts zu tun) oder der Anbieter nach Fristablauf.
        const was = await this.close(e.orderId, ["pending", "authorized", "held"], "expired");
        // Mail nur, wenn wirklich etwas Reserviertes verfallen ist, und nur beim ersten Mal.
        if (was === "authorized" || was === "held") await this.notify.mailDeclined(e.orderId);
        return;
      }
      case "dispute_opened": {
        const caseId = await this.openDispute(e.orderId, e.disputeId, e.reason);
        if (caseId !== null) await this.notify.alert("dispute", e.orderId);
        return;
      }
    }
  }

  /** pending -> authorized (oder held bei falschem Betrag). Nur der Aufruf, der den Übergang gemacht hat,
   *  bekommt den neuen Status; alle anderen null. */
  private authorize(orderId: string, paymentId: string, amount: number, currency: string): Promise<"authorized" | "held" | null> {
    return transaction(this.pool, async (tx) => {
      // FOR UPDATE: zwei gleichzeitige Zustellungen desselben Events lesen sonst beide `pending`,
      // schreiben beide und verschicken beide die Mail.
      const { rows: [o] } = await tx.query("SELECT status, total_cents, currency FROM orders WHERE id = $1 FOR UPDATE", [orderId]);
      if (!o) { this.warn(`Reservierung für unbekannte Bestellung ${orderId}`); return null; }
      if (o.status !== "pending") return null; // Duplikat oder zu spät (Bestellung schon geschlossen)
      // Reserviert ist, was der Anbieter meldet, nicht was wir verlangt haben. 1 Cent statt 100 € darf die
      // Bestellung nicht freischalten. Abweichung → held: ein Mensch schaut drauf, nichts wird versandt.
      const matches = Number(o.total_cents) === amount && String(o.currency).toLowerCase() === currency.toLowerCase();
      const next = matches ? "authorized" : "held";
      await tx.query("UPDATE orders SET status = $3, payment_id = $2 WHERE id = $1", [orderId, paymentId, next]);
      await tx.query("INSERT INTO order_events (order_id, type, data) VALUES ($1, $2, $3)", [
        orderId, matches ? "authorized" : "amount_mismatch", JSON.stringify({ payment_id: paymentId, amount, currency }),
      ]);
      if (!matches) this.warn(`Betrag passt nicht: ${orderId} erwartet ${o.total_cents} ${o.currency}, reserviert ${amount} ${currency}`);
      return next;
    });
  }

  /** Schließt aus einem der `from`-Status. Liefert den ALTEN Status, oder null wenn nichts zu tun war. */
  private close(orderId: string, from: string[], to: "cancelled" | "expired"): Promise<string | null> {
    return transaction(this.pool, async (tx) => {
      const { rows: [o] } = await tx.query("SELECT status FROM orders WHERE id = $1 FOR UPDATE", [orderId]);
      if (!o || !from.includes(o.status)) return null;
      // `pending` wird immer `cancelled`, egal welches Event schließt: es war nie Geld reserviert.
      // Das fängt die vertauschte Reihenfolge ab (canceled vor checkout_expired oder umgekehrt).
      const target = o.status === "pending" ? "cancelled" : to;
      await tx.query("UPDATE orders SET status = $2 WHERE id = $1", [orderId, target]);
      await tx.query("INSERT INTO order_events (order_id, type, data) VALUES ($1, $2, $3)", [orderId, target, JSON.stringify({ by: "provider" })]);
      return o.status as string;
    });
  }

  /** Genau ein Fall pro Dispute-ID. Liefert die ID des neuen Falls oder null. */
  private async openDispute(orderId: string, disputeId: string, reason: string): Promise<number | null> {
    // Im Original: erst `SELECT … WHERE dispute_id`, dann INSERT. Zwischen beiden kann die zweite Zustellung
    // einfügen; dann rettet nur der UNIQUE-Fehler (500, erneute Zustellung, dann "gibt es schon").
    // Ein einziges INSERT … ON CONFLICT DO NOTHING hat diese Lücke nicht.
    const { rows } = await this.pool.query(
      `INSERT INTO cases (order_id, dispute_id, reason)
       SELECT $1, $2, $3 WHERE EXISTS (SELECT 1 FROM orders WHERE id = $1)
       ON CONFLICT (dispute_id) DO NOTHING RETURNING id`,
      [orderId, disputeId, reason.slice(0, 30)],
    );
    return rows[0]?.id ?? null;
  }
}

// ---------------------------------------------------------------- Demo
const SCHEMA = `
  DROP TABLE IF EXISTS cases, order_events, orders;
  CREATE TABLE orders (id text PRIMARY KEY, status text NOT NULL DEFAULT 'pending', payment_id text,
                       total_cents integer NOT NULL DEFAULT 4990, currency text NOT NULL DEFAULT 'eur');
  CREATE TABLE order_events (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, order_id text NOT NULL REFERENCES orders (id),
                             type text NOT NULL, data jsonb NOT NULL DEFAULT '{}');
  CREATE TABLE cases (id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, order_id text NOT NULL REFERENCES orders (id),
                      dispute_id text UNIQUE, reason text NOT NULL);
  INSERT INTO orders (id) VALUES ('o1'), ('o2'), ('o3'), ('o4'), ('o5');`;

async function demo(): Promise<void> {
  const pool = new pg.Pool(); // liest PGHOST, PGUSER, PGDATABASE
  const sent: string[] = [];
  const warnings: string[] = [];
  const notify: Notifier = {
    async mailReceived(id) { sent.push(`received ${id}`); },
    async mailDeclined(id) { sent.push(`declined ${id}`); },
    async alert(kind, id) { sent.push(`${kind} ${id}`); },
  };
  const handler = new PaymentEventHandler(pool, notify, (m) => warnings.push(m));
  const status = async (id: string) => (await pool.query("SELECT status FROM orders WHERE id = $1", [id])).rows[0].status;

  try {
    await pool.query(SCHEMA);

    // 1. Dasselbe Event fünfmal GLEICHZEITIG: ein Übergang, eine Mail, ein Protokoll-Event.
    const paid = { amount: 4990, currency: "eur" };
    const authorized: PaymentEvent = { type: "authorized", orderId: "o1", paymentId: "pi_1", ...paid };
    await Promise.all(Array.from({ length: 5 }, () => handler.handle(authorized)));
    assert.equal(await status("o1"), "authorized");
    assert.deepEqual(sent, ["received o1"]);

    // 2. Reservierung verfällt, Event kommt zweimal: eine Absage-Mail.
    await handler.handle({ type: "canceled", orderId: "o1" });
    await handler.handle({ type: "canceled", orderId: "o1" });
    assert.equal(await status("o1"), "expired");
    assert.deepEqual(sent, ["received o1", "declined o1"]);

    // 3. Vertauscht: canceled vor authorized. pending -> cancelled, ohne Mail (es war nie etwas reserviert);
    //    das verspätete authorized belebt die Bestellung nicht wieder.
    await handler.handle({ type: "canceled", orderId: "o2" });
    await handler.handle({ type: "authorized", orderId: "o2", paymentId: "pi_2", ...paid });
    assert.equal(await status("o2"), "cancelled");

    // 4. Verspätetes checkout_expired trifft eine schon reservierte Bestellung: bleibt reserviert.
    await handler.handle({ type: "authorized", orderId: "o3", paymentId: "pi_3", ...paid });
    await handler.handle({ type: "checkout_expired", orderId: "o3" });
    assert.equal(await status("o3"), "authorized");

    // 5. Selbst abgelehnt (Status schon gesetzt), danach meldet der Anbieter canceled: nichts zu tun.
    await pool.query("UPDATE orders SET status = 'rejected' WHERE id = 'o4'");
    await handler.handle({ type: "canceled", orderId: "o4" });
    assert.equal(await status("o4"), "rejected");

    // 6. Dispute dreimal gleichzeitig: ein Fall, ein Alarm.
    const dispute: PaymentEvent = { type: "dispute_opened", orderId: "o3", disputeId: "dp_1", reason: "fraudulent" };
    await Promise.all([handler.handle(dispute), handler.handle(dispute), handler.handle(dispute)]);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM cases")).rows[0].n, 1);

    // 7. Unbekannt oder ohne ID: Warnung, KEIN Fehler.
    await handler.handle({ type: "authorized", orderId: "o99", paymentId: "pi_x", ...paid });
    await handler.handle({ type: "canceled" });
    await handler.handle({ type: "dispute_opened", orderId: "o99", disputeId: "dp_9", reason: "x" });
    assert.equal(warnings.length, 2);

    // 7a. Falscher Betrag reserviert: held statt authorized, Alarm statt Bestätigungsmail.
    await handler.handle({ type: "authorized", orderId: "o5", paymentId: "pi_5", amount: 1, currency: "eur" });
    assert.equal(await status("o5"), "held");
    assert.equal(warnings.length, 3);

    assert.deepEqual(sent, ["received o1", "declined o1", "received o3", "dispute o3", "amount_mismatch o5"]);
    const { rows } = await pool.query("SELECT order_id || ':' || type AS e FROM order_events ORDER BY id");
    assert.deepEqual(rows.map((r) => r.e), ["o1:authorized", "o1:expired", "o2:cancelled", "o3:authorized", "o5:amount_mismatch"]);

    // 8. Technischer Fehler wird NICHT geschluckt (-> 5xx -> erneute Zustellung).
    await pool.query("ALTER TABLE orders RENAME TO orders_gone");
    await assert.rejects(handler.handle(authorized));
    await pool.query("ALTER TABLE orders_gone RENAME TO orders");
    console.log("ok: gleichzeitige Duplikate, vertauschte und verspätete Events ändern nichts; Mails nur beim echten Übergang");
  } finally {
    await pool.query("DROP TABLE IF EXISTS cases, order_events, orders, orders_gone");
    await pool.end();
  }
}

if (process.argv[1]?.endsWith("webhook-handler-duplikat-und-reihenfolge-tolerant.ts")) {
  demo().catch((e) => { console.error(e); process.exit(1); });
}
