/*
 * Guthaben-Ledger, Variante NestJS-Service: Zeilensperre (FOR UPDATE) und Saldo-Tabelle
 * Wozu:      Gutschriften und Abbuchungen eines Guthabens so buchen, dass Wiederholungen (doppelter
 *            Klick, erneut gesendete Zahlungsbestätigung) nicht doppelt zählen und parallele
 *            Abbuchungen das Konto nicht überziehen.
 * Ablauf:    1. Gutschrift: in einer Transaktion Journalzeile einfügen und Saldo per Upsert erhöhen.
 *            2. Der Unique-Index auf idempotency_key entscheidet über Duplikate: Fehler 23505 = schon gebucht.
 *            3. Abbuchung: Journalzeile (mit eigenem Idempotency-Key), Saldo-Zeile mit SELECT ... FOR UPDATE
 *               sperren, Deckung prüfen, abziehen.
 *            Beträge sind immer positive ganze Zahlen; das Vorzeichen setzt der Service (sonst ist eine
 *            "Abbuchung" von -100 eine Gutschrift). Die DB prüft es per CHECK noch einmal.
 *            4. Kaufbestätigung: Zahlung beim Anbieter abfragen, Besitzer prüfen, Session-ID als Schlüssel nehmen.
*            Grenze: Ein wiederverwendeter Idempotency-Key mit ANDEREM Inhalt (anderer Betrag/User) wird hier
 *            nicht erkannt, die zweite Buchung gilt still als 'schon gebucht'. Die Django-Fassung wirft dafür
 *            IdempotencyConflict; wer das braucht, vergleicht bei Konflikt user_id, amount und type.
 * Herkunft:  eigenes Projekt (privat)/backend/xxx: src/modules/(intern)/coin.service.ts, migrations/027_coin_idempotency_key.sql
 *            YourBrand: backend/src/modules/(intern)/coin.service.ts
 * Braucht:   PostgreSQL 16, npm-Paket pg 8 (im Original TypeORM: dataSource.transaction + manager.query,
 *            das SQL ist dasselbe). Hier ohne NestJS-Dekoratoren, damit die Datei allein läuft.
 * Starten:   npm i pg && SNIPPET_DEMO=1 PGHOST=/var/run/postgresql PGDATABASE=ref_ledger node guthaben-ledger-idempotent.nestjs.ts
 *            Die Demo läuft nur bei direktem Aufruf mit SNIPPET_DEMO=1 und im Schema demo_ledger; ein Import
 *            der Klasse CoinService löscht nichts.
 * Geprüft:   ja, am 2026-11-15 mit node guthaben-ledger-idempotent.nestjs.ts (PostgreSQL 16, pg 8) und tsc --noEmit --strict;
 *            erneut am 2026-11-25 mit SNIPPET_DEMO=1 (PostgreSQL 16, pg 8): Demo grün.
 *            Betragsprüfung, CHECK und Schlüssel bei der Abbuchung (2026-11-22) nur mit tsc, kein PostgreSQL
 *            in der Prüfumgebung.
 */
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS user_coin_balance (
    user_id text PRIMARY KEY,
    balance integer NOT NULL DEFAULT 0 CHECK (balance >= 0)
  );
  CREATE TABLE IF NOT EXISTS coin_transactions (
    id bigserial PRIMARY KEY,
    user_id text NOT NULL,
    amount integer NOT NULL CHECK (amount <> 0), -- positiv = Gutschrift, negativ = Abbuchung
    type text NOT NULL,
    idempotency_key text
  );
  -- nur Zeilen MIT Schlüssel müssen eindeutig sein
  CREATE UNIQUE INDEX IF NOT EXISTS uq_coin_tx_key ON coin_transactions (idempotency_key)
    WHERE idempotency_key IS NOT NULL;
