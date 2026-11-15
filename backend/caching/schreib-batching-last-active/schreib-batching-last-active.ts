/*
 * Häufige Schreibzugriffe bündeln: last_active_at über Redis und Minuten-Flush
 *
 * Wozu:      „Zuletzt aktiv“ ändert sich bei jedem Request. Ein UPDATE pro Request ist die teuerste Art, einen
 *            Wert zu pflegen, den niemand sekundengenau braucht. Stattdessen merkt sich Redis den letzten
 *            Zeitstempel pro Nutzer, und ein Job schreibt einmal pro Minute alles in einem Statement in die DB.
 * Ablauf:    1. touch(userId) im Auth-Guard: ein HSET in einen Redis-Hash (Feld = Nutzer, Wert = Zeitstempel).
 *            2. Drosselung im Prozess: pro Nutzer höchstens ein Redis-Schreibvorgang je Minute.
 *            3. flush() jede Minute, über eine Redis-Sperre nur auf einer Instanz.
 *            4. flush benennt den Hash atomar um (RENAME) und verarbeitet die Kopie; neue touches landen in einem neuen Hash.
 *            5. Ein UPDATE ... FROM unnest(ids, zeiten) überträgt alle Werte auf einmal, danach die Kopie löschen.
 * Herkunft:  YourBrand: backend/src/common/last-active/last-active.service.ts
 *            Abweichung vom Original: Dort stehen die Zeiten in einzelnen Schlüsseln plus einem Set der betroffenen
 *            Nutzer, und nach dem Flush werden die gelesenen IDs per SREM entfernt. Ein touch zwischen Lesen und
 *            SREM für einen Nutzer, der schon im Set stand, geht dabei verloren. Das RENAME hier schließt die Lücke.
 * Braucht:   ioredis 6.0, pg 8.23 (npm i ioredis pg), Redis 7, PostgreSQL 16. In NestJS ruft @Cron(EVERY_MINUTE) flush() auf.
 *            SQL einzeln: schreib-batching-last-active.sql
 * Starten:   PGHOST=/var/run/postgresql PGUSER=<benutzer> PGDATABASE=<leere db> REDIS_URL=redis://127.0.0.1:6379 node schreib-batching-last-active.ts
 * Geprüft:   ja, am 2026-11-15 mit dem Befehl oben gegen PostgreSQL 16 und redis-server 7 (lokal, eigene Test-DB)
 */
import { Redis } from "ioredis";
import pg from "pg";
import assert from "node:assert/strict";

const DIRTY = "last_active:dirty";        // Hash: userId -> letzter Zeitstempel (ms)
const FLUSHING = "last_active:flushing";  // die umbenannte Kopie, die gerade in die DB geht
const LOCK = "last_active:flush-lock";
const TOUCH_INTERVAL_MS = 60_000;
const TOUCH_MEMORY_MAX = 50_000;

export class LastActive {
  // Wann dieser Prozess den Nutzer zuletzt nach Redis gemeldet hat.
  private readonly lastTouch = new Map<string, number>();

  private readonly redis: Redis;
  private readonly db: pg.Pool;

  constructor(redis: Redis, db: pg.Pool) {
    this.redis = redis;
    this.db = db;
  }

  // Aufruf im Guard OHNE await und mit .catch(() => {}):
  //   void lastActive.touch(userId).catch(() => {});
  // Der Request darf weder auf Redis warten noch an einem Redis-Fehler scheitern.
  async touch(userId: string, now = Date.now()): Promise<void> {
    // Der Flush läuft nur einmal pro Minute; häufigere Meldungen ändern am Ergebnis fast nichts,
    // kosten aber bei jedem Request einen Redis-Befehl.
    const last = this.lastTouch.get(userId);
    if (last !== undefined && now - last < TOUCH_INTERVAL_MS) return;
    // Obergrenze, damit die Map nicht unbegrenzt wächst. Leeren ist erlaubt: schlimmstenfalls gibt es
    // danach einmal pro Nutzer einen zusätzlichen Redis-Schreibvorgang.
    if (this.lastTouch.size >= TOUCH_MEMORY_MAX) this.lastTouch.clear();
    this.lastTouch.set(userId, now);
    // Ein Befehl, ein Schlüssel: Der Hash ist zugleich „wer ist betroffen“ und „mit welchem Wert“.
    await this.redis.hset(DIRTY, userId, now);
  }

