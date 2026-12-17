/*
 * Test zur SQL-Injection-Regressionsprobe: Mini-API mit absichtlich unsicheren und sicheren Endpunkten.
 *
 * Wozu:      Zeigt, dass die Probe die Konkatenation findet (error und boolean) und bei gebundenen
 *            Parametern, reinem Echo, Rauschen und generischen 500ern still bleibt (Clean-Gegenprobe).
 * Ablauf:    1. node:sqlite in-memory, Tabelle demo_produkte mit drei Zeilen.
 *            2. node:http-Server auf Port 0 mit /unsicher/* (String-Konkatenation), /sicher/* (gebunden),
 *               /still/* (Konkatenation, aber nur generische 500), /echo (keine DB, Zeit + CSRF-Token),
 *               /generisch (gebunden, Nicht-Zahl → generische 500).
 *            3. Mit SQLI_PG_URL dieselben Endpunkte gegen Postgres (Schema demo_sqli, danach gelöscht).
 * Herkunft:  eigener Code zu sqli-regressionsprobe.ts
 * Braucht:   Node ab 22.18, getestet 22.24 und 26.15 (node:sqlite, node:test); für Postgres `npm i pg` und eine Wegwerf-DB.
 * Starten:   node --test sqli-regressionsprobe.test.ts
 * Geprüft:   siehe Kopf von sqli-regressionsprobe.ts
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { normalisiere, sqlFehler, sqliProbe, STANDARD_RAUSCHMASKEN } from './sqli-regressionsprobe.ts';

// Gemeinsame Schnittstelle für SQLite und Postgres: SQL rein, Zeilen raus.
type Db = { alle(sql: string, params?: unknown[]): Promise<unknown[]>; platzhalter(n: number): string };

function starteApi(db: Db, tabelle: string): Promise<{ server: Server; basis: string }> {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const q = (n: string) => url.searchParams.get(n) ?? '';
    const json = (status: number, daten: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(daten));
    };
    try {
      switch (url.pathname) {
        // ABSICHTLICH UNSICHER: Wert per String-Konkatenation, Fehlertext geht an den Client.
        case '/unsicher/suche':
          return json(200, await db.alle(`SELECT id, name FROM ${tabelle} WHERE kategorie = '${q('kategorie')}' ORDER BY id`));
        case '/unsicher/artikel':
          return json(200, await db.alle(`SELECT id, name FROM ${tabelle} WHERE id = ${q('id')}`));
        // ABSICHTLICH UNSICHER, Fehler aber versteckt: nur das boolesche Paar kann es zeigen.
        case '/still/suche':
          try {
            return json(200, await db.alle(`SELECT id, name FROM ${tabelle} WHERE kategorie = '${q('kategorie')}' ORDER BY id`));
          } catch {
            return json(500, { fehler: 'Interner Fehler' });
          }
        // Sicher: gebundene Parameter. Fehlertext geht trotzdem raus (schlechter Stil, aber keine Injection).
        case '/sicher/suche':
          return json(200, await db.alle(`SELECT id, name FROM ${tabelle} WHERE kategorie = ${db.platzhalter(1)} ORDER BY id`, [q('kategorie')]));
        case '/sicher/artikel':
          return json(200, await db.alle(`SELECT id, name FROM ${tabelle} WHERE id = ${db.platzhalter(1)}`, [q('id')]));
        // Gebunden, Eingabe vorher geprüft; Nicht-Zahl gibt eine generische 500 (kein SQL-Bezug).
        case '/generisch': {
          if (!/^\d+$/.test(q('id'))) return json(500, { fehler: 'Interner Fehler' });
          return json(200, await db.alle(`SELECT id, name FROM ${tabelle} WHERE id = ${db.platzhalter(1)}`, [Number(q('id'))]));
        }
        // Keine DB: spiegelt die Eingabe, dazu Rauschen (Zeitstempel, CSRF-Token).
        case '/echo':
          return json(200, { suche: q('q'), hinweis: `Keine Treffer für ${q('q')}`, zeit: new Date().toISOString(), csrfToken: randomBytes(8).toString('hex') });
        default:
          return json(404, { fehler: 'nicht gefunden' });
      }
    } catch (e) {
      return json(500, { fehler: (e as Error).message });
    }
  });
  server.listen(0, '127.0.0.1');
  return once(server, 'listening').then(() => ({ server, basis: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }));
}

async function stoppe(server: Server) {
  server.closeAllConnections();
  server.close();
  await once(server, 'close');
}

describe('sqli-regressionsprobe gegen SQLite (in-memory)', () => {
  let server: Server;
  let basis = '';
  before(async () => {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(`CREATE TABLE demo_produkte (id INTEGER PRIMARY KEY, name TEXT NOT NULL, kategorie TEXT NOT NULL);
      INSERT INTO demo_produkte (id, name, kategorie) VALUES (1, 'Hammer', 'werkzeug'), (2, 'Zange', 'werkzeug'), (3, 'Tasse', 'kueche');`);
    const db: Db = { alle: async (sql, params = []) => sqlite.prepare(sql).all(...(params as never[])), platzhalter: () => '?' };
    ({ server, basis } = await starteApi(db, 'demo_produkte'));
  });
  after(() => stoppe(server));

  it('Konkatenation im Text: error (stark, sqlite) und boolean (text)', async () => {
    const r = await sqliProbe({ url: `${basis}/unsicher/suche`, parameter: 'kategorie', wert: 'werkzeug' });
    assert.equal(r.urteil, 'vulnerable');
    const err = r.funde.find((f) => f.variante === 'error');
    assert.equal(err?.engine, 'sqlite');
    assert.equal(err?.staerke, 'stark');
    assert.ok(r.funde.some((f) => f.variante === 'boolean' && f.kontext === 'text'));
    assert.ok(!r.funde.some((f) => f.variante === 'boolean' && f.kontext === 'zahl'));
    assert.equal(r.anfragen, 12);
  });

  it('Konkatenation als Zahl: error (mittel, beide Quotes) und boolean (zahl)', async () => {
    const r = await sqliProbe({ url: `${basis}/unsicher/artikel`, parameter: 'id', wert: '1' });
    assert.equal(r.urteil, 'vulnerable');
    assert.equal(r.funde.find((f) => f.variante === 'error')?.staerke, 'mittel');
    assert.ok(r.funde.some((f) => f.variante === 'boolean' && f.kontext === 'zahl'));
  });

  it('Fehler versteckt (generische 500): boolean findet es trotzdem', async () => {
    const r = await sqliProbe({ url: `${basis}/still/suche`, parameter: 'kategorie', wert: 'werkzeug' });
    assert.equal(r.urteil, 'vulnerable');
    assert.deepEqual(r.funde.map((f) => f.variante), ['boolean']);
  });

  it('gebundene Parameter: kein Fund', async () => {
    for (const [pfad, parameter, wert] of [['/sicher/suche', 'kategorie', 'werkzeug'], ['/sicher/artikel', 'id', '1']]) {
      const r = await sqliProbe({ url: `${basis}${pfad}`, parameter, wert });
      assert.equal(r.urteil, 'not_vulnerable', `${pfad}: ${JSON.stringify(r)}`);
    }
  });

  it('generische 500 ohne SQL-Bezug zählt nicht', async () => {
    const r = await sqliProbe({ url: `${basis}/generisch`, parameter: 'id', wert: '1' });
    assert.equal(r.funde.length, 0);
    assert.equal(r.urteil, 'not_vulnerable');
  });

  it('Echo ohne DB mit Zeitstempel und CSRF-Token: kein Fund', async () => {
    const r = await sqliProbe({ url: `${basis}/echo`, parameter: 'q', wert: 'werkzeug' });
    assert.equal(r.baseline.stabil, true);
    assert.equal(r.urteil, 'not_vulnerable', JSON.stringify(r));
  });

  it('ohne Rauschmaske ist das Echo instabil: inconclusive statt Fund', async () => {
    const r = await sqliProbe({ url: `${basis}/echo`, parameter: 'q', wert: 'werkzeug' }, { rauschMasken: [] });
    assert.equal(r.baseline.stabil, false);
    assert.equal(r.urteil, 'inconclusive');
    assert.equal(r.funde.length, 0);
  });

  it('Echo ist kein Fund: Fehlertext, der nur aus der eigenen Eingabe stammt, zählt nicht', () => {
    const gesendet = "x' syntax error at or near";
    const body = normalisiere(JSON.stringify({ suche: gesendet }), gesendet, 'x', STANDARD_RAUSCHMASKEN);
    assert.equal(sqlFehler(body, '{"suche":"x"}'), null);
    // Gegenprobe: derselbe Text aus der Datenbank zählt.
    assert.equal(sqlFehler('{"fehler":"syntax error at or near \\"x\\""}', '{"suche":"x"}')?.engine, 'postgres');
  });

  it('fremde Hosts werden abgelehnt', async () => {
    await assert.rejects(sqliProbe({ url: 'https://example.com/suche', parameter: 'q', wert: 'a' }), /nicht erlaubt/);
  });
});

const PG = process.env.SQLI_PG_URL;
describe('sqli-regressionsprobe gegen Postgres', { skip: !PG && 'SQLI_PG_URL nicht gesetzt' }, () => {
  let server: Server;
  let basis = '';
  let pool: { query(sql: string, params?: unknown[]): Promise<{ rows: unknown[] }>; end(): Promise<void> };
  before(async () => {
    const pg = (await import('pg')).default;
    pool = new pg.Pool({ connectionString: PG, max: 2 });
    await pool.query(`DROP SCHEMA IF EXISTS demo_sqli CASCADE; CREATE SCHEMA demo_sqli;
      CREATE TABLE demo_sqli.produkte (id integer PRIMARY KEY, name text NOT NULL, kategorie text NOT NULL);
      INSERT INTO demo_sqli.produkte VALUES (1, 'Hammer', 'werkzeug'), (2, 'Zange', 'werkzeug'), (3, 'Tasse', 'kueche');`);
    const db: Db = { alle: async (sql, params = []) => (await pool.query(sql, params)).rows, platzhalter: (n) => `$${n}` };
    ({ server, basis } = await starteApi(db, 'demo_sqli.produkte'));
  });
  after(async () => {
    await stoppe(server);
    await pool.query('DROP SCHEMA IF EXISTS demo_sqli CASCADE');
    await pool.end();
  });

  it('Konkatenation: error (postgres) und boolean, Text und Zahl', async () => {
    const text = await sqliProbe({ url: `${basis}/unsicher/suche`, parameter: 'kategorie', wert: 'werkzeug' });
    assert.equal(text.urteil, 'vulnerable');
    assert.equal(text.funde.find((f) => f.variante === 'error')?.engine, 'postgres');
    assert.ok(text.funde.some((f) => f.variante === 'boolean' && f.kontext === 'text'));
    const zahl = await sqliProbe({ url: `${basis}/unsicher/artikel`, parameter: 'id', wert: '1' });
    assert.equal(zahl.funde.find((f) => f.variante === 'error')?.engine, 'postgres');
    assert.ok(zahl.funde.some((f) => f.variante === 'boolean' && f.kontext === 'zahl'));
  });

  it('gebunden: kein Fund, auch wenn „invalid input syntax for type integer“ ausgeliefert wird', async () => {
    const suche = await sqliProbe({ url: `${basis}/sicher/suche`, parameter: 'kategorie', wert: 'werkzeug' });
    assert.equal(suche.urteil, 'not_vulnerable', JSON.stringify(suche));
    const artikel = await sqliProbe({ url: `${basis}/sicher/artikel`, parameter: 'id', wert: '1' });
    assert.equal(artikel.urteil, 'not_vulnerable', JSON.stringify(artikel));
  });
});
