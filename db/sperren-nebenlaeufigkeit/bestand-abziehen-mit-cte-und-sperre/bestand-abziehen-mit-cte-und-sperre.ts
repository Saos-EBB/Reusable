/*
 * Bestand atomar abziehen (CTE, FOR UPDATE, nie unter 0)
 * Wozu:      Beim Annehmen einer Bestellung sinkt der Lagerbestand. Zwei gleichzeitige Annahmen dürfen
 *            sich nicht überschreiben, der Bestand darf nie negativ werden, und nach dem Abbuchen des
 *            Geldes soll die Annahme nicht mehr an einem Engpass scheitern.
 * Ablauf:    Alles in EINER Transaktion, in dieser Reihenfolge:
 *            1. lockAndCheck(): die Bestandszeilen sortiert sperren (ORDER BY id FOR UPDATE), dann prüfen,
 *               ob alles da ist; sonst ablehnen, bevor Geld fließt. Die Sperre hält bis zum COMMIT.
 *            2. Zahlung abbuchen (Capture) – in der Demo nur ein Platzhalter.
 *            3. Statusübergang nur aus 'held'.
 *            4. takeStock(): ein Statement summiert die Mengen (wanted), sperrt die Zeilen (schon gesperrt,
 *               kostet nichts), zieht mit GREATEST(stock - qty, 0) ab und gibt per RETURNING die Fehlmenge zurück.
 *            5. Fehlmengen (sollten jetzt nicht mehr vorkommen) landen als Event im Protokoll.
 *            Weil Prüfung und Abzug unter derselben Sperre laufen, gewinnt beim letzten Stück genau ein Käufer;
 *            der andere wird VOR dem Capture abgelehnt. Die sortierte Sperre verhindert Deadlocks, wenn zwei
 *            Bestellungen dieselben Artikel in anderer Reihenfolge enthalten.
 *            Preis dafür: die Sperre hält über den Zahlungsaufruf. Ein langsamer Anbieter bremst parallele
 *            Annahmen DIESER Artikel (siehe zeilensperre-ueber-externen-aufruf); Statement-Timeout setzen.
 * Herkunft:  eigenes Projekt (privat): backend/src/modules/core/shop/shop-fulfillment.service.ts;
 *            myWebLib: skeletons/s3-shop/backend/src/modules/core/shop/shop-fulfillment.service.ts (checkAvailability
 *            mit Sperre), shop-orders-admin.service.ts (decide: Prüfung, Capture, Abzug in einer Transaktion)
 * Braucht:   PostgreSQL (geprüft mit 16), Node 22, npm-Paket pg 8 (+ @types/pg für tsc).
 * Starten:   npm i pg && createdb ref_demo && PGDATABASE=ref_demo node bestand-abziehen-mit-cte-und-sperre.ts
 * Geprüft:   teilweise: die frühere Fassung (Vorab-Prüfung ohne Sperre) am 2026-11-15 mit node (PostgreSQL 16,
 *            pg 8.23) und tsc --noEmit --strict. Die Fassung mit Sperre in Schritt 1 am 2026-12-02 nur mit
 *            tsc --noEmit --strict geprüft, nicht gegen eine Datenbank.
 */
import assert from 'node:assert/strict';
import { Pool, type PoolClient } from 'pg';

const pool = new Pool({ max: 10 });   // Verbindung über PG*-Umgebungsvariablen

class OutOfStock extends Error {}
class AlreadyApproved extends Error {}

async function inTransaction<T>(fn: (tx: PoolClient) => Promise<T>): Promise<T> {
    const tx = await pool.connect();
    try {
        await tx.query('BEGIN');
        const result = await fn(tx);
        await tx.query('COMMIT');
        return result;
    } catch (err) {
        await tx.query('ROLLBACK');
        throw err;
    } finally {
        tx.release();
    }
}

/**
 * In der Transaktion, vor dem Abbuchen: Zeilen sperren, dann prüfen. Ohne die Sperre kämen zwei Käufer des
 * letzten Stücks beide durch die Prüfung, beide würden bezahlen, und einer hätte einen Engpass.
 */
