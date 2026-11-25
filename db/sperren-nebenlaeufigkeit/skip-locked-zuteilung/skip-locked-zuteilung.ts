/*
 * Freie Einträge an parallele Käufer verteilen mit FOR UPDATE SKIP LOCKED
 * Wozu:      Aus einem Vorrat (Lizenz-Keys, Codes, Jobs) soll jeder Abnehmer andere Einträge bekommen.
 *            Mit normalem FOR UPDATE wählen zwei gleichzeitige Käufer dieselben "ersten N"; der zweite
 *            wartet, findet sie danach vergeben und geht leer aus, obwohl noch genug da wäre.
 * Ablauf:    1. In der Transaktion der Auslieferung: UPDATE ... WHERE id IN (SELECT ... LIMIT n
 *               FOR UPDATE SKIP LOCKED) RETURNING. Gesperrte Zeilen werden übersprungen.
 *            2. Anzahl der zurückgegebenen Zeilen mit n vergleichen.
 *            3. Zu wenige: Fehler werfen, die ganze Transaktion rollt zurück (nichts bleibt halb vergeben).
 *            Wiederholung derselben Bestellposition (Retry) gibt die schon vergebenen Keys zurück
 *            (Advisory-Lock je order_item_id + Vorabprüfung), vergibt nie weitere.
 * Herkunft:  YourBrand: backend/src/modules/core/shop/shop-fulfillment.service.ts (assignKeys)
 * Braucht:   PostgreSQL ab 9.5 (geprüft mit 16), Node 22, npm-Paket pg 8 (+ @types/pg für tsc).
 * Starten:   npm i pg && createdb ref_demo && PGDATABASE=ref_demo node skip-locked-zuteilung.ts
 * Geprüft:   ja, am 2026-11-15 mit node skip-locked-zuteilung.ts (PostgreSQL 16, pg 8.23) und tsc --noEmit --strict
 */
import assert from 'node:assert/strict';
import { Pool, type PoolClient } from 'pg';

const pool = new Pool({ max: 10 });   // Verbindung über PG*-Umgebungsvariablen

/** "Gerade nicht genug frei": der Aufrufer kann es später noch einmal versuchen. */
class NotEnoughKeys extends Error {}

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

async function assignKeys(tx: PoolClient, orderItemId: number, productId: number, quantity: number): Promise<string[]> {
    // Idempotent pro Bestellposition: Ein Retry derselben Auslieferung (nach Timeout, doppelter Zustellung)
    // liefert die schon vergebenen Keys zurück, statt weitere zu vergeben. Der Advisory-Lock (gilt bis
    // Transaktionsende) serialisiert zwei gleichzeitige Versuche für dieselbe Position.
    await tx.query('SELECT pg_advisory_xact_lock($1)', [orderItemId]);
    const given = await tx.query<{ code: string }>(
        `SELECT code FROM license_keys WHERE order_item_id = $1 AND revoked_at IS NULL`, [orderItemId]);
    if (given.rows.length > 0) return given.rows.map((r) => r.code).sort();

    const { rows } = await tx.query<{ code: string }>(
        `UPDATE license_keys SET order_item_id = $1, assigned_at = now()
          WHERE id IN (SELECT id FROM license_keys
                        WHERE product_id = $2 AND assigned_at IS NULL AND revoked_at IS NULL
                        ORDER BY created_at, id LIMIT $3
                          FOR UPDATE SKIP LOCKED)
         RETURNING code`,
        [orderItemId, productId, quantity],
    );
    // SKIP LOCKED sagt nicht "es gibt keine mehr", sondern "ich sehe gerade keine freien". Immer zählen.
    // Der Wurf rollt die ganze Auslieferung zurück, auch die eben markierten Keys werden wieder frei.
    // Ein neuer Versuch ist gefahrlos, wenn die Zahlung davor einen Idempotenz-Schlüssel trägt.
    if (rows.length < quantity) throw new NotEnoughKeys(`nur ${rows.length} von ${quantity} Keys frei`);
    // RETURNING hat keine garantierte Reihenfolge (das ORDER BY gilt nur für die Auswahl), daher hier sortieren.
    return rows.map((r) => r.code).sort();
}

