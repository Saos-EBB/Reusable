/*
 * SQLite mit bun:sqlite: idempotentes Schema beim Start, drei Query-Helfer, Upsert
 * Wozu:      Ein kleines Werkzeug soll ohne Installationsschritt mit einer SQLite-Datei arbeiten:
 *            Datenbank öffnen genügt, das Schema entsteht dabei. Drei Helfer halten den Rest kurz.
 * Ablauf:    1. openDb() öffnet die Datei und ruft runMigrations() auf (CREATE TABLE IF NOT EXISTS,
 *               darf bei jedem Start laufen).
 *            2. one/many/run kapseln db.query(sql).get/all/run mit benannten Parametern ($name).
 *            3. Schreiben per Upsert (ON CONFLICT DO UPDATE) bzw. INSERT OR IGNORE (saveReleaseIfNew: Unique-Index, kein Lesen-dann-Einfügen).
 *            4. NULL-sicher: Unique-Index mit COALESCE(season, -1) statt Vergleich per `IS $param`.
 * Herkunft:  ReleaseWatcher: src/core/db.ts, src/core/migrations.ts, src/core/queries.ts, src/core/ops.ts
 * Braucht:   Bun (bun:sqlite ist eingebaut), geprüft mit Bun 1.4.4. Läuft nicht unter Node.
 * Starten:   bun run sqlite-schema-und-query-helfer.ts
 * Geprüft:   ja, am 2026-11-15 mit bun run sqlite-schema-und-query-helfer.ts (kein tsc: Bun-Typen fehlen in der Prüfumgebung)
 */
import { Database } from 'bun:sqlite';
import assert from 'node:assert/strict';

export function runMigrations(db: Database): void {
  // Fremdschlüssel sind in SQLite pro Verbindung AUS, solange man sie nicht einschaltet.
  db.run('PRAGMA foreign_keys = ON');
  db.run(`
    CREATE TABLE IF NOT EXISTS title (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('watching', 'plan', 'done', 'dropped')),
      added_at TEXT NOT NULL
    )
  `);
  db.run(`
    CREATE TABLE IF NOT EXISTS source_ref (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title_id INTEGER NOT NULL REFERENCES title(id),
      source TEXT NOT NULL,
      external_id TEXT NOT NULL,
      UNIQUE (source, external_id)
    )
  `);
  // "release" ist reserviert (RELEASE SAVEPOINT), daher in Anführungszeichen.
  db.run(`
    CREATE TABLE IF NOT EXISTS "release" (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title_id INTEGER NOT NULL REFERENCES title(id),
      season INTEGER,
      number INTEGER NOT NULL,
      UNIQUE (title_id, season, number)
    )
  `);
  // Zwei NULLs gelten im UNIQUE oben als verschieden; dieser Index zählt NULL wie -1 und schützt
  // so auch Filme/Manga ohne Staffel (gleicher Index wie in der .sql-Fassung).
  db.run(`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_release_null_safe
      ON "release" (title_id, COALESCE(season, -1), number)
  `);
  db.run(`
    CREATE TABLE IF NOT EXISTS progress (
      title_id INTEGER PRIMARY KEY REFERENCES title(id),
      last_number INTEGER NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
  // Grenze: Es gibt keine Versionstabelle. Neue Tabellen kommen so an, Änderungen an bestehenden
  // Tabellen (neue Spalte) nicht. Dafür bräuchte es PRAGMA user_version + ALTER TABLE.
}

/** Pfad als Parameter: Tests und die Demo nehmen ':memory:'. */
export function openDb(path: string): Database {
  const db = new Database(path);
  runMigrations(db);
  return db;
}

// Schlüssel tragen das $ mit: { $title_id: 1 } passt zu `$title_id` im SQL.
type Params = Record<string, string | number | null>;

// db.query() cached das vorbereitete Statement pro SQL-Text; wiederholte Aufrufe sind billig.
export function one<T>(db: Database, sql: string, params: Params = {}): T | null {
  return db.query(sql).get(params) as T | null;
}

export function many<T>(db: Database, sql: string, params: Params = {}): T[] {
  return db.query(sql).all(params) as T[];
}

export function run(db: Database, sql: string, params: Params = {}): void {
  db.query(sql).run(params);
}

// ---- Fachfunktionen auf den Helfern ----------------------------------------------------------

export function setProgress(db: Database, titleId: number, lastNumber: number): void {
  // Upsert: `excluded` ist die Zeile, die eingefügt werden sollte.
  run(
    db,
    `INSERT INTO progress (title_id, last_number, updated_at) VALUES ($title_id, $last_number, $updated_at)
     ON CONFLICT (title_id) DO UPDATE SET last_number = excluded.last_number, updated_at = excluded.updated_at`,
    { $title_id: titleId, $last_number: lastNumber, $updated_at: new Date().toISOString() },
  );
}

export function addSourceRef(db: Database, titleId: number, source: string, externalId: string): void {
  // Schon bekannt? Dann still nichts tun. (Verschluckt auch andere Constraint-Fehler dieser Zeile.)
  run(db, `INSERT OR IGNORE INTO source_ref (title_id, source, external_id) VALUES ($title_id, $source, $external_id)`, {
    $title_id: titleId,
    $source: source,
    $external_id: externalId,
  });
}

/** Gibt true zurück, wenn die Folge neu war. */
export function saveReleaseIfNew(db: Database, titleId: number, season: number | null, number: number): boolean {
  // Ein Statement statt Lesen-dann-Einfügen: der Unique-Index (NULL-sicher, siehe runMigrations)
  // entscheidet, auch wenn zwei Prozesse dieselbe Datei beschreiben. `changes` ist 0, wenn die
  // Folge schon da war.
  const res = db
    .query(`INSERT OR IGNORE INTO "release" (title_id, season, number) VALUES ($title_id, $season, $number)`)
    .run({ $title_id: titleId, $season: season, $number: number });
  return res.changes > 0;
}

// ---- Demo ------------------------------------------------------------------------------------
const db = openDb(':memory:');
runMigrations(db); // zweiter Lauf ändert nichts und wirft nicht

run(db, `INSERT INTO title (name, status, added_at) VALUES ($name, 'watching', $at)`, {
  $name: 'Beispielserie',
  $at: new Date().toISOString(),
});
const title = one<{ id: number; name: string }>(db, `SELECT id, name FROM title WHERE name = $name`, {
  $name: 'Beispielserie',
});
assert.ok(title);

setProgress(db, title.id, 3);
setProgress(db, title.id, 4);
assert.deepEqual(many<{ last_number: number }>(db, `SELECT last_number FROM progress`), [{ last_number: 4 }]);

addSourceRef(db, title.id, 'tmdb', '42');
addSourceRef(db, title.id, 'tmdb', '42');
assert.equal(many(db, `SELECT id FROM source_ref`).length, 1);

assert.equal(saveReleaseIfNew(db, title.id, null, 5), true);
assert.equal(saveReleaseIfNew(db, title.id, null, 5), false); // NULL-Staffel: ohne den COALESCE-Index wäre das true
assert.equal(saveReleaseIfNew(db, title.id, 2, 5), true);

// CHECK und Fremdschlüssel greifen.
assert.throws(() => run(db, `INSERT INTO title (name, status, added_at) VALUES ('x', 'unknown', 'now')`));
assert.throws(() => setProgress(db, 999, 1));
assert.equal(one(db, `SELECT id FROM title WHERE name = $name`, { $name: 'gibt es nicht' }), null);
db.close();
console.log('ok');
