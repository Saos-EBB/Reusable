/*
 * Teure Rangliste einmal rechnen, cachen und pro Aufruf nur nachprüfen
 *
 * Wozu:      Eine Vorschlagsliste („die 6 besten Kandidaten für dich“) bewertet und sortiert alle Kandidaten. Das
 *            ist teuer und wächst mit der Nutzerzahl. Die Bewertung ändert sich aber langsam; was sich schnell
 *            ändert, ist nur, ob ein Kandidat noch gezeigt werden darf (schon bewertet, gesperrt, offline genommen).
 * Ablauf:    1. Die besten POOL Kandidaten (z. B. 60) rechnen und als JSON pro Nutzer mit TTL in Redis legen.
 *            2. Jeder Aufruf liest die Liste und prüft mit EINER billigen Query, welche Plätze noch zulässig sind.
 *            3. Reihenfolge der Rangliste behalten, die ersten DECK (z. B. 6) zurückgeben.
 *            4. Reichen die zulässigen Plätze nicht mehr, neu rechnen. Ausnahme: Die Liste war schon kürzer als
 *               POOL, dann gibt es schlicht nicht mehr Kandidaten und Neurechnen brächte nichts.
 *            5. Ändert der Nutzer etwas, das seine Rangliste betrifft (Profil, Suchradius), den Eintrag löschen.
 * Herkunft:  YourBrand: backend/src/modules/core/matching/deck-cache.ts, matching.service.ts (buildDeck,
 *            stillEligible), backend/src/common/redis/redis-fail-open.ts
 * Braucht:   ioredis 6.0, pg 8.23, Redis 7, PostgreSQL 16 (npm i ioredis pg). SQL einzeln: rangliste-cachen-und-nachpruefen.sql
 * Starten:   PGHOST=/var/run/postgresql PGUSER=<benutzer> PGDATABASE=<leere db> REDIS_URL=redis://127.0.0.1:6379 node rangliste-cachen-und-nachpruefen.ts
 * Geprüft:   ja, am 2026-11-15 mit dem Befehl oben gegen PostgreSQL 16 und redis-server 7 (lokal, eigene Test-DB)
 */
import { Redis } from "ioredis";
import pg from "pg";
import assert from "node:assert/strict";

const CACHE_SECONDS = 300; // so lange dürfen neue Kandidaten höchstens fehlen

interface Ranked { userId: string; score: number }

// Redis ist hier nur Cache: Fällt es aus, wird eben jedes Mal gerechnet statt mit Fehler geantwortet.
// (Im Original zusätzlich: nach einem Fehler Redis 5 s lang gar nicht erst fragen, sonst kostet jeder
// Request bei hängendem Redis einen vollen Befehls-Timeout.)
async function redisOr<T>(op: () => Promise<T>, fallback: T): Promise<T> {
  try { return await op(); } catch { return fallback; }
}

export class DeckService {
  rankRuns = 0; // nur für die Demo: zählt die teuren Läufe

  private readonly db: pg.Pool;
  private readonly redis: Redis;
  private readonly pool: number; // Länge der gecachten Rangliste
  private readonly deck: number; // was ein Aufruf zurückgibt

  constructor(db: pg.Pool, redis: Redis, pool = 60, deck = 6) {
    this.db = db;
    this.redis = redis;
    this.pool = pool;
    this.deck = deck;
  }

  private key(viewerId: string): string { return `deck:${viewerId}`; }

  async buildDeck(viewerId: string): Promise<Ranked[]> {
    const cached = await redisOr(() => this.redis.get(this.key(viewerId)), null);
    if (cached) {
      const ranked = JSON.parse(cached) as Ranked[];
      const ok = await this.stillEligible(ranked, viewerId);
      // Genug übrig -> fertig. Zu wenig übrig, aber die Liste war nie voll -> es gibt nicht mehr Kandidaten,
      // Neurechnen würde bei jedem Aufruf dieselbe kurze Liste liefern und nur Last erzeugen.
      if (ok.length >= this.deck || ranked.length < this.pool) return ok.slice(0, this.deck);
    }
    const ranked = await this.rank(viewerId);
    await redisOr(() => this.redis.set(this.key(viewerId), JSON.stringify(ranked), "EX", CACHE_SECONDS), null);
    return ranked.slice(0, this.deck);
  }

  // Die billige Nachprüfung: nur Primärschlüssel-Zugriffe auf die gecachten IDs, keine Bewertung.
  // Alle IDs gehen als EIN Array-Parameter in die Query (= ANY($2::uuid[])), nicht als IN-Liste mit N Platzhaltern.
  private async stillEligible(ranked: Ranked[], viewerId: string): Promise<Ranked[]> {
    if (ranked.length === 0) return [];
    const { rows } = await this.db.query<{ user_id: string }>(
      `SELECT p.user_id
         FROM profiles p
        WHERE p.user_id = ANY($2::uuid[])
          AND p.is_published AND NOT p.is_banned
          AND NOT EXISTS (SELECT 1 FROM swipes s WHERE s.swiper_id = $1 AND s.swiped_id = p.user_id)`,
      [viewerId, ranked.map((r) => r.userId)],
    );
    // Die Query gibt die Zeilen in beliebiger Reihenfolge zurück. Deshalb die gecachte Liste filtern
    // (sie trägt die Reihenfolge), nicht das Query-Ergebnis verwenden.
    const okIds = new Set(rows.map((r) => r.user_id));
    return ranked.filter((r) => okIds.has(r.userId));
  }

