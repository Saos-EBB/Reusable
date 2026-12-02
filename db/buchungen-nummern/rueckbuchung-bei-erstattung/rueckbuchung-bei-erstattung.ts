/*
 * Gutschrift bei Erstattung oder Chargeback zurückholen (höchstens den Rest, idempotent, Marker sperrt den Kauf)
 * Wozu:      Ein Nutzer kauft Guthaben (Punkte, Credits) per Zahlung. Später kommt eine Erstattung oder ein
 *            Chargeback. Das gutgeschriebene Guthaben soll zurück, aber: was schon ausgegeben ist, ist weg
 *            (Saldo nie negativ), der Webhook kommt oft doppelt, und manchmal kommt die Erstattung VOR der
 *            Gutschrift (Nutzer schließt den Tab, die Bestätigungsseite lädt nie, später bestätigt er doch).
 * Ablauf:    1. credit(): Gutschrift mit Idempotency-Key = Zahlungs-ID. In der Transaktion zuerst die Saldo-Zeile
 *               sperren, DANN prüfen, ob es schon eine Gutschrift ODER eine Rückbuchung zu dieser Zahlung gibt.
 *            2. clawBack(): ebenfalls Saldo-Zeile sperren, Key "clawback:<zahlung>" prüfen,
 *               taken = max(0, min(saldo, betrag)) abziehen und als negative Buchung festhalten.
 *            3. Die Rückbuchung wird AUCH mit 0 gebucht, wenn noch nichts gutgeschrieben war. Diese Zeile ist
 *               der Marker, der ein späteres credit() für dieselbe Zahlung ablehnt.
 *            Beide Wege sperren dieselbe Saldo-Zeile, laufen also nacheinander. Ohne die Sperre vor der
 *            Prüfung könnten credit() und clawBack() gleichzeitig "nichts da" sehen.
 * Herkunft:  myWebLib: skeletons/s4-community/backend/src/modules/(intern)/coin.service.ts
 *            (handlePaymentEvent, clawBackCoins, confirmCoinPurchase)
 * Braucht:   PostgreSQL (13+), Node 22, npm-Paket pg 8 (+ @types/pg für tsc).
 * Starten:   npm i pg && createdb ref_demo && PGDATABASE=ref_demo node rueckbuchung-bei-erstattung.ts
 *            (legt ein eigenes Schema demo_clawback an und löscht es am Ende)
 * Geprüft:   teilweise: am 2026-12-02 mit tsc --noEmit --strict (pg-Typen), nicht gegen eine Datenbank.
 *
 * Bewusst so:
 * - Saldo nie negativ per CHECK. Wer stattdessen Schulden zulassen will (Saldo darf ins Minus, Ausgaben sind
 *   gesperrt, bis er ausgeglichen ist), ersetzt min(saldo, betrag) durch betrag und streicht den CHECK.
 * - Pakete werden immer ganz zurückgeholt. Teil-Erstattungen bräuchten den Anteil aus dem Event.
 * - Der Kauf hängt am Key der Zahlung (z. B. Checkout-Session), der Erstattungs-Webhook kennt oft nur eine
 *   andere ID (PaymentIntent). Die Zuordnung (Metadaten an der Zahlung oder eine Abfrage beim Anbieter) gehört
 *   vor clawBack() und ist hier weggelassen.
 */
import assert from 'node:assert/strict';
import { Pool, type PoolClient } from 'pg';

const pool = new Pool({ max: 5 });   // Verbindung über PG*-Umgebungsvariablen

const SCHEMA = `
    CREATE SCHEMA demo_clawback;
    SET search_path = demo_clawback;
    CREATE TABLE balances (
        user_id int PRIMARY KEY,
        balance int NOT NULL DEFAULT 0 CONSTRAINT balance_non_negative CHECK (balance >= 0)
    );
    CREATE TABLE ledger (
        id              bigserial PRIMARY KEY,
        user_id         int NOT NULL REFERENCES balances(user_id),
        amount          int NOT NULL,              -- positiv = Gutschrift, negativ = Rückbuchung
        kind            text NOT NULL CHECK (kind IN ('purchase', 'clawback')),
        idempotency_key text NOT NULL UNIQUE,      -- doppelter Webhook prallt hier ab, auch ohne Vorab-Prüfung
        created_at      timestamptz NOT NULL DEFAULT now()
    );`;

async function inTx<T>(fn: (tx: PoolClient) => Promise<T>): Promise<T> {
    const tx = await pool.connect();
    try {
        await tx.query('BEGIN');
        await tx.query('SET LOCAL search_path = demo_clawback');
        const out = await fn(tx);
        await tx.query('COMMIT');
        return out;
    } catch (err) {
        await tx.query('ROLLBACK');
        throw err;
    } finally {
        tx.release();
    }
}

/** Saldo-Zeile anlegen (falls neu) und bis zum COMMIT sperren. Beide Wege serialisieren sich hier. */
async function lockBalance(tx: PoolClient, userId: number): Promise<number> {
    await tx.query(`INSERT INTO balances (user_id) VALUES ($1) ON CONFLICT DO NOTHING`, [userId]);
    const { rows } = await tx.query<{ balance: number }>(`SELECT balance FROM balances WHERE user_id = $1 FOR UPDATE`, [userId]);
    return rows[0]!.balance;
}

