/*
 * Guthaben-Ledger, Variante NestJS-Service: Zeilensperre (FOR UPDATE) und Saldo-Tabelle
 * Wozu:      Gutschriften und Abbuchungen eines Guthabens so buchen, dass Wiederholungen (doppelter
 *            Klick, erneut gesendete Zahlungsbestätigung) nicht doppelt zählen und parallele
 *            Abbuchungen das Konto nicht überziehen.
 * Ablauf:    1. Gutschrift: in einer Transaktion Journalzeile einfügen und Saldo per Upsert erhöhen.
 *            2. Der Unique-Index auf idempotency_key entscheidet über Duplikate: Fehler 23505 = schon gebucht.
 *            3. Abbuchung: Saldo-Zeile mit SELECT ... FOR UPDATE sperren, Deckung prüfen, abziehen, Journalzeile.
 *            4. Kaufbestätigung: Zahlung beim Anbieter abfragen, Besitzer prüfen, Session-ID als Schlüssel nehmen.
 * Herkunft:  monorepo/backend/xxx: src/modules/(intern)/coin.service.ts, migrations/027_coin_idempotency_key.sql
 *            YourBrand: backend/src/modules/(intern)/coin.service.ts
 * Braucht:   PostgreSQL 16, npm-Paket pg 8 (im Original TypeORM: dataSource.transaction + manager.query,
 *            das SQL ist dasselbe). Hier ohne NestJS-Dekoratoren, damit die Datei allein läuft.
 * Starten:   npm i pg && PGHOST=/var/run/postgresql PGDATABASE=ref_ledger node guthaben-ledger-idempotent.nestjs.ts
 * Geprüft:   ja, am 2026-11-15 mit node guthaben-ledger-idempotent.nestjs.ts (PostgreSQL 16, pg 8) und tsc --noEmit --strict
 */
import assert from 'node:assert/strict';
import pg from 'pg';

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS user_coin_balance (
    user_id text PRIMARY KEY,
    balance integer NOT NULL DEFAULT 0 CHECK (balance >= 0)
  );
  CREATE TABLE IF NOT EXISTS coin_transactions (
    id bigserial PRIMARY KEY,
    user_id text NOT NULL,
    amount integer NOT NULL,
    type text NOT NULL,
    idempotency_key text
  );
  -- nur Zeilen MIT Schlüssel müssen eindeutig sein
  CREATE UNIQUE INDEX IF NOT EXISTS uq_coin_tx_key ON coin_transactions (idempotency_key)
    WHERE idempotency_key IS NOT NULL;
