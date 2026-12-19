/*
 * Eigener Migrations-Runner für nummerierte SQL-Dateien (Variante: CLI mit Advisory-Lock beim Containerstart)
 * Wozu:      Kein Migrations-Framework: Das Schema steht in migrations/NNN_*.sql, ein 40-Zeilen-Skript spielt
 *            Fehlendes in Reihenfolge ein und merkt sich Erledigtes in einer Tabelle. Starten mehrere Container
 *            gleichzeitig (Backend + Worker aus demselben Image), darf trotzdem nur einer einspielen.
 * Ablauf:    1. Verbinden, pg_advisory_lock(<feste Zahl>) holen. Der zweite Prozess wartet hier.
 *            2. Merktabelle anlegen (IF NOT EXISTS), erledigte Dateinamen lesen.
 *            3. Dateien nach ^\d{3}_.*\.sql$ filtern, sortieren, Fehlende der Reihe nach ausführen und eintragen.
 *            4. Verbindung schließen: der Session-Lock löst sich damit von selbst.
 *            5. Bei Fehler Exit-Code 1, damit `migrate && start` die Anwendung nicht halb startet.
 * Herkunft:  eigenes Projekt (privat): backend/src/cli/migrate.ts, backend/Dockerfile (CMD), Dev-Gegenstück dev.sh (migrate)
 * Braucht:   PostgreSQL (geprüft mit 16), Node 22, npm-Paket pg 8 (+ @types/pg, @types/node für tsc).
 * Starten:   npm i pg && createdb ref_demo && PGDATABASE=ref_demo node migrations-runner-sql-dateien.cli-lock.ts
 *            (ohne Argument läuft die Demo; mit Ordner als Argument spielt es diesen Ordner ein)
 * Geprüft:   ja, am 2026-11-15 mit node migrations-runner-sql-dateien.cli-lock.ts (PostgreSQL 16, pg 8.23) und tsc --noEmit --strict
 *
 * Siehe daneben: .mandant-init.ts (Datenbank erst anlegen, CREATE INDEX CONCURRENTLY), .sh (dasselbe mit psql),
 * Dockerfile (wie der Runner in den Containerstart kommt).
 */
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from 'pg';

// Beliebige, aber feste Zahl. Advisory-Locks gelten pro Datenbank; jede Anwendung, die dieselbe Zahl
// in derselben Datenbank benutzt, teilt sich die Sperre. Also einmal vergeben und dokumentieren.
const MIGRATION_LOCK = 7001;

async function migrate(dir: string): Promise<string[]> {
    const client = new Client();   // Verbindung über PG*-Umgebungsvariablen
    await client.connect();
    const applied: string[] = [];
    try {
        // Session-Lock (nicht die xact-Variante): er muss über viele Statements hinweg halten.
        // Freigegeben wird er durch client.end() im finally, auch wenn der Prozess abstürzt.
        await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK]);
        await client.query(
            'CREATE TABLE IF NOT EXISTS schema_migrations (file text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
        // Erst NACH dem Lock lesen: der Wartende sieht dann, was der Erste schon erledigt hat.
        const done = new Set((await client.query<{ file: string }>('SELECT file FROM schema_migrations')).rows.map((r) => r.file));
        // Feste Stellenzahl im Namen, sonst sortiert "10_" vor "9_".
        const files = (await readdir(dir)).filter((f) => /^\d{3}_.*\.sql$/.test(f)).sort();
        for (const file of files) {
            if (done.has(file)) continue;
            // Ganze Datei als EIN Query ohne Parameter (Simple-Query-Protokoll): nur so sind mehrere
            // Statements erlaubt, und $$-Funktionskörper mit Semikolons werden nicht zerschnitten.
            // Postgres führt so einen Mehrfach-Query als eine implizite Transaktion aus: die Datei gilt
            // ganz oder gar nicht. Folge: CREATE INDEX CONCURRENTLY geht so nicht (siehe .mandant-init.ts).
            await client.query(await readFile(path.join(dir, file), 'utf8'));
            // Eigenes Statement: Stirbt der Prozess genau dazwischen, läuft die Datei beim nächsten Start
            // noch einmal. Deshalb Migrationen trotzdem idempotent schreiben (IF NOT EXISTS usw.).
            await client.query('INSERT INTO schema_migrations (file) VALUES ($1)', [file]);
            applied.push(file);
        }
        return applied;
    } finally {
        await client.end();
    }
}

// ---------------------------------------------------------------- Demo
async function demo() {
    const dir = await mkdtemp(path.join(tmpdir(), 'migrations-'));
    try {
        // Absichtlich NICHT idempotent: liefen beide Prozesse die Datei, scheiterte der zweite an "already exists".
        await writeFile(path.join(dir, '001_items.sql'), 'CREATE TABLE items (id int PRIMARY KEY, name text NOT NULL);');
        await writeFile(path.join(dir, '002_touch_fn.sql'), `
            ALTER TABLE items ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
            CREATE FUNCTION touch() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN NEW.updated_at := now(); RETURN NEW; END $$;
            CREATE TRIGGER items_touch BEFORE UPDATE ON items FOR EACH ROW EXECUTE FUNCTION touch();`);
        await writeFile(path.join(dir, 'notes.sql'), 'SELECT 1/0;');   // passt nicht aufs Namensmuster, wird ignoriert

        // 1. Zwei "Container" starten gleichzeitig: zusammen wird jede Datei genau einmal eingespielt.
        const [a, b] = await Promise.all([migrate(dir), migrate(dir)]);
        assert.deepEqual([...a, ...b].sort(), ['001_items.sql', '002_touch_fn.sql']);

        // 2. Zweiter Lauf tut nichts.
        assert.deepEqual(await migrate(dir), []);

        // 3. Kaputte Datei: Fehler kommt hoch, nichts davon bleibt (implizite Transaktion), kein Merkeintrag.
        await writeFile(path.join(dir, '003_broken.sql'), 'CREATE TABLE half_done (id int); SELECT 1/0;');
        await assert.rejects(migrate(dir), /division by zero/);
        const check = new Client();
        await check.connect();
        const { rows } = await check.query(`SELECT to_regclass('half_done') AS t, (SELECT count(*)::int FROM schema_migrations) AS n`);
        await check.end();
        assert.deepEqual(rows[0], { t: null, n: 2 });

        // 4. Datei repariert: der nächste Start setzt genau dort fort.
        await writeFile(path.join(dir, '003_broken.sql'), 'CREATE TABLE half_done (id int);');
        assert.deepEqual(await migrate(dir), ['003_broken.sql']);
        console.log('migrations-runner (cli-lock): alle Prüfungen bestanden');
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}

const dirArg = process.argv[2];
(dirArg ? migrate(dirArg).then((files) => console.log(files.length ? `applied: ${files.join(', ')}` : 'up to date')) : demo())
    .catch((err: Error) => {
        console.error('migration failed:', err.message);
        process.exit(1);   // Exit-Code 1: `node migrate && node main` startet die Anwendung dann nicht
    });
