/*
Row-Level-Security mit SET LOCAL auf einer festgehaltenen Verbindung

Wozu:      Eine RLS-Policy liest den aktuellen User aus der Einstellung app.current_user_id.
           Die Anwendung arbeitet aber mit einem Verbindungspool: jede Query kann auf einer
           anderen Verbindung landen. withRls() sorgt dafür, dass das Setzen des Users und die
           eigentlichen Abfragen garantiert auf derselben Verbindung und in derselben
           Transaktion laufen, und dass der Wert danach nicht an der Verbindung kleben bleibt.
Ablauf:    1. Eine Verbindung aus dem Pool holen und festhalten.
           2. BEGIN.
           3. SELECT set_config('app.current_user_id', $1, true)   (true = wie SET LOCAL).
           4. Callback mit genau dieser Verbindung ausführen.
           5. COMMIT, bei Fehler ROLLBACK. Beides löscht den lokalen Wert.
           6. Verbindung im finally zurückgeben.
Herkunft:  YourBrand: backend/src/common/database/rls.helper.ts,
           backend/src/common/middleware/rls-context.middleware.ts,
           backend/migrations/001_baseline.sql (Policies auf profile_sensitive_data)
Braucht:   Node 22, pg 8.23 (npm i pg @types/pg), PostgreSQL 16. Admin-Zugang über PGHOST/PGUSER/
           PGDATABASE (legt die Demo-Rolle an); die Anwendungs-Rolle meldet sich per Passwort
           über 127.0.0.1 an. Im Original TypeORM: dort ist die festgehaltene Verbindung ein
           QueryRunner (createQueryRunner, connect, startTransaction, qr.manager an den Callback).
Starten:   createdb ref_rls_demo && SNIPPET_DEMO=1 PGDATABASE=ref_rls_demo node rls-set-local-pinned-connection.ts
           && dropdb ref_rls_demo. Die Demo läuft NUR bei direktem Aufruf mit SNIPPET_DEMO=1 (beim Import
           passiert nichts) und nutzt ausschließlich die Tabelle demo_sensitive_data und die Rollen ref_rls_*_ts.
Geprüft:   ja, am 2026-11-15 mit node rls-set-local-pinned-connection.ts (pg 8.23, PostgreSQL 16.15);
           erneut am 2026-11-25 mit SNIPPET_DEMO=1 (PostgreSQL 16, inkl. Rollentrennung): Demo grün
           und tsc --noEmit --strict. Die Rollentrennung (2026-11-22) nur mit tsc, kein PostgreSQL
           in der Prüfumgebung.

Fallstricke:
  * Ein SET in einer Middleware ("für diese Anfrage") wirkt nicht: pool.query() nimmt für jede
    Query irgendeine freie Verbindung. Die Demo unten zeigt das.
  * Ein SET ohne LOCAL ist noch schlimmer: der Wert bleibt an der Verbindung hängen, und die
    nächste Anfrage eines ANDEREN Users, die diese Verbindung erwischt, läuft mit dem falschen
    Kontext. Deshalb immer transaktionslokal setzen.
  * "SET LOCAL app.current_user_id = $1" mit Parameter ist ein Syntaxfehler, SET kennt keine
    Bindeparameter. Richtig ist set_config(name, wert, true). (Im Original steht die
    SET-LOCAL-Form mit $1; nicht übernehmen.) Den Wert nie per String-Verkettung einsetzen.
  * Im Callback nur die übergebene Verbindung benutzen. Wer dort wieder pool.query() aufruft,
    ist außerhalb der Transaktion und ohne Kontext.
  * Die User-ID muss aus einem GEPRÜFTEN Token stammen. Im Original dekodiert eine Middleware
    das JWT nur (ohne Signaturprüfung) und merkt sich die ID; verlassen darf man sich darauf
    erst, nachdem der Auth-Guard das Token wirklich geprüft hat.
  * Die Anwendungs-Rolle darf kein Superuser sein, kein BYPASSRLS haben und NICHT Besitzer der
    Tabellen sein: der Besitzer kann RLS mit ALTER TABLE ... DISABLE abschalten. Migrationen laufen
    als eigene Rolle (hier APP_OWNER), die Anwendung bekommt nur GRANT SELECT/INSERT/UPDATE/DELETE.
    FORCE ROW LEVEL SECURITY trotzdem setzen. Spalten, aus denen Policies Rechte ableiten (z. B.
    users.role), darf die Anwendung nicht schreiben (Spaltenrechte, siehe .sql daneben).
  * Die Transaktion hält eine Verbindung für die ganze Dauer des Callbacks. Keine langsamen
    Fremdaufrufe (HTTP, Mail) hineinlegen, sonst läuft der Pool leer.
*/

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

