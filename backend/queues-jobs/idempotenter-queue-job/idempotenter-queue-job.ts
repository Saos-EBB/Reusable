/*
 * Queue-Job so bauen, dass ein Retry nichts doppelt macht
 *
 * Wozu:      Eine Queue (BullMQ) wiederholt einen fehlgeschlagenen Job komplett von vorn. Ohne Vorkehrung
 *            entstehen dann zwei Rechnungen, zwei Mails oder zwei Sperren. Der Job muss so gebaut sein,
 *            dass man ihn beliebig oft und in beliebiger Reihenfolge starten kann.
 * Ablauf:    Muster A, Beleg erzeugen und verschicken:
 *            1. Transaktion öffnen, Bestellung mit FOR UPDATE sperren.
 *            2. Gibt es den Beleg schon? Dann nur dessen ID zurückgeben.
 *            3. Sonst Plausibilität prüfen, Nummer ziehen, PDF bauen, Zeile schreiben, Commit.
 *            4. Danach, außerhalb der Transaktion: alles mit sent_at IS NULL verschicken und markieren.
 *               Scheitert die Mail, kommt der Retry, findet den Beleg vor und schickt nur noch.
 *            Muster B, mehrere Schreibschritte nacheinander (Sperren, Strike, Benachrichtigung):
 *            1. Jeder Schritt prüft für sich, ob er schon passiert ist. Kein frühes "return" für alles.
 * Herkunft:  eigenes Projekt (privat): backend/src/modules/core/shop/shop-invoice.processor.ts;
 *            YourBrand: backend/src/modules/core/moderation/auto-suspend.processor.ts
 * Braucht:   pg 8.x (npm i pg), PostgreSQL 13+. BullMQ selbst ist hier durch eine kleine Retry-Schleife
 *            ersetzt; im Projekt ist processInvoiceJob der Rumpf von `process(job)` eines Workers.
 * Starten:   createdb ref_demo && PGDATABASE=ref_demo node idempotenter-queue-job.ts
 *            (Verbindung über die PG*-Variablen; ist $USER leer, zusätzlich PGUSER und ggf. PGHOST setzen)
 * Geprüft:   ja, am 2026-11-15 mit PGUSER=root PGHOST=/var/run/postgresql PGDATABASE=ref_10_backend_idem
 *            node idempotenter-queue-job.ts (pg 8.23, PostgreSQL 16) und tsc --noEmit --strict
 *
 * Fallstricke:
 * - Doppelt absichern: Existenz-Prüfung im Code UND Unique-Constraints in der Datenbank
 *   (siehe idempotenter-queue-job.sql). Die Prüfung macht den Retry leise, der Constraint macht ihn sicher.
 * - Jobs kommen nicht in der erwarteten Reihenfolge. Eine Erstattung kann vor dem Rechnungs-Job laufen;
 *   die Stornorechnung legt die fehlende Rechnung dann selbst an.
 * - Nummer, PDF und Zeile in EINER Transaktion: scheitert etwas, ist die Nummer nicht verbraucht.
 * - Muster B: ein frühes `if (schon gesperrt) return` überspringt beim Retry alle Schritte, die beim
 *   ersten Versuch nach dem Sperren nicht mehr drankamen. Genau das war der Fehler im Original.
 * - Mail und Benachrichtigung sind "mindestens einmal": stürzt der Prozess zwischen Senden und
 *   Markieren ab, geht die Mail doppelt raus. Das ist lästig, aber kein falscher Datenbestand.
 */
import assert from 'node:assert/strict';
import pg from 'pg';

// ---------------------------------------------------------------------------------------------
// Muster A: Beleg in Transaktion erzeugen, Versand getrennt
// ---------------------------------------------------------------------------------------------

export type InvoiceJob =
    | { kind: 'invoice'; orderId: string }
    | { kind: 'credit_note'; orderId: string; refundId: string; amountCents: number };

interface Issued { id: string; invoice_number: string }
interface Mailer { send(to: string, subject: string, attachment: Buffer): Promise<void> }

async function inTransaction<T>(pool: pg.Pool, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const c = await pool.connect();
    try {
        await c.query('BEGIN');
        const result = await fn(c);
        await c.query('COMMIT');
        return result;
    } catch (err) {
        await c.query('ROLLBACK');
        throw err;
    } finally {
        c.release();
    }
}

