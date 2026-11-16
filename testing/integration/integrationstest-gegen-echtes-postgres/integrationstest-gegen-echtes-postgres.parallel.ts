/*
 * Integrationstest gegen echtes Postgres, Variante: parallele Aufrufe gegen dieselbe Zeile
 *
 * Wozu:      Prüft, dass eine Aktion genau einmal wirkt, wenn sie N-mal gleichzeitig ankommt
 *            (Doppelklick, Wiederholung durch den Client, mehrere Server-Instanzen). Solche Rennen
 *            zeigen sich nur an einer echten Datenbank mit mehreren Verbindungen.
 * Ablauf:    1. Schalter: ohne IT_DB wird die Suite übersprungen.
 *            2. Pool mit genug Verbindungen öffnen und VORWÄRMEN.
 *            3. Dieselbe Aktion N-mal mit Promise.all starten.
 *            4. In der Tabelle nachzählen: eine Zeile, eine Buchung, Summe stimmt.
 *            5. Eigene Testdaten wieder entfernen.
 * Herkunft:  YourBrand: backend/src/modules/first-create.concurrency.integration.spec.ts (dort mit Jest und TypeORM)
 * Braucht:   PostgreSQL (geprüft mit 16), pg 8.23, Node 22. Das Schema legt das Skript
 *            integrationstest-gegen-echtes-postgres.sh im selben Ordner an.
 * Starten:   ./integrationstest-gegen-echtes-postgres.sh
 *            (einzeln: IT_DB=<frische DB mit Schema> node --test integrationstest-gegen-echtes-postgres.parallel.ts)
 * Geprüft:   ja, am 2026-11-16 mit ./integrationstest-gegen-echtes-postgres.sh; ohne IT_DB: übersprungen.
 *            Gegenprobe: mit der naiven Fassung (siehe unten) schlägt der Test fehl.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

const DB = process.env.IT_DB;
const run = DB ? describe : describe.skip;
const PARALLEL = 8;
const START_BONUS = 100;

// ------------------------------------------------- echter Service (gekürzt)

class WalletService {
  private db: pg.Pool;
  constructor(db: pg.Pool) { this.db = db; }

  // Das Konto entsteht beim ersten Zugriff. Naiv wäre: SELECT, wenn leer dann INSERT. Zwei
  // gleichzeitige erste Zugriffe sehen dann beide „leer"; einer scheitert am Primärschlüssel
  // oder, ohne Schlüssel, entstehen zwei Konten mit zwei Boni.
  // Richtig: INSERT … ON CONFLICT DO NOTHING. Nur wer wirklich eingefügt hat (RETURNING liefert
  // eine Zeile), bucht den Bonus; beides in einem Statement, also atomar.
  async getBalance(userId: number): Promise<number> {
    await this.db.query(
      `WITH created AS (
         INSERT INTO wallets (user_id, balance) VALUES ($1, $2)
         ON CONFLICT (user_id) DO NOTHING RETURNING user_id)
       INSERT INTO wallet_entries (user_id, type, amount)
       SELECT user_id, 'start_bonus', $2 FROM created`, [userId, START_BONUS]);
    const { rows } = await this.db.query('SELECT balance FROM wallets WHERE user_id = $1', [userId]);
    return rows[0].balance;
  }

  // Abbuchen ohne vorher zu lesen: die Bedingung steht im UPDATE, die Zeilensperre des UPDATE
  // sorgt dafür, dass parallele Abbuchungen nacheinander gegen den aktuellen Stand prüfen.
  async spend(userId: number, amount: number): Promise<boolean> {
    const res = await this.db.query(
      `WITH paid AS (
         UPDATE wallets SET balance = balance - $2
          WHERE user_id = $1 AND balance >= $2 RETURNING user_id)
       INSERT INTO wallet_entries (user_id, type, amount)
       SELECT user_id, 'spend', -$2 FROM paid`, [userId, amount]);
    return res.rowCount === 1;
  }
}

// ----------------------------------------------------------------------- Test

run('concurrent calls (real Postgres)', () => {
  let db: pg.Pool;
  let wallets: WalletService;
  const createdUsers: number[] = [];

  const newUser = async () => {
    const { rows } = await db.query(`INSERT INTO users (name) VALUES ('it-user') RETURNING id`);
    createdUsers.push(rows[0].id);
    return rows[0].id as number;
  };
  const count = async (sql: string, params: unknown[]) => Number((await db.query(sql, params)).rows[0].count);
  const parallel = <T>(fn: () => Promise<T>) => Promise.all(Array.from({ length: PARALLEL }, fn));

  before(async () => {
    // Mindestens so viele Verbindungen wie parallele Aufrufe, sonst stehen sie im Pool Schlange
    // und laufen doch nacheinander.
    db = new pg.Pool({ database: DB, max: PARALLEL * 2 });
    wallets = new WalletService(db);
    // Pool vorwärmen: ein frischer Pool hat keine offene Verbindung. Der erste Aufruf bekäme die
    // erste fertige Verbindung und wäre durch, bevor die anderen überhaupt verbunden sind. Das
    // Rennen fände nie statt und der Test wäre grün, ohne etwas zu prüfen. pg_sleep hält jede
    // Verbindung kurz belegt, damit wirklich alle gleichzeitig geöffnet werden.
    await Promise.all(Array.from({ length: PARALLEL * 2 }, () => db.query('SELECT pg_sleep(0.05)')));
  });

  after(async () => {
    // Aufräumen, was der Test angelegt hat. Läuft der Test gegen eine DB mit Bestandsdaten und
    // ändert dort Zähler, diese vorher sichern und hier zurückschreiben.
    await db?.query('DELETE FROM wallet_entries WHERE user_id = ANY($1)', [createdUsers]);
    await db?.query('DELETE FROM wallets WHERE user_id = ANY($1)', [createdUsers]);
    await db?.query('DELETE FROM users WHERE id = ANY($1)', [createdUsers]);
    await db?.end();
  });

  it(`${PARALLEL} first accesses create one wallet and one bonus`, async () => {
    const userId = await newUser();
    const balances = await parallel(() => wallets.getBalance(userId)); // darf auch nicht werfen
    assert.deepEqual(new Set(balances), new Set([START_BONUS]));
    assert.equal(await count('SELECT count(*) FROM wallets WHERE user_id = $1', [userId]), 1);
    assert.equal(await count(`SELECT count(*) FROM wallet_entries WHERE user_id = $1 AND type = 'start_bonus'`, [userId]), 1);
  });

  it(`${PARALLEL} spends of 30 against a balance of 100 succeed exactly three times`, async () => {
    const userId = await newUser();
    await wallets.getBalance(userId);
    const results = await parallel(() => wallets.spend(userId, 30));
    assert.equal(results.filter(Boolean).length, 3);
    assert.equal(await wallets.getBalance(userId), 10);
    assert.equal(await count(`SELECT count(*) FROM wallet_entries WHERE user_id = $1 AND type = 'spend'`, [userId]), 3);
  });
});
