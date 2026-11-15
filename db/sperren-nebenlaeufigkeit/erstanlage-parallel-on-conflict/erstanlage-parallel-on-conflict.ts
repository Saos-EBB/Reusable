/*
 * Zeile beim ersten Zugriff anlegen, ohne dass parallele Requests kollidieren
 * Wozu:      "Konto fehlt? Dann anlegen und Startguthaben buchen." Als Lesen-dann-Anlegen ist das ein
 *            Rennen: zwei erste Requests desselben Users (zwei Tabs, Lasttest) sehen beide "fehlt".
 *            Dann scheitert einer am Primärschlüssel oder das Startguthaben wird doppelt gebucht.
 * Ablauf:    1. Schneller Weg: Zeile vorhanden? Dann fertig.
 *            2. INSERT ... ON CONFLICT (user_id) DO NOTHING RETURNING user_id.
 *            3. Nur wer eine Zeile zurückbekommt, hat angelegt und bucht das Startguthaben.
 *            4. Läuft der Aufrufer schon in einer Transaktion, deren Verbindung benutzen.
 * Herkunft:  YourBrand: backend/src/modules/(intern)/coin.service.ts (ensureBalance, inTransaction),
 *            Fehlerbericht backend/docs/errors.md (2026-10-23)
 * Braucht:   PostgreSQL (geprüft mit 16), Node 22, npm-Paket pg 8 (+ @types/pg für tsc).
 * Starten:   npm i pg && createdb ref_demo && PGDATABASE=ref_demo node erstanlage-parallel-on-conflict.ts
 * Geprüft:   ja, am 2026-11-15 mit node erstanlage-parallel-on-conflict.ts (PostgreSQL 16, pg 8.23) und tsc --noEmit --strict
 */
import assert from 'node:assert/strict';
import { Pool, type PoolClient } from 'pg';

const pool = new Pool({ max: 10 });   // Verbindung über PG*-Umgebungsvariablen
const STARTING_COINS = 100;

/**
 * Mit `outer` läuft alles in der Transaktion des Aufrufers (eine Verbindung, gemeinsames Commit/Rollback),
 * sonst in einer eigenen. Eine eigene Transaktion INNERHALB einer fremden hielte zwei Pool-Verbindungen
 * gleichzeitig (unter Last läuft der Pool leer und alles steht) und wäre nicht atomar mit ihr: rollt
 * der Aufrufer zurück, bliebe das Konto trotzdem angelegt.
 */
async function inTransaction<T>(outer: PoolClient | undefined, fn: (tx: PoolClient) => Promise<T>): Promise<T> {
    if (outer) return fn(outer);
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

/** Legt beim ersten Zugriff das Konto mit Startguthaben an. Darf beliebig oft und parallel aufgerufen werden. */
async function ensureBalance(userId: number, outer?: PoolClient): Promise<void> {
    // Schneller Weg für den Normalfall. Nur eine Abkürzung: die Garantie liefert das INSERT darunter.
    const existing = await (outer ?? pool).query('SELECT 1 FROM coin_balances WHERE user_id = $1', [userId]);
    if (existing.rowCount) return;

    await inTransaction(outer, async (tx) => {
        const inserted = await tx.query(
            `INSERT INTO coin_balances (user_id, balance)
             VALUES ($1, $2)
             ON CONFLICT (user_id) DO NOTHING
             RETURNING user_id`,
            [userId, STARTING_COINS],
        );
        // Bei Konflikt liefert RETURNING keine Zeile: jemand anderes hat angelegt und bucht auch.
        if (inserted.rowCount === 0) return;
        await tx.query(
            `INSERT INTO coin_transactions (user_id, amount, type) VALUES ($1, $2, 'starting_bonus')`,
            [userId, STARTING_COINS],
        );
    });
}

// ───────────────────────────── Demo mit Prüfungen ─────────────────────────────
async function main(): Promise<void> {
    await pool.query(`
        DROP TABLE IF EXISTS coin_transactions, coin_balances;
        CREATE TABLE coin_balances (user_id int PRIMARY KEY, balance int NOT NULL);
        CREATE TABLE coin_transactions (id bigserial PRIMARY KEY, user_id int NOT NULL, amount int NOT NULL, type text NOT NULL);`);
    const count = async (table: string, userId: number) =>
        Number((await pool.query(`SELECT count(*) AS n FROM ${table} WHERE user_id = $1`, [userId])).rows[0].n);
    try {
        // Zehn "erste" Requests desselben Users gleichzeitig.
        await Promise.all(Array.from({ length: 10 }, () => ensureBalance(1)));
        assert.equal(await count('coin_balances', 1), 1, 'ein Konto');
        assert.equal(await count('coin_transactions', 1), 1, 'Startguthaben genau einmal gebucht');

        // In einer fremden Transaktion: rollt sie zurück, ist auch das Konto wieder weg.
        const tx = await pool.connect();
        try {
            await tx.query('BEGIN');
            await ensureBalance(2, tx);
            await tx.query('ROLLBACK');
        } finally {
            tx.release();
        }
        assert.equal(await count('coin_balances', 2), 0, 'Rollback des Aufrufers nimmt die Erstanlage mit');
        assert.equal(await count('coin_transactions', 2), 0);
        console.log('erstanlage: alle Prüfungen bestanden');
    } finally {
        await pool.query('DROP TABLE IF EXISTS coin_transactions, coin_balances');
        await pool.end();
    }
}

main().catch((err) => { console.error(err); process.exit(1); });
