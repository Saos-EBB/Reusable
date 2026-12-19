/*
 * Redis-Cache mit Sentinel für „gibt es nicht“
 *
 * Wozu:      Werte aus der DB (Einstellungen, „existiert dieser Nutzer noch?“) werden kurz in Redis gehalten.
 *            Ein normaler Cache merkt sich aber nur Treffer. Fragt man oft nach Schlüsseln, die es nicht gibt
 *            (typisch bei getNumber(key, fallback): der Schlüssel wurde nie gesetzt), geht JEDER Aufruf an die DB.
 * Ablauf:    1. Lesen: Redis fragen. null = noch nicht gecacht, Sentinel = nachgesehen und nicht vorhanden.
 *            2. Bei null die DB fragen und das Ergebnis cachen: den Wert oder eben den Sentinel, beides mit TTL.
 *            3. Schreiben: erst DB, dann den Cache-Eintrag LÖSCHEN (nicht setzen).
 *            4. Redis ist nur Cache: Jeder Redis-Fehler führt zum direkten Weg über die DB.
 * Herkunft:  eigenes Projekt (privat): backend/src/modules/core/system-settings/system-settings.service.ts,
 *            backend/src/common/guards/jwt-verify.helper.ts, backend/src/common/redis/redis.module.ts
 *            YourBrand: backend/src/modules/core/system-settings/system-settings.service.ts,
 *            backend/src/common/redis/redis-fail-open.ts
 * Braucht:   ioredis 6.0 (npm i ioredis; die verwendeten Aufrufe gibt es so auch in 5), Redis 7. Die „DB“ ist hier eine Map mit Zähler, damit man die Zugriffe sieht.
 * Starten:   REDIS_URL=redis://127.0.0.1:6379 node redis-cache-mit-miss-sentinel.ts
 * Geprüft:   ja, am 2026-11-15 mit dem Befehl oben gegen redis-server 7 (lokal, eigener Port)
 */
import { Redis } from "ioredis";
import assert from "node:assert/strict";

const TTL_SECONDS = 60;
// Muss ein Wert sein, den ein echter Eintrag nie hat. Ein leerer String taugt nicht, wenn "" ein gültiger Wert ist.
const MISS = "__MISS__";

// ---------- Fail-open ----------
// Nach einem Fehler wird Redis in diesem Prozess kurz gar nicht mehr gefragt. Sonst wartet bei hängendem Redis
// jeder Request pro Befehl den vollen Timeout ab, obwohl die DB sofort antworten könnte.
const SKIP_MS = 5000;
let skipUntil = 0;

export async function redisOr<T>(op: () => Promise<T>, fallback: T): Promise<T> {
  if (Date.now() < skipUntil) return fallback;
  try {
    return await op();
  } catch {
    skipUntil = Date.now() + SKIP_MS;
    return fallback;
  }
}

// ---------- Die langsame Quelle ----------
export interface SettingsDb {
  find(key: string): Promise<string | null>;
  save(key: string, value: string): Promise<void>;
}

// ---------- Der Cache davor ----------
export class Settings {
  private readonly db: SettingsDb;
  private readonly redis: Redis;

  constructor(db: SettingsDb, redis: Redis) {
    this.db = db;
    this.redis = redis;
  }

  private async getCached(key: string): Promise<string | null> {
    const cached = await redisOr(() => this.redis.get(`settings:${key}`), null);
    // Drei Zustände in einem String: null = unbekannt, MISS = bekannt nicht da, sonst = der Wert.
    if (cached !== null) return cached === MISS ? null : cached;

    const value = await this.db.find(key);
    // Auch der Sentinel bekommt eine TTL. Ohne sie bliebe ein später direkt in der DB angelegter
    // Schlüssel für immer unsichtbar.
    await redisOr(() => this.redis.set(`settings:${key}`, value ?? MISS, "EX", TTL_SECONDS), null);
    return value;
  }

  async getNumber(key: string, fallback: number): Promise<number> {
    const value = await this.getCached(key);
    if (value === null) return fallback;
    const n = Number.parseInt(value, 10);
    return Number.isNaN(n) ? fallback : n;
  }

