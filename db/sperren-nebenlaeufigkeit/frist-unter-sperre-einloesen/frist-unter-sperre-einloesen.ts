/*
 * Frist und Nutzeraktion konkurrieren: Zeile sperren, Frist atomar einlösen, Events erst nach dem Commit
 * Wozu:      Eine Reservierung (Sitzplatz, Angebot, Auktionsgebot, Einladung) hat eine Frist. Bis dahin kann
 *            der Nutzer bestätigen; danach verfällt sie. Den Verfall lösen ein Timer im Prozess UND ein Cron als
 *            Rückfall aus, auf mehreren Instanzen. Drei Rennen sind zu verhindern:
 *            - Timer und Cron feuern gleichzeitig: der Verfall darf nur einmal passieren (ein Event, eine Mail).
 *            - Nutzer bestätigt in derselben Millisekunde, in der der Timer feuert: genau einer gewinnt.
 *            - Ein Event geht raus, die Transaktion rollt danach zurück: Clients sehen etwas, das nie war.
 * Ablauf:    1. Beide Wege (confirm, expire) beginnen mit SELECT … FOR UPDATE auf DIESELBE Zeile, in derselben
 *               Reihenfolge, wenn mehrere Zeilen beteiligt sind. Ab da laufen sie nacheinander.
 *            2. expire(): die Frist per UPDATE … SET deadline = NULL WHERE … AND deadline <= now() RETURNING
 *               einlösen. Nur wer eine Zeile zurückbekommt, macht weiter; alle anderen Läufe enden still.
 *            3. confirm(): unter der Sperre Status und Frist prüfen (deadline > now()), dann bestätigen und die
 *               Frist löschen. Ein danach feuernder Timer findet keine Frist mehr.
 *            4. Events sammeln die Funktionen in einer Liste und senden sie erst nach dem COMMIT.
 * Herkunft:  myWebLib: skeletons/s4-community/backend/src/modules/(intern)/(intern)
 *            (lockGame, applyMove, handleReadyTimeout, claimExpiredMoveDeadline); dort für Spielzüge, hier neutral
 * Braucht:   PostgreSQL (13+), Node 22, npm-Paket pg 8 (+ @types/pg für tsc).
 * Starten:   npm i pg && createdb ref_demo && PGDATABASE=ref_demo node frist-unter-sperre-einloesen.ts
 *            (eigenes Schema demo_deadline, wird am Ende gelöscht)
 * Geprüft:   teilweise: am 2026-12-02 mit tsc --noEmit --strict (pg-Typen), nicht gegen eine Datenbank.
 *
 * Bewusst so:
 * - now() ist der Transaktionsbeginn, nicht die Uhr der Instanz. Alle Instanzen vergleichen gegen dieselbe Uhr
 *   (die der DB), auch wenn ihre eigenen Uhren auseinanderlaufen.
 * - Der Timer ist nur ein Beschleuniger. Ohne Cron-Rückfall bleibt eine Reservierung nach einem Neustart ewig
 *   offen. Der Cron ruft dieselbe expire() für alle Zeilen mit deadline <= now().
 * - Die Frist wird beim Einlösen auf NULL gesetzt statt nur der Status geändert: so ist "Frist offen" an einer
 *   Spalte ablesbar, und ein Partial-Index auf (deadline) WHERE deadline IS NOT NULL bleibt klein.
 */
import assert from 'node:assert/strict';
import { Pool, type PoolClient } from 'pg';

const pool = new Pool({ max: 8 });   // Verbindung über PG*-Umgebungsvariablen

type Event = { type: 'confirmed' | 'expired'; id: number };
const sent: Event[] = [];
const emit = (e: Event) => sent.push(e);   // im Projekt: Event-Bus, WebSocket, Mail-Queue

/** Transaktion mit "nach dem Commit"-Liste. Bei Rollback wird nichts gesendet. */
async function inTx<T>(fn: (tx: PoolClient, after: (cb: () => void) => void) => Promise<T>): Promise<T> {
    const tx = await pool.connect();
    const later: (() => void)[] = [];
    try {
        await tx.query('BEGIN');
        await tx.query('SET LOCAL search_path = demo_deadline');
        const out = await fn(tx, (cb) => later.push(cb));
        await tx.query('COMMIT');
        for (const cb of later) cb();   // erst jetzt ist der Zustand für alle sichtbar
        return out;
    } catch (err) {
        await tx.query('ROLLBACK');
        throw err;
    } finally {
        tx.release();
    }
}

class TooLate extends Error {}

const lock = (tx: PoolClient, id: number) =>
    tx.query<{ status: string }>(`SELECT status FROM reservations WHERE id = $1 FOR UPDATE`, [id]);