  // Die teure Stelle. Hier steht im echten Projekt Umkreissuche + Bewertung über alle Kandidaten.
  // Dieselben Ausschlüsse wie in stillEligible, sonst zeigt ein frischer Lauf andere Leute als ein gecachter.
  private async rank(viewerId: string): Promise<Ranked[]> {
    this.rankRuns++;
    const { rows } = await this.db.query<{ user_id: string; score: number }>(
      `SELECT p.user_id, p.score
         FROM profiles p
        WHERE p.user_id <> $1 AND p.is_published AND NOT p.is_banned
          AND NOT EXISTS (SELECT 1 FROM swipes s WHERE s.swiper_id = $1 AND s.swiped_id = p.user_id)
        ORDER BY p.score DESC, p.user_id
        LIMIT $2`,
      [viewerId, this.pool],
    );
    return rows.map((r) => ({ userId: r.user_id, score: r.score }));
  }

  // Aufrufen, wenn sich etwas ändert, das die Rangliste des Nutzers selbst betrifft.
  // Änderungen an ANDEREN Profilen werden nicht aktiv verworfen; die fängt die Nachprüfung bzw. die TTL ab.
  dropDeck(viewerId: string): Promise<unknown> {
    return redisOr(() => this.redis.del(this.key(viewerId)), 0);
  }
}

// ---------- Demo ----------

async function demo(): Promise<void> {
  const db = new pg.Pool(); // liest PGHOST, PGDATABASE usw. aus der Umgebung
  const redis = new Redis(process.env.REDIS_URL ?? "redis://127.0.0.1:6379");
  try {
    await db.query(`
      DROP TABLE IF EXISTS swipes, profiles;
      CREATE TABLE profiles (
        user_id uuid PRIMARY KEY, score int NOT NULL,
        is_published boolean NOT NULL DEFAULT true, is_banned boolean NOT NULL DEFAULT false);
      CREATE TABLE swipes (swiper_id uuid NOT NULL, swiped_id uuid NOT NULL, PRIMARY KEY (swiper_id, swiped_id));
    `);
    const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
    const viewer = id(0);
    // Betrachter + 9 Kandidaten, Kandidat n hat score n (9 ist der beste)
    for (let n = 0; n <= 9; n++) await db.query(`INSERT INTO profiles (user_id, score) VALUES ($1, $2)`, [id(n), n]);
    await redis.del(`deck:${viewer}`);

    const service = new DeckService(db, redis, 6, 3); // Rangliste 6, Deck 3 (klein für die Demo)
    const scores = async () => (await service.buildDeck(viewer)).map((r) => r.score);

    assert.deepEqual(await scores(), [9, 8, 7]);
    assert.equal(service.rankRuns, 1);

    // Zwei geswiped, einer gesperrt: Der Aufruf rückt aus der gecachten Liste nach, ohne neu zu rechnen.
    await db.query(`INSERT INTO swipes VALUES ($1, $2), ($1, $3)`, [viewer, id(9), id(8)]);
    await db.query(`UPDATE profiles SET is_banned = true WHERE user_id = $1`, [id(6)]);
    assert.deepEqual(await scores(), [7, 5, 4]);
    assert.equal(service.rankRuns, 1);

    // Noch einer weg: nur 2 von 6 gecachten sind übrig (< Deck) und die Liste war voll -> neu rechnen.
    await db.query(`INSERT INTO swipes VALUES ($1, $2)`, [viewer, id(7)]);
    assert.deepEqual(await scores(), [5, 4, 3]);
    assert.equal(service.rankRuns, 2);

    // Die neue Liste hat nur 5 Einträge (< Rangliste 6): Mehr Kandidaten gibt es nicht. Auch wenn das
    // Deck später nicht mehr voll wird, wird NICHT bei jedem Aufruf neu gerechnet.
    await db.query(`INSERT INTO swipes VALUES ($1, $2), ($1, $3), ($1, $4)`, [viewer, id(5), id(4), id(3)]);
    assert.deepEqual(await scores(), [2, 1]);
    assert.equal(service.rankRuns, 2);

    // Eigene Änderung: Eintrag verwerfen, nächster Aufruf rechnet frisch.
    await service.dropDeck(viewer);
    await scores();
    assert.equal(service.rankRuns, 3);

    await db.query(`DROP TABLE swipes, profiles`);
    await redis.del(`deck:${viewer}`);
    console.log("ok");
  } finally {
    redis.disconnect();
    await db.end();
  }
}

demo();
