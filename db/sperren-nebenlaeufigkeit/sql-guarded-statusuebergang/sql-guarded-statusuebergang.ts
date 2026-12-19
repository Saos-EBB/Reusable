/*
 * Statusübergang im SQL absichern: UPDATE ... WHERE status = erwartet
 * Wozu:      "Status lesen, prüfen, schreiben" ist ein Rennen zwischen zwei Admins oder zwischen Admin
 *            und Cron. Steht der erwartete Ausgangsstatus im WHERE des UPDATE, gewinnt genau einer.
 *            Die Verlierer treffen keine Zeile: der Mensch bekommt "Konflikt" (HTTP 409), der Cron tut nichts.
 * Ablauf:    1. Vorab lesen, nur für verständliche Fehlermeldungen (nicht gefunden / nicht mehr offen).
 *            2. In einer Transaktion: UPDATE ... WHERE id = $1 AND status = $erwartet RETURNING.
 *            3. Keine Zeile zurück -> Conflict werfen (Rollback). Sonst Event schreiben und committen.
 *            4. Cron und Fristen: dasselbe UPDATE, aber "keine Zeile" heißt einfach "nichts zu tun".
 * Herkunft:  eigenes Projekt (privat): backend/src/modules/core/shop/shop-orders-admin.service.ts (decide), shop-follow-up.service.ts,
 *            YourBrand: backend/src/modules/(intern)/(intern) (claimExpiredMoveDeadline)
 * Braucht:   PostgreSQL (geprüft mit 16), Node 22, npm-Paket pg 8 (+ @types/pg für tsc).
 * Starten:   npm i pg && createdb ref_demo && PGDATABASE=ref_demo node sql-guarded-statusuebergang.ts
 * Geprüft:   ja, am 2026-11-15 mit node sql-guarded-statusuebergang.ts (PostgreSQL 16, pg 8.23) und tsc --noEmit --strict
 */
import assert from 'node:assert/strict';
import { Pool, type PoolClient } from 'pg';

const pool = new Pool({ max: 10 });   // Verbindung über PG*-Umgebungsvariablen

class NotFound extends Error {}
class Conflict extends Error {}      // im Web-Framework: HTTP 409

type Decision = 'approved' | 'rejected';
// 'held' = wartet auf einen Menschen, 'authorized' = das System entscheidet selbst. Gleicher Code-Pfad,
// nur der Ausgangsstatus ist ein Parameter.
type DecidableFrom = 'held' | 'authorized';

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

async function decide(actorId: number | null, orderId: number, status: Decision, note: string | null, from: DecidableFrom = 'held') {
    // Vor-Check: rein für die freundliche Meldung. Zwischen diesem SELECT und dem UPDATE kann alles
    // passieren; verlassen darf man sich nur auf das WHERE unten.
    const found = await pool.query<{ status: string }>('SELECT status FROM orders WHERE id = $1', [orderId]);
    if (!found.rows[0]) throw new NotFound('Bestellung nicht gefunden');
    if (found.rows[0].status !== from) throw new Conflict('Bestellung ist nicht mehr offen, Seite neu laden');

    return inTransaction(async (tx) => {
        const updated = await tx.query<{ id: number; status: string }>(
            `UPDATE orders SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4
              WHERE id = $1 AND status = $5
             RETURNING id, status`,
            [orderId, status, actorId, note, from],
        );
        // Hinweis TypeORM: dataSource.query() liefert bei UPDATE ... RETURNING [rows, rowCount];
        // dort also  const [rows, count] = result  bzw. rows = Array.isArray(r[0]) ? r[0] : r.
        const row = updated.rows[0];
        if (!row) throw new Conflict('Bestellung wurde gerade schon entschieden');
        // Folgeaktionen gehören dem Gewinner und laufen in derselben Transaktion wie der Wechsel.
        await tx.query('INSERT INTO order_events (order_id, actor_id, type) VALUES ($1, $2, $3)', [orderId, actorId, status]);
        return row;
    });
}

/** Cron: abgelaufene Reservierungen verfallen lassen. Hat ein Admin inzwischen entschieden, bleibt seine Entscheidung. */
async function expireHeld(): Promise<number[]> {
    const due = await pool.query<{ id: number }>(`SELECT id FROM orders WHERE status = 'held' AND held_until <= now()`);
    const expired: number[] = [];
    for (const { id } of due.rows) {
        const won = await inTransaction(async (tx) => {
            const updated = await tx.query(`UPDATE orders SET status = 'expired' WHERE id = $1 AND status = 'held'`, [id]);
            if (!updated.rowCount) return false;        // kein Fehler: jemand war schneller
            await tx.query(`INSERT INTO order_events (order_id, type) VALUES ($1, 'expired')`, [id]);
            return true;
        });
        // Nur für die tatsächlich verfallenen Bestellungen z. B. die Zahlung freigeben und eine Mail schicken.
        if (won) expired.push(id);
    }
    return expired;
}

