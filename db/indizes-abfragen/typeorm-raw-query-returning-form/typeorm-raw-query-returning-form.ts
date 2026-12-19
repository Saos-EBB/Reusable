/*
 * Fallstrick: TypeORMs dataSource.query liefert bei UPDATE/DELETE ... RETURNING [rows, rowCount]
 * Wozu:      Mit dem PostgreSQL-Treiber gibt dataSource.query() je nach SQL-Befehl verschiedene
 *            Formen zurück: bei SELECT und INSERT ... RETURNING das Zeilen-Array, bei UPDATE und
 *            DELETE ein Tupel [zeilen, anzahl]. Wer das übersieht, liest mit rows[0] ein Array statt
 *            einer Zeile, und die Prüfung "nichts aktualisiert" (if (!row)) greift nie.
 * Ablauf:    1. Jede Raw-Query mit RETURNING durch rowsOf() schicken.
 *            2. rowsOf erkennt das Tupel daran, dass das erste Element selbst ein Array ist.
 *            3. Danach wie gewohnt: const [row] = rowsOf(...); if (!row) -> Konflikt.
 * Herkunft:  eigenes Projekt (privat): backend/src/modules/core/shop/shop-invoice.processor.ts (rowsOf),
 *            shop-follow-up.service.ts, shop-orders-admin.service.ts, shop-images.service.ts
 * Braucht:   PostgreSQL 16, typeorm 0.3.28, pg 8, reflect-metadata
 * Starten:   npm i typeorm pg reflect-metadata && SNIPPET_DEMO=1 PGHOST=/var/run/postgresql PGDATABASE=ref_typeorm node typeorm-raw-query-returning-form.ts
 *            Die Demo läuft nur bei direktem Aufruf mit SNIPPET_DEMO=1 und im Schema demo_typeorm; ein Import löscht nichts.
 * Geprüft:   ja, am 2026-11-15 mit node typeorm-raw-query-returning-form.ts (PostgreSQL 16, typeorm 0.3.28, pg 8)
 *            und tsc --noEmit --strict
 */
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { DataSource } from 'typeorm';

/**
 * Normalisiert das Ergebnis einer Raw-Query auf das Zeilen-Array.
 * [[{...}], 1] (UPDATE/DELETE)  -> [{...}]
 * [{...}]      (SELECT/INSERT)  -> [{...}]
 * Zeilen sind Objekte, nie Arrays; deshalb ist "erstes Element ist ein Array" ein sicheres Merkmal.
 * Ein leeres SELECT ([]) fällt in den zweiten Zweig und bleibt [].
 */
export const rowsOf = <T>(r: unknown): T[] => (Array.isArray(r) && Array.isArray(r[0]) ? r[0] : r) as T[];

// Läuft nur bei direktem Aufruf UND SNIPPET_DEMO=1; ein Import der Funktionen passiert nichts.
// Die Demo arbeitet in einem eigenen Schema demo_typeorm (search_path), ihre TRUNCATE-Befehle treffen
// also nie die Tabellen der echten Anwendung; am Ende wird das Schema wieder gelöscht.
async function demo(): Promise<void> {
  const connection = { type: 'postgres', host: process.env.PGHOST, username: process.env.PGUSER, database: process.env.PGDATABASE } as const;
  const admin = new DataSource(connection);
  await admin.initialize();
  await admin.query('CREATE SCHEMA IF NOT EXISTS demo_typeorm');
  const dataSource = new DataSource({ ...connection, extra: { options: '-c search_path=demo_typeorm' } });
  await dataSource.initialize();
  try {
    await dataSource.query(`CREATE TABLE IF NOT EXISTS orders (id serial PRIMARY KEY, status text NOT NULL)`);
    await dataSource.query(`TRUNCATE orders RESTART IDENTITY`);

    // INSERT ... RETURNING und SELECT: nur die Zeilen.
    const inserted: unknown = await dataSource.query(`INSERT INTO orders (status) VALUES ('held') RETURNING id, status`);
    assert.deepEqual(inserted, [{ id: 1, status: 'held' }]);
    const selected: unknown = await dataSource.query(`SELECT id, status FROM orders`);
    assert.deepEqual(selected, [{ id: 1, status: 'held' }]);

    // UPDATE ... RETURNING: Tupel aus Zeilen und Anzahl.
    const sql = `UPDATE orders SET status = 'approved' WHERE id = $1 AND status = 'held' RETURNING id, status`;
    const updated: unknown = await dataSource.query(sql, [1]);
    assert.deepEqual(updated, [[{ id: 1, status: 'approved' }], 1]);

    // Der Fehler in freier Wildbahn: zweiter Versuch trifft keine Zeile mehr (Status ist nicht mehr
    // 'held'). Ohne Normalisierung ist "row" trotzdem nicht leer, der Konflikt bleibt unbemerkt.
    const second: any = await dataSource.query(sql, [1]);
    assert.deepEqual(second, [[], 0]);
    const naiveRow = second[0]; // [] statt undefined
    assert.ok(naiveRow, 'ein leeres Array ist truthy: if (!row) throw ... feuert nicht');

    // Richtig: erst normalisieren.
    const [row] = rowsOf<{ id: number }>(second);
    assert.equal(row, undefined);
    assert.deepEqual(rowsOf(updated), [{ id: 1, status: 'approved' }]);
    assert.deepEqual(rowsOf(selected), [{ id: 1, status: 'held' }]);
    assert.deepEqual(rowsOf([]), []);

    // DELETE verhält sich wie UPDATE.
    assert.deepEqual(await dataSource.query(`DELETE FROM orders WHERE id = 1 RETURNING id`), [[{ id: 1 }], 1]);

    // Innerhalb von dataSource.transaction(m => m.query(...)) gilt dasselbe.
    await dataSource.transaction(async (m) => {
      await m.query(`INSERT INTO orders (status) VALUES ('held')`);
      assert.equal(rowsOf(await m.query(`UPDATE orders SET status = 'x' RETURNING id`)).length, 1);
    });
    console.log('ok');
  } finally {
    await dataSource.query('DROP SCHEMA demo_typeorm CASCADE');
    await dataSource.destroy();
    await admin.destroy();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.env.SNIPPET_DEMO === '1') {
  await demo();
}