export async function processInvoiceJob(pool: pg.Pool, mailer: Mailer, job: InvoiceJob): Promise<void> {
    const issued = await inTransaction(pool, async (c) => {
        // FOR UPDATE: zwei Jobs zur selben Bestellung laufen nacheinander, die Prüfung unten ist verlässlich.
        const { rows: [order] } = await c.query('SELECT status FROM orders WHERE id = $1 FOR UPDATE', [job.orderId]);
        if (!order) throw new Error(`Bestellung ${job.orderId} fehlt`);
        if (order.status !== 'paid') return null; // kein Beleg für Unbezahltes, auch kein Retry
        return job.kind === 'invoice'
            ? issueInvoice(c, job.orderId)
            : issueCreditNote(c, job.orderId, job.refundId, job.amountCents);
    });
    if (!issued) return;
    // Bewusst nach dem Commit: eine Mail lässt sich nicht zurückrollen.
    await sendPending(pool, mailer, job.orderId);
}

async function issueInvoice(c: pg.PoolClient, orderId: string): Promise<Issued> {
    const { rows: [existing] } = await c.query<Issued>(
        `SELECT id, invoice_number FROM invoices WHERE order_id = $1 AND kind = 'invoice'`, [orderId]);
    if (existing) return existing; // Retry oder zweiter Job: nichts neu erzeugen

    const { rows: [sums] } = await c.query(
        `SELECT o.total_cents, coalesce(sum(i.unit_price_cents * i.quantity), 0)::int AS items_cents
           FROM orders o LEFT JOIN order_items i ON i.order_id = o.id WHERE o.id = $1 GROUP BY o.id`, [orderId]);
    // Lieber gar kein Beleg als ein falscher: der Fehler landet in der Queue und fällt auf.
    if (sums.items_cents !== sums.total_cents) {
        throw new Error(`Bestellung ${orderId}: Positionen ${sums.items_cents} ≠ Gesamt ${sums.total_cents}`);
    }
    const number = `RE-${await nextNumber(c)}`;
    return insertInvoice(c, { orderId, kind: 'invoice', number, amountCents: sums.total_cents });
}

async function issueCreditNote(c: pg.PoolClient, orderId: string, refundId: string, amountCents: number): Promise<Issued> {
    const { rows: [existing] } = await c.query<Issued>(
        'SELECT id, invoice_number FROM invoices WHERE refund_id = $1', [refundId]);
    if (existing) return existing;
    // Erstattung vor der Rechnung (deren Job lief noch nicht): Rechnung zuerst anlegen.
    const invoice = await issueInvoice(c, orderId);
    const number = `ST-${await nextNumber(c)}`;
    return insertInvoice(c, { orderId, kind: 'credit_note', number, amountCents, correctsId: invoice.id, refundId });
}

// Zähler-Zeile, bis zum Commit gesperrt: fortlaufend und ohne Lücken (eine SEQUENCE hätte Lücken).
async function nextNumber(c: pg.PoolClient): Promise<string> {
    const year = new Date().getFullYear();
    const { rows: [row] } = await c.query(
        `INSERT INTO invoice_counters (year, last_no) VALUES ($1, 1)
         ON CONFLICT (year) DO UPDATE SET last_no = invoice_counters.last_no + 1
         RETURNING last_no`, [year]);
    return `${year}-${String(row.last_no).padStart(4, '0')}`;
}

async function insertInvoice(c: pg.PoolClient, b: {
    orderId: string; kind: 'invoice' | 'credit_note'; number: string; amountCents: number; correctsId?: string; refundId?: string;
}): Promise<Issued> {
    const pdf = Buffer.from(`%PDF-1.4 ${b.number}`); // im Projekt: pdfkit
    const seller = { name: 'Beispiel-Shop', address: 'Musterweg 1' }; // Schnappschuss zum Ausstellzeitpunkt
    const { rows: [row] } = await c.query<Issued>(
        `INSERT INTO invoices (order_id, kind, corrects_invoice_id, invoice_number, amount_cents, seller, pdf, refund_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, invoice_number`,
        [b.orderId, b.kind, b.correctsId ?? null, b.number, b.amountCents, JSON.stringify(seller), pdf, b.refundId ?? null]);
    return row;
}

// Alles Unversendete der Bestellung, nicht nur "mein" Beleg: so geht auch die Rechnung raus,
// die eine Stornorechnung gerade erst mit angelegt hat.
async function sendPending(pool: pg.Pool, mailer: Mailer, orderId: string): Promise<void> {
    const { rows } = await pool.query(
        `SELECT i.id, i.invoice_number, i.pdf, o.buyer_email
           FROM invoices i JOIN orders o ON o.id = i.order_id
          WHERE i.order_id = $1 AND i.sent_at IS NULL ORDER BY i.issued_at, i.kind DESC`, [orderId]);
    for (const doc of rows) {
        await mailer.send(doc.buyer_email, `Beleg ${doc.invoice_number}`, doc.pdf); // wirft → Retry des Jobs
        await pool.query('UPDATE invoices SET sent_at = now() WHERE id = $1', [doc.id]);
    }
}