/**
 * Frist atomar einlösen: true nur für den EINEN Aufrufer, der sie auf NULL gesetzt hat. Damit sind
 * In-Memory-Timer über mehrere Instanzen sicher (ein veralteter oder doppelter Timer trifft keine Zeile),
 * und ein Minuten-Cron darf als Auffangnetz für verlorene Timer dieselbe Funktion rufen.
 */
async function claimExpiredDeadline(gameId: number): Promise<boolean> {
    const result = await pool.query(
        `UPDATE games SET move_deadline_at = NULL
          WHERE id = $1 AND move_deadline_at IS NOT NULL AND move_deadline_at <= now()`,
        [gameId],
    );
    return (result.rowCount ?? 0) > 0;
}

// ───────────────────────────── Demo mit Prüfungen ─────────────────────────────
async function main(): Promise<void> {
    await pool.query(`
        DROP TABLE IF EXISTS order_events, orders, games;
        CREATE TABLE orders (id int PRIMARY KEY, status text NOT NULL DEFAULT 'held', decided_by int,
                             decided_at timestamptz, decision_note text, held_until timestamptz);
        CREATE TABLE order_events (id bigserial PRIMARY KEY, order_id int NOT NULL, actor_id int, type text NOT NULL);
        CREATE TABLE games (id int PRIMARY KEY, move_deadline_at timestamptz);
        INSERT INTO orders (id, held_until) SELECT g, now() - interval '1 minute' FROM generate_series(1, 30) g;
        INSERT INTO games VALUES (1, now() - interval '1 second');`);
    try {
        // 1) Pro Bestellung entscheiden vier Admins gleichzeitig (zwei nehmen an, zwei lehnen ab).
        for (let orderId = 1; orderId <= 20; orderId++) {
            const attempts = await Promise.allSettled([
                decide(1, orderId, 'approved', null), decide(2, orderId, 'rejected', 'doppelt'),
                decide(3, orderId, 'approved', null), decide(4, orderId, 'rejected', 'Betrug?'),
            ]);
            const winners = attempts.filter((a) => a.status === 'fulfilled');
            assert.equal(winners.length, 1, 'genau eine Entscheidung gewinnt');
            for (const a of attempts) if (a.status === 'rejected') assert.ok(a.reason instanceof Conflict, String(a.reason));
        }
        const events = await pool.query(`SELECT count(*)::int AS n, count(DISTINCT order_id)::int AS orders FROM order_events`);
        assert.deepEqual(events.rows[0], { n: 20, orders: 20 }, 'ein Event pro Bestellung, keines vom Verlierer');

        // 2) Admin und Cron gleichzeitig auf den Bestellungen 21-30: jede endet in genau einem Status,
        //    und der Cron meldet nur die, die er wirklich hat verfallen lassen.
        const [expired, ...decisions] = await Promise.all([
            expireHeld(),
            ...Array.from({ length: 10 }, (_, i) => decide(1, 21 + i, 'approved', null).then(() => true, () => false)),
        ]);
        const approved = decisions.filter(Boolean).length;
        assert.equal(expired.length + approved, 10, 'jede Bestellung genau einmal entschieden');
        const final = await pool.query(`SELECT status, count(*)::int AS n FROM orders WHERE id > 20 GROUP BY status`);
        const byStatus = Object.fromEntries(final.rows.map((r) => [r.status, r.n]));
        assert.equal(byStatus.expired ?? 0, expired.length);
        assert.equal(byStatus.approved ?? 0, approved);

        // 3) Frist: fünf Timer feuern gleichzeitig, einer löst ein.
        const claims = await Promise.all(Array.from({ length: 5 }, () => claimExpiredDeadline(1)));
        assert.equal(claims.filter(Boolean).length, 1);

        await assert.rejects(decide(1, 999, 'approved', null), NotFound);
        console.log(`statusuebergang: alle Prüfungen bestanden (Cron ${expired.length}, Admin ${approved})`);
    } finally {
        await pool.query('DROP TABLE IF EXISTS order_events, orders, games');
        await pool.end();
    }
}

main().catch((err) => { console.error(err); process.exit(1); });
