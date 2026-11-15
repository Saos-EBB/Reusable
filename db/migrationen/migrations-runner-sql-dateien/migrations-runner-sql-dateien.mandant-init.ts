/*
 * Eigener Migrations-Runner für nummerierte SQL-Dateien (Variante: Init pro Mandanten-Datenbank mit Merktabelle)
 * Wozu:      Jeder Mandant bekommt eine eigene Datenbank auf einem geteilten Postgres. Ein Init-Skript legt sie
 *            beim ersten Start an und spielt das Schema ein; bei jedem späteren Start holt es neue Migrationen
 *            nach. Ein abgebrochener Lauf setzt beim nächsten Start an der richtigen Datei fort.
 * Ablauf:    1. Datenbanknamen hart prüfen, über die Wartungs-DB `postgres` nachsehen und ggf. CREATE DATABASE.
 *            2. In der Ziel-DB: Gibt es schon ein Schema, aber keine Merktabelle? Dann nichts anfassen.
 *            3. Merktabelle anlegen, erledigte Dateien lesen, Fehlende bestimmen.
 *            4. Pro Datei eine eigene Verbindung: Datei mit $$ am Stück, sonst Statement für Statement.
 *            5. Dateiname in die Merktabelle eintragen.
 * Herkunft:  YourBrand: backend/src/database/tenant-init.ts, backend/migrations/001_baseline.sql (pg_dump),
 *            backend/migrations/003_track_b_missing_indexes.sql (CREATE INDEX CONCURRENTLY)
 * Braucht:   PostgreSQL (geprüft mit 16) und das Recht CREATEDB, Node 22, npm-Paket pg 8 (+ @types/pg, @types/node).
 * Starten:   npm i pg && node migrations-runner-sql-dateien.mandant-init.ts
 *            (legt die Datenbank ref_tenant_demo an und löscht sie am Ende wieder)
 * Geprüft:   ja, am 2026-11-15 mit node migrations-runner-sql-dateien.mandant-init.ts (PostgreSQL 16, pg 8.23) und tsc --noEmit --strict
 *
 * Nicht enthalten: Schutz gegen zwei gleichzeitige Init-Läufe. Im Original läuft Init als einzelner
 * Einmal-Container vor Backend und Worker. Starten mehrere gleichzeitig, den Advisory-Lock aus .cli-lock.ts ergänzen.
 */
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from 'pg';

const connect = async (database: string) => {
    const client = new Client({ database });   // Rest über PG*-Umgebungsvariablen
    await client.connect();
    return client;
};

async function ensureDatabase(database: string): Promise<void> {
    // CREATE DATABASE kennt keine Parameter ($1 geht nur für Werte, nicht für Namen). Der Name landet also
    // im SQL-Text und muss deshalb hier hart geprüft werden, egal wie vertrauenswürdig die Quelle wirkt.
    if (!/^[a-z_][a-z0-9_]{0,62}$/.test(database)) throw new Error(`invalid database name: ${database}`);
    const admin = await connect('postgres');   // nur zum Nachsehen und Anlegen, dort wird nichts gespeichert
    try {
        const { rowCount } = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [database]);
        // Es gibt kein CREATE DATABASE IF NOT EXISTS, daher erst fragen.
        if (!rowCount) await admin.query(`CREATE DATABASE "${database}"`);
    } finally {
        await admin.end();
    }
}

/**
 * Zerlegt eine Datei in Einzel-Statements, damit jedes für sich (autocommit) läuft. Nötig, weil ein
 * Mehrfach-Query als implizite Transaktion läuft und CREATE INDEX CONCURRENTLY darin verboten ist.
 * Dateien mit $$ (Funktionen, DO-Blöcke) bleiben am Stück, denn ihr Körper enthält Semikolons.
 * Grenzen dieses einfachen Zerlegers: kein Semikolon in String-Literalen und kein $$ zusammen mit
 * CONCURRENTLY in einer Datei. Wer das braucht, trennt die Migration in zwei Dateien.
 */
function statementsOf(sql: string): string[] {
    if (sql.includes('$$')) return [sql];
    return sql
        .split('\n')
        .filter((line) => !line.trim().startsWith('--'))   // Kommentarzeilen könnten ein ; enthalten
        .join('\n')
        .split(';')
        .map((stmt) => stmt.trim())
        .filter(Boolean);
}

