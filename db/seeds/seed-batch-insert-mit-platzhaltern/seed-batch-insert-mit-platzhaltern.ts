/*
 * Seed-Skript: CSV in 500er-Batches mit generierten Platzhaltern einfügen
 * Wozu:      Ein paar tausend Stammdatenzeilen (hier Städte) aus einer CSV in die Datenbank bringen.
 *            Zeile für Zeile wären es tausende Roundtrips, alles in einem Statement sprengt das
 *            Parameterlimit. Also Blöcke: pro Block EIN `INSERT ... VALUES ($1,..),($7,..) ON CONFLICT DO NOTHING`.
 * Ablauf:    1. CSV lesen, BOM entfernen, Kopfzeile überspringen, Zeilen in Objekte wandeln.
 *            2. Zeilen in Blöcke zu 500 teilen.
 *            3. Pro Block Platzhalter erzeugen (Index = i * Spaltenzahl + n) und Werte flach anhängen.
 *            4. Einfügen mit ON CONFLICT DO NOTHING; rowCount sagt, wie viele wirklich neu waren.
 *            5. Verbindung im finally freigeben.
 * Herkunft:  xxx (eigenes Projekt (privat)/backend): src/database/seeds/seed-cities.ts, package.json (Script seed:cities)
 * Braucht:   PostgreSQL (geprüft mit 16), Node 22, npm-Paket pg 8 (+ @types/pg, @types/node für tsc).
 *            Das Original läuft über die TypeORM-DataSource (queryRunner.query); das Muster ist dasselbe.
 * Starten:   npm i pg && createdb ref_demo && PGDATABASE=ref_demo node seed-batch-insert-mit-platzhaltern.ts
 * Geprüft:   ja, am 2026-11-15 mit node seed-batch-insert-mit-platzhaltern.ts (PostgreSQL 16, pg 8.23) und tsc --noEmit --strict
 */
import assert from 'node:assert/strict';
import { Pool, type PoolClient } from 'pg';

type City = { name: string; country: string; population: number | null; lat: number; lng: number; isCapital: boolean };

const COLUMNS = 6;
// Postgres erlaubt höchstens 65535 Parameter pro Statement (16-Bit-Zähler im Protokoll).
// 500 Zeilen * 6 Spalten = 3000, also weit darunter; größere Blöcke bringen kaum noch Tempo.
const BATCH_SIZE = 500;

function parseCsv(content: string): City[] {
    return content
        .replace(/^﻿/, '')            // BOM von Excel-Exporten: hinge sonst unsichtbar am ersten Spaltennamen
        .split(/\r?\n/)                    // auch Windows-Zeilenenden
        .map((line, i) => ({ line, no: i + 1 }))   // Zeilennummer merken, bevor Leerzeilen wegfallen
        .filter(({ line }) => line.trim().length > 0)
        .slice(1)                          // Kopfzeile
        .map(({ line, no }) => {
            // Naives split(',') reicht NUR, weil diese Daten keine Anführungszeichen und keine Kommas
            // in Feldern enthalten. Für fremde CSVs einen richtigen Parser nehmen.
            const [name, country, population, lat, lng, capital] = line.split(',').map((f) => f.trim());
            // parseFloat('abc') ist NaN, und Postgres nimmt NaN in double precision ohne Fehler an.
            // Deshalb strikt prüfen und die Zeile mit ihrer Nummer ablehnen.
            const num = (field: string, text: string | undefined): number => {
                const n = text === undefined || text.trim() === '' ? NaN : Number(text);
                if (!Number.isFinite(n)) throw new Error(`CSV Zeile ${no}: ${field} ist keine Zahl: '${text}'`);
                return n;
            };
            const latN = num('lat', lat), lngN = num('lng', lng);
            if (latN < -90 || latN > 90 || lngN < -180 || lngN > 180) throw new Error(`CSV Zeile ${no}: Koordinaten außerhalb des Bereichs`);
            const popN = population ? num('population', population) : null;   // leeres Feld = unbekannt, nicht 0
            if (popN !== null && !Number.isInteger(popN)) throw new Error(`CSV Zeile ${no}: population ist keine ganze Zahl: '${population}'`);
            return {
                name, country,
                population: popN,
                lat: latN, lng: lngN,
                isCapital: capital === 'True',
            };
        });
}

function chunk<T>(items: T[], size: number): T[][] {
    const chunks: T[][] = [];
    for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
    return chunks;
}