export async function confirm(id: number): Promise<void> {
    await inTx(async (tx, after) => {
        if (!(await lock(tx, id)).rowCount) throw new Error('unbekannte Reservierung');
        // Prüfung UND Änderung in einem Statement, unter der Sperre. Frist in der DB-Uhr prüfen.
        const { rowCount } = await tx.query(
            `UPDATE reservations SET status = 'confirmed', deadline = NULL
              WHERE id = $1 AND status = 'pending' AND deadline > now()`, [id]);
        if (!rowCount) throw new TooLate('Frist abgelaufen oder schon entschieden');
        after(() => emit({ type: 'confirmed', id }));
    });
}

/** Vom Timer und vom Cron aufgerufen, beliebig oft, auf beliebig vielen Instanzen. true = dieser Lauf hat verfallen lassen. */
export async function expire(id: number): Promise<boolean> {
    return inTx(async (tx, after) => {
        if (!(await lock(tx, id)).rowCount) return false;
        // Die Frist einlösen = löschen. Nur ein Lauf bekommt die Zeile zurück.
        const { rowCount } = await tx.query(
            `UPDATE reservations SET status = 'expired', deadline = NULL
              WHERE id = $1 AND status = 'pending' AND deadline IS NOT NULL AND deadline <= now()
              RETURNING id`, [id]);
        if (!rowCount) return false;
        // Hier stünde die Folgearbeit (Platz freigeben, Nachrücker benachrichtigen) – noch in der Transaktion.
        after(() => emit({ type: 'expired', id }));
        return true;
    });
}

/** Cron-Rückfall: alle fälligen Fristen, jede in ihrer eigenen Transaktion. */
export async function expireDue(): Promise<number> {
    const { rows } = await pool.query<{ id: number }>(
        `SELECT id FROM demo_deadline.reservations WHERE deadline IS NOT NULL AND deadline <= now() ORDER BY id LIMIT 500`);
    let n = 0;
    for (const { id } of rows) if (await expire(id)) n++;
    return n;
}

// ───────────────────────────── Demo mit Prüfungen ─────────────────────────────
async function main(): Promise<void> {
    await pool.query(`DROP SCHEMA IF EXISTS demo_deadline CASCADE`);
    await pool.query(`
        CREATE SCHEMA demo_deadline;
        CREATE TABLE demo_deadline.reservations (
            id       int PRIMARY KEY,
            status   text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'expired')),
            deadline timestamptz);
        CREATE INDEX ON demo_deadline.reservations (deadline) WHERE deadline IS NOT NULL;
        INSERT INTO demo_deadline.reservations (id, deadline) VALUES
            (1, now() + interval '1 hour'),     -- wird rechtzeitig bestätigt
            (2, now() - interval '1 second'),   -- schon fällig: Timer und Cron feuern gleichzeitig
            (3, now() - interval '1 second'),   -- fällig, Nutzer klickt trotzdem noch
            (4, now() + interval '1 hour');     -- Timer feuert zu früh (Uhrabweichung)`);
    try {
        await confirm(1);
        assert.equal(await expire(1), false, 'bestätigte Reservierung verfällt nicht mehr');

        // Fünf Läufe gleichzeitig (Timer auf zwei Instanzen, drei Cron-Läufe rufen dieselbe expire): einer gewinnt.
        const wins = await Promise.all([expire(2), expire(2), expire(2), expire(2), expire(2)]);
        assert.equal(wins.filter(Boolean).length, 1, 'nur ein Verfall');

        // Nutzer und Timer gleichzeitig bei fälliger Frist: der Timer gewinnt, der Klick bekommt TooLate.
        const [c, e] = await Promise.allSettled([confirm(3), expire(3)]);
        assert.equal(c.status, 'rejected');
        assert.ok((c as PromiseRejectedResult).reason instanceof TooLate);
        assert.equal((e as PromiseFulfilledResult<boolean>).value, true);

        // Zu früh gefeuerter Timer ändert nichts, die DB-Uhr entscheidet.
        assert.equal(await expire(4), false);
        await confirm(4);

        assert.equal(await expireDue(), 0, 'der Cron findet nichts mehr');
        assert.deepEqual(sent.filter((x) => x.type === 'expired').map((x) => x.id).sort(), [2, 3], 'je ein Verfalls-Event');
        assert.deepEqual(sent.filter((x) => x.type === 'confirmed').map((x) => x.id).sort(), [1, 4]);
        console.log('frist: alle Prüfungen bestanden');
    } finally {
        await pool.query(`DROP SCHEMA IF EXISTS demo_deadline CASCADE`);
        await pool.end();
    }
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((err) => { console.error(err); process.exit(1); });
