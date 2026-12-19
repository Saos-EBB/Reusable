/*
 * Reihenfolge: prüfen, extern abbuchen, dann transaktional festschreiben, dann Job
 *
 * Wozu:      Eine Aktion mit Geldfluss (Bestellung annehmen) braucht einen externen Aufruf und eine
 *            DB-Änderung, die zusammen nie atomar sind. Die Reihenfolge macht jeden Abbruch wiederholbar.
 * Ablauf:    1. Prüfen: Status wie erwartet? Bestand reicht? Hier darf geworfen werden, es ist nichts passiert.
 *            2. Extern abbuchen mit Idempotency-Key. Fehler → Fehler-Event, Status bleibt.
 *            3. Transaktion: guarded UPDATE, Event, Bestandsabzug (wirft nicht, geht nie unter 0).
 *            4. Nach dem Commit den Job einreihen; ein Fehler dabei wird nur geloggt.
 * Herkunft:  eigenes Projekt (privat): backend/src/modules/core/shop/shop-orders-admin.service.ts (decide),
 *            shop-fulfillment.service.ts, shop-intake.service.ts, shop-invoice.service.ts
 * Braucht:   nichts (Node 22). Zahlung, Datenbank und Queue sind hier kleine Fakes;
 *            im Original PostgreSQL, stripe, BullMQ.
 * Starten:   node externer-aufruf-und-transaktion-reihenfolge.ts
 * Geprüft:   ja, am 2026-11-15 mit node externer-aufruf-und-transaktion-reihenfolge.ts
 */
import assert from 'node:assert/strict';

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

type Status = 'held' | 'approved';
interface Order { status: Status; paymentRef: string; productId: string; quantity: number }
interface Db { orders: Map<string, Order>; stock: Map<string, number>; events: { orderId: string; type: string; data?: unknown }[] }

// Fake-Transaktion: arbeitet auf einer Kopie und übernimmt sie nur bei Erfolg (= COMMIT), sonst bleibt alles alt.
// Transaktionen laufen hier nacheinander; das steht für die Zeilensperre, mit der eine echte Datenbank
// das zweite UPDATE auf dieselbe Zeile warten lässt, bis das erste committet hat.
let txQueue: Promise<unknown> = Promise.resolve();
function transaction<T>(db: Db, fn: (tx: Db) => Promise<T>): Promise<T> {
  const run = txQueue.then(async () => {
    const tx: Db = structuredClone(db);
    const result = await fn(tx);
    Object.assign(db, tx);
    return result;
  });
  txQueue = run.catch(() => undefined);
  return run;
}

interface Payments { capture(ref: string, idempotencyKey: string): Promise<void> }
interface Queue { add(job: { kind: 'invoice'; orderId: string }): Promise<void> }

export class OrderDecisions {
  db: Db; payments: Payments; queue: Queue; log: string[] = [];
  constructor(db: Db, payments: Payments, queue: Queue) { this.db = db; this.payments = payments; this.queue = queue; }

  async approve(orderId: string): Promise<Status> {
    // --- 1. Billige Prüfungen. Noch ist kein Geld bewegt, also darf alles hier werfen. ---
    const order = this.db.orders.get(orderId);
    if (!order) throw new HttpError(404, 'Bestellung nicht gefunden');
    if (order.status !== 'held') throw new HttpError(409, 'Bestellung ist nicht mehr angehalten');
    if ((this.db.stock.get(order.productId) ?? 0) < order.quantity) throw new HttpError(409, 'Bestand reicht nicht');

    // --- 2. Externer Aufruf, außerhalb jeder Transaktion (keine DB-Sperre während eines Netzwerkaufrufs). ---
    // Der Key hängt an der Bestellung, nicht am Versuch: ein zweiter Aufruf bucht nicht noch einmal ab.
    try {
      await this.payments.capture(order.paymentRef, `approve-${orderId}`);
    } catch (err) {
      // Status bleibt unverändert, der Fehler steht im Protokoll, der Aufrufer kann es einfach erneut versuchen.
      this.db.events.push({ orderId, type: 'payment_error', data: { message: (err as Error).message } });
      throw new HttpError(502, `Zahlungsdienst: ${(err as Error).message} (Status unverändert)`);
    }

    // --- 3. Festschreiben. Ab hier ist Geld geflossen: nichts in diesem Block darf fachlich scheitern. ---
    const status = await transaction(this.db, async tx => {
      // Guarded UPDATE (im Original: UPDATE … WHERE id = $1 AND status = 'held' RETURNING …).
      // Wer zuerst kommt, entscheidet; der Zweite hat dank Idempotency-Key trotzdem nicht doppelt abgebucht.
      const row = tx.orders.get(orderId)!;
      if (row.status !== 'held') throw new HttpError(409, 'Bestellung wurde gerade schon entschieden');
      row.status = 'approved';
      tx.events.push({ orderId, type: 'approved' });
      this.takeStock(tx, orderId, row);
      return row.status;
    });

    // --- 4. Job erst nach dem Commit. In der Transaktion könnte der Worker Daten suchen, die noch nicht
    //        sichtbar sind, und ein Queue-Fehler würde eine schon bezahlte Annahme zurückrollen. ---
    try {
      await this.queue.add({ kind: 'invoice', orderId });
    } catch (err) {
      this.log.push(`Beleg für ${orderId} nicht eingereiht: ${(err as Error).message}`); // Admin kann nachholen
    }
    return status;
  }