// ---------------------------------------------------------------------------------------------
// Muster B: mehrere Schreibschritte, jeder einzeln abgesichert
// ---------------------------------------------------------------------------------------------

// Fester System-Benutzer als Aussteller. Er muss wirklich in users stehen, sonst scheitert der
// Fremdschlüssel bei jedem Lauf (im Original fiel das lange nicht auf, weil der Fehler nur geloggt wurde).
const SYSTEM_USER_ID = '00000000-0000-0000-0000-000000000000';

interface SuspendDeps {
    onBanned(userId: string): void;            // z. B. Ereignis an offene Verbindungen
    notify(userId: string): Promise<void>;     // "best effort"
}

export async function processSuspendJob(pool: pg.Pool, deps: SuspendDeps, job: { userId: string; reportId: string }): Promise<void> {
    // Schritt 1: sperren, falls noch nicht gesperrt. Die Bedingung steht im UPDATE selbst, RETURNING
    // sagt, ob dieser Lauf die Sperre gesetzt hat. KEIN return, wenn schon gesperrt!
    const banned = await pool.query('UPDATE users SET banned = true WHERE id = $1 AND NOT banned RETURNING id', [job.userId]);
    if (banned.rowCount) deps.onBanned(job.userId);

    // Schritt 2: Strike, eng gefasst auf diese Meldung + System-Benutzer. Ein Admin-Strike zur selben
    // Meldung zählt nicht als "schon erledigt".
    await pool.query(
        `INSERT INTO strikes (user_id, report_id, issued_by) VALUES ($1, $2, $3)
         ON CONFLICT (report_id, issued_by) DO NOTHING`, [job.userId, job.reportId, SYSTEM_USER_ID]);

    // Schritt 3: Benachrichtigung. Fehler schlucken: ein Retry nur deswegen brächte nichts, und eine
    // doppelte Nachricht ist ein Ärgernis, eine fehlende Sperre wäre ein Fehler.
    try {
        await deps.notify(job.userId);
    } catch (err) {
        console.warn(`Benachrichtigung an ${job.userId} fehlgeschlagen: ${(err as Error).message}`);
    }
}

// ---------------------------------------------------------------------------------------------
// Demo
// ---------------------------------------------------------------------------------------------

// Steht für die Queue: wiederholt die ganze Funktion, bis sie durchläuft.
async function runWithRetries(fn: () => Promise<void>, attempts = 3): Promise<number> {
    for (let attempt = 1; ; attempt++) {
        try {
            await fn();
            return attempt;
        } catch (err) {
            if (attempt >= attempts) throw err;
        }
    }
}

const SCHEMA_SQL = `
    DROP SCHEMA IF EXISTS idem_demo CASCADE;
    CREATE SCHEMA idem_demo;
    CREATE TABLE orders (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), status text NOT NULL,
                         total_cents integer NOT NULL, buyer_email text NOT NULL);
    CREATE TABLE order_items (order_id uuid REFERENCES orders(id), unit_price_cents integer NOT NULL, quantity integer NOT NULL);
    CREATE TABLE invoice_counters (year integer PRIMARY KEY, last_no integer NOT NULL DEFAULT 0);
    CREATE TABLE invoices (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        order_id uuid NOT NULL REFERENCES orders(id),
        kind text NOT NULL CHECK (kind IN ('invoice', 'credit_note')),
        corrects_invoice_id uuid REFERENCES invoices(id),
        invoice_number text NOT NULL UNIQUE,
        amount_cents integer NOT NULL,
        issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        seller jsonb NOT NULL, pdf bytea NOT NULL,
        refund_id text UNIQUE,
        sent_at timestamptz);
    CREATE UNIQUE INDEX uq_invoices_order ON invoices (order_id) WHERE kind = 'invoice';
    CREATE TABLE users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), banned boolean NOT NULL DEFAULT false);
    INSERT INTO users (id) VALUES ('${SYSTEM_USER_ID}');
    CREATE TABLE strikes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users(id),
                          report_id uuid NOT NULL, issued_by uuid NOT NULL REFERENCES users(id),
                          UNIQUE (report_id, issued_by));
`;