  async set(key: string, value: string): Promise<void> {
    await this.db.save(key, value);
    // Löschen statt Setzen: Der Cache gehört allen Instanzen gemeinsam, jede liest beim nächsten Zugriff
    // frisch aus der DB. Setzen könnte bei zwei gleichzeitigen Schreibern den älteren Wert im Cache lassen.
    // Deshalb ist es auch ein geteilter Cache und keine Map im Prozess: Die sähe nur die eigene Änderung.
    // Schlägt das DEL fehl, bleibt der alte Wert höchstens TTL_SECONDS sichtbar.
    await redisOr(() => this.redis.del(`settings:${key}`), 0);
  }
}

// Dasselbe Prinzip für eine Ja/Nein-Frage auf dem heißen Pfad (Auth-Guard): '1'/'0' statt Wert/Sentinel.
// Bewusster Kompromiss: Ein gelöschter Nutzer gilt bis zum Ablauf der TTL noch als vorhanden. Wer das nicht
// tragen kann, löscht den Schlüssel beim Sperren/Löschen aktiv.
export async function existsCached(
  redis: Redis, id: string, lookup: (id: string) => Promise<boolean>, ttlSeconds = 15 * 60,
): Promise<boolean> {
  const cached = await redisOr(() => redis.get(`user:exists:${id}`), null);
  if (cached !== null) return cached === "1";
  const exists = await lookup(id);
  await redisOr(() => redis.set(`user:exists:${id}`, exists ? "1" : "0", "EX", ttlSeconds), null);
  return exists;
}

// ---------- Demo ----------

async function demo(): Promise<void> {
  const rows = new Map<string, string>();
  let dbReads = 0;
  const db: SettingsDb = {
    find: async (key) => { dbReads++; return rows.get(key) ?? null; },
    save: async (key, value) => void rows.set(key, value),
  };

  // keyPrefix: Alle Schlüssel der Anwendung liegen unter einem Namensraum, ohne dass der Code es wiederholt.
  // Wichtig, wenn sich mehrere Anwendungen ein Redis teilen. (Gilt nicht für KEYS/SCAN-Muster.)
  const redis = new Redis(process.env.REDIS_URL ?? "redis://127.0.0.1:6379", { keyPrefix: "demo-app:" });
  await redis.del("settings:max_items", "user:exists:u1");
  const settings = new Settings(db, redis);

  // Nie gesetzter Schlüssel: nur der erste Aufruf fragt die DB, danach antwortet der Sentinel.
  assert.equal(await settings.getNumber("max_items", 10), 10);
  assert.equal(await settings.getNumber("max_items", 10), 10);
  assert.equal(dbReads, 1);
  assert.equal(await redis.get("settings:max_items"), MISS);
  assert.ok((await redis.ttl("settings:max_items")) > 0);

  // Schreiben löscht den Eintrag (auch den Sentinel), der nächste Leser holt den neuen Wert.
  await settings.set("max_items", "25");
  assert.equal(await redis.get("settings:max_items"), null);
  assert.equal(await settings.getNumber("max_items", 10), 25);
  assert.equal(await settings.getNumber("max_items", 10), 25);
  assert.equal(dbReads, 2);

  // Ja/Nein-Variante: auch das „nein“ wird gecacht.
  let lookups = 0;
  const lookup = async () => { lookups++; return false; };
  assert.equal(await existsCached(redis, "u1", lookup), false);
  assert.equal(await existsCached(redis, "u1", lookup), false);
  assert.equal(lookups, 1);

  // Redis weg: Die Werte kommen trotzdem, direkt aus der DB.
  const dead = new Redis({ host: "127.0.0.1", port: 1, lazyConnect: true, enableOfflineQueue: false, retryStrategy: () => null });
  dead.on("error", () => {}); // ohne Listener wirft ioredis den Verbindungsfehler als unbehandeltes Event
  assert.equal(await new Settings(db, dead).getNumber("max_items", 10), 25);
  assert.equal(dbReads, 3);

  await redis.del("settings:max_items", "user:exists:u1");
  // Beim Herunterfahren trennen (in NestJS: onModuleDestroy), sonst hält die offene Verbindung den Prozess am Leben.
  redis.disconnect();
  dead.disconnect();
  console.log("ok");
}

demo();