  // Nie unter 0 und nie werfen: die Prüfung in Schritt 1 ist nicht atomar mit diesem Abzug. Verkaufen zwei
  // Käufer gleichzeitig das letzte Stück, steht der Engpass im Protokoll und ein Mensch klärt ihn.
  private takeStock(tx: Db, orderId: string, order: Order): void {
    const have = tx.stock.get(order.productId) ?? 0;
    tx.stock.set(order.productId, Math.max(0, have - order.quantity));
    if (have < order.quantity) tx.events.push({ orderId, type: 'stock_shortage', data: { missing: order.quantity - have } });
  }
}

// Automatische Annahme: gleicher Weg. Scheitert er, entscheidet doch ein Mensch; der Grund folgt aus dem Fehlertyp.
export async function autoApprove(decisions: OrderDecisions, orderId: string): Promise<string | null> {
  try {
    await decisions.approve(orderId);
    return null;
  } catch (err) {
    const e = err as HttpError;
    if (e.status === 502) return 'capture_failed';
    if (e.status === 409 && /Bestand/.test(e.message)) return 'out_of_stock';
    if (e.status === 409) return null; // schon entschieden (z. B. doppelte Zustellung): nichts zu tun
    return 'system_error';
  }
}

// ---------- Demo ----------
function setup(opts: { paymentFails?: boolean; queueFails?: boolean } = {}) {
  const db: Db = {
    orders: new Map([['o1', { status: 'held', paymentRef: 'pay_1', productId: 'p1', quantity: 1 }]]),
    stock: new Map([['p1', 1]]),
    events: [],
  };
  const captured = new Set<string>(); // der Zahlungsdienst merkt sich Keys → Wiederholung ist ein No-op
  let charges = 0;
  const payments: Payments = {
    async capture(_ref, key) {
      if (opts.paymentFails) throw new Error('card_declined');
      if (!captured.has(key)) { captured.add(key); charges++; }
    },
  };
  const jobs: string[] = [];
  const queue: Queue = { async add(job) { if (opts.queueFails) throw new Error('redis down'); jobs.push(job.orderId); } };
  return { db, jobs, decisions: new OrderDecisions(db, payments, queue), charges: () => charges };
}

{ // Gutfall
  const s = setup();
  assert.equal(await s.decisions.approve('o1'), 'approved');
  assert.equal(s.db.stock.get('p1'), 0);
  assert.deepEqual(s.jobs, ['o1']);
  await assert.rejects(s.decisions.approve('o1'), /nicht mehr angehalten/); // zweiter Klick: 409 schon in Schritt 1
  assert.equal(s.charges(), 1);
}
{ // Zahlung scheitert: Status bleibt, Fehler-Event, kein Bestandsabzug, kein Job
  const s = setup({ paymentFails: true });
  await assert.rejects(s.decisions.approve('o1'), (e: HttpError) => e.status === 502);
  assert.equal(s.db.orders.get('o1')!.status, 'held');
  assert.deepEqual(s.db.events.map(e => e.type), ['payment_error']);
  assert.equal(s.db.stock.get('p1'), 1);
  assert.equal(await autoApprove(s.decisions, 'o1'), 'capture_failed');
}
{ // Queue scheitert: Annahme gilt trotzdem
  const s = setup({ queueFails: true });
  assert.equal(await s.decisions.approve('o1'), 'approved');
  assert.equal(s.decisions.log.length, 1);
}
{ // Zwei gleichzeitige Entscheidungen: beide kommen durch Schritt 1 und 2, das guarded UPDATE lässt eine gewinnen
  const s = setup();
  const results = await Promise.allSettled([s.decisions.approve('o1'), s.decisions.approve('o1')]);
  assert.deepEqual(results.map(r => r.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(s.charges(), 1); // Idempotency-Key: nur einmal abgebucht
  assert.equal(s.db.events.filter(e => e.type === 'approved').length, 1);
}
{ // Bestand fehlt: Abbruch vor dem Geld
  const s = setup();
  s.db.stock.set('p1', 0);
  assert.equal(await autoApprove(s.decisions, 'o1'), 'out_of_stock');
  assert.equal(s.charges(), 0);
}
console.log('ok: Reihenfolge hält in Gutfall, Zahlungsfehler, Queue-Fehler, Wettlauf und Engpass');