`;

export class InsufficientCoinsError extends Error {}

export class CoinService {
  private readonly pool: pg.Pool;
  constructor(pool: pg.Pool) {
    this.pool = pool;
  }

  /** Alle Statements des Callbacks laufen auf EINER Verbindung in einer Transaktion. */
  private async tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /** Gutschrift. Gibt false zurück, wenn der Schlüssel schon gebucht war. */
  async addCoins(userId: string, amount: number, type: string, idempotencyKey?: string): Promise<boolean> {
    try {
      await this.tx(async (c) => {
        // Journal zuerst: scheitert es am Unique-Index, ist am Saldo noch nichts passiert.
        await c.query(
          `INSERT INTO coin_transactions (user_id, amount, type, idempotency_key) VALUES ($1, $2, $3, $4)`,
          [userId, amount, type, idempotencyKey ?? null],
        );
        await c.query(
          `INSERT INTO user_coin_balance (user_id, balance) VALUES ($1, $2)
           ON CONFLICT (user_id) DO UPDATE SET balance = user_coin_balance.balance + $2`,
          [userId, amount],
        );
      });
      return true;
    } catch (err) {
      // Fallstrick aus dem Original: dort wurde VOR der Transaktion per SELECT geprüft, ob der
      // Schlüssel existiert. Zwei gleichzeitige Anfragen sehen beide "noch nicht da" und buchen
      // beide. Sicher ist nur der Unique-Index; 23505 (unique_violation) heißt "schon gebucht".
      if (idempotencyKey && (err as { code?: string }).code === '23505') return false;
      throw err;
    }
  }

  /** Abbuchung mit Zeilensperre. Wirft InsufficientCoinsError, wenn das Guthaben nicht reicht. */
  async spendCoins(userId: string, amount: number, type: string): Promise<void> {
    await this.tx(async (c) => {
      // FOR UPDATE: eine zweite Abbuchung desselben Users wartet hier bis zum COMMIT der ersten
      // und liest danach den verringerten Saldo. Ohne die Sperre läsen beide denselben Stand.
      const { rows } = await c.query<{ balance: number }>(
        `SELECT balance FROM user_coin_balance WHERE user_id = $1 FOR UPDATE`,
        [userId],
      );
      const current = rows[0]?.balance ?? 0;
      if (current < amount) throw new InsufficientCoinsError('Nicht genug Coins');
      await c.query(`UPDATE user_coin_balance SET balance = balance - $1 WHERE user_id = $2`, [amount, userId]);
      await c.query(`INSERT INTO coin_transactions (user_id, amount, type) VALUES ($1, $2, $3)`, [
        userId,
        -amount,
        type,
      ]);
    });
  }

  /**
   * Kauf bestätigen. Der Client liefert nur die Session-ID; Betrag und Besitzer kommen vom
   * Zahlungsanbieter (hier als Funktion hereingereicht), nie aus der Anfrage.
   */
  async confirmPurchase(
    sessionId: string,
    userId: string,
    fetchSession: (id: string) => Promise<{ paid: boolean; userId: string; coins: number }>,
  ): Promise<{ coins: number }> {
    const session = await fetchSession(sessionId);
    if (!session.paid) throw new Error('Zahlung nicht abgeschlossen');
    if (session.userId !== userId) throw new Error('Session gehört einem anderen User');
    // Die Session-ID ist der Idempotency-Key: Neuladen der Erfolgsseite schreibt nichts mehr gut.
    const booked = await this.addCoins(userId, session.coins, 'purchase', sessionId);
    return { coins: booked ? session.coins : 0 };
  }

  async getBalance(userId: string): Promise<number> {
    const { rows } = await this.pool.query<{ balance: number }>(
      `SELECT balance FROM user_coin_balance WHERE user_id = $1`,
      [userId],
    );
    return rows[0]?.balance ?? 0;
  }
}

// ---- Demo ------------------------------------------------------------------------------------
const pool = new pg.Pool(); // liest PGHOST, PGDATABASE, PGUSER aus der Umgebung
try {
  await pool.query(SCHEMA);
  await pool.query('TRUNCATE user_coin_balance, coin_transactions');
  const coins = new CoinService(pool);
  const fakeProvider = async () => ({ paid: true, userId: 'u1', coins: 100 });

  // Dieselbe Bestätigung fünfmal gleichzeitig: genau eine Gutschrift.
  const results = await Promise.all(
    Array.from({ length: 5 }, () => coins.confirmPurchase('sess_1', 'u1', fakeProvider)),
  );
  assert.equal(results.filter((r) => r.coins === 100).length, 1);
  assert.equal(await coins.getBalance('u1'), 100);

  // Zwei parallele Abbuchungen von je 60 bei Saldo 100: genau eine gelingt.
  const spends = await Promise.allSettled([coins.spendCoins('u1', 60, 'spend'), coins.spendCoins('u1', 60, 'spend')]);
  assert.equal(spends.filter((s) => s.status === 'fulfilled').length, 1);
  const rejected = spends.find((s) => s.status === 'rejected') as PromiseRejectedResult;
  assert.ok(rejected.reason instanceof InsufficientCoinsError);
  assert.equal(await coins.getBalance('u1'), 40);

  // Invariante: Saldo = Summe des Journals.
  const { rows } = await pool.query(`SELECT sum(amount)::int AS s FROM coin_transactions WHERE user_id = 'u1'`);
  assert.equal(rows[0].s, 40);
  console.log('ok');
} finally {
  await pool.end();
}
