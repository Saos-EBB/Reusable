/*
 * DSGVO-Löschung in zwei Stufen, Anwendungsseite: Soft-Delete, Wiederherstellung beim Login, nächtlicher Job
 * Wozu:      Die Anwendung setzt beim Löschen nur einen Zeitstempel und ruft später eine DB-Funktion
 *            auf, die die Personendaten entfernt. Die Regeln liegen in der Datenbank, der Job ist
 *            austauschbar (NestJS-Cron, systemd-Timer, pg_cron).
 * Ablauf:    1. deleteAccount(): deleted_at setzen, Refresh-Tokens entwerten.
 *            2. Login innerhalb von 30 Tagen: deleted_at wieder auf NULL (Konto ist zurück).
 *            3. Login danach: dieselbe Meldung wie bei falschem Passwort.
 *            4. Job (nachts): View users_pending_pseudonymization lesen, für jede id
 *               SELECT pseudonymize_user(id), Fehler pro Konto fangen und weitermachen.
 * Herkunft:  eigenes Projekt (privat)/backend/xxx: src/modules/core/admin/tasks/pseudonymization.task.ts, schema_v4.sql;
 *            YourBrand: backend/src/modules/core/admin/tasks/pseudonymization.task.ts,
 *            backend/src/modules/core/auth/auth.service.ts (deleteAccount, Login)
 * Braucht:   PostgreSQL 16, npm-Paket pg 8. Im Original NestJS: die Job-Methode trägt @Cron('0 2 * * *')
 *            aus @nestjs/schedule; hier ist sie eine normale Funktion.
 * Starten:   npm i pg && SNIPPET_DEMO=1 PGHOST=/var/run/postgresql PGDATABASE=ref_gdpr node soft-delete-und-pseudonymisierung.ts
 *            Die Demo läuft nur bei direktem Aufruf mit SNIPPET_DEMO=1 und im Schema demo_gdpr; ein Import löscht nichts.
 * Geprüft:   ja, am 2026-11-15 mit node soft-delete-und-pseudonymisierung.ts (PostgreSQL 16, pg 8) und tsc --noEmit --strict;
 *            erneut am 2026-11-25 mit SNIPPET_DEMO=1 (PostgreSQL 16, pg 8): Demo grün
 */
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const GRACE_DAYS = 30;
const SYSTEM_USER = '00000000-0000-0000-0000-000000000000';

// Gekürzte Fassung des Schemas; die ausführliche steht in der .sql-Datei daneben.
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email text UNIQUE, password_hash text,
    deleted_at timestamptz, pseudonymized_at timestamptz
  );
  CREATE TABLE IF NOT EXISTS refresh_tokens (
    id bigserial PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id), is_revoked boolean NOT NULL DEFAULT false
  );
  CREATE OR REPLACE FUNCTION pseudonymize_user(target uuid) RETURNS void LANGUAGE plpgsql AS $$
  BEGIN
    PERFORM 1 FROM users WHERE id = target AND deleted_at IS NOT NULL AND pseudonymized_at IS NULL FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'User % nicht gelöscht oder bereits pseudonymisiert', target; END IF;
    DELETE FROM refresh_tokens WHERE user_id = target;
    UPDATE users SET email = NULL, password_hash = NULL, pseudonymized_at = now() WHERE id = target;
  END $$;
  CREATE OR REPLACE VIEW users_pending_pseudonymization AS
    SELECT id, deleted_at FROM users
    WHERE deleted_at IS NOT NULL AND pseudonymized_at IS NULL
      AND deleted_at < now() - interval '${GRACE_DAYS} days' AND id <> '${SYSTEM_USER}';