/**
 * Führt fn in einer Transaktion auf einer festgehaltenen Verbindung aus,
 * mit app.current_user_id = userId für genau diese Transaktion.
 */
export async function withRls<T>(
  pool: pg.Pool,
  userId: string,
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Drittes Argument true = nur für diese Transaktion (entspricht SET LOCAL).
    await client.query("SELECT set_config('app.current_user_id', $1, true)", [userId]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    // Ein fehlgeschlagenes ROLLBACK (Verbindung weg) darf den eigentlichen Fehler nicht verdecken.
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

// ------------------------------------------------------------------------------------------------
// Demo
// ------------------------------------------------------------------------------------------------

const USER_A = 'aaaaaaaa-0000-0000-0000-000000000001';
const USER_B = 'bbbbbbbb-0000-0000-0000-000000000002';
const APP_ROLE = 'ref_rls_app_ts';
const APP_OWNER = 'ref_rls_owner_ts'; // besitzt die Tabelle, migriert; die Anwendung meldet sich nie so an

/** Schema wie in der .sql-Datei daneben, auf das Nötigste gekürzt. */
async function setup(admin: pg.Client, appPassword: string): Promise<void> {
  await admin.query(`DROP TABLE IF EXISTS demo_sensitive_data`);
  await admin.query(`DROP ROLE IF EXISTS ${APP_ROLE}`);
  await admin.query(`DROP ROLE IF EXISTS ${APP_OWNER}`);
  // CREATE ROLE kennt keine Bindeparameter; escapeLiteral quotet das (hier zufällige) Passwort.
  await admin.query(`CREATE ROLE ${APP_ROLE} LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD ${admin.escapeLiteral(appPassword)}`);
  await admin.query(`CREATE ROLE ${APP_OWNER} NOLOGIN`);
  await admin.query(`
    CREATE TABLE demo_sensitive_data (user_id uuid PRIMARY KEY, secret text NOT NULL);
    ALTER TABLE demo_sensitive_data OWNER TO ${APP_OWNER};
    GRANT SELECT, INSERT, UPDATE, DELETE ON demo_sensitive_data TO ${APP_ROLE};
    ALTER TABLE demo_sensitive_data ENABLE ROW LEVEL SECURITY;
    ALTER TABLE demo_sensitive_data FORCE ROW LEVEL SECURITY;
    CREATE POLICY own_data ON demo_sensitive_data
      USING      (user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid)
      WITH CHECK (user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid);
    INSERT INTO demo_sensitive_data VALUES ('${USER_A}', 'secret of A'), ('${USER_B}', 'secret of B');
  `);
}

const secrets = async (q: { query: pg.Pool['query'] }): Promise<string[]> =>
  (await q.query('SELECT secret FROM demo_sensitive_data ORDER BY secret')).rows.map((r) => r.secret);

async function demo(): Promise<void> {
  // Admin (hier: der Superuser der Prüfumgebung) nur zum Aufsetzen. Er würde RLS umgehen.
  const admin = new pg.Client();
  await admin.connect();
  const appPassword = randomBytes(24).toString('base64url');
  await setup(admin, appPassword);

  // Die Anwendung: gewöhnliche Rolle, kleiner Pool. max: 2, damit die Demo zwei
  // verschiedene Verbindungen sicher zu fassen bekommt.
  const pool = new pg.Pool({
    host: '127.0.0.1',
    user: APP_ROLE,
    password: appPassword,
    database: admin.database,
    max: 2,
  });

  try {
    // 1. Der Normalfall: jeder sieht nur seine Zeile.
    assert.deepEqual(await withRls(pool, USER_A, secrets), ['secret of A']);
    assert.deepEqual(await withRls(pool, USER_B, secrets), ['secret of B']);

    // 2. Ohne Kontext kommt nichts zurück (kein Fehler). Gilt auch direkt nach withRls:
    //    der lokale Wert ist mit dem COMMIT verschwunden.
    assert.deepEqual(await secrets(pool), []);

    // 3. Schreiben: WITH CHECK lässt keine Zeile für einen anderen User zu, und das
    //    ROLLBACK in withRls nimmt auch die erste, erlaubte Änderung wieder zurück.
    await assert.rejects(
      withRls(pool, USER_A, async (client) => {
        await client.query(`UPDATE demo_sensitive_data SET secret = 'changed'`);
        await client.query(`UPDATE demo_sensitive_data SET user_id = $1`, [USER_B]);
      }),
      (err: unknown) => (err as { code?: string }).code === '42501' || (err as { code?: string }).code === '23505',
    );
    assert.deepEqual(await withRls(pool, USER_A, secrets), ['secret of A']);

    // 3a. Nicht Besitzer: die Anwendung kann RLS nicht abschalten.
    await assert.rejects(
      pool.query('ALTER TABLE demo_sensitive_data DISABLE ROW LEVEL SECURITY'),
      (err: unknown) => (err as { code?: string }).code === '42501', // must be owner
    );

    // 4. Die Form mit SET LOCAL und Bindeparameter gibt es nicht.
    await assert.rejects(
      pool.query('SET LOCAL app.current_user_id = $1', [USER_A]),
      (err: unknown) => (err as { code?: string }).code === '42601', // syntax_error
    );

    // 5. Warum nicht einfach "SET" in einer Middleware? Zwei Verbindungen gleichzeitig offen
    //    halten, auf der einen setzen, auf der anderen lesen: die zweite weiß von nichts.
    const first = await pool.connect();
    const second = await pool.connect();
    try {
      await first.query(`SELECT set_config('app.current_user_id', $1, false)`, [USER_A]); // false = Sitzung
      assert.deepEqual(await secrets(second), [], 'andere Verbindung, kein Kontext');
    } finally {
      second.release();
      first.release();
    }
    //    Und der Sitzungswert klebt jetzt an "first". Eine spätere Query, die zufällig diese
    //    Verbindung bekommt, liest als User A, obwohl niemand das für sie gesetzt hat.
    const again = await pool.connect();
    const other = await pool.connect();
    try {
      const leaked = [await secrets(again), await secrets(other)];
      assert.ok(
        leaked.some((rows) => rows.length === 1 && rows[0] === 'secret of A'),
        'Sitzungs-SET bleibt an der Verbindung hängen',
      );
      // Reparieren, bevor die Verbindungen zurück in den Pool gehen.
      await again.query('RESET app.current_user_id');
      await other.query('RESET app.current_user_id');
    } finally {
      other.release();
      again.release();
    }

    // 6. Parallele Anfragen verschiedener User kommen sich nicht in die Quere.
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) => withRls(pool, i % 2 ? USER_A : USER_B, secrets)),
    );
    results.forEach((rows, i) => assert.deepEqual(rows, [i % 2 ? 'secret of A' : 'secret of B']));

    console.log('ok: withRls hält Kontext und Abfragen auf einer Verbindung');
  } finally {
    await pool.end();
    await admin.query('DROP TABLE IF EXISTS demo_sensitive_data');
    await admin.query(`DROP ROLE IF EXISTS ${APP_ROLE}`);
    await admin.query(`DROP ROLE IF EXISTS ${APP_OWNER}`);
    await admin.end();
  }
}

// Läuft nur, wenn die Datei direkt gestartet wird UND SNIPPET_DEMO=1 gesetzt ist. Beim Import
// (import { withRls } ...) passiert nichts: die Demo legt Rollen an und löscht sie wieder.
if (process.argv[1] === fileURLToPath(import.meta.url) && process.env.SNIPPET_DEMO === '1') {
  await demo();
}