async function lockAndCheck(tx: PoolClient, orderId: number): Promise<void> {
    // Sortiert sperren: Bestellung A (Mütze, Schal) und B (Schal, Mütze) warten sonst über Kreuz aufeinander.
    // Das SELECT ... FOR UPDATE allein liefert nichts Nützliches, es geht nur um die Sperre.
    await tx.query(
        `SELECT 1 FROM products WHERE id IN (SELECT product_id FROM order_items WHERE order_id = $1)
          ORDER BY id FOR UPDATE`,
        [orderId],
    );
    // Erst NACH der Sperre lesen: jetzt sieht die Abfrage den Stand nach einer parallelen Annahme.
    const { rows } = await tx.query<{ title: string; stock: number; wanted: number }>(
        `SELECT p.title, p.stock, sum(i.quantity)::int AS wanted
           FROM order_items i JOIN products p ON p.id = i.product_id
          WHERE i.order_id = $1 AND p.stock IS NOT NULL      -- NULL = unbegrenzt, nie prüfen
          GROUP BY p.id, p.title, p.stock                    -- gleicher Artikel in mehreren Positionen zählt zusammen
         HAVING sum(i.quantity) > p.stock`,
        [orderId],
    );
    if (rows.length) {
        throw new OutOfStock(rows.map((r) => `${r.title} (noch ${r.stock}, bestellt ${r.wanted})`).join(', '));
    }
}

/** In der Transaktion der Annahme. Wirft nicht bei Engpass, sondern protokolliert ihn. */
async function takeStock(tx: PoolClient, orderId: number): Promise<void> {
    // sum(...)::int, weil sum() bigint liefert und der Treiber bigint als String zurückgibt.
    const { rows } = await tx.query<{ title: string; short: number }>(
        `WITH wanted AS (
            SELECT i.product_id, sum(i.quantity)::int AS qty
              FROM order_items i WHERE i.order_id = $1 GROUP BY i.product_id),
         before AS (
            -- Sperrt die Zeilen bis COMMIT und merkt den alten Stand: RETURNING sieht nur die neue Zeile.
            SELECT p.id, p.title, p.stock
              FROM products p JOIN wanted w ON w.product_id = p.id
             WHERE p.stock IS NOT NULL FOR UPDATE OF p)
         UPDATE products p SET stock = GREATEST(b.stock - w.qty, 0)
           FROM wanted w, before b
          WHERE p.id = w.product_id AND b.id = p.id
         RETURNING b.title, GREATEST(w.qty - b.stock, 0) AS short`,
        [orderId],
    );
    // Hinweis TypeORM: dort liefert manager.query() bei UPDATE ... RETURNING [rows, rowCount] statt
    // der Zeilen. Im Original deshalb: Array.isArray(result[0]) ? result[0] : result.
    const shortages = rows.filter((r) => r.short > 0);
    if (shortages.length) {
        await tx.query(`INSERT INTO order_events (order_id, type, data) VALUES ($1, 'stock_short', $2)`, [
            orderId,
            JSON.stringify({ items: shortages.map((s) => ({ title: s.title, missing: s.short })) }),
        ]);
    }
}

async function capturePayment(_orderId: number): Promise<void> {
    // Platzhalter für den Zahlungsanbieter (z. B. Capture einer Reservierung). Scheitert er, rollt die
    // Transaktion zurück und die Sperren fallen; der Bestand bleibt unberührt.
}

async function approve(orderId: number): Promise<void> {
    await inTransaction(async (tx) => {
        await lockAndCheck(tx, orderId);
        await capturePayment(orderId);   // ab hier darf nichts mehr scheitern
        // Statusübergang nur aus 'held': ein zweiter Aufruf (Doppelklick, erneuter Webhook) findet 0 Zeilen
        // und bricht VOR dem Abzug ab; die Transaktion rollt zurück, der Bestand wird nicht zweimal gekürzt.
        const moved = await tx.query(`UPDATE orders SET status = 'approved' WHERE id = $1 AND status = 'held' RETURNING id`, [orderId]);
        if (moved.rowCount === 0) throw new AlreadyApproved(`Bestellung ${orderId} ist nicht (mehr) in Wartestellung`);
        await takeStock(tx, orderId);
    });
}