async function demo(): Promise<void> {
    // Verbindung über die üblichen PG*-Umgebungsvariablen; eigenes Schema, damit nichts anderes berührt wird.
    const pool = new pg.Pool({ options: '-c search_path=idem_demo' });
    await pool.query(SCHEMA_SQL);
    const count = async (sql: string) => Number((await pool.query(sql)).rows[0].n);
    const newOrder = async () => {
        const { rows: [o] } = await pool.query(
            `INSERT INTO orders (status, total_cents, buyer_email) VALUES ('paid', 2500, 'buyer@example.com') RETURNING id`);
        await pool.query('INSERT INTO order_items VALUES ($1, 1000, 2), ($1, 500, 1)', [o.id]);
        return o.id as string;
    };

    // A1: Mail fällt beim ersten Versuch aus. Der Retry darf keine zweite Rechnung erzeugen.
    const mails: string[] = [];
    let failNextMail = true;
    const mailer: Mailer = {
        async send(_to, subject) {
            if (failNextMail) { failNextMail = false; throw new Error('Mail-Dienst nicht erreichbar'); }
            mails.push(subject);
        },
    };
    const order1 = await newOrder();
    const attempts = await runWithRetries(() => processInvoiceJob(pool, mailer, { kind: 'invoice', orderId: order1 }));
    assert.equal(attempts, 2);
    assert.equal(await count('SELECT count(*) AS n FROM invoices'), 1, 'eine Rechnung trotz Retry');
    assert.equal(mails.length, 1, 'eine Mail trotz Retry');
    assert.equal(await count('SELECT last_no AS n FROM invoice_counters'), 1, 'keine Nummer verbrannt');

    // A2: Erstattung kommt VOR dem Rechnungs-Job, und beide Jobs laufen doppelt.
    const order2 = await newOrder();
    const credit: InvoiceJob = { kind: 'credit_note', orderId: order2, refundId: 're_demo_1', amountCents: 500 };
    await processInvoiceJob(pool, mailer, credit);
    await processInvoiceJob(pool, mailer, credit);
    await processInvoiceJob(pool, mailer, { kind: 'invoice', orderId: order2 });
    const { rows: docs } = await pool.query(`SELECT kind, invoice_number FROM invoices WHERE order_id = $1 ORDER BY invoice_number`, [order2]);
    assert.deepEqual(docs.map((d) => d.kind), ['invoice', 'credit_note'], 'Rechnung wurde von der Stornorechnung mit angelegt');
    assert.equal(mails.length, 3, 'Rechnung und Stornorechnung je einmal verschickt');
    assert.equal(await count('SELECT count(*) AS n FROM invoices WHERE sent_at IS NULL'), 0);

    // A3: Positionen passen nicht zur Summe → kein Beleg, Job schlägt fehl.
    const order3 = await newOrder();
    await pool.query('UPDATE orders SET total_cents = 9999 WHERE id = $1', [order3]);
    await assert.rejects(() => processInvoiceJob(pool, mailer, { kind: 'invoice', orderId: order3 }), /≠ Gesamt/);
    assert.equal(await count('SELECT last_no AS n FROM invoice_counters'), 3, 'Rollback gibt die Nummer zurück');

    // B: erster Versuch stirbt nach dem Sperren. Der Retry muss den Strike trotzdem noch anlegen.
    const { rows: [user] } = await pool.query('INSERT INTO users DEFAULT VALUES RETURNING id');
    const job = { userId: user.id as string, reportId: '33333333-3333-3333-3333-333333333333' };
    let banEvents = 0;
    let crashOnce = true;
    const deps: SuspendDeps = {
        onBanned() { banEvents++; if (crashOnce) { crashOnce = false; throw new Error('Absturz nach Schritt 1'); } },
        async notify() { throw new Error('Push-Dienst weg'); }, // darf den Job nicht scheitern lassen
    };
    assert.equal(await runWithRetries(() => processSuspendJob(pool, deps, job)), 2);
    await processSuspendJob(pool, deps, job); // und noch ein überzähliger Lauf
    assert.equal(banEvents, 1, 'Sperr-Ereignis nur einmal');
    assert.equal(await count('SELECT count(*) AS n FROM strikes'), 1, 'genau ein Strike, obwohl der Nutzer beim Retry schon gesperrt war');

    await pool.query('DROP SCHEMA idem_demo CASCADE');
    await pool.end();
    console.log('ok: Retries und vertauschte Reihenfolge erzeugen keine Doppel');
}

await demo();
