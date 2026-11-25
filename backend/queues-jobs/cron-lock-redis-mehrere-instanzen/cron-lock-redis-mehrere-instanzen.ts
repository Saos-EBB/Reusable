/*
 * Geplante Jobs auf mehreren Instanzen: genau ein Lauf pro Termin über eine Redis-Sperre
 *
 * Wozu:      Läuft die App in mehreren Instanzen, feuert jeder Cron-Job in jeder Instanz: Mahnungen gehen
 *            dreifach raus, Abbuchungen laufen doppelt. Jobs nur in EINER Instanz zu planen, ist keine
 *            Lösung (fällt sie aus, läuft nichts mehr). Hier planen alle Instanzen, und pro Termin gewinnt
 *            eine die Sperre.
 * Ablauf:    1. Vor dem Lauf: `SET cron:<name> <token> PX <Obergrenze> NX`. NX = nur setzen, wenn es den
 *               Schlüssel nicht gibt. Antwort OK -> diese Instanz läuft. Sonst: still zurückkehren.
 *            2. Job ausführen.
 *            3. Danach per Lua-Skript: gehört die Sperre noch mir (Token-Vergleich)? Dann NICHT löschen,
 *               sondern bis `minGapMs` nach dem Start stehen lassen.
 *            4. Stirbt die Instanz mitten im Lauf, gibt die Obergrenze (PX) die Sperre von selbst frei.
 *            5. Redis nicht erreichbar: der Lauf fällt aus.
 * Herkunft:  YourBrand: backend/src/common/redis/cron-lock.service.ts; Nutzung in
 *            backend/src/modules/(intern)/(intern); Begründung in backend/docs/architecture.md (2026-10-26)
 * Braucht:   ioredis 6 (npm i ioredis), redis-server 7 im PATH (die Demo startet einen eigenen auf
 *            Port 6393 und beendet ihn wieder).
 * Starten:   node cron-lock-redis-mehrere-instanzen.ts
 * Geprüft:   ja, am 2026-11-15 mit `node cron-lock-redis-mehrere-instanzen.ts` und `tsc --noEmit --strict`
 *
 * Warum die Sperre nach dem Lauf stehen bleibt (Schritt 3): Die Uhren der Instanzen gehen nie ganz gleich.
 * Ist der Job nach 200 ms fertig und die Sperre sofort weg, startet eine Instanz, deren Uhr 2 s nachgeht,
 * denselben Termin noch einmal. `minGapMs` muss deshalb KÜRZER sein als das Intervall (jede Minute -> 50 s),
 * sonst blockiert die Sperre den nächsten Termin.
 *
 * Entscheidungen aus dem Projekt:
 * - Redis weg heißt Jobs pausieren: lieber ein ausgelassener Lauf als doppelte Buchungen. Der nächste
 *   Termin holt es nach, wenn der Job "alles Fällige" abarbeitet statt "genau diesen Termin".
 * - Die Sperre macht Doppelläufe sehr unwahrscheinlich, nicht unmöglich (Lauf länger als die Obergrenze).
 *   Zustandswechsel im Job deshalb zusätzlich atomar schreiben: `UPDATE ... WHERE status = 'active'`.
 * - Die Jobs blieben im API-Prozess (kein eigener Worker), weil sie Socket-Events an verbundene Clients auslösen.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';

// Freigabe nur durch den Besitzer. Ausführlich kommentiert in cron-lock-redis-mehrere-instanzen.lua.
// ACHTUNG: Dieser Text steht zweimal (hier als String, daneben als .lua-Datei, damit die .ts allein läuft)
// und MUSS identisch bleiben: jede Änderung an beiden Stellen machen.
// Ohne den Token-Vergleich löscht ein Lauf, der die Obergrenze überschritten hat, die Sperre der Instanz,
// die inzwischen übernommen hat, und eine dritte startet parallel.
const RELEASE = `if redis.call('get', KEYS[1]) == ARGV[1] then
  if tonumber(ARGV[2]) > 0 then return redis.call('pexpire', KEYS[1], ARGV[2]) end
  return redis.call('del', KEYS[1])
end
return 0`;

export class CronLock {
    private readonly redis: Redis;
    private readonly maxRunMs: number;
    private readonly warn: (message: string) => void;

    /**
     * maxRunMs: Obergrenze, nach der die Sperre von selbst verfällt (Instanz gestorben, Job hängt).
     * Großzügig wählen: länger als der längste Job je dauert, sonst laufen zwei gleichzeitig.
     */
    constructor(redis: Redis, opts: { maxRunMs?: number; warn?: (message: string) => void } = {}) {
        this.redis = redis;
        this.maxRunMs = opts.maxRunMs ?? 10 * 60_000;
        this.warn = opts.warn ?? console.warn;
    }

    /** true = dieser Aufruf hat den Job ausgeführt. Fehler des Jobs werden durchgereicht. */
    async runOnce(name: string, minGapMs: number, fn: () => Promise<void>): Promise<boolean> {
        const key = `cron:${name}`;
        // Zufälliger Token pro Lauf (nicht pro Instanz): auch zwei Läufe derselben Instanz unterscheiden sich.
        const token = randomUUID();
        try {
            // SET ... NX PX ist EIN atomarer Befehl. Nicht SETNX und danach EXPIRE: stirbt der Prozess
            // dazwischen, bleibt die Sperre ohne Ablaufzeit für immer stehen.
            if (!(await this.redis.set(key, token, 'PX', this.maxRunMs, 'NX'))) return false;
        } catch (err) {
            this.warn(`${name}: redis unreachable, run skipped (${(err as Error).message})`);
            return false;
        }
        const start = Date.now();
        try {
            await fn();
            return true;
        } finally {
            // Rest bis minGapMs nach dem START (nicht nach dem Ende). Ein Fehler beim Freigeben darf den Job
            // nicht nachträglich scheitern lassen; die Obergrenze räumt dann auf.
            await this.redis.eval(RELEASE, 1, key, token, Math.max(0, minGapMs - (Date.now() - start)))
                .catch(() => undefined);
        }
    }
}