`;

export class InsufficientCoinsError extends Error {}

/** Nur positive ganze Zahlen bis zur integer-Grenze. 0.5, -100, NaN oder "100" kommen gar nicht erst in die DB. */
function assertAmount(amount: number): void {
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 2_147_483_647) {
    throw new RangeError(`Ungültiger Betrag: ${amount}`);
  }
}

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
    assertAmount(amount);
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

  /**
   * Abbuchung mit Zeilensperre. Wirft InsufficientCoinsError, wenn das Guthaben nicht reicht.
   * Gibt false zurück, wenn der Schlüssel schon gebucht war. Für alles, was ein Client auslöst
   * (Kauf-Knopf, Retry nach Timeout), einen Schlüssel mitgeben, z. B. `spend:<request-id>`.
   */
  async spendCoins(userId: string, amount: number, type: string, idempotencyKey?: string): Promise<boolean> {
    assertAmount(amount);
    try {
      await this.tx(async (c) => {
        // Journal zuerst: eine gleichzeitige Wiederholung mit demselben Schlüssel wartet am Unique-Index
        // und bekommt danach 23505, statt am Saldo "nicht genug" zu melden.
        await c.query(`INSERT INTO coin_transactions (user_id, amount, type, idempotency_key) VALUES ($1, $2, $3, $4)`, [
          userId,
          -amount,
          type,
          idempotencyKey ?? null,
        ]);
        // FOR UPDATE: eine zweite Abbuchung desselben Users wartet hier bis zum COMMIT der ersten
        // und liest danach den verringerten Saldo. Ohne die Sperre läsen beide denselben Stand.
        const { rows } = await c.query<{ balance: number }>(
          `SELECT balance FROM user_coin_balance WHERE user_id = $1 FOR UPDATE`,
          [userId],
        );
        const current = rows[0]?.balance ?? 0;
        if (current < amount) throw new InsufficientCoinsError('Nicht genug Coins'); // ROLLBACK nimmt das Journal mit
        await c.query(`UPDATE user_coin_balance SET balance = balance - $1 WHERE user_id = $2`, [amount, userId]);
      });
      return true;
    } catch (err) {
      if (idempotencyKey && (err as { code?: string }).code === '23505') return false;
      throw err;
    }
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
// Läuft nur bei direktem Aufruf UND SNIPPET_DEMO=1; beim Import der Klasse passiert nichts.
// Die Demo arbeitet in einem eigenen Schema demo_ledger (search_path), ihre TRUNCATE-Befehle
// treffen also nie die Tabellen der echten Anwendung.
async function demo(): Promise<void> {
  const admin = new pg.Pool();
  await admin.query('CREATE SCHEMA IF NOT EXISTS demo_ledger');
  const pool = new pg.Pool({ options: '-c search_path=demo_ledger' }); // liest PGHOST, PGDATABASE, PGUSER aus der Umgebung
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

    // Abbuchung mit Schlüssel zweimal: nur einmal abgezogen.
    assert.equal(await coins.spendCoins('u1', 10, 'spend', 'spend:req-1'), true);
    assert.equal(await coins.spendCoins('u1', 10, 'spend', 'spend:req-1'), false);
    assert.equal(await coins.getBalance('u1'), 30);

    // Negative, gebrochene und Null-Beträge: abgelehnt, bevor die DB sie sieht.
    for (const bad of [-100, 0, 0.5, Number.NaN]) {
      await assert.rejects(coins.spendCoins('u1', bad, 'spend'), RangeError);
      await assert.rejects(coins.addCoins('u1', bad, 'gift'), RangeError);
    }

    // Invariante: Saldo = Summe des Journals.
    const { rows } = await pool.query(`SELECT sum(amount)::int AS s FROM coin_transactions WHERE user_id = 'u1'`);
    assert.equal(rows[0].s, 30);
    console.log('ok');
  } finally {
    await pool.query('DROP SCHEMA demo_ledger CASCADE');
    await pool.end();
    await admin.end();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.env.SNIPPET_DEMO === '1') {
  await demo();
}