/** Baut "($1, $2, ..), ($7, $8, ..)" und das dazu passende flache Werte-Array. */
function buildBatch(batch: City[]): { placeholders: string; params: unknown[] } {
    const params: unknown[] = [];
    const placeholders = batch.map((row, i) => {
        // Reihenfolge hier = Reihenfolge der Spaltenliste im INSERT. Ein Dreher fällt nicht auf,
        // solange die Typen zufällig passen (lat/lng!).
        params.push(row.name, row.country, row.population, row.lat, row.lng, row.isCapital);
        const base = i * COLUMNS;          // Platzhalter zählen ab 1 und laufen über alle Zeilen durch
        return `(${Array.from({ length: COLUMNS }, (_, n) => `$${base + n + 1}`).join(', ')})`;
    }).join(', ');
    return { placeholders, params };
}

async function seedCities(client: PoolClient, rows: City[]): Promise<number> {
    let inserted = 0;
    for (const batch of chunk(rows, BATCH_SIZE)) {
        const { placeholders, params } = buildBatch(batch);
        // ON CONFLICT DO NOTHING macht das Skript wiederholbar, aber nur, wenn die Tabelle einen
        // Unique-Constraint hat, an dem Dubletten scheitern. Ohne ihn fügt jeder Lauf alles noch einmal ein.
        // Nur die Platzhalter werden in den SQL-Text gebaut, nie die Werte selbst.
        const result = await client.query(
            `INSERT INTO cities (name, country, population, lat, lng, is_capital)
             VALUES ${placeholders}
             ON CONFLICT DO NOTHING`, params);
        inserted += result.rowCount ?? 0;  // zählt nur wirklich eingefügte Zeilen
    }
    return inserted;
}

// ---------------------------------------------------------------- Demo
async function main() {
    const pool = new Pool();   // Verbindung über PG*-Umgebungsvariablen
    const client = await pool.connect();
    try {
        await client.query(`
            DROP TABLE IF EXISTS cities;
            CREATE TABLE cities (
                id bigserial PRIMARY KEY, name text NOT NULL, country text NOT NULL, population int,
                lat double precision NOT NULL, lng double precision NOT NULL, is_capital boolean NOT NULL DEFAULT false,
                UNIQUE (name, country)
            )`);

        assert.deepEqual(buildBatch([
            { name: 'A', country: 'X', population: null, lat: 1, lng: 2, isCapital: false },
            { name: 'B', country: 'X', population: 5, lat: 3, lng: 4, isCapital: true },
        ]), {
            placeholders: '($1, $2, $3, $4, $5, $6), ($7, $8, $9, $10, $11, $12)',
            params: ['A', 'X', null, 1, 2, false, 'B', 'X', 5, 3, 4, true],
        });

        // Erfundene CSV mit BOM, Windows-Zeilenenden, einer Leerzeile, einem leeren Feld und 1200 Zeilen (3 Blöcke).
        const lines = ['name,country,population,lat,lng,is_capital', 'Capital City,Demoland,,48.2,16.37,True', ''];
        for (let i = 1; i < 1200; i++) lines.push(`Town ${i},Demoland,${1000 + i},${(47 + i / 1000).toFixed(4)},${(14 + i / 1000).toFixed(4)},False`);
        const rows = parseCsv('﻿' + lines.join('\r\n'));
        assert.equal(rows.length, 1200);
        assert.deepEqual(rows[0], { name: 'Capital City', country: 'Demoland', population: null, lat: 48.2, lng: 16.37, isCapital: true });

        // Kaputte Zahlen werden mit Zeilennummer abgelehnt (vorher: NaN in der Tabelle).
        assert.throws(() => parseCsv('name,country,population,lat,lng,is_capital\nA,X,1,abc,2,False'), /Zeile 2: lat/);
        assert.throws(() => parseCsv('h\n\nA,X,1,1,200,False'), /Zeile 3: Koordinaten/);

        assert.equal(await seedCities(client, rows), 1200);
        assert.equal(await seedCities(client, rows), 0);                       // zweiter Lauf fügt nichts ein
        rows.push({ name: 'New Town', country: 'Demoland', population: 7, lat: 47, lng: 15, isCapital: false });
        assert.equal(await seedCities(client, rows), 1);                       // nur die neue Zeile
        const { rows: [stats] } = await client.query(
            `SELECT count(*)::int AS n, count(*) FILTER (WHERE population IS NULL)::int AS unknown FROM cities`);
        assert.deepEqual(stats, { n: 1201, unknown: 1 });
        console.log('seed-batch-insert: alle Prüfungen bestanden');
    } finally {
        client.release();      // auch im Fehlerfall, sonst beendet sich das Skript nicht
        await pool.end();
    }
}

main().catch((err) => { console.error(err); process.exit(1); });