// Verwendung mit @nestjs/schedule (in JEDER Instanz so registriert):
//
//   @Cron(CronExpression.EVERY_MINUTE)
//   async closeExpired() {
//       await this.cronLock.runOnce('close-expired', 50_000, async () => { ...alles Fällige abarbeiten... });
//   }
//
//   @Cron(CronExpression.EVERY_5_MINUTES)   ->   runOnce('cleanup', 4 * 60_000, ...)

// ---------------------------------------------------------------------------------------------
// Demo: drei "Instanzen" (drei Verbindungen) gegen einen eigenen redis-server
// ---------------------------------------------------------------------------------------------
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function demo() {
    const port = 6393;
    const server = spawn('redis-server', ['--port', String(port), '--save', '', '--appendonly', 'no'], { stdio: 'ignore' });
    await sleep(500);
    const connect = () => {
        const redis = new Redis({ host: '127.0.0.1', port, commandTimeout: 500, maxRetriesPerRequest: 1 });
        redis.on('error', () => { }); // sonst beendet ein Verbindungsfehler den Prozess
        return redis;
    };
    const clients = [connect(), connect(), connect()];
    const warnings: string[] = [];
    const instances = clients.map((redis) => new CronLock(redis, { warn: (m) => warnings.push(m) }));
    let runs = 0;
    const job = async () => { runs++; await sleep(30); };
    try {
        // 1. Derselbe Termin feuert in allen drei Instanzen: genau eine läuft
        const first = await Promise.all(instances.map((i) => i.runOnce('demo', 300, job)));
        assert.equal(runs, 1);
        assert.equal(first.filter(Boolean).length, 1);

        // 2. Instanz mit nachgehender Uhr kommt 100 ms später: Sperre steht noch (minGap), kein zweiter Lauf
        await sleep(100);
        assert.equal(await instances[2].runOnce('demo', 300, job), false);
        const ttl = await clients[0].pttl('cron:demo');
        assert.ok(ttl > 0 && ttl <= 300, `Sperre läuft mit dem Rest von minGap aus (${ttl} ms)`);

        // 3. Nächster Termin (nach minGap): wieder genau ein Lauf
        await sleep(300);
        await Promise.all(instances.map((i) => i.runOnce('demo', 300, job)));
        assert.equal(runs, 2);

        // 4. Andere Jobs haben eigene Sperren
        assert.equal(await instances[0].runOnce('other', 0, job), true);
        assert.equal(await clients[0].exists('cron:other'), 0); // minGap 0 -> sofort freigegeben

        // 5. Lauf überschreitet die Obergrenze: Sperre verfällt, eine andere Instanz übernimmt.
        //    Der langsame Lauf darf beim Aufräumen die fremde Sperre NICHT anfassen.
        const impatient = new CronLock(clients[0], { maxRunMs: 50 });
        const slow = impatient.runOnce('slow', 0, () => sleep(150));
        await sleep(80);
        await clients[1].set('cron:slow', 'token-of-instance-2', 'PX', 5000, 'NX');
        await slow;
        assert.equal(await clients[1].get('cron:slow'), 'token-of-instance-2');

        // 6. Fehler im Job: wird durchgereicht, die Sperre bleibt trotzdem bis minGap (kein Sofort-Retry nebenan)
        await assert.rejects(instances[0].runOnce('failing', 200, async () => { throw new Error('boom'); }), /boom/);
        assert.equal(await instances[1].runOnce('failing', 200, job), false);

        // 7. Redis weg: Lauf fällt aus, kein Fehler nach außen, eine Warnung
        server.kill('SIGKILL');
        await sleep(200);
        const before = runs;
        assert.equal(await instances[0].runOnce('demo', 300, job), false);
        assert.equal(runs, before);
        assert.match(warnings[0], /redis unreachable, run skipped/);
        console.log('ok: ein Lauf pro Termin, Sperre bleibt bis minGap, fremde Sperre unangetastet, ohne Redis ausgelassen');
    } finally {
        server.kill('SIGKILL');
        clients.forEach((c) => c.disconnect());
    }
}

demo().catch((err) => { console.error(err); process.exit(1); });
