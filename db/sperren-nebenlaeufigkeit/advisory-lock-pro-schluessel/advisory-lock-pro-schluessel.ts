/*
 * Transaktions-Advisory-Lock pro Schlüssel (hier: pro User) gegen parallele Doppelbuchung
 * Wozu:      Zwei gleichzeitige Einlösungen desselben Users sollen nacheinander laufen. Es gibt noch
 *            keine Zeile, die man mit FOR UPDATE sperren könnte ("höchsten Stand lesen, neuen Zeitraum
 *            dahinter einfügen"), also sperrt die Transaktion eine Zahl, die aus dem Schlüssel entsteht.
 * Ablauf:    1. Transaktion öffnen.
 *            2. SELECT pg_advisory_xact_lock(hashtext('premium-' || userId)); der Zweite wartet hier.
 *            3. Danach Idempotenz-Schlüssel prüfen (schon gebucht? dann nichts tun).
 *            4. Neuen Zeitraum hinter dem letzten einfügen.
 *            5. COMMIT gibt die Sperre frei.
 *            Voraussetzung: READ COMMITTED (Standard). Unter REPEATABLE READ/SERIALIZABLE entsteht der Snapshot
 *            schon beim ersten Statement; die Sperre müsste das allererste Statement sein, sonst sieht der
 *            Wartende den Stand des Vorgängers nicht.
 * Herkunft:  YourBrand: backend/src/modules/core/payment/premium-unlock.provider.ts
 *            (dort mit TypeORM: dataSource.transaction(async (tx) => { await tx.query(...) }), gleiche SQL)
 * Braucht:   PostgreSQL (geprüft mit 16), Node 22, npm-Paket pg 8 (+ @types/pg für tsc).
 * Starten:   npm i pg && createdb ref_demo && PGDATABASE=ref_demo node advisory-lock-pro-schluessel.ts
 * Geprüft:   ja, am 2026-11-15 mit node advisory-lock-pro-schluessel.ts (PostgreSQL 16, pg 8.23) und tsc --noEmit --strict
 */
import assert from 'node:assert/strict';
import { Pool, type PoolClient } from 'pg';

// Verbindungsdaten kommen aus den PG*-Umgebungsvariablen (PGHOST, PGUSER, PGDATABASE ...).
const pool = new Pool({ max: 10 });

// Eine Transaktion = eine Verbindung. Die Sperre hängt an genau dieser Verbindung; wer zwischendurch
// pool.query() benutzt, landet auf einer anderen und steht außerhalb der Sperre.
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

/** Bucht `days` Tage hinter den laufenden Zeitraum. Liefert false, wenn der Schlüssel schon gebucht war. */
async function grantPremium(userId: number, days: number, idempotencyKey: string): Promise<boolean> {
    if (!Number.isInteger(days) || days < 1) throw new Error(`Ungültige Dauer: ${days}`);
    return inTransaction(async (tx) => {
        // xact-Variante: Freigabe bei COMMIT/ROLLBACK, nichts kann liegen bleiben. Der Präfix trennt
        // diese Sperre von anderen Verwendungen derselben User-ID. $1::text, weil || den Typ braucht.
        await tx.query(`SELECT pg_advisory_xact_lock(hashtext('premium-' || $1::text))`, [userId]);

        // Erst jetzt prüfen. Vor der Sperre sähe man einen parallelen Lauf mit demselben Schlüssel
        // noch nicht und würde doppelt buchen (bzw. am UNIQUE scheitern).
        const done = await tx.query('SELECT 1 FROM subscriptions WHERE idempotency_key = $1', [idempotencyKey]);
        if (done.rowCount) return false;

        // Start = Ende des letzten laufenden Zeitraums, mindestens jetzt. Ohne die Sperre läsen zwei
        // Transaktionen dasselbe MAX und die Zeiträume lägen übereinander statt hintereinander.
        await tx.query(
            `INSERT INTO subscriptions (user_id, idempotency_key, started_at, expires_at)
             SELECT $1, $2, s.start, s.start + make_interval(days => $3)
               FROM (SELECT GREATEST(now(), COALESCE(max(expires_at), now())) AS start
                       FROM subscriptions
                      WHERE user_id = $1 AND expires_at > now()) s`,
            [userId, idempotencyKey, days],
        );
        return true;
    });
}

// ───────────────────────────── Demo mit Prüfungen ─────────────────────────────
async function main(): Promise<void> {
    await pool.query(`DROP TABLE IF EXISTS subscriptions;
        CREATE TABLE subscriptions (
            id bigserial PRIMARY KEY, user_id int NOT NULL, idempotency_key text NOT NULL UNIQUE,
            started_at timestamptz NOT NULL, expires_at timestamptz NOT NULL)`);
    try {
        // Fünf Codes desselben Users gleichzeitig, einer davon doppelt abgeschickt.
        const keys = ['c1', 'c2', 'c3', 'c4', 'c5', 'c1'];
        const results = await Promise.all(keys.map((key) => grantPremium(7, 30, key)));
        assert.equal(results.filter(Boolean).length, 5, 'fünf Buchungen, der doppelte Schlüssel bucht nicht');

        // Lückenlos gestapelt: jede Buchung beginnt genau dort, wo eine andere endet (oder ist die erste).
        const { rows } = await pool.query<{ overlaps: string; total_days: number }>(
            `SELECT (SELECT count(*) FROM subscriptions a JOIN subscriptions b
                      ON a.id < b.id AND a.started_at < b.expires_at AND b.started_at < a.expires_at) AS overlaps,
                    round(extract(epoch FROM max(expires_at) - min(started_at)) / 86400)::int AS total_days
               FROM subscriptions`);
        assert.equal(Number(rows[0]!.overlaps), 0, 'keine überlappenden Zeiträume');
        assert.equal(rows[0]!.total_days, 150, '5 x 30 Tage hintereinander');

        // Ein anderer User wartet nicht auf die Sperre von User 7 und beginnt bei "jetzt".
        assert.equal(await grantPremium(8, 30, 'd1'), true);
        console.log('advisory-lock: alle Prüfungen bestanden');
    } finally {
        await pool.query('DROP TABLE IF EXISTS subscriptions');
        await pool.end();
    }
}

main().catch((err) => { console.error(err); process.exit(1); });