/** Spielt fehlende Dateien ein. `marker` ist eine Tabelle, an der man ein schon vorhandenes Schema erkennt. */
async function applyMigrations(database: string, dir: string, marker: string): Promise<string[] | 'foreign'> {
    let done: Set<string>;
    const db = await connect(database);
    try {
        const { rows: [found] } = await db.query<{ marker: string | null; tracking: string | null }>(
            `SELECT to_regclass($1)::text AS marker, to_regclass('public.schema_migrations')::text AS tracking`,
            [`public.${marker}`]);
        // Schema da, Merktabelle fehlt: Diese DB hat jemand anders befüllt (Dump eingespielt, altes Setup).
        // Alles von vorn einzuspielen würde scheitern oder Daten beschädigen. Lieber nichts tun und melden.
        if (found?.marker && !found.tracking) return 'foreign';
        await db.query(`CREATE TABLE IF NOT EXISTS public.schema_migrations (
            file text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
        done = new Set((await db.query<{ file: string }>('SELECT file FROM public.schema_migrations')).rows.map((r) => r.file));
    } finally {
        await db.end();
    }

    const pending = (await readdir(dir)).filter((f) => /^\d{3}_.*\.sql$/.test(f)).sort().filter((f) => !done.has(f));
    for (const file of pending) {
        // Eigene Verbindung pro Datei: Ein pg_dump als Baseline setzt search_path für die Sitzung auf ''.
        // Die nächste Datei fände in derselben Sitzung ihre Tabellen nicht mehr.
        const client = await connect(database);
        try {
            for (const stmt of statementsOf(await readFile(path.join(dir, file), 'utf8'))) await client.query(stmt);
            // Schema-qualifiziert, weil search_path in dieser Sitzung gerade leer sein kann.
            await client.query('INSERT INTO public.schema_migrations (file) VALUES ($1)', [file]);
        } finally {
            await client.end();
        }
    }
    return pending;
}

// ---------------------------------------------------------------- Demo
async function main() {
    const database = 'ref_tenant_demo';
    const dir = await mkdtemp(path.join(tmpdir(), 'migrations-'));
    const drop = async () => {
        const admin = await connect('postgres');
        await admin.query(`DROP DATABASE IF EXISTS "${database}"`);
        await admin.end();
    };
    await drop();
    try {
        await assert.rejects(ensureDatabase('x"; DROP DATABASE y; --'), /invalid database name/);

        // 001 wie ein pg_dump: leert den search_path und enthält eine Funktion mit $$.
        await writeFile(path.join(dir, '001_baseline.sql'), `
            SELECT pg_catalog.set_config('search_path', '', false);
            CREATE TABLE public.users (id int PRIMARY KEY, email text NOT NULL);
            CREATE FUNCTION public.user_count() RETURNS bigint LANGUAGE sql AS $$ SELECT count(*) FROM public.users; $$;`);
        // 002 verlässt sich auf den normalen search_path und nutzt CONCURRENTLY (verboten in einer Transaktion).
        await writeFile(path.join(dir, '002_indexes.sql'), `
            -- Index ohne Schreibsperre bauen; IF NOT EXISTS macht die Datei wiederholbar
            CREATE INDEX CONCURRENTLY IF NOT EXISTS users_email_idx ON users (email);
            ALTER TABLE users ADD COLUMN IF NOT EXISTS nickname text;`);
        await writeFile(path.join(dir, '003_broken.sql'), `
            ALTER TABLE users ADD COLUMN IF NOT EXISTS city text;
            ALTER TABLE users ADD COLUMN typo int REFERENCES missing_table;`);

        // 1. Erster Start: DB wird angelegt, 001 und 002 laufen, 003 bricht ab.
        await ensureDatabase(database);
        await assert.rejects(applyMigrations(database, dir, 'users'), /missing_table/);

        // 2. Datei repariert, zweiter Start: nur 003 läuft. Ihr erstes Statement war schon committet
        //    (autocommit pro Statement), dank IF NOT EXISTS stört die Wiederholung nicht.
        await writeFile(path.join(dir, '003_broken.sql'), 'ALTER TABLE users ADD COLUMN IF NOT EXISTS city text;');
        await ensureDatabase(database);   // vorhanden, tut nichts
        assert.deepEqual(await applyMigrations(database, dir, 'users'), ['003_broken.sql']);
        assert.deepEqual(await applyMigrations(database, dir, 'users'), []);

        // 3. Schema ohne Merktabelle gilt als fremd und wird nicht angefasst.
        const db = await connect(database);
        const { rows } = await db.query(`SELECT count(*)::int AS n FROM pg_indexes WHERE indexname = 'users_email_idx'`);
        assert.equal(rows[0].n, 1);
        await db.query('DROP TABLE schema_migrations');
        await db.end();
        assert.equal(await applyMigrations(database, dir, 'users'), 'foreign');

        console.log('migrations-runner (mandant-init): alle Prüfungen bestanden');
    } finally {
        await drop();
        await rm(dir, { recursive: true, force: true });
    }
}

main().catch((err: Error) => {
    console.error('init failed:', err.message);
    process.exit(1);
});
