/*
 * Tageskontingent atomar: erst INCR, über dem Limit DECR zurück, bei Redis-Ausfall nur die DB-Zählung
 * Wozu:      "Kostenlos 50 Aktionen pro Tag" (Swipes, Exporte, KI-Anfragen). Prüfen-dann-Eintragen
 *            (GET zähler; wenn < 50: Aktion; INCR) lässt bei parallelen Requests mehr durch: alle lesen 49,
 *            alle dürfen. Ein Lock pro Nutzer wäre teuer. INCR ist in Redis atomar und gibt den NEUEN Stand
 *            zurück: das ist Prüfen und Eintragen in einem Schritt.
 * Ablauf:    1. MULTI: INCR quota:<user>, EXPIRE quota:<user> 86400 NX  (Ablauf nur beim ersten Treffer setzen).
 *            2. Parallel die DB-Zählung der letzten 24 h holen (die Wahrheit, falls Redis leer oder weg ist).
 *            3. Neuer Stand > Limit ODER DB-Zählung ≥ Limit → DECR (den eigenen Schritt zurückgeben) und ablehnen.
 *               Ohne das DECR würde jeder abgelehnte Versuch weiterzählen; nach Mitternacht wäre der Zähler
 *               nicht 0, sondern "Limit + Zahl der Fehlversuche".
 *            4. Redis weg: INCR liefert nichts, es entscheidet allein die DB-Zählung (weicher, aber nicht offen).
 * Herkunft:  myWebLib: skeletons/s4-community/backend/src/modules/core/matching/swipe.service.ts (enforceSwipeLimit)
 * Braucht:   Node 22 für die Demo (Redis und DB als kleine Fakes). Im Projekt: ioredis, Redis 7 (EXPIRE … NX).
 * Starten:   node tageskontingent-incr-mit-rueckbuchung.ts
 * Geprüft:   ja, am 2026-12-02 mit `node tageskontingent-incr-mit-rueckbuchung.ts` (Node 22.23, Fakes statt
 *            Redis/DB, 30 parallele Aufrufe gegen Limit 10) und tsc --noEmit --strict. Nicht gegen echtes Redis.
 *
 * Bewusst so:
 * - Fenster: 24 h ab dem ersten Treffer (EXPIRE … NX). Im Original stand EXPIRE ohne NX, das verlängert das
 *   Fenster mit jeder Aktion; wer dauernd aktiv ist, kommt dann nie unter das Limit zurück. Für "pro Kalendertag"
 *   den Schlüssel mit Datum bauen (quota:<user>:2026-12-02) und EXPIRE großzügig setzen.
 * - Redis und DB können auseinanderlaufen (Redis-Neustart = Zähler 0). Darum zählt die DB mit, und die strengere
 *   der beiden Zahlen gewinnt.
 * - Die eigentliche Aktion danach kann noch scheitern (Validierung, DB). Dann ebenfalls DECR, sonst kostet ein
 *   Fehler ein Kontingent.
 */
import assert from 'node:assert/strict';

const LIMIT = 10;
const WINDOW_S = 86_400;

/** Ausschnitt aus ioredis, den wir brauchen. multi().exec() liefert [[err, wert], …]. */
export type RedisLike = {
    multi(): { incr(k: string): any; expire(k: string, s: number, mode: 'NX'): any; exec(): Promise<[Error | null, unknown][] | null> };
    decr(k: string): Promise<number>;
};
type CountInDb = (userId: string) => Promise<number>;   // SELECT count(*) FROM actions WHERE user_id = $1 AND at > now() - interval '24 hours'

class QuotaExceeded extends Error {}

async function redisOr<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
    try { return await fn(); } catch { return fallback; }
}

export async function takeQuota(userId: string, redis: RedisLike, countInDb: CountInDb, limit = LIMIT): Promise<void> {
    const key = `quota:${userId}`;
    const [dbCount, res] = await Promise.all([
        countInDb(userId),
        redisOr(() => redis.multi().incr(key).expire(key, WINDOW_S, 'NX').exec(), null),
    ]);
    const counted = Number(res?.[0]?.[1] ?? 0);   // Stand inkl. dieses Versuchs, 0 = Redis weg
    if (counted > limit || dbCount >= limit) {
        if (counted) await redisOr(() => redis.decr(key), 0);   // eigenen Schritt zurückgeben
        throw new QuotaExceeded(`Tageslimit erreicht (${limit})`);
    }
}

// ---- Demo -----------------------------------------------------------------------------------------------
if (import.meta.url === `file://${process.argv[1]}`) {
    const tick = () => new Promise((r) => setTimeout(r, Math.random() * 3));
    // Fake-Redis: INCR/DECR wie Redis atomar (ein Schritt ohne await dazwischen), Antwort kommt verzögert.
    const store = new Map<string, number>();
    let down = false;
    const redis: RedisLike = {
        multi() {
            const ops: (() => unknown)[] = [];
            const m = {
                incr: (k: string) => (ops.push(() => { store.set(k, (store.get(k) ?? 0) + 1); return store.get(k); }), m),
                expire: (_k: string, _s: number, _mode: 'NX') => (ops.push(() => 1), m),
                exec: async () => { if (down) throw new Error('ECONNREFUSED'); const out = ops.map((op) => [null, op()] as [null, unknown]); await tick(); return out; },
            };
            return m;
        },
        async decr(k) { if (down) throw new Error('ECONNREFUSED'); store.set(k, (store.get(k) ?? 0) - 1); await tick(); return store.get(k)!; },
    };
    // Fake-DB: zählt erfolgreiche Aktionen.
    const done = new Map<string, number>();
    const countInDb: CountInDb = async (u) => { await tick(); return done.get(u) ?? 0; };
    const act = async (u: string) => { await takeQuota(u, redis, countInDb); done.set(u, (done.get(u) ?? 0) + 1); };

    // 30 gleichzeitige Versuche, Limit 10: genau 10 kommen durch.
    const results = await Promise.allSettled(Array.from({ length: 30 }, () => act('a')));
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 10);
    assert.ok(results.filter((r) => r.status === 'rejected').every((r) => (r as PromiseRejectedResult).reason instanceof QuotaExceeded));
    assert.equal(store.get('quota:a'), 10, 'abgelehnte Versuche haben ihren Schritt zurückgegeben');

    // Gegenprobe: Prüfen-dann-Eintragen lässt bei parallelen Requests mehr durch.
    let naiveCounter = 0, naivePassed = 0;
    await Promise.all(Array.from({ length: 30 }, async () => {
        const seen = naiveCounter; await tick();          // GET
        if (seen < LIMIT) { naiveCounter++; naivePassed++; } // dann INCR
    }));
    assert.ok(naivePassed > LIMIT, `naiv kamen ${naivePassed} durch`);

    // Redis weg: die DB-Zählung entscheidet, nichts wirft außer dem Limit.
    down = true;
    for (let i = 0; i < 3; i++) await act('b');
    done.set('b', LIMIT);
    await assert.rejects(act('b'), QuotaExceeded);
    // Redis zurück, aber leer (Neustart): die DB hält das Limit trotzdem.
    down = false;
    await assert.rejects(act('b'), QuotaExceeded);
    console.log(`ok: 10 von 30 parallel, Zähler sauber, naiv ${naivePassed}, Redis-Ausfall über die DB`);
}
