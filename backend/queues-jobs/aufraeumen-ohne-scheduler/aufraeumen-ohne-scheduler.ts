/*
 * Aufräumen ohne Scheduler: im ohnehin laufenden Aufruf, höchstens einmal pro Stunde, ohne zu warten
 * Wozu:      Eine öffentliche Kasse legt bei jedem Aufruf eine offene Bestellung an; die meisten werden nie bezahlt.
 *            Für das Löschen alter Leichen lohnt sich in einer kleinen App kein Cron, keine Queue, kein Redis.
 *            Der Kassen-Aufruf selbst kommt regelmäßig vorbei und kann es nebenbei anstoßen.
 * Ablauf:    1. Pro Prozess den Zeitpunkt des letzten Laufs merken. Ist er jünger als das Intervall: nichts tun.
 *            2. Sonst den Zeitpunkt SOFORT setzen (vor dem await), damit parallele Aufrufe nicht alle starten.
 *            3. Das DELETE nicht abwarten (fire-and-forget), Fehler nur loggen: die Kasse darf nie daran scheitern.
 *            4. Das DELETE ist idempotent; laufen mehrere Instanzen, räumt eben jede einmal pro Stunde.
 * Herkunft:  myWebLib: skeletons/s2-product/api/src/shop.service.ts (cleanupOrders, CLEANUP_EVERY_MS)
 * Braucht:   Node 22 für die Demo. Im Projekt: das SQL unten gegen PostgreSQL.
 * Starten:   node aufraeumen-ohne-scheduler.ts
 * Geprüft:   ja, am 2026-12-02 mit `node aufraeumen-ohne-scheduler.ts` (Node 22.23, Uhr und DELETE simuliert) und
 *            tsc --noEmit --strict. Das SQL nur gelesen.
 *
 * Grenze: Kommt niemand vorbei, räumt niemand. Für Pflichtfristen (Löschfristen nach DSGVO) einen echten Cron nehmen.
 */
import assert from 'node:assert/strict';

// Abgelaufene Kassen sind tot und fliegen nach einem Tag; "pending" länger, weil Überweisung/Lastschrift
// Tage brauchen kann (siehe backend/zahlung/stripe-checkout-bezahlt-und-abo).
export const CLEANUP_SQL = `
    DELETE FROM orders
     WHERE (status = 'expired' AND created_at < now() - interval '24 hours')
        OR (status = 'pending' AND created_at < now() - interval '30 days')`;

export function everyAtMost(intervalMs: number, job: () => Promise<unknown>, onError: (e: Error) => void, now = Date.now) {
    let last = -Infinity;
    return function maybeRun(): void {
        if (now() - last < intervalMs) return;
        last = now();   // vor dem Start setzen: parallele Aufrufe im selben Prozess starten nicht doppelt
        job().catch((e: Error) => onError(e));
    };
}

// ---- Demo -----------------------------------------------------------------------------------------------
if (import.meta.url === `file://${process.argv[1]}`) {
    let clock = 0, runs = 0, fail = false;
    const errors: string[] = [];
    const cleanup = everyAtMost(3_600_000, async () => { runs++; if (fail) throw new Error('DB weg'); }, (e) => errors.push(e.message), () => clock);
    const checkout = async () => { cleanup(); return 'ok'; };   // die Kasse wartet nie auf das Aufräumen

    await Promise.all(Array.from({ length: 50 }, checkout));
    assert.equal(runs, 1, '50 gleichzeitige Kassen, ein Lauf');
    clock += 59 * 60_000;
    await checkout();
    assert.equal(runs, 1, 'nach 59 Minuten noch nicht');
    clock += 60_000;
    fail = true;
    assert.equal(await checkout(), 'ok', 'Fehler beim Aufräumen bricht die Kasse nicht');
    await new Promise((r) => setImmediate(r));
    assert.equal(runs, 2);
    assert.deepEqual(errors, ['DB weg']);
    console.log('ok: höchstens einmal pro Stunde, nebenbei, Fehler nur im Log');
}