/** Gutschrift nach bestätigter Zahlung. Gibt die gutgeschriebene Menge zurück (0 = schon erledigt oder erstattet). */
export async function credit(userId: number, paymentId: string, amount: number): Promise<number> {
    if (!Number.isInteger(amount) || amount <= 0) throw new RangeError('amount muss eine positive ganze Zahl sein');
    return inTx(async (tx) => {
        await lockBalance(tx, userId);
        // Erst NACH der Sperre prüfen: Gutschrift schon da, oder Rückbuchung (Marker) schon da?
        const { rowCount } = await tx.query(
            `SELECT 1 FROM ledger WHERE idempotency_key IN ($1, $2)`, [`purchase:${paymentId}`, `clawback:${paymentId}`]);
        if (rowCount) return 0;
        await tx.query(`UPDATE balances SET balance = balance + $2 WHERE user_id = $1`, [userId, amount]);
        await tx.query(`INSERT INTO ledger (user_id, amount, kind, idempotency_key) VALUES ($1, $2, 'purchase', $3)`,
            [userId, amount, `purchase:${paymentId}`]);
        return amount;
    });
}

/** Erstattung/Chargeback: holt höchstens den aktuellen Saldo zurück. Gibt die tatsächlich abgezogene Menge zurück. */
export async function clawBack(userId: number, paymentId: string): Promise<number> {
    return inTx(async (tx) => {
        const balance = await lockBalance(tx, userId);
        const key = `clawback:${paymentId}`;
        if ((await tx.query(`SELECT 1 FROM ledger WHERE idempotency_key = $1`, [key])).rowCount) return 0;
        // Wie viel wurde für diese Zahlung gutgeschrieben? 0, wenn die Gutschrift (noch) fehlt.
        const credited = (await tx.query<{ amount: number }>(
            `SELECT amount FROM ledger WHERE idempotency_key = $1`, [`purchase:${paymentId}`])).rows[0]?.amount ?? 0;
        const taken = Math.max(0, Math.min(balance, credited));   // schon Ausgegebenes ist weg
        await tx.query(`UPDATE balances SET balance = balance - $2 WHERE user_id = $1`, [userId, taken]);
        // Auch bei taken = 0 buchen: die Zeile ist der Marker gegen ein späteres credit().
        await tx.query(`INSERT INTO ledger (user_id, amount, kind, idempotency_key) VALUES ($1, $2, 'clawback', $3)`,
            [userId, -taken, key]);
        return taken;
    });
}

async function spend(userId: number, amount: number): Promise<void> {
    // Nur für die Demo: Ausgabe ohne eigenes Journal.
    await inTx((tx) => tx.query(`UPDATE balances SET balance = balance - $2 WHERE user_id = $1`, [userId, amount]));
}

// ───────────────────────────── Demo mit Prüfungen ─────────────────────────────
async function main(): Promise<void> {
    await pool.query(`DROP SCHEMA IF EXISTS demo_clawback CASCADE`);
    await pool.query(SCHEMA);
    const balance = async (u: number) =>
        (await pool.query<{ balance: number }>(`SELECT balance FROM demo_clawback.balances WHERE user_id = $1`, [u])).rows[0]?.balance ?? 0;
    try {
        // 1) Kauf 500, 300 ausgegeben, Erstattung: nur die restlichen 200 kommen zurück, nie ins Minus.
        assert.equal(await credit(1, 'pay_a', 500), 500);
        await spend(1, 300);
        assert.equal(await clawBack(1, 'pay_a'), 200);
        assert.equal(await balance(1), 0);
        // Doppelter Webhook bucht nichts mehr.
        assert.equal(await clawBack(1, 'pay_a'), 0);

        // 2) Erstattung kommt VOR der Gutschrift: Marker mit 0, die verspätete Bestätigung schreibt nichts gut.
        assert.equal(await clawBack(2, 'pay_b'), 0);
        assert.equal(await credit(2, 'pay_b', 100), 0, 'Marker sperrt den späteren Kauf');
        assert.equal(await balance(2), 0);

        // 3) Gleichzeitig: Bestätigung und Erstattung derselben Zahlung. Egal wer zuerst die Sperre hat,
        //    am Ende steht nie Guthaben aus einer erstatteten Zahlung auf dem Konto.
        const [c, r] = await Promise.all([credit(3, 'pay_c', 100), clawBack(3, 'pay_c')]);
        assert.ok((c === 100 && r === 100) || (c === 0 && r === 0), `credit=${c} clawback=${r}`);
        assert.equal(await balance(3), 0);

        // 4) Doppelte Gutschrift bleibt einfach.
        assert.equal(await credit(4, 'pay_d', 50), 50);
        assert.equal(await credit(4, 'pay_d', 50), 0);
        assert.equal(await balance(4), 50);
        console.log('rueckbuchung: alle Prüfungen bestanden');
    } finally {
        await pool.query(`DROP SCHEMA IF EXISTS demo_clawback CASCADE`);
        await pool.end();
    }
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((err) => { console.error(err); process.exit(1); });