/** Auslieferung einer Bestellposition. `beforeCommit` gibt es nur, damit die Demo die Sperre halten kann. */
async function deliver(orderItemId: number, productId: number, quantity: number, beforeCommit?: () => Promise<void>): Promise<string[]> {
    return inTransaction(async (tx) => {
        const codes = await assignKeys(tx, orderItemId, productId, quantity);
        await beforeCommit?.();
        return codes;
    });
}

// ───────────────────────────── Demo mit Prüfungen ─────────────────────────────
async function main(): Promise<void> {
    await pool.query(`
        DROP TABLE IF EXISTS license_keys;
        CREATE TABLE license_keys (
            id bigserial PRIMARY KEY, product_id int NOT NULL, code text NOT NULL UNIQUE,
            order_item_id int, assigned_at timestamptz, revoked_at timestamptz, created_at timestamptz NOT NULL DEFAULT now());
        INSERT INTO license_keys (product_id, code) SELECT 1, 'KEY-' || g FROM generate_series(1, 40) g;`);
    try {
        // 1) Zehn Käufer gleichzeitig, je vier Keys: jeder bekommt vier, keiner doppelt.
        const batches = await Promise.all(Array.from({ length: 10 }, (_, i) => deliver(100 + i, 1, 4)));
        const all = batches.flat();
        assert.equal(all.length, 40);
        assert.equal(new Set(all).size, 40, 'kein Key zweimal vergeben');

        // 1b) Retry derselben Position (Timeout, doppelte Zustellung): gleiche Keys, nichts Neues vergeben.
        assert.deepEqual(await deliver(100, 1, 4), batches[0]);
        assert.equal((await pool.query(`SELECT count(*)::int AS n FROM license_keys WHERE order_item_id = 100`)).rows[0].n, 4);

        // 2) Überspringen sichtbar machen: A hält zwei Keys in einer offenen Transaktion. B wartet NICHT
        //    auf A, sondern bekommt sofort die nächsten beiden.
        await pool.query(`INSERT INTO license_keys (product_id, code) SELECT 2, 'P2-' || g FROM generate_series(1, 5) g`);
        let releaseA!: () => void;
        const aHolds = new Promise<void>((resolve) => { releaseA = resolve; });
        let aHasLocks!: () => void;
        const aLocked = new Promise<void>((resolve) => { aHasLocks = resolve; });
        const a = deliver(201, 2, 2, async () => { aHasLocks(); await aHolds; });
        await aLocked;
        try {
            const b = await deliver(202, 2, 2);      // kehrt zurück, obwohl A noch nicht committet hat
            assert.deepEqual(b, ['P2-3', 'P2-4'], 'B überspringt die von A gesperrten Keys');

            // 3) C will zwei, frei und ungesperrt ist nur noch einer: Fehler, und der eine bleibt frei.
            await assert.rejects(deliver(203, 2, 2), NotEnoughKeys);
        } finally {
            releaseA();                              // sonst hängt das Aufräumen an A's offener Transaktion
        }
        assert.deepEqual(await a, ['P2-1', 'P2-2']);
        const free = await pool.query(`SELECT code FROM license_keys WHERE product_id = 2 AND assigned_at IS NULL`);
        assert.deepEqual(free.rows, [{ code: 'P2-5' }], 'Rollback von C hat nichts halb vergeben');
        console.log('skip-locked: alle Prüfungen bestanden');
    } finally {
        await pool.query('DROP TABLE IF EXISTS license_keys');
        await pool.end();
    }
}

main().catch((err) => { console.error(err); process.exit(1); });
