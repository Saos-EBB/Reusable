/*
 * Nachfass-Cron für Fristen: Überlappschutz und "nur einmal" per SQL
 *
 * Wozu:      Ein Job läuft jede Minute und sorgt dafür, dass keine Frist verpasst wird: kurz vor Ablauf
 *            einmal erinnern, nach Ablauf die Reservierung beim Zahlungsanbieter aufheben und die
 *            Bestellung verfallen lassen, überfällige Fälle wiederholt melden. Er darf sich nicht selbst
 *            überholen und bei jedem Lauf dieselben Zeilen sehen, ohne etwas doppelt auszulösen.
 * Ablauf:    1. run(): läuft schon ein Lauf, sofort zurück. Flag setzen, im finally zurücksetzen.
 *            2. remindDecisions(): INSERT … SELECT … WHERE NOT EXISTS … RETURNING. Der Protokoll-Eintrag
 *               ist der Merker, RETURNING liefert die IDs für den Alarm.
 *            3. expireHeld(): höchstens BATCH fällige Bestellungen. Erst externer Dienst, dann bedingtes
 *               UPDATE (WHERE status = 'held'). Externer Fehler: Bestellung bleibt, Fehler einmal ins Protokoll.
 *            4. alertOverdueCases(): UPDATE … SET last_alert_at = now() WHERE <Intervall je Priorität
 *               abgelaufen> RETURNING. Das UPDATE ist die Drossel.
 * Herkunft:  eigenes Projekt (privat): backend/src/modules/core/shop/shop-follow-up.service.ts (+ .spec.ts);
 *            YourBrand: backend/src/modules/core/shop/shop-follow-up.service.ts
 * Braucht:   pg 8.x (npm i pg), PostgreSQL 13+. Im Original löst @nestjs/schedule den Lauf aus
 *            (@Cron(EVERY_MINUTE)); hier reicht setInterval, siehe Ende der Datei.
 * Starten:   createdb ref_demo && PGDATABASE=ref_demo node nachfass-cron-ohne-doppelte-aktionen.ts
 *            (Verbindung über die PG*-Variablen; ist $USER leer, zusätzlich PGUSER und ggf. PGHOST setzen)
 * Geprüft:   ja, am 2026-11-15 mit PGUSER=root PGHOST=/var/run/postgresql PGDATABASE=ref_10_backend_nachfass
 *            node nachfass-cron-ohne-doppelte-aktionen.ts (pg 8.23, PostgreSQL 16) und tsc --noEmit --strict
 *
 * Fallstricke:
 * - Der externe Dienst kann länger brauchen als eine Minute. Ohne das Flag stapeln sich die Läufe.
 *   Das Flag im finally zurücksetzen, sonst steht der Cron nach dem ersten Fehler für immer.
 * - Das Flag lebt im Speicher: es schützt nur bei EINER Instanz. Bei mehreren braucht es eine gemeinsame
 *   Sperre (YourBrand: Redis-Lock mit Ablaufzeit um den ganzen Lauf; Alternative: pg_try_advisory_lock).
 *   Die SQL-Bedingungen unten halten aber auch ohne Sperre: schlimmstenfalls macht ein Lauf nichts.
 * - Ein Fehler in einem Schritt darf den Prozess nicht beenden: fangen und loggen, nächste Minute neu.
 * - Pro Lauf nur ein begrenzter Stapel. Der Rest kommt in der nächsten Minute; so bleibt ein Lauf kurz.
 * - Die Benachrichtigung passiert nach dem Commit. Stürzt der Prozess dazwischen ab, fehlt sie
 *   (der Merker steht schon). Für Alarme ist das vertretbar, für Pflichtmails wäre es eine Outbox-Tabelle.
 * - Die SQL-Anweisungen einzeln erklärt und geprüft: nachfass-cron-ohne-doppelte-aktionen.sql.
 */
import assert from 'node:assert/strict';
import pg from 'pg';

const EXPIRE_BATCH = 2; // im Original 20

interface PaymentProvider { cancel(paymentRef: string, idempotencyKey: string): Promise<void> }
interface Alerts { send(kind: 'decide_soon' | 'expired' | 'case_overdue', id: string): Promise<void> }

export class FollowUpJob {
  private running = false;
  private readonly db: pg.Pool;
  private readonly payments: PaymentProvider;
  private readonly alerts: Alerts;