`;

/** Stufe 1. Nichts wird gelöscht, das Konto ist nur markiert und ausgeloggt. */
export async function deleteAccount(pool: pg.Pool, userId: string): Promise<boolean> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Bedingung im UPDATE statt vorher lesen: ein zweiter Klick trifft keine Zeile mehr.
    const res = await client.query(`UPDATE users SET deleted_at = now() WHERE id = $1 AND deleted_at IS NULL`, [userId]);
    if (res.rowCount === 1) {
      await client.query(`UPDATE refresh_tokens SET is_revoked = true WHERE user_id = $1`, [userId]);
    }
    await client.query('COMMIT');
    return res.rowCount === 1;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Login-Baustein: nach geprüftem Passwort aufrufen. Innerhalb der Frist hebt der Login die
 * Löschung auf. Danach gibt es das Konto für den Login nicht mehr, auch wenn der Job noch
 * nicht gelaufen ist; der Aufrufer antwortet dann wie bei falschem Passwort.
 */
export async function restoreOnLogin(pool: pg.Pool, userId: string): Promise<'ok' | 'gone'> {
  const { rows } = await pool.query<{ deleted_at: Date | null }>(
    // Wenn deleted_at in der Frist liegt, zurücksetzen. Der Zustand danach entscheidet.
    `UPDATE users SET deleted_at = CASE
       WHEN deleted_at >= now() - make_interval(days => $2) THEN NULL ELSE deleted_at END
     WHERE id = $1 AND pseudonymized_at IS NULL
     RETURNING deleted_at`,
    [userId, GRACE_DAYS],
  );
  return rows.length === 1 && rows[0].deleted_at === null ? 'ok' : 'gone';
}

/** Stufe 2, der nächtliche Job. Gibt zurück, wie viele Konten erledigt wurden. */
export async function runPseudonymization(pool: pg.Pool, log: (msg: string) => void = console.error): Promise<number> {
  const { rows } = await pool.query<{ id: string }>('SELECT id FROM users_pending_pseudonymization');
  let count = 0;
  for (const { id } of rows) {
    try {
      // Ein Aufruf = eine Transaktion. Die Funktion prüft selbst, ob das Konto fällig ist.
      await pool.query('SELECT pseudonymize_user($1)', [id]);
      count++;
    } catch (err) {
      // Ein Fehlschlag darf den Lauf nicht stoppen. Das Konto bleibt in der View und kommt
      // morgen wieder dran. Nur die id loggen, keine Personendaten.
      log(`Pseudonymisierung fehlgeschlagen für ${id}: ${(err as Error).message}`);
    }
  }
  return count;
}

// Läuft nur bei direktem Aufruf UND SNIPPET_DEMO=1; ein Import der Funktionen passiert nichts.
// Die Demo arbeitet in einem eigenen Schema demo_gdpr (search_path), ihre TRUNCATE-Befehle treffen
// also nie die Tabellen der echten Anwendung; am Ende wird das Schema wieder gelöscht.
async function demo(): Promise<void> {
  const admin = new pg.Pool();
  await admin.query('CREATE SCHEMA IF NOT EXISTS demo_gdpr');
  const pool = new pg.Pool({ options: '-c search_path=demo_gdpr' }); // PGHOST/PGDATABASE/PGUSER aus der Umgebung
  try {
    await pool.query(SCHEMA);
    await pool.query('TRUNCATE users, refresh_tokens');
    const insert = async (email: string) =>
      (await pool.query<{ id: string }>(`INSERT INTO users (email, password_hash) VALUES ($1, 'hash') RETURNING id`, [email]))
        .rows[0].id;
    const [anna, ben, cem] = [await insert('anna@example.com'), await insert('ben@example.com'), await insert('cem@example.com')];
    await pool.query(`INSERT INTO refresh_tokens (user_id) VALUES ($1)`, [anna]);

    assert.equal(await deleteAccount(pool, anna), true);
    assert.equal(await deleteAccount(pool, anna), false); // schon gelöscht
    assert.equal((await pool.query(`SELECT is_revoked FROM refresh_tokens`)).rows[0].is_revoked, true);

    // Login in der Frist holt das Konto zurück.
    assert.equal(await restoreOnLogin(pool, anna), 'ok');
    assert.equal(await restoreOnLogin(pool, ben), 'ok'); // nie gelöscht: unverändert

    // Zwei Konten, deren Löschung 40 Tage her ist.
    await pool.query(`UPDATE users SET deleted_at = now() - interval '40 days' WHERE id = ANY($1)`, [[anna, cem]]);
    assert.equal(await restoreOnLogin(pool, anna), 'gone'); // Frist vorbei, Job noch nicht gelaufen

    // Für cem lassen wir die Funktion scheitern (Trigger als Störquelle): anna wird trotzdem erledigt.
    await pool.query(`
      CREATE OR REPLACE FUNCTION demo_fail() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF OLD.email = 'cem@example.com' THEN RAISE EXCEPTION 'demo'; END IF; RETURN NEW; END $$;
      DROP TRIGGER IF EXISTS demo_fail ON users;
      CREATE TRIGGER demo_fail BEFORE UPDATE OF pseudonymized_at ON users FOR EACH ROW EXECUTE FUNCTION demo_fail();
    `);
    const errors: string[] = [];
    assert.equal(await runPseudonymization(pool, (m) => errors.push(m)), 1);
    assert.equal(errors.length, 1);
    await pool.query(`DROP TRIGGER demo_fail ON users; DROP FUNCTION demo_fail()`);

    const { rows } = await pool.query(`SELECT email, pseudonymized_at FROM users WHERE id = $1`, [anna]);
    assert.equal(rows[0].email, null);
    assert.ok(rows[0].pseudonymized_at);
    assert.equal(await runPseudonymization(pool), 1); // nächster Lauf holt cem nach
    assert.equal(await runPseudonymization(pool), 0);
    console.log('ok');
  } finally {
    await pool.query('DROP SCHEMA demo_gdpr CASCADE');
    await pool.end();
    await admin.end();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.env.SNIPPET_DEMO === '1') {
  await demo();
}