  // Einmal pro Minute. Gibt die Zahl der übertragenen Nutzer zurück.
  async flush(): Promise<number> {
    // Bei mehreren Instanzen feuert der Timer auf jeder. SET NX EX lässt nur eine durch; die TTL liegt unter
    // dem Intervall, damit eine abgestürzte Instanz den nächsten Lauf nicht blockiert.
    if ((await this.redis.set(LOCK, "1", "EX", 50, "NX")) === null) return 0;

    // Liegt noch eine Kopie von einem abgebrochenen Lauf da, zuerst die abarbeiten (nicht überschreiben).
    if ((await this.redis.exists(FLUSHING)) === 0) {
      try {
        // Atomar: Ab hier schreiben touches in einen neuen DIRTY-Hash. Es gibt keinen Moment, in dem ein
        // touch gelesen-aber-noch-nicht-entfernt ist. (Redis Cluster: beide Schlüssel brauchen denselben
        // Hash-Tag, z. B. {last_active}:dirty.)
        await this.redis.rename(DIRTY, FLUSHING);
      } catch (err) {
        if (String(err).includes("no such key")) return 0; // nichts zu tun
        throw err;
      }
    }

    const entries = Object.entries(await this.redis.hgetall(FLUSHING)); // [[userId, "ms"], ...]
    const ids = entries.map(([id]) => id);
    const times = entries.map(([, ms]) => new Date(Number(ms)));

    // Ein Statement für alle Nutzer statt N UPDATEs: zwei gleich lange Arrays, unnest macht daraus Zeilen.
    // GREATEST schützt davor, dass ein älterer Wert (liegen gebliebene Kopie, Instanz mit nachgehender Uhr)
    // einen neueren überschreibt.
    await this.db.query(
      `UPDATE profiles p
          SET last_active_at = GREATEST(p.last_active_at, v.ts)
         FROM unnest($1::uuid[], $2::timestamptz[]) AS v(user_id, ts)
        WHERE p.user_id = v.user_id`,
      [ids, times],
    );

    // Erst nach erfolgreichem UPDATE löschen. Scheitert das UPDATE, bleibt die Kopie für den nächsten Lauf.
    await this.redis.del(FLUSHING);
    return ids.length;
  }
}

// ---------- Demo ----------

async function demo(): Promise<void> {
  const db = new pg.Pool(); // liest PGHOST, PGDATABASE usw. aus der Umgebung
  const redis = new Redis(process.env.REDIS_URL ?? "redis://127.0.0.1:6379");
  try {
    await db.query(`
      DROP TABLE IF EXISTS profiles;
      CREATE TABLE profiles (user_id uuid PRIMARY KEY, last_active_at timestamptz);
      INSERT INTO profiles (user_id) VALUES
        ('00000000-0000-0000-0000-000000000001'), ('00000000-0000-0000-0000-000000000002');
    `);
    await redis.del(DIRTY, FLUSHING, LOCK);
    const [a, b] = ["00000000-0000-0000-0000-000000000001", "00000000-0000-0000-0000-000000000002"] as const;
    const service = new LastActive(redis, db);
    const t0 = Date.UTC(2026, 0, 1, 12, 0, 0);

    // 100 Requests in einer Minute -> ein einziger Redis-Eintrag mit dem ersten Zeitstempel der Minute.
    for (let i = 0; i < 100; i++) await service.touch(a, t0 + i * 100);
    await service.touch(b, t0 + 5_000);
    assert.equal(await redis.hlen(DIRTY), 2);
    assert.equal(await redis.hget(DIRTY, a), String(t0));

    assert.equal(await service.flush(), 2);
    const read = async (id: string) =>
      (await db.query<{ t: Date | null }>(`SELECT last_active_at AS t FROM profiles WHERE user_id = $1`, [id])).rows[0]!.t;
    assert.equal((await read(a))!.getTime(), t0);
    assert.equal((await read(b))!.getTime(), t0 + 5_000);
    assert.equal(await redis.exists(DIRTY, FLUSHING), 0);

    // Die Sperre hält noch: Ein zweiter Lauf (andere Instanz, gleiche Minute) tut nichts.
    await service.touch(a, t0 + 61_000);
    assert.equal(await service.flush(), 0);
    await redis.del(LOCK); // „nächste Minute“

    // Abgebrochener Lauf: Die Kopie liegt noch da, inzwischen kam ein neuerer touch. Beide kommen an,
    // und der ältere Wert aus der Kopie überschreibt nichts Neueres.
    await redis.hset(FLUSHING, b, t0 - 60_000);
    assert.equal(await service.flush(), 1);                 // erst die alte Kopie
    assert.equal((await read(b))!.getTime(), t0 + 5_000);   // GREATEST: nicht zurückgesetzt
    await redis.del(LOCK);
    assert.equal(await service.flush(), 1);                 // dann der touch von a
    assert.equal((await read(a))!.getTime(), t0 + 61_000);

    await redis.del(DIRTY, FLUSHING, LOCK);
    await db.query(`DROP TABLE profiles`);
    console.log("ok");
  } finally {
    redis.disconnect();
    await db.end();
  }
}

demo();