  constructor(db: pg.Pool, payments: PaymentProvider, alerts: Alerts) {
    this.db = db;
    this.payments = payments;
    this.alerts = alerts;
  }

  // Wird jede Minute aufgerufen. Gibt zurück, ob der Lauf stattgefunden hat (nur für die Demo).
  async run(): Promise<boolean> {
    if (this.running) return false;
    this.running = true;
    try {
      await this.remindDecisions();
      await this.expireHeld();
      await this.alertOverdueCases();
    } catch (err) {
      console.error(`Nachfass-Lauf: ${(err as Error).message}`);
    } finally {
      this.running = false;
    }
    return true;
  }

  // Einmal pro Bestellung. Kein "schon erinnert"-Feld nötig: das Protokoll merkt es sich.
  async remindDecisions(): Promise<void> {
    const { rows } = await this.db.query<{ order_id: string }>(
      `INSERT INTO order_events (order_id, type)
       SELECT o.id, 'reminder' FROM orders o
        WHERE o.status = 'held' AND o.decide_by > now() AND o.decide_by <= now() + interval '30 minutes'
          AND NOT EXISTS (SELECT 1 FROM order_events e WHERE e.order_id = o.id AND e.type = 'reminder')
       RETURNING order_id`);
    for (const r of rows) await this.alerts.send('decide_soon', r.order_id);
  }

  async expireHeld(): Promise<void> {
    const { rows: due } = await this.db.query<{ id: string; payment_ref: string | null }>(
      `SELECT id, payment_ref FROM orders
        WHERE status = 'held' AND decide_by <= now() ORDER BY decide_by LIMIT $1`, [EXPIRE_BATCH]);
    for (const o of due) {
      if (o.payment_ref) {
        try {
          // Fester Idempotenz-Schlüssel: der zweite Versuch in der nächsten Minute storniert nicht doppelt.
          await this.payments.cancel(o.payment_ref, `expire-${o.id}`);
        } catch (err) {
          // Bleibt 'held', nächste Minute nochmal. Im Protokoll steht der Fehler nur einmal.
          await this.db.query(
            `INSERT INTO order_events (order_id, type, data)
             SELECT $1, 'provider_error', $2::jsonb
              WHERE NOT EXISTS (SELECT 1 FROM order_events
                                 WHERE order_id = $1 AND type = 'provider_error' AND data->>'action' = 'expire')`,
            [o.id, JSON.stringify({ action: 'expire', message: (err as Error).message })]);
          continue;
        }
      }
      // Zwischen SELECT und hier kann ein Mensch entschieden haben. Dann trifft das UPDATE 0 Zeilen.
      const expired = await this.db.query(
        `WITH updated AS (UPDATE orders SET status = 'expired' WHERE id = $1 AND status = 'held' RETURNING id)
         INSERT INTO order_events (order_id, type) SELECT id, 'expired' FROM updated RETURNING order_id`, [o.id]);
      if (expired.rowCount) await this.alerts.send('expired', o.id);
    }
  }

  // Nur Fälle, bei denen das Team dran ist. last_alert_at verhindert Dauerfeuer.
  async alertOverdueCases(): Promise<void> {
    const { rows } = await this.db.query<{ id: string }>(
      `UPDATE cases SET last_alert_at = now()
        WHERE status = 'open' AND due_at < now()
          AND (last_alert_at IS NULL OR last_alert_at < now() -
               CASE priority WHEN 'urgent' THEN interval '30 minutes' WHEN 'high' THEN interval '2 hours' ELSE interval '4 hours' END)
        RETURNING id`);
    for (const c of rows) await this.alerts.send('case_overdue', c.id);
  }
}

// So wird der Job im Dienst gestartet (ohne Framework):
//   const job = new FollowUpJob(pool, payments, alerts);
//   setInterval(() => void job.run(), 60_000);

// --- Demo -------------------------------------------------------------------------------------