// ───────────────────────────── Demo mit Prüfungen ─────────────────────────────
async function main(): Promise<void> {
    await pool.query(`
        DROP TABLE IF EXISTS order_events, order_items, orders, products;
        CREATE TABLE products (id int PRIMARY KEY, title text NOT NULL, stock int CHECK (stock IS NULL OR stock >= 0));
        CREATE TABLE orders (id int PRIMARY KEY, status text NOT NULL DEFAULT 'held');
        CREATE TABLE order_items (order_id int NOT NULL REFERENCES orders(id), product_id int NOT NULL REFERENCES products(id), quantity int NOT NULL);
        CREATE TABLE order_events (id bigserial PRIMARY KEY, order_id int NOT NULL, type text NOT NULL, data jsonb NOT NULL);
        INSERT INTO products VALUES (1, 'Mütze', 50), (2, 'Schal', 1), (3, 'Decke auf Bestellung', NULL);
        INSERT INTO orders SELECT g FROM generate_series(1, 23) g;
        -- Bestellungen 1-20: je 2 + 1 Mützen (zwei Positionen) und eine Decke
        INSERT INTO order_items SELECT g, 1, 2 FROM generate_series(1, 20) g;
        INSERT INTO order_items SELECT g, 1, 1 FROM generate_series(1, 20) g;
        INSERT INTO order_items SELECT g, 3, 5 FROM generate_series(1, 20) g;
        -- Bestellungen 21 und 22 wollen beide den einen Schal
        INSERT INTO order_items VALUES (21, 2, 1), (22, 2, 1), (23, 1, 1);`);
    try {
        // 16 Annahmen gleichzeitig: 16 x 3 = 48 Mützen. Ohne Sperre gingen Abzüge verloren.
        await Promise.all(Array.from({ length: 16 }, (_, i) => approve(i + 1)));
        const stock = async (id: number) => (await pool.query<{ stock: number | null }>('SELECT stock FROM products WHERE id = $1', [id])).rows[0]!.stock;
        assert.equal(await stock(1), 2, '50 - 48 = 2, kein Abzug verloren');
        assert.equal(await stock(3), null, 'unbegrenzter Artikel bleibt NULL');

        // Prüfung lehnt ab, bevor gebucht wird: 3 gewünscht, 2 da.
        await assert.rejects(approve(17), OutOfStock);
        assert.equal((await pool.query(`SELECT status FROM orders WHERE id = 17`)).rows[0].status, 'held');

        // Zweiter Aufruf für dieselbe Bestellung zieht nichts mehr ab (Gegenprobe: ohne AND status = 'held' fiel der Bestand auf 0).
        await approve(23);
        assert.equal(await stock(1), 1, '2 - 1 = 1');
        await assert.rejects(approve(23), AlreadyApproved);
        assert.equal(await stock(1), 1, 'doppelter Aufruf zieht nicht noch einmal ab');

        // Zwei Käufer, letztes Stück, gleichzeitig: der zweite wartet an der Sperre, sieht danach 0 und wird
        // VOR dem Capture abgelehnt. Kein Engpass im Protokoll, niemand hat bezahlt, ohne Ware zu bekommen.
        const results = await Promise.allSettled([approve(21), approve(22)]);
        assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1, 'genau ein Käufer gewinnt');
        const lost = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
        assert.ok(lost.reason instanceof OutOfStock, 'der andere bekommt OutOfStock');
        assert.equal(await stock(2), 0, 'nie unter 0');
        const events = await pool.query(`SELECT 1 FROM order_events WHERE type = 'stock_short'`);
        assert.equal(events.rowCount, 0, 'kein Engpass: die Prüfung lief unter der Sperre');
        console.log('bestand: alle Prüfungen bestanden');
    } finally {
        await pool.query('DROP TABLE IF EXISTS order_events, order_items, orders, products');
        await pool.end();
    }
}

main().catch((err) => { console.error(err); process.exit(1); });
