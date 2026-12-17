/*
 * Prüfung zu event-outbox-praefix-pro-rolle-listen-fanout (.sql + .ts) gegen ein echtes Postgres
 *
 * ACHTUNG:   Legt die Rollen demo_ev_eigner, demo_ev_verteiler, demo_mod_a, demo_mod_b (gelten für den ganzen
 *            Cluster) und das Schema demo_outbox an und löscht alles am Ende wieder. Bricht ab, wenn es eine der
 *            Rollen oder das Schema schon gibt. Nur gegen einen Wegwerf-Cluster laufen lassen.
 * Prüft:     Präfix-Regel (eigenes Präfix ok, fremdes 42501, ungültiger Name 22023, direkter INSERT verboten),
 *            Rollback nimmt Fachzeile und Event mit, Verteiler legt je Hörer genau einen Job an und leert die
 *            Outbox, LISTEN stößt ohne Polling an, Polling-Netz greift ohne NOTIFY, Dead-Queue nach N Versuchen.
 * Starten:   podman run -d --rm --name stf-pg-0 -e POSTGRES_PASSWORD=wegwerf -p 127.0.0.1:55400:5432 \
 *              docker.io/library/postgres:16-alpine
 *            npm i pg
 *            SNIPPET_DEMO=1 PG_ADMIN_URL=postgres://postgres:wegwerf@127.0.0.1:55400/postgres \
 *              node --test event-outbox-praefix-pro-rolle-listen-fanout.test.ts
 *            podman stop stf-pg-0
 *            Ohne SNIPPET_DEMO=1 und PG_ADMIN_URL wird alles übersprungen.
 * Geprüft:   ja, am 2026-12-17 mit dem Aufruf oben: 9 Tests grün (Node 26.15.0, pg 8.23.1, PostgreSQL 16.16 aus
 *            postgres:16-alpine im Wegwerf-Container); danach keine demo_*-Rollen mehr im Cluster. Gegenprobe:
 *            current_user statt session_user in sende_event → 5 Tests rot. Ohne SNIPPET_DEMO: Suite übersprungen.
 *            tsc 7.0.2 --noEmit --strict (moduleResolution bundler, allowImportingTsExtensions) ohne Fehler.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { evQueue, starteVerteiler, TOT, type Verteiler } from './event-outbox-praefix-pro-rolle-listen-fanout.ts';

const ADMIN = process.env.PG_ADMIN_URL;
const run = process.env.SNIPPET_DEMO === '1' && ADMIN ? describe : describe.skip;
const SCHEMA = 'demo_outbox';
const ROLLEN = ['demo_ev_eigner', 'demo_ev_verteiler', 'demo_mod_a', 'demo_mod_b'] as const;
const PW = randomBytes(12).toString('hex');

const url = (rolle: string) => {
  const u = new URL(ADMIN!);
  u.username = rolle;
  u.password = PW;
  return u.toString();
};
async function verbinde(rolle: string) {
  const c = new pg.Client({ connectionString: url(rolle), options: `-c search_path=${SCHEMA}` });
  await c.connect();
  return c;
}
async function sqlState(p: Promise<unknown>): Promise<string | undefined> {
  try { await p; return undefined; } catch (e) { return (e as { code?: string }).code; }
}
async function warteBis(pruefe: () => Promise<boolean>, ms = 3000) {
  const ende = Date.now() + ms;
  while (Date.now() < ende) {
    if (await pruefe()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`Bedingung nicht erfüllt nach ${ms} ms`);
}

run('Event-Outbox mit Präfix pro Rolle und Fan-out', () => {
  let admin: pg.Client;
  let eigner: pg.Client;
  let modA: pg.Client;
  const offen: Verteiler[] = [];
  const zaehle = async (sql: string, werte: unknown[] = []) => Number((await eigner.query(sql, werte)).rows[0].n);

  before(async () => {
    admin = new pg.Client({ connectionString: ADMIN });
    await admin.connect();
    const da = await admin.query(
      `SELECT (SELECT count(*) FROM pg_roles WHERE rolname = ANY($1)) + (SELECT count(*) FROM pg_namespace WHERE nspname = $2) AS n`,
      [ROLLEN, SCHEMA],
    );
    if (Number(da.rows[0].n) > 0) throw new Error('Demo-Rollen oder Schema gibt es schon: abgebrochen, nichts angefasst');
    for (const r of ROLLEN) await admin.query(`CREATE ROLE ${r} LOGIN NOSUPERUSER NOINHERIT PASSWORD '${PW}'`);
    await admin.query(`CREATE SCHEMA ${SCHEMA} AUTHORIZATION demo_ev_eigner`);

    eigner = await verbinde('demo_ev_eigner');
    await eigner.query(await readFile(new URL('./event-outbox-praefix-pro-rolle-listen-fanout.sql', import.meta.url), 'utf8'));
    // Eine Fachtabelle, damit der Rollback-Fall etwas Echtes zurückrollt.
    await eigner.query(`CREATE TABLE bestellungen (id int PRIMARY KEY)`);
    await eigner.query(`GRANT INSERT, SELECT ON bestellungen TO demo_mod_a`);
    await eigner.query(`SELECT outbox_erlaube_modul('demo_mod_a'), outbox_erlaube_modul('demo_mod_b'),
                               outbox_erlaube_verteiler('demo_ev_verteiler')`);
    modA = await verbinde('demo_mod_a');
  });

  after(async () => {
    for (const v of offen) await v.stoppen();
    await modA?.end().catch(() => {});
    await eigner?.end().catch(() => {});
    if (admin) {
      await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
      for (const r of ROLLEN) await admin.query(`DROP ROLE IF EXISTS ${r}`);
      await admin.end();
    }
  });

  it('eigenes Präfix geht, fremdes Präfix 42501, ungültiger Name 22023', async () => {
    await modA.query(`SELECT sende_event('demo-mod-a.bestellt', '{"id":1}')`);
    assert.equal(await zaehle(`SELECT count(*) AS n FROM outbox WHERE name = 'demo-mod-a.bestellt'`), 1);
    assert.equal(await sqlState(modA.query(`SELECT sende_event('demo-mod-b.bestellt', '{}')`)), '42501');
    assert.equal(await sqlState(modA.query(`SELECT sende_event('demo_mod_a.x', '{}')`)), '22023');
    assert.equal(await sqlState(modA.query(`SELECT sende_event('Demo-mod-a.x', '{}')`)), '22023');
    await eigner.query('DELETE FROM outbox');
  });

  it('Modul-Rolle kommt an outbox und jobs nicht direkt heran', async () => {
    assert.equal(await sqlState(modA.query(`INSERT INTO outbox (name, daten) VALUES ('demo-mod-b.x', '{}')`)), '42501');
    assert.equal(await sqlState(modA.query(`SELECT * FROM outbox`)), '42501');
    assert.equal(await sqlState(modA.query(`SELECT * FROM jobs`)), '42501');
  });

  it('SET ROLE hilft nicht: geprüft wird session_user', async () => {
    // demo_mod_b ist demo_mod_a nicht zugewiesen, SET ROLE scheitert schon. Mit Zuweisung bliebe session_user
    // trotzdem demo_mod_a, das fremde Präfix würde weiter abgelehnt.
    await admin.query('GRANT demo_mod_b TO demo_mod_a');
    try {
      await modA.query('SET ROLE demo_mod_b');
      assert.equal(await sqlState(modA.query(`SELECT sende_event('demo-mod-b.x', '{}')`)), '42501');
    } finally {
      await modA.query('RESET ROLE');
      await admin.query('REVOKE demo_mod_b FROM demo_mod_a');
    }
  });

  it('Rollback nimmt Fachzeile und Event mit, Commit behält beide', async () => {
    await modA.query('BEGIN');
    await modA.query('INSERT INTO bestellungen VALUES (1)');
    await modA.query(`SELECT sende_event('demo-mod-a.bestellt', '{"id":1}')`);
    await modA.query('ROLLBACK');
    assert.equal(await zaehle('SELECT count(*) AS n FROM bestellungen'), 0);
    assert.equal(await zaehle('SELECT count(*) AS n FROM outbox'), 0);

    await modA.query('BEGIN');
    await modA.query('INSERT INTO bestellungen VALUES (2)');
    await modA.query(`SELECT sende_event('demo-mod-a.bestellt', '{"id":2}')`);
    await modA.query('COMMIT');
    assert.equal(await zaehle('SELECT count(*) AS n FROM bestellungen'), 1);
    assert.equal(await zaehle('SELECT count(*) AS n FROM outbox'), 1);
    await eigner.query('DELETE FROM outbox');
  });

  it('Verteiler legt je Hörer genau einen Job an und leert die Outbox', async () => {
    await modA.query(`SELECT sende_event('demo-mod-a.bestellt', '{"id":3}')`);
    await modA.query(`SELECT sende_event('demo-mod-a.ohne_hoerer', '{}')`);
    const nichts = async () => {};
    const v = await starteVerteiler({
      url: url('demo_ev_verteiler'), schema: SCHEMA, worker: false, pollMs: 60_000,
      hoerer: { lager: { 'demo-mod-a.bestellt': nichts }, mail: { 'demo-mod-a.bestellt': nichts } },
    });
    offen.push(v);
    await v.verteilen();
    await warteBis(async () => (await zaehle('SELECT count(*) AS n FROM outbox')) === 0);
    await v.verteilen(); // zweite Runde darf nichts doppelt anlegen
    const { rows } = await eigner.query(`SELECT queue, count(*)::int AS n, min(daten->>'id') AS id FROM jobs GROUP BY queue ORDER BY queue`);
    assert.deepEqual(rows, [
      { queue: evQueue('lager', 'demo-mod-a.bestellt'), n: 1, id: '3' },
      { queue: evQueue('mail', 'demo-mod-a.bestellt'), n: 1, id: '3' },
    ]);
    await v.stoppen();
    offen.pop();
    await eigner.query('DELETE FROM jobs');
  });

  it('LISTEN stößt nach dem Commit sofort an (Polling aus)', async () => {
    const erhalten: unknown[] = [];
    const v = await starteVerteiler({
      url: url('demo_ev_verteiler'), schema: SCHEMA, pollMs: 60_000,
      hoerer: { lager: { 'demo-mod-a.bestellt': async (d) => { erhalten.push(d); } } },
    });
    offen.push(v);
    await modA.query('BEGIN');
    await modA.query(`SELECT sende_event('demo-mod-a.bestellt', '{"id":4}')`);
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(erhalten, [], 'vor dem Commit kommt nichts an');
    await modA.query('COMMIT');
    await warteBis(async () => erhalten.length === 1, 2000);
    assert.deepEqual(erhalten, [{ id: 4 }]);
    await warteBis(async () => (await zaehle('SELECT count(*) AS n FROM jobs')) === 0);
    await v.stoppen();
    offen.pop();
  });

  it('Polling-Netz verteilt auch ohne NOTIFY', async () => {
    const erhalten: unknown[] = [];
    const v = await starteVerteiler({
      url: url('demo_ev_verteiler'), schema: SCHEMA, pollMs: 200,
      hoerer: { lager: { 'demo-mod-a.bestellt': async (d) => { erhalten.push(d); } } },
    });
    offen.push(v);
    await new Promise((r) => setTimeout(r, 100)); // Startlauf vorbei
    // Am Verteiler vorbei, ohne pg_notify (wie eine verlorene Notification)
    await eigner.query(`INSERT INTO outbox (name, daten) VALUES ('demo-mod-a.bestellt', '{"id":5}')`);
    await warteBis(async () => erhalten.length === 1, 2000);
    assert.deepEqual(erhalten, [{ id: 5 }]);
    await v.stoppen();
    offen.pop();
  });

  it('Job geht nach N Fehlversuchen in die Dead-Queue, andere Hörer laufen weiter', async () => {
    let versuche = 0;
    const ok: unknown[] = [];
    const meldungen: string[] = [];
    const v = await starteVerteiler({
      url: url('demo_ev_verteiler'), schema: SCHEMA, pollMs: 60_000, maxVersuche: 3, backoffMs: () => 0,
      log: (m) => { meldungen.push(m); },
      hoerer: {
        kaputt: { 'demo-mod-a.bestellt': async () => { versuche++; throw new TypeError('geht nicht'); } },
        lager: { 'demo-mod-a.bestellt': async (d) => { ok.push(d); } },
      },
    });
    offen.push(v);
    await modA.query(`SELECT sende_event('demo-mod-a.bestellt', '{"id":6}')`);
    await warteBis(async () => (await zaehle(`SELECT count(*) AS n FROM jobs WHERE queue = $1`, [TOT])) === 1);
    const { rows } = await eigner.query(`SELECT queue, queue_vorher, versuche, fehler FROM jobs`);
    assert.deepEqual(rows, [{ queue: TOT, queue_vorher: evQueue('kaputt', 'demo-mod-a.bestellt'), versuche: 3, fehler: 'TypeError: geht nicht' }]);
    assert.equal(versuche, 3);
    assert.deepEqual(ok, [{ id: 6 }]);
    assert.ok(meldungen.some((m) => m.includes(`in '${TOT}'`)));
    await v.arbeiten();
    assert.equal(versuche, 3, 'tote Jobs werden nicht mehr angefasst');
    await v.stoppen();
    offen.pop();
    await eigner.query('DELETE FROM jobs');
  });

  it('Verteiler-Rolle kann keine Events senden', async () => {
    const c = await verbinde('demo_ev_verteiler');
    try {
      assert.equal(await sqlState(c.query(`SELECT sende_event('demo-ev-verteiler.x', '{}')`)), '42501');
    } finally {
      await c.end();
    }
  });
});
