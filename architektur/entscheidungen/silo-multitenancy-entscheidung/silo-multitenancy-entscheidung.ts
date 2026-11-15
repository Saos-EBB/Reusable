/*
 * Silo-Mandantentrennung: alle Infrastruktur-Namen folgen aus dem Mandanten-Slug
 *
 * Wozu:      Jeder Mandant bekommt eine eigene Datenbank, einen eigenen Bucket und einen eigenen
 *            Redis-Namensraum auf geteilter Infrastruktur. Eine Funktion leitet alle Namen aus dem Slug ab,
 *            damit ein neuer Mandant ohne weitere Konfiguration getrennt ist.
 * Ablauf:    1. Slug aus der Env (TENANT) lesen und gegen ein enges Muster prüfen.
 *            2. tenantInfra(slug) liefert database, bucket, redisPrefix, queuePrefix.
 *            3. Alle Anbindungen (DB, Redis, Queue, Objektspeicher) nehmen ihre Namen nur von dort.
 *            4. Altlast: feste Namen aus der Env gelten nur für den Default-Mandanten.
 * Herkunft:  YourBrand: backend/src/common/tenant/tenant-infra.helper.ts, tenant-infra.helper.spec.ts,
 *            backend/src/common/redis/redis.module.ts, backend/src/common/queue/queue.module.ts,
 *            backend/src/database/data-source.ts, docs/multitenant.md
 * Braucht:   nichts (Node 22). Im Original PostgreSQL, Redis (ioredis), BullMQ, MinIO.
 * Starten:   node silo-multitenancy-entscheidung.ts
 * Geprüft:   ja, am 2026-11-15 mit node silo-multitenancy-entscheidung.ts (nur die Namensableitung, keine
 *            echten Verbindungen)
 */
import assert from 'node:assert/strict';

export interface TenantInfra {
  database: string;
  bucket: string;
  redisPrefix: string; // keyPrefix des normalen Redis-Clients (Cache, Rate-Limit-Zähler, …)
  queuePrefix: string; // eigene Option der Queue-Bibliothek: BullMQ verbietet keyPrefix auf seinen Verbindungen
}

type Env = Record<string, string | undefined>;

// Der Slug wird Teil eines Datenbank-, Bucket- und Key-Namens. Nur ein enges Muster zulassen, sonst wird aus
// einem Tippfehler in der Config ein kaputter oder fremder Name (und Datenbanknamen lassen sich nicht binden).
const SLUG = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

export function tenantSlug(env: Env = process.env): string {
  const slug = env.TENANT ?? 'default';
  if (!SLUG.test(slug)) throw new Error(`Ungültiger Mandanten-Slug: "${slug}"`);
  return slug;
}

export function tenantInfra(slug: string, env: Env = process.env): TenantInfra {
  if (!SLUG.test(slug)) throw new Error(`Ungültiger Mandanten-Slug: "${slug}"`);
  // DB_NAME / S3_BUCKET gelten NUR für den Default-Mandanten (der schon vor der Mandantenfähigkeit lief und
  // dessen Daten unter dem alten Namen liegen). Die gemeinsame .env wird in jeden Container gemountet und
  // setzt DB_NAME: würde das für alle gelten, schrieben alle Mandanten in dieselbe Datenbank.
  const legacy = slug === 'default';
  return {
    // Postgres-Bezeichner: "-" ginge nur mit Anführungszeichen an jeder Stelle, daher "_".
    database: (legacy && env.DB_NAME) || `app_${slug.replace(/-/g, '_')}`,
    // Bucket-Namen dürfen umgekehrt keinen "_" enthalten, der Bindestrich bleibt.
    bucket: (legacy && env.S3_BUCKET) || `${slug}-media`,
    redisPrefix: `${slug}:`,
    queuePrefix: `${slug}:bull`,
  };
}

// So hängen die Anbindungen daran (im Original je eine Stelle; hier nur als Form der Konfiguration):
export function connectionConfigs(env: Env = process.env) {
  const infra = tenantInfra(tenantSlug(env), env);
  const redis = { host: env.REDIS_HOST ?? 'localhost', port: Number(env.REDIS_PORT ?? 6379) };
  return {
    // Host und Zugangsdaten sind für alle Mandanten gleich, nur der Name der Datenbank unterscheidet sich.
    database: { host: env.DB_HOST ?? 'localhost', database: infra.database },
    // EIN Client mit keyPrefix für alles. Ein zweiter Client ohne Präfix hebelt die Trennung aus.
    redis: { ...redis, keyPrefix: infra.redisPrefix },
    // Die Queue bekommt eine eigene Verbindung OHNE keyPrefix und dafür ihr eigenes prefix.
    queue: { prefix: infra.queuePrefix, connection: redis },
    storage: { bucket: infra.bucket },
  };
}

// ---------- Demo ----------
assert.deepEqual(tenantInfra('campus-match', {}), {
  database: 'app_campus_match',
  bucket: 'campus-match-media',
  redisPrefix: 'campus-match:',
  queuePrefix: 'campus-match:bull',
});

// Zwei Mandanten teilen sich keinen einzigen Namen.
const a = tenantInfra('kiez', {});
const b = tenantInfra('underground', {});
for (const key of Object.keys(a) as (keyof TenantInfra)[]) assert.notEqual(a[key], b[key]);

// Die überall gemountete .env setzt DB_NAME: für andere Mandanten wird das ignoriert …
const sharedEnv = { DB_NAME: 'legacy_db', S3_BUCKET: 'legacy-media' };
assert.equal(tenantInfra('kiez', sharedEnv).database, 'app_kiez');
assert.equal(tenantInfra('kiez', sharedEnv).bucket, 'kiez-media');
// … für den Default-Mandanten gilt es weiter.
assert.equal(tenantInfra('default', sharedEnv).database, 'legacy_db');
assert.equal(tenantInfra('default', {}).database, 'app_default');

// Kaputte Slugs fallen beim Start auf, nicht erst als seltsamer Datenbankname.
for (const bad of ['Kiez', 'a_b', '../x', 'a b', '', 'x;drop']) assert.throws(() => tenantInfra(bad, {}), /Ungültig/);

const cfg = connectionConfigs({ TENANT: 'kiez', ...sharedEnv });
assert.equal(cfg.database.database, 'app_kiez');
assert.equal(cfg.redis.keyPrefix, 'kiez:');
assert.equal(cfg.queue.prefix, 'kiez:bull');
assert.ok(!('keyPrefix' in cfg.queue.connection));
console.log('ok: alle Namen folgen aus dem Slug, DB_NAME gilt nur für default');