const SCHEMA_SQL = `
  DROP SCHEMA IF EXISTS followup_demo CASCADE;
  CREATE SCHEMA followup_demo;
  CREATE TABLE orders (id text PRIMARY KEY, status text NOT NULL, decide_by timestamptz NOT NULL, payment_ref text);
  CREATE INDEX idx_orders_held ON orders (decide_by) WHERE status = 'held';
  CREATE TABLE order_events (id bigserial PRIMARY KEY, order_id text NOT NULL REFERENCES orders(id), type text NOT NULL,
                             data jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now());
  CREATE TABLE cases (id text PRIMARY KEY, status text NOT NULL, priority text NOT NULL, due_at timestamptz NOT NULL, last_alert_at timestamptz);
  INSERT INTO orders VALUES
    ('soon',    'held', now() + interval '20 minutes', 'pay_1'),
    ('later',   'held', now() + interval '3 hours',    'pay_2'),
    ('late-1',  'held', now() - interval '3 minutes',  'pay_3'),
    ('late-2',  'held', now() - interval '2 minutes',  'pay_broken'),
    ('late-3',  'held', now() - interval '1 minute',   NULL);
  INSERT INTO cases VALUES
    ('urgent-case', 'open', 'urgent', now() - interval '1 hour', now() - interval '40 minutes'),
    ('normal-case', 'open', 'normal', now() - interval '1 hour', now() - interval '40 minutes');
`;

async function demo(): Promise<void> {
  const pool = new pg.Pool({ options: '-c search_path=followup_demo' });
  await pool.query(SCHEMA_SQL);
  const count = async (where: string) => Number((await pool.query(`SELECT count(*) AS n FROM order_events WHERE ${where}`)).rows[0].n);
  const statusOf = async (id: string) => (await pool.query('SELECT status FROM orders WHERE id = $1', [id])).rows[0].status;

  const sent: string[] = [];
  const alerts: Alerts = { async send(kind, id) { sent.push(`${kind}:${id}`); } };
  let providerDown = true;
  let slow: Promise<void> | null = null; // lässt den Anbieter hängen, um die Überlappung zu zeigen
  const payments: PaymentProvider = {
    async cancel(ref) {
      if (slow) await slow;
      if (ref === 'pay_broken' && providerDown) throw new Error('Anbieter antwortet nicht');
    },
  };
  const job = new FollowUpJob(pool, payments, alerts);

  // Lauf 1, während der Anbieter hängt: ein zweiter Aufruf kehrt sofort zurück.
  let release!: () => void;
  slow = new Promise((r) => { release = r; });
  const first = job.run();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(await job.run(), false, 'überlappender Lauf wird übersprungen');
  release(); slow = null;
  assert.equal(await first, true);

  assert.deepEqual(sent.sort(), ['case_overdue:urgent-case', 'decide_soon:soon', 'expired:late-1'].sort());
  assert.equal(await statusOf('late-1'), 'expired');
  assert.equal(await statusOf('late-2'), 'held', 'Anbieter-Fehler: Bestellung bleibt im Zustand');
  assert.equal(await statusOf('late-3'), 'held', 'Batch-Limit: kommt im nächsten Lauf');

  // Lauf 2: nichts doppelt, der Rest des Stapels kommt dran, der Fehler steht weiter nur einmal da.
  sent.length = 0;
  await job.run();
  assert.deepEqual(sent, ['expired:late-3'], 'keine zweite Erinnerung, kein zweiter Fall-Alarm');
  assert.equal(await count(`type = 'provider_error'`), 1);
  assert.equal(await count(`type = 'reminder'`), 1);

  // Ein Mensch entscheidet, bevor der Anbieter wieder geht: der Cron überschreibt das nicht.
  await pool.query(`UPDATE orders SET status = 'approved' WHERE id = 'late-2'`);
  providerDown = false;
  sent.length = 0;
  await job.run();
  assert.equal(await statusOf('late-2'), 'approved');
  assert.deepEqual(sent, []);

  // Ein DB-Fehler in einem Schritt beendet den Prozess nicht, und das Flag ist danach wieder frei.
  await pool.query('ALTER TABLE cases RENAME TO cases_gone');
  const origError = console.error;
  console.error = () => {};
  assert.equal(await job.run(), true);
  console.error = origError;
  assert.equal(await job.run(), true, 'Flag wurde im finally zurückgesetzt');

  await pool.query('DROP SCHEMA followup_demo CASCADE');
  await pool.end();
  console.log('ok: kein gestapelter Lauf, jede Erinnerung einmal, menschliche Entscheidung bleibt');
}

await demo();
